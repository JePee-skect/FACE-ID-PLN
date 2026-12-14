<?php
/**
 * PLN PUSHARLIS - Face ID Database Engine (Hostinger / Apache / PHP)
 * Menyimpan data Pegawai, Riwayat Presensi, dan Pengaturan Jam Kerja secara terpusat
 * di file lokal server sehingga sinkron 100% real-time antara Laptop, HP, Tablet, dan Kiosk.
 */

// Error reporting dimatikan untuk output JSON bersih
error_reporting(0);
@ini_set('display_errors', 0);
@ini_set('memory_limit', '256M');
@ini_set('max_execution_time', '180');

require_once __DIR__ . '/geofence.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');
header('Expires: 0');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$rootDir = dirname(__DIR__);
$seedFile = $rootDir . '/face_id_db.json';
$dbFile = $rootDir . '/face_id_live.json';

if (!file_exists($dbFile) && file_exists($seedFile)) {
    @copy($seedFile, $dbFile);
    @chmod($dbFile, 0666);
}

// Fungsi pembantu untuk memuat data database
function loadDatabase($filePath) {
    $handle = @fopen($filePath, 'c+');
    if ($handle !== false) {
        if (flock($handle, LOCK_SH)) {
            $raw = stream_get_contents($handle);
            flock($handle, LOCK_UN);
            fclose($handle);
            $data = json_decode($raw, true);
            if (is_array($data)) {
                return $data;
            }
        } else {
            fclose($handle);
        }
    }
    return [
        'employees' => [],
        'records'   => [],
        'settings'  => [
            'jamMasuk' => '07:30',
            'jamMasukJumat' => '07:00',
            'jamBukaPulang' => '16:00',
            'lockEarlyOut' => true
        ],
        'last_updated' => time()
    ];
}

function getPublicEmployeeData($employee) {
    if (!is_array($employee)) {
        return [];
    }

    return [
        'nip' => $employee['nip'] ?? '',
        'name' => $employee['name'] ?? '',
        'department' => $employee['department'] ?? 'PLN PUSHARLIS',
        'position' => $employee['position'] ?? ''
    ];
}

function getPublicRecordData($record) {
    if (!is_array($record)) {
        return [];
    }

    if (!empty($record['attachment']) || !empty($record['hasAttachment'])) {
        $record['hasAttachment'] = true;
    }
    unset($record['snapshot']);
    unset($record['attachment']);
    return $record;
}

function isAdminSessionAuthenticated() {
    if (!isset($_COOKIE[session_name()])) {
        return false;
    }

    session_start();
    $authenticated = !empty($_SESSION['admin_authenticated'])
        && !empty($_SESSION['admin_expires_at'])
        && $_SESSION['admin_expires_at'] > time();
    session_write_close();
    return $authenticated;
}

function getRecordKey($record) {
    if (!empty($record['id'])) {
        return 'id:' . (string)$record['id'];
    }

    $identity = [
        $record['date'] ?? '',
        $record['nip'] ?? '',
        $record['name'] ?? '',
        $record['mode'] ?? '',
        $record['time'] ?? ''
    ];
    return 'fallback:' . hash('sha256', json_encode($identity));
}

