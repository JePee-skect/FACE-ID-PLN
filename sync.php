<?php
/**
 * PLN PUSHARLIS - Face ID Database Engine (Hostinger / Apache / PHP)
 * Menyimpan data Pegawai, Riwayat Presensi, dan Pengaturan Jam Kerja secara terpusat
 * di file lokal server sehingga sinkron 100% antara Laptop, HP, Tablet, dan Kiosk.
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

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// Gunakan file database di folder saat ini (tidak perlu folder terpisah agar bebas masalah permission)
$dbFile = __DIR__ . '/face_id_db.json';

// Inisialisasi jika belum ada
if (!file_exists($dbFile)) {
    $initial = [
        'employees' => [],
        'records'   => [],
        'settings'  => [
            'jamMasuk' => '07:30',
            'jamBukaPulang' => '16:00',
            'lockEarlyOut' => true
        ]
    ];
    @file_put_contents($dbFile, json_encode($initial), LOCK_EX);
    @chmod($dbFile, 0666);
}

// 1. GET: Ambil data tersimpan di server
if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $content = @file_get_contents($dbFile);
    if ($content === false || empty($content)) {
        echo json_encode([
            'success'   => true,
            'employees' => [],
            'records'   => [],
            'settings'  => ['jamMasuk' => '07:30', 'jamBukaPulang' => '16:00', 'lockEarlyOut' => true]
        ]);
        exit;
    }
    
    $parsed = json_decode($content, true);
    if (!is_array($parsed)) {
        $parsed = ['employees' => [], 'records' => [], 'settings' => []];
    }

    echo json_encode([
        'success'   => true,
        'employees' => isset($parsed['employees']) ? $parsed['employees'] : [],
        'records'   => isset($parsed['records']) ? $parsed['records'] : [],
        'settings'  => isset($parsed['settings']) ? $parsed['settings'] : []
    ]);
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

    // Baca data eksisting
    $existing = [];
    if (file_exists($dbFile)) {
        $raw = @file_get_contents($dbFile);
        $existing = json_decode($raw, true);
    }
    if (!is_array($existing)) {
        $existing = ['employees' => [], 'records' => [], 'settings' => []];
    }

    if (isset($payload['employees']) && is_array($payload['employees'])) {
        $existing['employees'] = $payload['employees'];
    }
    if (isset($payload['records']) && is_array($payload['records'])) {
        $existing['records'] = $payload['records'];
    }
    if (isset($payload['settings']) && is_array($payload['settings'])) {
        $existing['settings'] = $payload['settings'];
    }

    $saved = @file_put_contents($dbFile, json_encode($existing, JSON_UNESCAPED_UNICODE), LOCK_EX);

    if ($saved !== false) {
        @chmod($dbFile, 0666);
        echo json_encode([
            'success'        => true,
            'message'        => 'Data berhasil disimpan di server!',
            'employeeCount'  => count($existing['employees']),
            'recordCount'    => count($existing['records'])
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
