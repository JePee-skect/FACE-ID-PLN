<?php
/**
 * PLN PUSHARLIS - Face ID Independent Database API
 * Database Mandiri (100% Terpisah & Tidak Menggunakan Database Web Visitor)
 * Tersimpan di server hosting subdomain presensi.hsse-pusharlis.id
 */

@ini_set('memory_limit', '256M');
@ini_set('max_execution_time', '180');

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$storageFile = __DIR__ . '/face_id_database.json';

// Inisialisasi file database mandiri jika belum ada
if (!file_exists($storageFile)) {
    $initialData = [
        'employees' => [],
        'records' => [],
        'settings' => [
            'jamMasuk' => '07:30',
            'jamBukaPulang' => '16:00',
            'lockEarlyOut' => true
        ]
    ];
    @file_put_contents($storageFile, json_encode($initialData), LOCK_EX);
    @chmod($storageFile, 0666);
}

// 1. GET: Mengambil data database mandiri Face ID
if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $content = @file_get_contents($storageFile);
    if ($content === false || empty($content)) {
        echo json_encode(['success' => false, 'error' => 'Gagal membaca file database']);
        exit;
    }
    $data = json_decode($content, true);
    if (!is_array($data)) {
        $data = ['employees' => [], 'records' => [], 'settings' => []];
    }
    echo json_encode([
        'success'   => true,
        'employees' => isset($data['employees']) ? $data['employees'] : [],
        'records'   => isset($data['records']) ? $data['records'] : [],
        'settings'  => isset($data['settings']) ? $data['settings'] : []
    ]);
    exit;
}

// 2. POST: Menyimpan / Update database mandiri Face ID
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $rawInput = file_get_contents('php://input');
    $payload = json_decode($rawInput, true);

    if (!is_array($payload)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Format JSON tidak valid']);
        exit;
    }

    // Baca data eksisting
    $current = [];
    if (file_exists($storageFile)) {
        $raw = @file_get_contents($storageFile);
        $current = json_decode($raw, true);
    }
    if (!is_array($current)) {
        $current = ['employees' => [], 'records' => [], 'settings' => []];
    }

    if (isset($payload['employees'])) {
        $current['employees'] = $payload['employees'];
    }
    if (isset($payload['records'])) {
        $current['records'] = $payload['records'];
    }
    if (isset($payload['settings'])) {
        $current['settings'] = $payload['settings'];
    }

    $json = json_encode($current, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
    $res = @file_put_contents($storageFile, $json, LOCK_EX);

    if ($res !== false) {
        @chmod($storageFile, 0666);
        echo json_encode([
            'success' => true,
            'message' => 'Data mandiri Face ID berhasil disimpan di server!',
            'employeeCount' => count($current['employees']),
            'recordCount' => count($current['records'])
        ]);
    } else {
        http_response_code(500);
        echo json_encode(['success' => false, 'error' => 'Gagal menulis ke face_id_database.json']);
    }
    exit;
}