function applyDatabasePayload(&$existing, $payload) {
    if (!isset($existing['employees']) || !is_array($existing['employees'])) {
        $existing['employees'] = [];
    }
    if (!isset($existing['records']) || !is_array($existing['records'])) {
        $existing['records'] = [];
    }
    if (!isset($existing['settings']) || !is_array($existing['settings'])) {
        $existing['settings'] = [
            'jamMasuk' => '07:30',
            'jamMasukJumat' => '07:00',
            'jamBukaPulang' => '16:00',
            'lockEarlyOut' => true
        ];
    }

    $action = $payload['action'] ?? '';
    if ($action === 'add_record' && isset($payload['record']) && is_array($payload['record'])) {
        $key = getRecordKey($payload['record']);
        foreach ($existing['records'] as $record) {
            if (getRecordKey($record) === $key) {
                return;
            }
        }
        array_unshift($existing['records'], $payload['record']);
    } elseif ($action === 'delete_record') {
        $key = !empty($payload['recordId'])
            ? 'id:' . (string)$payload['recordId']
            : (isset($payload['record']) && is_array($payload['record']) ? getRecordKey($payload['record']) : null);
        if ($key !== null) {
            $existing['records'] = array_values(array_filter($existing['records'], function($record) use ($key) {
                return getRecordKey($record) !== $key;
            }));
        }
    } elseif ($action === 'clear_records') {
        $existing['records'] = [];
    } elseif ($action === 'delete_employee' && !empty($payload['nip'])) {
        $nip = (string)$payload['nip'];
        $existing['employees'] = array_values(array_filter($existing['employees'], function($employee) use ($nip) {
            return (string)($employee['nip'] ?? '') !== $nip;
        }));
    } elseif ($action === 'upsert_employee' && isset($payload['employee']) && is_array($payload['employee'])) {
        $incoming = $payload['employee'];
        $nip = (string)($incoming['nip'] ?? '');
        $updated = false;
        if ($nip !== '') {
            foreach ($existing['employees'] as $idx => $cur) {
                if ((string)($cur['nip'] ?? '') === $nip) {
                    if (empty($incoming['photo']) && !empty($cur['photo'])) {
                        $incoming['photo'] = $cur['photo'];
                    }
                    if (empty($incoming['faceDescriptor']) && !empty($cur['faceDescriptor'])) {
                        $incoming['faceDescriptor'] = $cur['faceDescriptor'];
                        if (empty($incoming['descVersion']) && !empty($cur['descVersion'])) {
                            $incoming['descVersion'] = $cur['descVersion'];
                        }
                    }
                    $existing['employees'][$idx] = $incoming;
                    $updated = true;
                    break;
                }
            }
        }
        if (!$updated) {
            array_unshift($existing['employees'], $incoming);
        }
    } else {
        if (isset($payload['employees']) && is_array($payload['employees'])) {
            $byNip = [];
            foreach ($existing['employees'] as $cur) {
                if (!empty($cur['nip'])) {
                    $byNip[(string)$cur['nip']] = $cur;
                }
            }
            $mergedEmployees = [];
            foreach ($payload['employees'] as $emp) {
                if (!is_array($emp)) continue;
                $nip = (string)($emp['nip'] ?? '');
                if ($nip !== '' && isset($byNip[$nip])) {
                    $prev = $byNip[$nip];
                    if (empty($emp['photo']) && !empty($prev['photo'])) {
                        $emp['photo'] = $prev['photo'];
                    }
                    if (empty($emp['faceDescriptor']) && !empty($prev['faceDescriptor'])) {
                        $emp['faceDescriptor'] = $prev['faceDescriptor'];
                        if (empty($emp['descVersion']) && !empty($prev['descVersion'])) {
                            $emp['descVersion'] = $prev['descVersion'];
                        }
                    }
                }
                $mergedEmployees[] = $emp;
            }
            $existing['employees'] = $mergedEmployees;
        }
        if (isset($payload['records']) && is_array($payload['records'])) {
            $known = [];
            foreach ($existing['records'] as $record) {
                $known[getRecordKey($record)] = true;
            }
            foreach ($payload['records'] as $record) {
                $key = getRecordKey($record);
                if (!isset($known[$key])) {
                    $existing['records'][] = $record;
                    $known[$key] = true;
                }
            }
        }
        if (isset($payload['settings']) && is_array($payload['settings'])) {
            $existing['settings'] = $payload['settings'];
        }
    }
}

function updateDatabase($filePath, $payload) {
    $handle = @fopen($filePath, 'c+');
    if ($handle === false || !flock($handle, LOCK_EX)) {
        if ($handle !== false) {
            fclose($handle);
        }
        return false;
    }

    rewind($handle);
    $raw = stream_get_contents($handle);
    $existing = json_decode($raw, true);
    if (!is_array($existing)) {
        $existing = [
            'employees' => [],
            'records' => [],
            'settings' => [
                'jamMasuk' => '07:30',
                'jamMasukJumat' => '07:00',
                'jamBukaPulang' => '16:00',
                'lockEarlyOut' => true
            ]
        ];
    }

    applyDatabasePayload($existing, $payload);
    $existing['last_updated'] = time();
    $json = json_encode($existing, JSON_UNESCAPED_UNICODE);
    if ($json === false) {
        flock($handle, LOCK_UN);
        fclose($handle);
        return false;
    }

    rewind($handle);
    $written = ftruncate($handle, 0) && fwrite($handle, $json) === strlen($json) && fflush($handle);
    flock($handle, LOCK_UN);
    fclose($handle);

    return $written ? $existing : false;
}

