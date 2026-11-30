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

// CORS Headers lengkap agar bisa diakses dari HP, Laptop, dan domain manapun
header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');
header('Expires: 0');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$dbFile = __DIR__ . '/face_id_db.json';

// Fungsi pembantu untuk memuat data database
function loadDatabase($filePath) {
    if (file_exists($filePath)) {
        $raw = @file_get_contents($filePath);
        if ($raw !== false && !empty($raw)) {
            $data = json_decode($raw, true);
            if (is_array($data)) {
                return $data;
            }
        }
    }
    return [
        'employees' => [],
        'records'   => [],
        'settings'  => [
            'jamMasuk' => '07:30',
            'jamBukaPulang' => '16:00',
            'lockEarlyOut' => true
        ],
        'last_updated' => time()
    ];
}

// 1. GET: Ambil data tersimpan di server
if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $data = loadDatabase($dbFile);
    echo json_encode([
        'success'      => true,
        'employees'    => isset($data['employees']) ? $data['employees'] : [],
        'records'      => isset($data['records']) ? $data['records'] : [],
        'settings'     => isset($data['settings']) ? $data['settings'] : [
            'jamMasuk' => '07:30',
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
        echo json_encode(['success' => false, 'error' => 'Data input kosong']);
        exit;
    }

    $payload = json_decode($rawInput, true);
    if (!is_array($payload)) {
        echo json_encode(['success' => false, 'error' => 'Format JSON tidak valid']);
        exit;
    }

    $existing = loadDatabase($dbFile);

    // Operasi granular atau simpan penuh
    $action = isset($payload['action']) ? $payload['action'] : '';

    if ($action === 'add_record' && isset($payload['record']) && is_array($payload['record'])) {
        // Tambahkan record baru ke paling atas
        if (!isset($existing['records']) || !is_array($existing['records'])) {
            $existing['records'] = [];
        }
        array_unshift($existing['records'], $payload['record']);
    } elseif ($action === 'clear_records') {
        $existing['records'] = [];
    } elseif ($action === 'delete_employee' && !empty($payload['nip'])) {
        $nip = $payload['nip'];
        $existing['employees'] = array_values(array_filter($existing['employees'], function($e) use ($nip) {
            return ($e['nip'] ?? '') !== $nip;
        }));
    } else {
        // Simpan field-level jika disediakan
        if (isset($payload['employees']) && is_array($payload['employees'])) {
            $existing['employees'] = $payload['employees'];
        }
        if (isset($payload['records']) && is_array($payload['records'])) {
            $existing['records'] = $payload['records'];
        }
        if (isset($payload['settings']) && is_array($payload['settings'])) {
            $existing['settings'] = $payload['settings'];
        }
    }

    $existing['last_updated'] = time();

    $saved = @file_put_contents($dbFile, json_encode($existing, JSON_UNESCAPED_UNICODE), LOCK_EX);

    if ($saved !== false) {
        @chmod($dbFile, 0666);
        echo json_encode([
            'success'        => true,
            'message'        => 'Data berhasil disimpan di server!',
            'employeeCount'  => count($existing['employees'] ?? []),
            'recordCount'    => count($existing['records'] ?? []),
            'last_updated'   => $existing['last_updated']
        ]);
    } else {
        echo json_encode([
            'success' => false,
            'error'   => 'Gagal menulis ke face_id_db.json. Periksa permission file di hosting.'
        ]);
    }
    exit;
}

echo json_encode(['success' => false, 'error' => 'Metode tidak didukung']);
