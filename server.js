/**
 * PLN PUSHARLIS - Face ID Local Server & Data Sync API
 * Zero External Dependencies (Node.js Native HTTP Server & File System)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3001;
const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const ADMIN_SESSION_DURATION = 8 * 60 * 60 * 1000;
const adminSessions = new Map();

const PLN_GEOFENCE = {
  lat: -7.2887424082680266,
  lng: 112.74931154685987,
  radiusMeters: 200,
  maxAccuracyMeters: 500,
  name: 'PT PLN (Persero) PUSHARLIS Surabaya'
};

function calculateDistanceMeters(lat1, lng1, lat2, lng2) {
  const earthRadius = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return earthRadius * c;
}

function validateGeofenceLocation(location, settings = {}) {
  const targetLat = (settings && typeof settings.geofenceLat === 'number' && Number.isFinite(settings.geofenceLat))
    ? settings.geofenceLat
    : PLN_GEOFENCE.lat;
  const targetLng = (settings && typeof settings.geofenceLng === 'number' && Number.isFinite(settings.geofenceLng))
    ? settings.geofenceLng
    : PLN_GEOFENCE.lng;
  const maxRadius = (settings && typeof settings.geofenceRadiusMeters === 'number' && Number.isFinite(settings.geofenceRadiusMeters))
    ? settings.geofenceRadiusMeters
    : PLN_GEOFENCE.radiusMeters;

  if (!location || typeof location !== 'object' || typeof location.lat !== 'number' || typeof location.lng !== 'number') {
    return {
      allowed: false,
      code: 'LOCATION_REQUIRED',
      maxRadiusMeters: Math.round(maxRadius),
      error: `Lokasi GPS wajib diaktifkan untuk absensi di ${PLN_GEOFENCE.name}.`
    };
  }

  const { lat, lng } = location;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return {
      allowed: false,
      code: 'LOCATION_INVALID',
      maxRadiusMeters: Math.round(maxRadius),
      error: 'Koordinat GPS tidak valid.'
    };
  }

  if (location.accuracy !== undefined && location.accuracy !== null) {
    if (typeof location.accuracy !== 'number' || !Number.isFinite(location.accuracy) || location.accuracy < 0 || location.accuracy > PLN_GEOFENCE.maxAccuracyMeters) {
      const acc = typeof location.accuracy === 'number' && Number.isFinite(location.accuracy) ? Math.round(location.accuracy) : 0;
      return {
        allowed: false,
        code: 'GPS_ACCURACY_TOO_LOW',
        maxRadiusMeters: Math.round(maxRadius),
        error: `Akurasi GPS terlalu rendah (${acc} m, maks ${PLN_GEOFENCE.maxAccuracyMeters} m). Aktifkan GPS presisi tinggi.`
      };
    }
  }

  const distance = calculateDistanceMeters(lat, lng, targetLat, targetLng);
  const roundedDistance = Math.round(distance);
  if (distance > maxRadius) {
    return {
      allowed: false,
      code: 'OUT_OF_RANGE',
      distanceMeters: roundedDistance,
      maxRadiusMeters: Math.round(maxRadius),
      error: `Di luar jangkauan ${PLN_GEOFENCE.name} (${roundedDistance} m dari kantor, maks ${Math.round(maxRadius)} m).`
    };
  }

  return {
    allowed: true,
    distanceMeters: roundedDistance,
    maxRadiusMeters: Math.round(maxRadius)
  };
}

// Pastikan folder data tersedia
if (!fs.existsSync(DATA_DIR)) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (err) {
    console.error('Gagal membuat folder data:', err);
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

// Helper untuk membaca file JSON data
function readDataJson(filename, defaultValue) {
  const filePath = path.join(DATA_DIR, filename);
  if (!fs.existsSync(filePath)) {
    return defaultValue;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch (e) {
    return defaultValue;
  }
}

// Helper untuk menulis file JSON data
function writeDataJson(filename, data) {
  const filePath = path.join(DATA_DIR, filename);
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (e) {
    console.error(`Gagal menulis file ${filename}:`, e);
    return false;
  }
}

function getRecordKey(record) {
  if (record && record.id) return `id:${record.id}`;
  return `fallback:${JSON.stringify([
    record && record.date,
    record && record.nip,
    record && record.name,
    record && record.mode,
    record && record.time
  ])}`;
}

function getLiveDbPath() {
  const livePath = path.join(ROOT_DIR, 'face_id_live.json');
  const seedPath = path.join(ROOT_DIR, 'face_id_db.json');
  if (!fs.existsSync(livePath) && fs.existsSync(seedPath)) {
    try {
      fs.copyFileSync(seedPath, livePath);
    } catch (err) {}
  }
  return livePath;
}

function mergeEmployeePrivateFields(incoming, existingEmp) {
  if (!existingEmp) return incoming;
  const merged = Object.assign({}, incoming);
  if (!merged.photo && existingEmp.photo) merged.photo = existingEmp.photo;
  if (!merged.faceDescriptor && existingEmp.faceDescriptor) {
    merged.faceDescriptor = existingEmp.faceDescriptor;
    if (!merged.descVersion && existingEmp.descVersion) merged.descVersion = existingEmp.descVersion;
  }
  return merged;
}

function applySyncPayload(current, payload) {
  current.employees = Array.isArray(current.employees) ? current.employees : [];
  current.records = Array.isArray(current.records) ? current.records : [];
  current.settings = current.settings || { jamMasuk: '07:30', jamMasukJumat: '07:00', jamBukaPulang: '16:00', lockEarlyOut: true };

  if (payload.action === 'add_record' && payload.record && typeof payload.record === 'object') {
    const key = getRecordKey(payload.record);
    if (!current.records.some(record => getRecordKey(record) === key)) {
      current.records.unshift(payload.record);
    }
  } else if (payload.action === 'delete_record') {
    const key = payload.recordId
      ? `id:${payload.recordId}`
      : (payload.record ? getRecordKey(payload.record) : null);
    if (key) current.records = current.records.filter(record => getRecordKey(record) !== key);
  } else if (payload.action === 'clear_records') {
    current.records = [];
  } else if (payload.action === 'delete_employee' && payload.nip) {
    current.employees = current.employees.filter(employee => employee.nip !== payload.nip);
  } else if (payload.action === 'upsert_employee' && payload.employee && typeof payload.employee === 'object') {
    const incoming = payload.employee;
    const idx = incoming.nip ? current.employees.findIndex(e => String(e.nip || '') === String(incoming.nip)) : -1;
    if (idx !== -1) {
      current.employees[idx] = mergeEmployeePrivateFields(incoming, current.employees[idx]);
    } else {
      current.employees.unshift(incoming);
    }
  } else {
    if (Array.isArray(payload.employees)) {
      const byNip = new Map(current.employees.filter(e => e && e.nip).map(e => [String(e.nip), e]));
      current.employees = payload.employees.map(emp => mergeEmployeePrivateFields(emp, emp && emp.nip ? byNip.get(String(emp.nip)) : null));
    }
    if (Array.isArray(payload.records)) {
      const known = new Set(current.records.map(getRecordKey));
      for (const record of payload.records) {
        const key = getRecordKey(record);
        if (!known.has(key)) {
          current.records.push(record);
          known.add(key);
        }
      }
    }
    if (payload.settings && typeof payload.settings === 'object') current.settings = payload.settings;
  }

  return current;
}

function getAdminSessionId(req) {
  const cookieHeader = req.headers.cookie || '';
  const sessionCookie = cookieHeader.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith('pln_admin_session='));
  return sessionCookie ? decodeURIComponent(sessionCookie.slice('pln_admin_session='.length)) : '';
}

function isAdminSession(req) {
  const sessionId = getAdminSessionId(req);
  const expiresAt = adminSessions.get(sessionId);
  if (!expiresAt || expiresAt <= Date.now()) {
    adminSessions.delete(sessionId);
    return false;
  }
  adminSessions.set(sessionId, Date.now() + ADMIN_SESSION_DURATION);
  return true;
}

function secureStringEqual(actual, expected) {
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && crypto.timingSafeEqual(actualBytes, expectedBytes);
}

function sendJson(res, status, data, headers) {
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    Pragma: 'no-cache'
  }, headers));
  res.end(JSON.stringify(data));
}

function getPublicEmployeeData(employee) {
  employee = employee || {};
  return {
    nip: employee.nip || '',
    name: employee.name || '',
    department: employee.department || 'PLN PUSHARLIS',
    position: employee.position || ''
  };
}

function getPublicRecordData(record) {
  const publicRecord = Object.assign({}, record);
  if (publicRecord.attachment || publicRecord.hasAttachment) {
    publicRecord.hasAttachment = true;
  }
  delete publicRecord.snapshot;
  delete publicRecord.attachment;
  return publicRecord;
}

const server = http.createServer((req, res) => {
  // Parsing URL dan query
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let reqPath = decodeURI(parsedUrl.pathname);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (reqPath === '/auth.php' || reqPath === '/api/auth.php') {
    if (req.method === 'GET') {
      sendJson(res, 200, { success: true, authenticated: isAdminSession(req) });
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { success: false, error: 'Metode tidak didukung' });
      return;
    }

    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 16 * 1024) req.destroy();
    });
    req.on('end', () => {
      let payload;
      try {
        payload = JSON.parse(body);
      } catch (err) {
        sendJson(res, 400, { success: false, error: 'Format JSON tidak valid' });
        return;
      }

      if (payload.action === 'logout') {
        adminSessions.delete(getAdminSessionId(req));
        sendJson(res, 200, { success: true }, {
          'Set-Cookie': 'pln_admin_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'
        });
        return;
      }

      if (payload.action !== 'login') {
        sendJson(res, 400, { success: false, error: 'Aksi tidak dikenal' });
        return;
      }

      const expectedPassword = process.env.PLN_ADMIN_PASSWORD;
      if (!expectedPassword) {
        sendJson(res, 503, { success: false, error: 'PLN_ADMIN_PASSWORD belum dikonfigurasi di server.' });
        return;
      }
      const expectedUsername = process.env.PLN_ADMIN_USERNAME || 'admin';
      const username = typeof payload.username === 'string' ? payload.username : '';
      const password = typeof payload.password === 'string' ? payload.password : '';
      if (!secureStringEqual(username, expectedUsername) || !secureStringEqual(password, expectedPassword)) {
        sendJson(res, 401, { success: false, error: 'Username atau password salah.' });
        return;
      }

      const sessionId = crypto.randomBytes(32).toString('hex');
      const now = Date.now();
      for (const [id, expiresAt] of adminSessions) {
        if (expiresAt <= now) adminSessions.delete(id);
      }
      adminSessions.set(sessionId, now + ADMIN_SESSION_DURATION);
      const secure = req.socket.encrypted ? '; Secure' : '';
      sendJson(res, 200, { success: true }, {
        'Set-Cookie': `pln_admin_session=${sessionId}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ADMIN_SESSION_DURATION / 1000}${secure}`
      });
      return;
    });
    return;
  }

  if (reqPath === '/match.php' || reqPath === '/api/match.php') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { success: false, error: 'Metode tidak didukung' });
      return;
    }

    let body = '';
    let tooLarge = false;
    req.on('data', chunk => {
      if (body.length + chunk.length > 16 * 1024) {
        tooLarge = true;
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      if (tooLarge) {
        sendJson(res, 413, { success: false, error: 'Descriptor terlalu besar' });
        return;
      }

      let payload;
      try {
        payload = JSON.parse(body);
      } catch (err) {
        sendJson(res, 400, { success: false, error: 'Format JSON tidak valid' });
        return;
      }

      const descriptor = payload && payload.descriptor;
      if (!payload || typeof payload.descVersion !== 'number' || payload.descVersion < 5 || !Array.isArray(descriptor) || descriptor.length !== 128 || !descriptor.every(value => typeof value === 'number' && Number.isFinite(value))) {
        sendJson(res, 400, { success: false, error: 'Descriptor wajah tidak valid' });
        return;
      }

      let data;
      try {
        const dbFilePath = getLiveDbPath();
        data = fs.existsSync(dbFilePath) ? JSON.parse(fs.readFileSync(dbFilePath, 'utf-8')) : {};
      } catch (err) {
        console.error('Gagal membaca database biometrik:', err);
        sendJson(res, 500, { success: false, error: 'Database biometrik tidak dapat dibaca' });
        return;
      }

      let bestEmployee = null;
      let bestDistance = Infinity;
      let secondDistance = Infinity;
      const geo = validateGeofenceLocation(payload.location || null, data.settings || {});
      if (!geo.allowed) {
        sendJson(res, 403, {
          success: false,
          code: geo.code || 'OUT_OF_RANGE',
          distanceMeters: geo.distanceMeters ?? null,
          maxRadiusMeters: geo.maxRadiusMeters ?? null,
          error: geo.error || 'Di luar jangkauan lokasi absensi.'
        });
        return;
      }

      const employees = Array.isArray(data.employees) ? data.employees : [];
      for (const employee of employees) {
        const stored = employee && employee.faceDescriptor;
        if (!employee || typeof employee.descVersion !== 'number' || employee.descVersion < 5 || !Array.isArray(stored) || stored.length !== 128 || !stored.every(value => typeof value === 'number' && Number.isFinite(value))) continue;

        let squaredDistance = 0;
        for (let index = 0; index < descriptor.length; index += 1) {
          const difference = descriptor[index] - stored[index];
          squaredDistance += difference * difference;
        }
        const distance = Math.sqrt(squaredDistance);
        if (distance < bestDistance) {
          secondDistance = bestDistance;
          bestDistance = distance;
          bestEmployee = employee;
        } else if (distance < secondDistance) {
          secondDistance = distance;
        }
      }

      const isUnambiguous = bestDistance <= 0.34 || secondDistance === Infinity || secondDistance - bestDistance >= 0.08;
      if (!bestEmployee || bestDistance > 0.41 || !isUnambiguous) {
        sendJson(res, 200, { success: true, match: null });
        return;
      }

      sendJson(res, 200, {
        success: true,
        match: {
          employee: {
            nip: bestEmployee.nip || '',
            name: bestEmployee.name || '',
            department: bestEmployee.department || 'PLN PUSHARLIS',
            position: bestEmployee.position || ''
          },
          confidence: Math.max(70, Math.min(99, Math.round((1.15 - bestDistance) * 100)))
        }
      });
    });
    return;
  }

  // ── SINKRONISASI DATABASE ENGINE (sync.php & api.php & /api/) ──
  if (reqPath === '/sync.php' || reqPath === '/api.php' || reqPath === '/api/sync.php' || reqPath === '/api/api.php') {
    const dbFilePath = getLiveDbPath();
    if (req.method === 'GET') {
      try {
        const raw = fs.existsSync(dbFilePath) ? fs.readFileSync(dbFilePath, 'utf-8') : '{}';
        const data = JSON.parse(raw);
        const isKioskView = parsedUrl.searchParams.get('view') === 'kiosk';
        const showPrivateData = !isKioskView && isAdminSession(req);
        const employees = Array.isArray(data.employees) ? data.employees : [];
        const records = Array.isArray(data.records) ? data.records : [];
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          Pragma: 'no-cache'
        });
        res.end(JSON.stringify({
          success: true,
          employees: showPrivateData ? employees : (Array.isArray(employees) ? employees : []).map(getPublicEmployeeData),
          records: showPrivateData ? records : (Array.isArray(records) ? records : []).map(getPublicRecordData),
          settings: data.settings || { jamMasuk: '07:30', jamMasukJumat: '07:00', jamBukaPulang: '16:00', lockEarlyOut: true },
          last_updated: data.last_updated || Date.now()
        }));
      } catch (err) {
        console.error('Gagal membaca database sinkronisasi:', err);
        sendJson(res, 500, { success: false, error: 'Database sinkronisasi tidak dapat dibaca' });
      }
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        try {
          const payload = JSON.parse(body);
          const publicRecordWrite = payload.action === 'add_record'
            && payload.record
            && typeof payload.record === 'object'
            && Object.keys(payload).every(key => key === 'action' || key === 'record' || key === 'location');
          if (!publicRecordWrite && !isAdminSession(req)) {
            sendJson(res, 401, { success: false, error: 'Autentikasi admin diperlukan.' });
            return;
          }
          let current = { employees: [], records: [], settings: { jamMasuk: '07:30', jamMasukJumat: '07:00', jamBukaPulang: '16:00', lockEarlyOut: true } };
          if (fs.existsSync(dbFilePath)) {
            try { current = JSON.parse(fs.readFileSync(dbFilePath, 'utf-8')); } catch(e) {}
          }
          if (payload.action === 'add_record' && payload.record && typeof payload.record === 'object') {
            const recordMode = payload.record.mode || 'IN';
            if (recordMode !== 'ABSENT') {
              const loc = payload.location || payload.record.location || null;
              const geo = validateGeofenceLocation(loc, current.settings || {});
              if (!geo.allowed) {
                sendJson(res, 403, {
                  success: false,
                  code: geo.code || 'OUT_OF_RANGE',
                  distanceMeters: geo.distanceMeters ?? null,
                  maxRadiusMeters: geo.maxRadiusMeters ?? null,
                  error: geo.error || 'Di luar jangkauan lokasi absensi.'
                });
                return;
              }
            }
          }
          current = applySyncPayload(current, payload);
          current.last_updated = Date.now();
          fs.writeFileSync(dbFilePath, JSON.stringify(current, null, 2), 'utf-8');
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: true, message: 'Data berhasil disimpan!', employeeCount: (current.employees || []).length }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'JSON invalid' }));
        }
      });
      return;
    }
  }

  // ── REST API ENDPOINTS UNTUK PENYIMPANAN PERMANEN (Fitur 1) ──
  if (reqPath.startsWith('/api/')) {
    const endpoint = reqPath.replace('/api/', '');

    // GET /api/data -> Mengambil semua data tersimpan di server
    if (endpoint === 'data' && req.method === 'GET') {
      const employees = readDataJson('employees.json', []);
      const records = readDataJson('records.json', []);
      const settings = readDataJson('settings.json', {
        jamMasuk: '07:30',
        jamMasukJumat: '07:00',
        jamBukaPulang: '16:00',
        lockEarlyOut: true
      });

      const showPrivateData = parsedUrl.searchParams.get('view') !== 'kiosk' && isAdminSession(req);
      sendJson(res, 200, {
        success: true,
        employees: showPrivateData ? employees : (Array.isArray(employees) ? employees : []).map(getPublicEmployeeData),
        records: showPrivateData ? records : (Array.isArray(records) ? records : []).map(getPublicRecordData),
        settings
      });
      return;
    }

    // POST /api/save -> Menyimpan seluruh state atau partial ke server
    if (endpoint === 'save' && req.method === 'POST') {
      if (!isAdminSession(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ success: false, error: 'Autentikasi admin diperlukan.' }));
        return;
      }
      let body = '';
      req.on('data', chunk => {
        body += chunk;
        if (body.length > 50 * 1024 * 1024) { // Proteksi max 50MB (banyak foto base64)
          req.connection.destroy();
        }
      });

      req.on('end', () => {
        try {
          const payload = JSON.parse(body);
          if (payload.employees !== undefined) {
            writeDataJson('employees.json', payload.employees);
          }
          if (payload.records !== undefined) {
            writeDataJson('records.json', payload.records);
          }
          if (payload.settings !== undefined) {
            writeDataJson('settings.json', payload.settings);
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: true, message: 'Data berhasil disimpan permanen di server!' }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Format JSON tidak valid' }));
        }
      });
      return;
    }

    // POST /api/record -> Menambahkan 1 log presensi baru (Kiosk scan)
    if (endpoint === 'record' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body);
          const newRec = payload && payload.record && typeof payload.record === 'object' ? payload.record : payload;
          const recordMode = (newRec && newRec.mode) || 'IN';
          if (recordMode !== 'ABSENT') {
            const settings = readDataJson('settings.json', {});
            const loc = (payload && payload.location) || (newRec && newRec.location) || null;
            const geo = validateGeofenceLocation(loc, settings);
            if (!geo.allowed) {
              sendJson(res, 403, {
                success: false,
                code: geo.code || 'OUT_OF_RANGE',
                distanceMeters: geo.distanceMeters ?? null,
                maxRadiusMeters: geo.maxRadiusMeters ?? null,
                error: geo.error || 'Di luar jangkauan lokasi absensi.'
              });
              return;
            }
          }
          const records = readDataJson('records.json', []);
          records.unshift(newRec);
          writeDataJson('records.json', records);

          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: true, message: 'Presensi berhasil dicatat di server!' }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ success: false, error: 'Gagal mencatat log' }));
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'Endpoint API tidak ditemukan' }));
    return;
  }

  // ── STATIC FILE SERVING ──
  if (reqPath === '/' || reqPath === '') reqPath = '/index.html';
  if (reqPath === '/admin' || reqPath === '/admin/') reqPath = '/admin.html';

  const filePath = path.resolve(ROOT_DIR, `.${reqPath}`);
  const relativePath = path.relative(ROOT_DIR, filePath);
  const databasePath = path.resolve(ROOT_DIR, 'face_id_db.json').toLowerCase();
  const liveDatabasePath = path.resolve(ROOT_DIR, 'face_id_live.json').toLowerCase();
  const dataPath = path.resolve(DATA_DIR).toLowerCase();
  const normalizedFilePath = filePath.toLowerCase();
  const outsideRoot = relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath);
  if (outsideRoot || normalizedFilePath === databasePath || normalizedFilePath === liveDatabasePath || normalizedFilePath === dataPath || normalizedFilePath.startsWith(`${dataPath}${path.sep}`)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      const fallback = path.join(ROOT_DIR, 'index.html');
      fs.readFile(fallback, (err2, data) => {
        if (err2) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('404 Not Found');
        } else {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(data);
        }
      });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache'
    });

    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('===========================================================');
  console.log('⚡  PT PLN (PERSERO) PUSHARLIS - Face ID Presensi Server  ⚡');
  console.log('===========================================================');
  console.log(`🌐 Server Berjalan di: http://localhost:${PORT}`);
  console.log(`📁 Data Tersimpan di: ${DATA_DIR}`);
  console.log('Tekan Ctrl + C untuk mematikan server.');
});