// 1. GET: Ambil data tersimpan di server
if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $data = loadDatabase($dbFile);
    $isKioskView = ($_GET['view'] ?? '') === 'kiosk';
    $showPrivateData = !$isKioskView && isAdminSessionAuthenticated();
    $employees = isset($data['employees']) && is_array($data['employees']) ? $data['employees'] : [];
    $records = isset($data['records']) && is_array($data['records']) ? $data['records'] : [];
    echo json_encode([
        'success'      => true,
        'employees'    => $showPrivateData ? $employees : array_map('getPublicEmployeeData', $employees),
        'records'      => $showPrivateData ? $records : array_map('getPublicRecordData', $records),
        'settings'     => isset($data['settings']) ? $data['settings'] : [
            'jamMasuk' => '07:30',
            'jamMasukJumat' => '07:00',
            'jamBukaPulang' => '16:00',
            'lockEarlyOut' => true
        ],
        'last_updated' => isset($data['last_updated']) ? $data['last_updated'] : time()
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

// 2. POST: Simpan data dari Laptop / HP ke server
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $rawInput = file_get_contents('php://input');
    if (empty($rawInput)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Data input kosong']);
        exit;
    }

    $payload = json_decode($rawInput, true);
    if (!is_array($payload)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Format JSON tidak valid']);
        exit;
    }

    $publicRecordWrite = ($payload['action'] ?? '') === 'add_record'
        && isset($payload['record'])
        && is_array($payload['record'])
        && count(array_diff(array_keys($payload), ['action', 'record', 'location'])) === 0;
    if (!$publicRecordWrite) {
        session_start();
        $isAdmin = !empty($_SESSION['admin_authenticated'])
            && !empty($_SESSION['admin_expires_at'])
            && $_SESSION['admin_expires_at'] > time();
        if (!$isAdmin) {
            http_response_code(401);
            echo json_encode(['success' => false, 'error' => 'Autentikasi admin diperlukan.']);
            exit;
        }
    }

    if (($payload['action'] ?? '') === 'add_record' && isset($payload['record']) && is_array($payload['record'])) {
        $recordMode = $payload['record']['mode'] ?? 'IN';
        if ($recordMode !== 'ABSENT') {
            $currentDb = loadDatabase($dbFile);
            $loc = $payload['location'] ?? ($payload['record']['location'] ?? null);
            $geo = validateGeofenceLocation($loc, $currentDb['settings'] ?? []);
            if (!$geo['allowed']) {
                http_response_code(403);
                echo json_encode([
                    'success' => false,
                    'code' => $geo['code'] ?? 'OUT_OF_RANGE',
                    'distanceMeters' => $geo['distanceMeters'] ?? null,
                    'maxRadiusMeters' => $geo['maxRadiusMeters'] ?? null,
                    'error' => $geo['error'] ?? 'Di luar jangkauan lokasi absensi.'
                ]);
                exit;
            }
        }
    }

    $existing = updateDatabase($dbFile, $payload);
    if ($existing !== false) {
        echo json_encode([
            'success'        => true,
            'message'        => 'Data berhasil disimpan di server!',
            'employeeCount'  => count($existing['employees'] ?? []),
            'recordCount'    => count($existing['records'] ?? []),
            'last_updated'   => $existing['last_updated']
        ]);
    } else {
        http_response_code(500);
        echo json_encode([
            'success' => false,
            'error'   => 'Gagal menulis ke face_id_db.json. Periksa permission file di hosting.'
        ]);
    }
    exit;
}

echo json_encode(['success' => false, 'error' => 'Metode tidak didukung']);
