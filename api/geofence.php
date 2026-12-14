<?php
/**
 * PLN PUSHARLIS - Geofence Validation Helper
 * Lokasi Resmi: PT PLN (Persero) PUSHARLIS UP2W VI Surabaya
 * Referensi: https://share.google/Jc1B64VehoVijWTI3
 */

if (basename(__FILE__) === basename($_SERVER['SCRIPT_FILENAME'] ?? '')) {
    http_response_code(403);
    exit;
}

define('PLN_GEOFENCE_LAT', -7.2887424082680266);
define('PLN_GEOFENCE_LNG', 112.74931154685987);
define('PLN_GEOFENCE_RADIUS_M', 200);
define('PLN_GEOFENCE_MAX_ACCURACY_M', 500);
define('PLN_GEOFENCE_NAME', 'PT PLN (Persero) PUSHARLIS Surabaya');

function calculateDistanceMeters($lat1, $lng1, $lat2, $lng2) {
    $earthRadius = 6371000.0;
    $dLat = deg2rad($lat2 - $lat1);
    $dLng = deg2rad($lng2 - $lng1);
    $a = sin($dLat / 2) * sin($dLat / 2)
        + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLng / 2) * sin($dLng / 2);
    $c = 2 * atan2(sqrt($a), sqrt(max(0.0, 1.0 - $a)));
    return $earthRadius * $c;
}

function validateGeofenceLocation($location, $settings = []) {
    $targetLat = (is_array($settings) && isset($settings['geofenceLat']) && is_numeric($settings['geofenceLat']))
        ? (float)$settings['geofenceLat']
        : PLN_GEOFENCE_LAT;
    $targetLng = (is_array($settings) && isset($settings['geofenceLng']) && is_numeric($settings['geofenceLng']))
        ? (float)$settings['geofenceLng']
        : PLN_GEOFENCE_LNG;
    $maxRadius = (is_array($settings) && isset($settings['geofenceRadiusMeters']) && is_numeric($settings['geofenceRadiusMeters']))
        ? (float)$settings['geofenceRadiusMeters']
        : PLN_GEOFENCE_RADIUS_M;

    if (!is_array($location) || !isset($location['lat']) || !isset($location['lng'])
        || !is_numeric($location['lat']) || !is_numeric($location['lng'])) {
        return [
            'allowed' => false,
            'code' => 'LOCATION_REQUIRED',
            'maxRadiusMeters' => (int)round($maxRadius),
            'error' => 'Lokasi GPS wajib diaktifkan untuk absensi di ' . PLN_GEOFENCE_NAME . '.'
        ];
    }

    $lat = (float)$location['lat'];
    $lng = (float)$location['lng'];
    if (!is_finite($lat) || !is_finite($lng) || ($lat === 0.0 && $lng === 0.0) || $lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) {
        return [
            'allowed' => false,
            'code' => 'LOCATION_INVALID',
            'maxRadiusMeters' => (int)round($maxRadius),
            'error' => 'Koordinat GPS tidak valid.'
        ];
    }

    if (isset($location['accuracy'])) {
        if (!is_numeric($location['accuracy']) || (float)$location['accuracy'] < 0 || (float)$location['accuracy'] > PLN_GEOFENCE_MAX_ACCURACY_M) {
            $acc = is_numeric($location['accuracy']) ? (int)round((float)$location['accuracy']) : 0;
            return [
                'allowed' => false,
                'code' => 'GPS_ACCURACY_TOO_LOW',
                'maxRadiusMeters' => (int)round($maxRadius),
                'error' => "Akurasi GPS terlalu rendah ({$acc} m, maks " . PLN_GEOFENCE_MAX_ACCURACY_M . ' m). Aktifkan GPS presisi tinggi.'
            ];
        }
    }

    $distance = calculateDistanceMeters($lat, $lng, $targetLat, $targetLng);
    $roundedDistance = (int)round($distance);
    if ($distance > $maxRadius) {
        return [
            'allowed' => false,
            'code' => 'OUT_OF_RANGE',
            'distanceMeters' => $roundedDistance,
            'maxRadiusMeters' => (int)round($maxRadius),
            'error' => 'Di luar jangkauan ' . PLN_GEOFENCE_NAME . " ({$roundedDistance} m dari kantor, maks " . (int)round($maxRadius) . ' m).'
        ];
    }

    return [
        'allowed' => true,
        'distanceMeters' => $roundedDistance,
        'maxRadiusMeters' => (int)round($maxRadius)
    ];
}
