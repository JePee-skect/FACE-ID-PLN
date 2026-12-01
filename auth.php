<?php
error_reporting(0);
@ini_set('display_errors', 0);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$isSecure = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
ini_set('session.gc_maxlifetime', '28800');
session_set_cookie_params([
    'lifetime' => 28800,
    'path' => '/',
    'secure' => $isSecure,
    'httponly' => true,
    'samesite' => 'Strict'
]);
session_start();

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $authenticated = !empty($_SESSION['admin_authenticated'])
        && !empty($_SESSION['admin_expires_at'])
        && $_SESSION['admin_expires_at'] > time();
    if (!$authenticated) {
        unset($_SESSION['admin_authenticated'], $_SESSION['admin_expires_at']);
    }

    echo json_encode(['success' => true, 'authenticated' => $authenticated]);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['success' => false, 'error' => 'Metode tidak didukung']);
    exit;
}

$payload = json_decode(file_get_contents('php://input'), true);
if (!is_array($payload)) {
    http_response_code(400);
    echo json_encode(['success' => false, 'error' => 'Format JSON tidak valid']);
    exit;
}

$action = $payload['action'] ?? '';
if ($action === 'logout') {
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $params = session_get_cookie_params();
        setcookie(session_name(), '', [
            'expires' => time() - 42000,
            'path' => $params['path'],
            'secure' => $params['secure'],
            'httponly' => $params['httponly'],
            'samesite' => 'Strict'
        ]);
    }
    session_destroy();
    echo json_encode(['success' => true]);
    exit;
}

if ($action !== 'login') {
    http_response_code(400);
    echo json_encode(['success' => false, 'error' => 'Aksi tidak dikenal']);
    exit;
}

$expectedPassword = getenv('PLN_ADMIN_PASSWORD');
if ($expectedPassword === false || $expectedPassword === '') {
    http_response_code(503);
    echo json_encode(['success' => false, 'error' => 'PLN_ADMIN_PASSWORD belum dikonfigurasi di server.']);
    exit;
}

$expectedUsername = getenv('PLN_ADMIN_USERNAME');
if ($expectedUsername === false || $expectedUsername === '') {
    $expectedUsername = 'admin';
}

$username = isset($payload['username']) && is_string($payload['username']) ? $payload['username'] : '';
$password = isset($payload['password']) && is_string($payload['password']) ? $payload['password'] : '';
if (!hash_equals($expectedUsername, $username) || !hash_equals($expectedPassword, $password)) {
    http_response_code(401);
    echo json_encode(['success' => false, 'error' => 'Username atau password salah.']);
    exit;
}

session_regenerate_id(true);
$_SESSION['admin_authenticated'] = true;
$_SESSION['admin_expires_at'] = time() + 28800;
echo json_encode(['success' => true]);
