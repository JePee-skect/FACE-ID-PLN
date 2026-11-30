<?php
/**
 * PLN PUSHARLIS - Face ID Cloud Data Sync API
 * Universal Data Sync Backend for Hostinger / Apache / Nginx / PHP
 */

// Tingkatkan batas resource untuk data foto base64
@ini_set('memory_limit', '256M');
@ini_set('max_execution_time', '180');
@ini_set('post_max_size', '64M');
@ini_set('upload_max_filesize', '64M');

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// Simpan data di folder data
$dataDir = __DIR__ . '/data';
if (!file_exists($dataDir)) {
    @mkdir($dataDir, 0777, true);
    @chmod($dataDir, 0777);
}

$fileEmployees = $dataDir . '/employees.json';
$fileRecords   = $dataDir . '/records.json';
$fileSettings  = $dataDir . '/settings.json';

function readJsonFile($path, $default = []) {
    if (!file_exists($path)) {
        return $default;
    }
    $raw = @file_get_contents($path);
    if ($raw === false || empty($raw)) return $default;
    $parsed = json_decode($raw, true);
    return is_array($parsed) ? $parsed : $default;
}

function writeJsonFile($path, $data) {
    $json = json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
    $res = @file_put_contents($path, $json, LOCK_EX);
    if ($res !== false) {
        @chmod($path, 0666);
        return true;
    }
    return false;
}

$action = isset($_GET['action']) ? $_GET['action'] : '';

// 1. GET DATA (Mendapatkan data tersimpan di hosting)
if ($_SERVER['REQUEST_METHOD'] === 'GET' || $action === 'get') {
    $employees = readJsonFile($fileEmployees, []);
    $records   = readJsonFile($fileRecords, []);
    $settings  = readJsonFile($fileSettings, [
        'jamMasuk' => '07:30',
        'jamBukaPulang' => '16:00',
        'lockEarlyOut' => true
    ]);

    echo json_encode([
        'success'       => true,
        'hasCloudData'  => count($employees) > 0,
        'employeeCount' => count($employees),
        'recordCount'   => count($records),
        'employees'     => $employees,
        'records'       => $records,
        'settings'      => $settings
    ]);
    exit;
}

// 2. POST SAVE (Menerima data dari Laptop dan menyimpannya di file hosting)
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $rawInput = file_get_contents('php://input');
    $payload = json_decode($rawInput, true);

    if (!is_array($payload)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Format payload JSON tidak valid']);
        exit;
    }

    $savedEmp = false;
    $savedRec = false;
    $savedSet = false;

    if (isset($payload['employees']) && is_array($payload['employees'])) {
        $savedEmp = writeJsonFile($fileEmployees, $payload['employees']);
    }

    if (isset($payload['records']) && is_array($payload['records'])) {
        $savedRec = writeJsonFile($fileRecords, $payload['records']);
    }

    if (isset($payload['settings']) && is_array($payload['settings'])) {
        $savedSet = writeJsonFile($fileSettings, $payload['settings']);
    }

    echo json_encode([
        'success'        => true,
        'message'        => 'Data berhasil disimpan dan disinkronkan ke seluruh perangkat!',
        'savedEmployees' => $savedEmp,
        'savedRecords'   => $savedRec,
        'savedSettings'  => $savedSet,
        'employeeCount'  => isset($payload['employees']) ? count($payload['employees']) : 0,
        'recordCount'    => isset($payload['records']) ? count($payload['records']) : 0
    ]);
    exit;
}

echo json_encode(['success' => false, 'error' => 'Metode request tidak didukung']);
