/**
 * PLN PUSHARLIS - Face ID Local Server & Data Sync API
 * Zero External Dependencies (Node.js Native HTTP Server & File System)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3001;
const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');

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

const server = http.createServer((req, res) => {
  // Parsing URL dan query
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let reqPath = decodeURI(parsedUrl.pathname);

  // Set CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // ── SINKRONISASI DATABASE ENGINE (sync.php & api.php & /api/) ──
  if (reqPath === '/sync.php' || reqPath === '/api.php') {
    const dbFilePath = path.join(ROOT_DIR, 'face_id_db.json');
    if (req.method === 'GET') {
      try {
        const raw = fs.existsSync(dbFilePath) ? fs.readFileSync(dbFilePath, 'utf-8') : '{}';
        const data = JSON.parse(raw);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          success: true,
          employees: data.employees || [],
          records: data.records || [],
          settings: data.settings || { jamMasuk: '07:30', jamBukaPulang: '16:00', lockEarlyOut: true },
          last_updated: data.last_updated || Date.now()
        }));
      } catch (err) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, employees: [], records: [], settings: {} }));
      }
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        try {
          const payload = JSON.parse(body);
          let current = {};
          if (fs.existsSync(dbFilePath)) {
            try { current = JSON.parse(fs.readFileSync(dbFilePath, 'utf-8')); } catch(e) {}
          }
          if (payload.action === 'delete_employee' && payload.nip) {
            current.employees = (current.employees || []).filter(e => e.nip !== payload.nip);
          } else if (payload.action === 'clear_records') {
            current.records = [];
          } else {
            if (payload.employees !== undefined) current.employees = payload.employees;
            if (payload.records !== undefined) current.records = payload.records;
            if (payload.settings !== undefined) current.settings = payload.settings;
          }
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
        jamBukaPulang: '16:00',
        lockEarlyOut: true
      });

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: true, employees, records, settings }));
      return;
    }

    // POST /api/save -> Menyimpan seluruh state atau partial ke server
    if (endpoint === 'save' && req.method === 'POST') {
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
          const newRec = JSON.parse(body);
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

  const filePath = path.join(ROOT_DIR, reqPath);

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
