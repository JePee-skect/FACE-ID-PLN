<?php
error_reporting(0);
@ini_set('display_errors', 0);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');

function respond($status, $data) {
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    respond(405, ['success' => false, 'error' => 'Metode tidak didukung']);
}

$rawInput = file_get_contents('php://input', false, null, 0, 16385);
if ($rawInput === false || strlen($rawInput) > 16384) {
    respond(413, ['success' => false, 'error' => 'Descriptor terlalu besar']);
}

$payload = json_decode($rawInput, true);
$descriptor = $payload['descriptor'] ?? null;
if (!is_array($payload) || !isset($payload['descVersion'])
    || (!is_int($payload['descVersion']) && !is_float($payload['descVersion'])) || (float)$payload['descVersion'] < 5
    || !is_array($descriptor) || array_keys($descriptor) !== range(0, 127)) {
    respond(400, ['success' => false, 'error' => 'Descriptor wajah tidak valid']);
}
foreach ($descriptor as $value) {
    if ((!is_int($value) && !is_float($value)) || !is_finite((float)$value)) {
        respond(400, ['success' => false, 'error' => 'Descriptor wajah tidak valid']);
    }
}

$dbFile = __DIR__ . '/face_id_live.json';
if (!is_file($dbFile) && is_file(__DIR__ . '/face_id_db.json')) {
    $dbFile = __DIR__ . '/face_id_db.json';
}
$data = ['employees' => []];
if (is_file($dbFile)) {
    $handle = @fopen($dbFile, 'rb');
    if ($handle === false) {
        respond(500, ['success' => false, 'error' => 'Database biometrik tidak dapat dibaca']);
    }
    if (!flock($handle, LOCK_SH)) {
        fclose($handle);
        respond(500, ['success' => false, 'error' => 'Database biometrik sedang tidak tersedia']);
    }
    $rawDatabase = stream_get_contents($handle);
    flock($handle, LOCK_UN);
    fclose($handle);
    $decoded = json_decode($rawDatabase, true);
    if (!is_array($decoded)) {
        respond(500, ['success' => false, 'error' => 'Database biometrik memiliki format tidak valid']);
    }
    $data = $decoded;
}

$bestEmployee = null;
$bestDistance = INF;
$secondDistance = INF;
$employees = isset($data['employees']) && is_array($data['employees']) ? $data['employees'] : [];
foreach ($employees as $employee) {
    $stored = is_array($employee) ? ($employee['faceDescriptor'] ?? null) : null;
    if (!is_array($employee) || !isset($employee['descVersion'])
        || (!is_int($employee['descVersion']) && !is_float($employee['descVersion']))
        || (float)$employee['descVersion'] < 5 || !is_array($stored) || array_keys($stored) !== range(0, 127)) {
        continue;
    }

    $valid = true;
    $squaredDistance = 0.0;
    for ($index = 0; $index < 128; $index++) {
        if ((!is_int($stored[$index]) && !is_float($stored[$index])) || !is_finite((float)$stored[$index])) {
            $valid = false;
            break;
        }
        $difference = $descriptor[$index] - $stored[$index];
        $squaredDistance += $difference * $difference;
    }
    if (!$valid) {
        continue;
    }

    $distance = sqrt($squaredDistance);
    if ($distance < $bestDistance) {
        $secondDistance = $bestDistance;
        $bestDistance = $distance;
        $bestEmployee = $employee;
    } elseif ($distance < $secondDistance) {
        $secondDistance = $distance;
    }
}

$isUnambiguous = $bestDistance <= 0.36 || $secondDistance === INF || $secondDistance - $bestDistance >= 0.06;
if ($bestEmployee === null || $bestDistance > 0.48 || !$isUnambiguous) {
    respond(200, ['success' => true, 'match' => null]);
}

respond(200, [
    'success' => true,
    'match' => [
        'employee' => [
            'nip' => $bestEmployee['nip'] ?? '',
            'name' => $bestEmployee['name'] ?? '',
            'department' => $bestEmployee['department'] ?? 'PLN PUSHARLIS',
            'position' => $bestEmployee['position'] ?? ''
        ],
        'confidence' => max(75, min(99, (int)round((1.20 - $bestDistance) * 100)))
    ]
]);
