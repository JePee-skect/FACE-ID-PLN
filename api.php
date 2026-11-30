<?php
/**
 * PLN PUSHARLIS - Face ID Cloud Data Sync API (PHP Backend for Hostinger / Shared Hosting)
 * Menyimpan data Pegawai, Riwayat Presensi, dan Pengaturan Jam Kerja secara terpusat
 * sehingga otomatis tersinkronisasi antara Laptop, HP, Tablet, dan Kiosk.
 */

// Naikkan batas memory dan waktu eksekusi untuk menangani payload base64 foto banyak pegawai
@ini_set('memory_limit', '256M');
@ini_set('max_execution_time', '120');

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$dataDir = __DIR__ . '/data';
if (!is_dir($dataDir)) {
    @mkdir($dataDir, 0777, true);
    @chmod($dataDir, 0777);
}

$fileEmployees = $dataDir . '/employees.json';
$fileRecords   = $dataDir . '/records.json';
$fileSettings  = $dataDir . '/settings.json';

function readJson($path, $default = []) {
    if (!file_exists($path)) {
        return $default;
    }
    $raw = @file_get_contents($path);
    if ($raw === false || empty($raw)) return $default;
    $parsed = json_decode($raw, true);
    return is_array($parsed) ? $parsed : $default;
}

function writeJson($path, $data) {
    $json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
    $res = @file_put_contents($path, $json, LOCK_EX);
    if ($res !== false) {
        @chmod($path, 0666);
        return true;
    }
    return false;
}

$action = isset($_GET['action']) ? $_GET['action'] : '';

// 1. GET DATA
if ($_SERVER['REQUEST_METHOD'] === 'GET' || $action === 'get') {
    $employees = readJson($fileEmployees, []);
    $records   = readJson($fileRecords, []);
    $settings  = readJson($fileSettings, [
        'jamMasuk' => '07:30',
        'jamBukaPulang' => '16:00',
        'lockEarlyOut' => true
    ]);

    echo json_encode([
        'success'   => true,
        'hasCloudData' => !empty($employees) || !empty($records),
        'employeeCount' => count($employees),
        'recordCount'   => count($records),
        'employees' => $employees,
        'records'   => $records,
        'settings'  => $settings
    ]);
    exit;
}

// 2. POST SAVE
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $rawInput = file_get_contents('php://input');
    $payload = json_decode($rawInput, true);

    if (!is_array($payload)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Format JSON tidak valid']);
        exit;
    }

    $savedEmp = false;
    $savedRec = false;
    $savedSet = false;

    if (isset($payload['employees']) && is_array($payload['employees'])) {
        $savedEmp = writeJson($fileEmployees, $payload['employees']);
    }

    if (isset($payload['records']) && is_array($payload['records'])) {
        $savedRec = writeJson($fileRecords, $payload['records']);
    }

    if (isset($payload['settings']) && is_array($payload['settings'])) {
        $savedSet = writeJson($fileSettings, $payload['settings']);
    }

    echo json_encode([
        'success' => true,
        'message' => 'Data berhasil disimpan ke cloud hosting!',
        'savedEmployees' => $savedEmp,
        'savedRecords' => $savedRec,
        'savedSettings' => $savedSet
    ]);
    exit;
}

echo json_encode(['success' => false, 'error' => 'Metode request tidak didukung']);
