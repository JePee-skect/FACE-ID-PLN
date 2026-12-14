/**
 * PLN PUSHARLIS - Face ID Application Controller
 * Mode Sederhana: IN (Absen Masuk) & OUT (Absen Pulang)
 * Diperbarui: Bebas Bug Kamera, Sinkronisasi Waktu Lokal, & Manajemen Pegawai
 */

const App = {
  mode: 'IN', // 'IN', 'OUT', atau 'ABSENT'
  videoStream: null,
  regStream: null,
  isScanning: false,
  scanCooldown: false,
  audioCtx: null,
  pendingAbsentContext: null,

  // Pelacak Peringatan Duplikasi (Hanya Tepat 1 Kali Muncul per Pegawai/Hari/Mode)
  warnedKeys: new Set(),
  warningTimeout: null,
  lastLocalMutationAt: 0,
  isRefreshingDescriptors: false,
  lastMatchRequestAt: 0,
  pendingMatch: null,
  geofence: {
    lat: -7.2887424082680266,
    lng: 112.74931154685987,
    radiusMeters: 200,
    name: 'PT PLN (Persero) PUSHARLIS Surabaya'
  },
  currentLocation: null,
  locationError: null,
  locationWatchId: null,

  // Data Pegawai & Riwayat Presensi
  employees: [],
  records: [],

  // Pengaturan Jam Kerja Fleksibel
  settings: {
    jamMasuk: '07:30',
    jamMasukJumat: '07:00',
    jamBukaPulang: '16:00',
    lockEarlyOut: true
  },

  // Mengambil batas jam masuk aktif sesuai hari (Jumat: 07:00, hari lain: 07:30)
  getEffectiveJamMasuk(d = new Date()) {
    if (d.getDay() === 5) {
      return this.settings.jamMasukJumat || '07:00';
    }
    return this.settings.jamMasuk || '07:30';
  },

  // Helper Tanggal Lokal yang Akurat (Bebas Masalah UTC / Dini Hari)
  getTodayString(d = new Date()) {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  },

  escapeHtml(value) {
    const entities = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    };
    return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => entities[char]);
  },

  isServedOverHttp() {
    return window.location.protocol === 'http:' || window.location.protocol === 'https:';
  },

  readJsonResponse(response, endpoint) {
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      throw new Error(`Respons ${endpoint} bukan JSON. Pastikan aplikasi dibuka lewat server dan PHP aktif di hosting.`);
    }
    return response.json();
  },

  isRecordForEmployee(record, employee) {
    if (record.nip && employee.nip) {
      return String(record.nip) === String(employee.nip);
    }
    return String(record.name || '').trim().toLowerCase() === String(employee.name || '').trim().toLowerCase();
  },

  getEmployeeIdentity(employee) {
    return employee.nip
      ? `nip:${String(employee.nip).trim().toLowerCase()}`
      : `name:${String(employee.name || '').trim().toLowerCase()}`;
  },

  getPublicEmployeeData(employee) {
    const { faceDescriptor, descVersion, photo, ...publicData } = employee;
    return publicData;
  },

  getPublicRecordData(record) {
    const { snapshot, attachment, ...publicData } = record;
    if (attachment || record.hasAttachment) {
      publicData.hasAttachment = true;
    }
    return publicData;
  },

  init() {
    this.loadStorage();
    this.refreshDescriptorsFromPhotos();
    this.loadSettings();
    this.initClock();
    this.initGeolocation();
    this.initCamera();
    this.renderStats();
    this.renderLogTable();
    this.updateWorkHoursUI();
    this.initAudioUnlock();
    this.syncFromServer(); // Sinkronisasi otomatis data permanen dari Server

    // Auto-Sync Real-Time Background di Kiosk (Setiap 2.5 Detik agar HP/Tablet Kiosk Selalu Fresh)
    setInterval(() => {
      this.syncFromServer();
    }, 2500);

    if (window.faceEngine) {
      window.faceEngine.init().then((ready) => {
        if (ready) {
          console.log('⚡ PLN FaceID: Engine Biometrik AI Neural Siap.');
          this.refreshDescriptorsFromPhotos();
        }
      });
    }
  },

  // Audio Context Unlocker untuk Browser Modern
  initGeolocation() {
    this.updateGeofenceUI();
    if (!navigator.geolocation) {
      this.locationError = 'Browser tidak mendukung GPS / Geolocation.';
      this.updateGeofenceUI();
      return;
    }

    const onSuccess = (pos) => {
      this.currentLocation = {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: Math.round(pos.coords.accuracy || 0),
        updatedAt: Date.now()
      };
      this.locationError = null;
      this.updateGeofenceUI();
    };

    const onError = (err) => {
      this.locationError = err && err.code === 1
        ? 'Izin lokasi (GPS) ditolak. Aktifkan izin lokasi browser untuk absensi.'
        : 'Gagal membaca lokasi GPS. Pastikan GPS perangkat aktif.';
      this.updateGeofenceUI();
    };

    navigator.geolocation.getCurrentPosition(onSuccess, onError, {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 10000
    });

    this.locationWatchId = navigator.geolocation.watchPosition(onSuccess, onError, {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 10000
    });
  },

  getDistanceMeters(lat1, lng1, lat2, lng2) {
    const earthRadius = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
      + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
    return earthRadius * c;
  },

  getGeofenceConfig() {
    return {
      lat: typeof this.settings.geofenceLat === 'number' ? this.settings.geofenceLat : this.geofence.lat,
      lng: typeof this.settings.geofenceLng === 'number' ? this.settings.geofenceLng : this.geofence.lng,
      radiusMeters: typeof this.settings.geofenceRadiusMeters === 'number'
        ? this.settings.geofenceRadiusMeters
        : this.geofence.radiusMeters,
      name: this.geofence.name
    };
  },

  checkLocalGeofence() {
    const cfg = this.getGeofenceConfig();
    if (!this.currentLocation) {
      return {
        allowed: false,
        code: 'LOCATION_REQUIRED',
        error: this.locationError || `Lokasi GPS belum terbaca. Aktifkan GPS untuk absen di ${cfg.name}.`
      };
    }
    if (Date.now() - (this.currentLocation.updatedAt || 0) > 60000) {
      return {
        allowed: false,
        code: 'LOCATION_STALE',
        error: 'Sinyal GPS kedaluwarsa. Menunggu pembaruan lokasi GPS...'
      };
    }
    if (typeof this.currentLocation.accuracy === 'number' && this.currentLocation.accuracy > 500) {
      return {
        allowed: false,
        code: 'GPS_ACCURACY_TOO_LOW',
        error: `Akurasi GPS terlalu rendah (${Math.round(this.currentLocation.accuracy)} m, maks 500 m). Aktifkan GPS presisi tinggi.`
      };
    }
    const distance = Math.round(
      this.getDistanceMeters(this.currentLocation.lat, this.currentLocation.lng, cfg.lat, cfg.lng)
    );
    if (distance > cfg.radiusMeters) {
      return {
        allowed: false,
        code: 'OUT_OF_RANGE',
        distanceMeters: distance,
        maxRadiusMeters: cfg.radiusMeters,
        error: `Di luar jangkauan ${cfg.name} (${distance} m dari kantor, maks ${cfg.radiusMeters} m).`
      };
    }
    return { allowed: true, distanceMeters: distance, maxRadiusMeters: cfg.radiusMeters };
  },

  updateGeofenceUI() {
    const el = document.getElementById('geofenceStatusBadge');
    if (!el) return;
    const cfg = this.getGeofenceConfig();
    const mapLink = '<a href="https://share.google/Jc1B64VehoVijWTI3" target="_blank" rel="noopener noreferrer" class="text-[11px] underline text-pln-cyan hover:text-cyan-300 shrink-0">Lihat Lokasi</a>';

    const status = this.checkLocalGeofence();
    if (status.allowed) {
      el.className = 'mb-3 px-3.5 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center justify-between gap-2';
      el.innerHTML = `<span>📍 Dalam Area ${this.escapeHtml(cfg.name)} (${status.distanceMeters} m)</span>${mapLink}`;
    } else if (status.code === 'OUT_OF_RANGE') {
      el.className = 'mb-3 px-3.5 py-2 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs font-semibold flex items-center justify-between gap-2';
      el.innerHTML = `<span>🚫 ${this.escapeHtml(status.error)}</span>${mapLink}`;
    } else {
      el.className = 'mb-3 px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs font-semibold flex items-center justify-between gap-2';
      el.innerHTML = `<span>📡 ${this.escapeHtml(status.error)}</span>${mapLink}`;
    }
  },

  initAudioUnlock() {
    const unlock = () => {
      if (!this.audioCtx) {
        this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }
      window.removeEventListener('click', unlock);
      window.removeEventListener('touchstart', unlock);
    };
    window.addEventListener('click', unlock, { once: true });
    window.addEventListener('touchstart', unlock, { once: true });
  },

  loadStorage() {
    const savedEmp = localStorage.getItem('pln_pusharlis_employees');
    if (savedEmp) {
      try {
        this.employees = JSON.parse(savedEmp).map((employee) => this.getPublicEmployeeData(employee));
        localStorage.setItem('pln_pusharlis_employees', JSON.stringify(this.employees));
      } catch (e) {
        this.employees = [];
      }
    } else {
      this.employees = [];
    }

    const savedRec = localStorage.getItem('pln_pusharlis_records');
    if (savedRec) {
      try {
        this.records = JSON.parse(savedRec).map((record) => this.getPublicRecordData(record));
        localStorage.setItem('pln_pusharlis_records', JSON.stringify(this.records));
        // Otomatis bersihkan duplikasi: 1 orang hanya 1 kali IN dan 1 kali OUT per hari
        const seen = new Set();
        this.records = this.records.filter((r) => {
          const identity = r.nip
            ? `nip:${String(r.nip).trim().toLowerCase()}`
            : `name:${String(r.name || '').trim().toLowerCase()}`;
          const key = `${r.date}_${identity}_${r.mode}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      } catch (e) {
        this.records = [];
      }
    } else {
      this.records = [];
    }
  },

  saveEmployees() {
    this.lastLocalMutationAt = Date.now();
    localStorage.setItem('pln_pusharlis_employees', JSON.stringify(this.employees.map((employee) => this.getPublicEmployeeData(employee))));
    this.syncToServer({ employees: this.employees });
  },

  loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (src && !src.startsWith('data:')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => resolve(img);
      img.onerror = (e) => reject(e);
      img.src = src;
    });
  },

  // Auto-Migrasi ke AI Neural Embedding v5.0 (ResNet-34 128-D) dari Foto Wajah Pegawai
  // Memastikan Javier dan Syifa memiliki biometrik AI yang akurat & tidak pernah tertukar
  async refreshDescriptorsFromPhotos() {
    if (this.isRefreshingDescriptors) return;
    if (!window.faceEngine || !window.faceEngine.isRecognitionReady) return;

    const needsUpgrade = this.employees.some(
      (emp) => emp.photo && (!emp.descVersion || emp.descVersion < 5)
    );
    if (!needsUpgrade) return;

    this.isRefreshingDescriptors = true;
    let updated = false;

    try {
      for (const emp of this.employees) {
        if (emp.photo && (!emp.descVersion || emp.descVersion < 5)) {
          try {
            const img = await this.loadImageElement(emp.photo);
            const newDesc = await window.faceEngine.extractDescriptorFromImage(img);
            if (newDesc && newDesc.length === 128) {
              emp.faceDescriptor = newDesc;
              emp.descVersion = 5;
              updated = true;
              console.log(`⚡ PLN AI Biometrics: Neural Descriptor v5.0 siap untuk ${emp.name}`);
            }
          } catch (err) {
            console.warn(`Gagal regenerasi biometrik AI untuk ${emp.name}:`, err);
          }
        }
      }

      if (updated) {
        this.saveEmployees();
        this.renderStats();
      }
    } finally {
      this.isRefreshingDescriptors = false;
    }
  },

  saveRecords(newRecord) {
    this.lastLocalMutationAt = Date.now();
    localStorage.setItem('pln_pusharlis_records', JSON.stringify(this.records.map((record) => this.getPublicRecordData(record))));
    if (newRecord) {
      const payload = { action: 'add_record', record: newRecord };
      if (this.currentLocation) {
        payload.location = this.currentLocation;
      }
      this.syncToServer(payload).then((result) => {
        if (result && result.forbidden) {
          this.records = this.records.filter((r) => r.id !== newRecord.id);
          localStorage.setItem('pln_pusharlis_records', JSON.stringify(this.records.map((record) => this.getPublicRecordData(record))));
          this.renderStats();
          this.renderLogTable();
          this.closeModal();
          PLNDialog.alert(result.error || 'Absensi ditolak oleh server karena di luar lokasi kantor.', { title: 'Lokasi Ditolak', type: 'warning' });
        }
      });
    }
  },

  // ── SINKRONISASI DATABASE SERVER ──
  async syncFromServer() {
    if (!this.isServedOverHttp()) return;
    try {
      // Jangan timpa perubahan lokal yang baru saja dikirim (< 2.5 detik)
      if (Date.now() - this.lastLocalMutationAt < 2500) return;

      const nocache = Date.now() + '_' + Math.floor(Math.random() * 100000);
      let res = await fetch('api/sync.php?view=kiosk&t=' + nocache);
      if (!res.ok) res = await fetch('api/api.php?view=kiosk&t=' + nocache);
      if (!res.ok) return;

      const data = await this.readJsonResponse(res, 'api/sync.php');
      if (Date.now() - this.lastLocalMutationAt < 2500) return;

      if (data && data.success) {
        let changed = false;
        let employeesChanged = false;

        if (Array.isArray(data.employees)) {
          const sJson = JSON.stringify(data.employees);
          const lJson = JSON.stringify(this.employees);
          if (sJson !== lJson) {
            this.employees = data.employees;
            localStorage.setItem('pln_pusharlis_employees', JSON.stringify(this.employees.map((employee) => this.getPublicEmployeeData(employee))));
            changed = true;
            employeesChanged = true;
          }
        }

        if (Array.isArray(data.records)) {
          const sRecJson = JSON.stringify(data.records);
          const lRecJson = JSON.stringify(this.records);
          if (sRecJson !== lRecJson) {
            this.records = data.records;
            localStorage.setItem('pln_pusharlis_records', JSON.stringify(this.records.map((record) => this.getPublicRecordData(record))));
            changed = true;
          }
        }

        if (data.settings && data.settings.jamMasuk) {
          const sSetJson = JSON.stringify(data.settings);
          const lSetJson = JSON.stringify(this.settings);
          if (sSetJson !== lSetJson) {
            this.settings = Object.assign(this.settings, data.settings);
            localStorage.setItem('pln_pusharlis_settings', JSON.stringify(this.settings));
            this.updateWorkHoursUI();
          }
        }

        if (changed) {
          this.renderStats();
          this.renderLogTable();
          if (employeesChanged) {
            this.refreshDescriptorsFromPhotos();
          }
          console.log('⚡ PLN Kiosk: Sinkronisasi server berhasil.');
        }

        const kBadge = document.getElementById('cloudKioskBadge');
        if (kBadge) {
          kBadge.classList.remove('hidden');
          kBadge.className = 'inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
        }
      }
    } catch (e) {
      // Offline fallback
    }
  },

  async syncToServer(payload) {
    if (!this.isServedOverHttp()) return null;
    try {
      let res = await fetch('api/sync.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.status === 403) {
        const data = await this.readJsonResponse(res, 'api/sync.php').catch(() => null);
        return { forbidden: true, error: data && data.error };
      }
      if (!res.ok) {
        res = await fetch('api/api.php', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.status === 403) {
          const data = await this.readJsonResponse(res, 'api/api.php').catch(() => null);
          return { forbidden: true, error: data && data.error };
        }
      }
      return { ok: res.ok };
    } catch (e) {
      return null;
    }
  },

  // Pengaturan Jam Kerja Fleksibel
  loadSettings() {
    const defaults = {
      jamMasuk: '07:30',
      jamMasukJumat: '07:00',
      jamBukaPulang: '16:00',
      lockEarlyOut: true
    };
    const saved = localStorage.getItem('pln_pusharlis_settings');
    if (saved) {
      try {
        this.settings = Object.assign(defaults, JSON.parse(saved));
      } catch (e) {
        this.settings = defaults;
      }
    } else {
      this.settings = defaults;
    }
  },

  saveSettings() {
    localStorage.setItem('pln_pusharlis_settings', JSON.stringify(this.settings));
  },

  updateWorkHoursUI() {
    const inEl = document.getElementById('kioskJamMasukInfo');
    const outEl = document.getElementById('kioskJamPulangInfo');
    const now = new Date();
    const isFriday = now.getDay() === 5;
    const masukNormal = this.settings.jamMasuk || '07:30';
    const masukJumat = this.settings.jamMasukJumat || '07:00';
    const pulang = this.settings.jamBukaPulang || '16:00';

    if (inEl) {
      if (isFriday) {
        inEl.innerHTML = `• <strong>Jam Masuk (IN):</strong> Batas ${this.escapeHtml(masukJumat)} WIB <span class="text-pln-cyan font-semibold">(Khusus Jumat)</span> • Normal ${this.escapeHtml(masukNormal)} WIB`;
      } else {
        inEl.innerHTML = `• <strong>Jam Masuk (IN):</strong> Batas ${this.escapeHtml(masukNormal)} WIB (Khusus Jumat: ${this.escapeHtml(masukJumat)} WIB)`;
      }
    }
    if (outEl) outEl.innerHTML = `• <strong>Jam Pulang (OUT):</strong> Dibuka Pukul ${this.escapeHtml(pulang)} WIB`;
  },

  // Toggle IN / OUT Mode
  setMode(m) {
    this.mode = m === 'OUT' ? 'OUT' : 'IN';
    const btnIn = document.getElementById('btnModeIn');
    const btnOut = document.getElementById('btnModeOut');
    const badge = document.getElementById('currentModeBadge');

    const inactiveCls = 'flex-1 min-w-0 py-3 sm:py-3.5 px-2 sm:px-4 rounded-2xl font-bold text-[10px] sm:text-sm tracking-wide bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center gap-1 sm:gap-2 transition-all';

    if (btnIn) btnIn.className = inactiveCls;
    if (btnOut) btnOut.className = inactiveCls;

    if (this.mode === 'IN') {
      if (btnIn) btnIn.className = 'flex-1 min-w-0 py-3 sm:py-3.5 px-2 sm:px-4 rounded-2xl font-black text-[10px] sm:text-sm tracking-wide bg-gradient-to-r from-teal-500 to-cyan-500 text-white shadow-lg shadow-cyan-500/30 flex items-center justify-center gap-1 sm:gap-2 transition-all transform scale-[1.01]';
      if (badge) {
        badge.innerHTML = '⚡ MODE: <strong>IN (ABSEN MASUK)</strong>';
        badge.className = 'inline-flex flex-1 sm:flex-none items-center justify-center px-2 sm:px-3.5 py-1.5 rounded-full text-[10px] sm:text-xs text-center font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/40';
      }
    } else {
      if (btnOut) btnOut.className = 'flex-1 min-w-0 py-3 sm:py-3.5 px-2 sm:px-4 rounded-2xl font-black text-[10px] sm:text-sm tracking-wide bg-gradient-to-r from-amber-500 to-orange-500 text-white shadow-lg shadow-orange-500/30 flex items-center justify-center gap-1 sm:gap-2 transition-all transform scale-[1.01]';

      const now = new Date();
      const currentMinutes = now.getHours() * 60 + now.getMinutes();
      const [outH, outM] = (this.settings.jamBukaPulang || '16:00').split(':').map(Number);
      const outLimitMinutes = outH * 60 + outM;
      const isOutOpen = currentMinutes >= outLimitMinutes;

      if (badge) {
        badge.innerHTML = `⚡ MODE: <strong>OUT (ABSEN PULANG)</strong> • ${isOutOpen ? '<span class="text-emerald-400 font-bold">Dibuka</span>' : `<span class="text-amber-300 font-bold">Buka ${this.escapeHtml(this.settings.jamBukaPulang || '16:00')} WIB</span>`}`;
        badge.className = 'inline-flex flex-1 sm:flex-none items-center justify-center px-2 sm:px-3.5 py-1.5 rounded-full text-[10px] sm:text-xs text-center font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40';
      }
    }
  },

  // Jam Digital Real-time
  initClock() {
    const elTime = document.getElementById('digitalClock');
    const elDate = document.getElementById('digitalDate');
    let lastDay = new Date().getDay();
    const update = () => {
      const now = new Date();
      if (now.getDay() !== lastDay) {
        lastDay = now.getDay();
        this.updateWorkHoursUI();
      }
      if (elTime) elTime.textContent = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' WIB';
      if (elDate) elDate.textContent = now.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    };
    update();
    setInterval(update, 1000);
  },

  // Kamera Utama Scanner dengan Multi-Constraint Fallback
  async initCamera() {
    const video = document.getElementById('scannerVideo');
    const canvas = document.getElementById('scannerCanvas');
    const notice = document.getElementById('cameraNotice');
    const statusEl = document.getElementById('scannerStatusText');
    if (!video) return;

    if (statusEl) {
      statusEl.innerHTML = `🟡 Menghubungkan ke webcam...`;
    }

    this.stopMainCamera();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (notice) {
        notice.classList.remove('hidden');
        notice.innerHTML = `⚠️ <strong>Browser Tidak Mendukung Webcam:</strong> Harap buka melalui <code>localhost:3001</code> atau browser modern yang mendukung MediaDevices.`;
      }
      return;
    }

    // Prioritaskan Resolusi Full HD (1080p) / 4K dan High Frame Rate (90 - 120 FPS)
    const tryConstraints = [
      {
        video: {
          width: { ideal: 1920, min: 1280 },
          height: { ideal: 1080, min: 720 },
          frameRate: { ideal: 120, min: 60 },
          facingMode: 'user'
        },
        audio: false
      },
      {
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 90, min: 60 },
          facingMode: 'user'
        },
        audio: false
      },
      {
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          facingMode: 'user'
        },
        audio: false
      },
      { video: { facingMode: 'user' }, audio: false },
      { video: true, audio: false }
    ];

    let stream = null;
    let errorDetail = null;

    for (const c of tryConstraints) {
      try {
        stream = await navigator.mediaDevices.getUserMedia(c);
        if (stream) break;
      } catch (e) {
        errorDetail = e;
      }
    }

    if (!stream) {
      console.warn('Akses kamera tidak diizinkan atau sedang dipakai aplikasi lain:', errorDetail);
      let errorMsg = '🔴 Klik Di Sini untuk Mengaktifkan Kamera';
      let noticeMsg = 'Pastikan izin kamera pada browser Anda diizinkan dan kamera tidak sedang dipakai aplikasi lain.';

      if (errorDetail) {
        if (errorDetail.name === 'NotReadableError' || errorDetail.name === 'TrackStartError') {
          errorMsg = '🔴 Kamera Sedang Dipakai Aplikasi Lain • Klik untuk Coba Lagi';
          noticeMsg = 'Webcam tidak dapat diakses karena sedang aktif digunakan di aplikasi lain (Zoom, Teams, OBS, atau tab browser lain). Tutup aplikasi tersebut, lalu klik tombol di bawah.';
        } else if (errorDetail.name === 'NotAllowedError' || errorDetail.name === 'PermissionDeniedError') {
          errorMsg = '🔴 Izin Kamera Belum Diizinkan • Klik untuk Meminta Izin';
          noticeMsg = 'Izin kamera diblokir oleh browser. Klik ikon gembok/setelan di URL bar, ubah Camera menjadi Allow, lalu klik tombol di bawah.';
        } else if (errorDetail.name === 'NotFoundError' || errorDetail.name === 'DevicesNotFoundError') {
          errorMsg = '🔴 Perangkat Webcam Tidak Ditemukan';
          noticeMsg = 'Kamera tidak terdeteksi pada komputer/laptop Anda. Pastikan webcam terpasang.';
        }
      }

      if (notice) {
        notice.classList.remove('hidden');
        notice.innerHTML = `⚠️ <strong>Akses Kamera:</strong> ${this.escapeHtml(noticeMsg)} <button onclick="App.initCamera()" class="underline font-bold text-pln-cyan ml-1">Coba Lagi</button>`;
      }
      if (statusEl) {
        statusEl.innerHTML = `<span class="cursor-pointer" onclick="App.initCamera()">${this.escapeHtml(errorMsg)}</span>`;
      }
      return;
    }

    if (notice) notice.classList.add('hidden');

    try {
      this.videoStream = stream;
      video.muted = true;
      video.setAttribute('playsinline', '');
      video.srcObject = stream;

      video.onclick = () => {
        if (video.paused) video.play().catch(() => {});
      };

      // Jalankan play secara langsung dan tangani promise
      const playPromise = video.play();
      if (playPromise !== undefined) {
        playPromise.catch(() => {
          // Autoplay terkadang membutuhkan interaksi
          video.onloadeddata = () => video.play().catch(() => {});
        });
      }

      video.onloadedmetadata = () => {
        video.play().catch(() => {});
      };

      video.onplay = () => {
        if (notice) notice.classList.add('hidden');
      };

      this.isScanning = true;
      this.startScanLoop(video, canvas);

      if (notice) notice.classList.add('hidden');
      if (statusEl && !this.scanCooldown) {
        statusEl.innerHTML = `⚪ Arahkan wajah Anda ke pemindai kamera...`;
      }
    } catch (err) {
      console.warn('Error saat mengaktifkan stream kamera:', err);
    }
  },

  stopMainCamera() {
    this.isScanning = false;
    if (this.videoStream) {
      this.videoStream.getTracks().forEach((track) => track.stop());
      this.videoStream = null;
    }
    const video = document.getElementById('scannerVideo');
    if (video) video.srcObject = null;
  },

  // Scanning Loop - Non-overlapping RequestAnimationFrame for Smooth 60 FPS
  startScanLoop(video, canvas) {
    const ctx = canvas ? canvas.getContext('2d') : null;
    let isBusy = false;

    const frameLoop = async () => {
      if (!this.isScanning) return;

      if (!isBusy && video && !video.paused && !video.ended && video.readyState >= 2) {
        isBusy = true;
        try {
          if (canvas && video.videoWidth > 0 && (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight)) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
          }

          const detection = await window.faceEngine.detectFace(video, canvas);
          this.drawOverlay(ctx, detection, video.videoWidth, video.videoHeight);

          if (detection) {
            await this.handleDetection(detection, video);
          } else {
            this.handleNoFace();
          }
        } catch (e) {
          // Skip frame error
        } finally {
          isBusy = false;
        }
      }

      if (this.isScanning) {
        requestAnimationFrame(frameLoop);
      }
    };

    requestAnimationFrame(frameLoop);
  },

  drawOverlay(ctx, detection, w, h) {
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    if (!detection) return;

    const { box, liveness } = detection;
    const isLive = liveness ? liveness.isLive : true;

    // Koordinat bounding box
    const x = box.x;
    const y = box.y;
    const bw = box.width;
    const bh = box.height;
    const cornerLen = Math.min(24, Math.floor(bw * 0.18));

    // Warna tema biometrik PLN
    const mainColor = isLive ? '#00d8f6' : '#f59e0b';
    const glowColor = isLive ? 'rgba(0, 216, 246, 0.4)' : 'rgba(245, 158, 11, 0.4)';

    ctx.save();
    // Gambar bingkai luar sangat tipis
    ctx.lineWidth = 1;
    ctx.strokeStyle = glowColor;
    ctx.strokeRect(x, y, bw, bh);

    // Gambar 4 Siku Elegan (Corner Reticles ala Apple Face ID / Vision Pro)
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = mainColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Top-Left
    ctx.beginPath();
    ctx.moveTo(x, y + cornerLen);
    ctx.lineTo(x, y);
    ctx.lineTo(x + cornerLen, y);
    ctx.stroke();

    // Top-Right
    ctx.beginPath();
    ctx.moveTo(x + bw - cornerLen, y);
    ctx.lineTo(x + bw, y);
    ctx.lineTo(x + bw, y + cornerLen);
    ctx.stroke();

    // Bottom-Left
    ctx.beginPath();
    ctx.moveTo(x, y + bh - cornerLen);
    ctx.lineTo(x, y + bh);
    ctx.lineTo(x + cornerLen, y + bh);
    ctx.stroke();

    // Bottom-Right
    ctx.beginPath();
    ctx.moveTo(x + bw - cornerLen, y + bh);
    ctx.lineTo(x + bw, y + bh);
    ctx.lineTo(x + bw, y + bh - cornerLen);
    ctx.stroke();

    // Titik Kalibrasi Tengah Wajah
    ctx.fillStyle = mainColor;
    ctx.beginPath();
    ctx.arc(x + bw / 2, y + bh / 2, 2.5, 0, Math.PI * 2);
    ctx.fill();

    // Label Modern Melayang Rapi di Atas Box (dengan un-mirroring agar teks terbaca)
    ctx.restore();
    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    const flippedX = w - (x + bw);

    const labelText = isLive ? '✓ BIOMETRIK TERVERIFIKASI' : '⚠️ HARAP BERKEDIP';
    const tagBg = isLive ? 'rgba(6, 24, 38, 0.88)' : 'rgba(40, 20, 5, 0.88)';
    const tagBorder = isLive ? '#00d8f6' : '#f59e0b';
    const tagText = isLive ? '#38bdf8' : '#fbbf24';

    ctx.font = '700 11px Plus Jakarta Sans, sans-serif';
    const textWidth = ctx.measureText(labelText).width;
    const tagW = textWidth + 22;
    const tagH = 22;
    const tagY = Math.max(8, y - 28);
    const tagX = flippedX + (bw - tagW) / 2;

    // Background pill rounded
    ctx.fillStyle = tagBg;
    ctx.strokeStyle = tagBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(tagX, tagY, tagW, tagH, 11);
    ctx.fill();
    ctx.stroke();

    // Dot indicator
    ctx.fillStyle = tagBorder;
    ctx.beginPath();
    ctx.arc(tagX + 8, tagY + 11, 3, 0, Math.PI * 2);
    ctx.fill();

    // Teks
    ctx.fillStyle = tagText;
    ctx.fillText(labelText, tagX + 16, tagY + 15);
    ctx.restore();
  },

  async handleDetection(detection, video) {
    const statusEl = document.getElementById('scannerStatusText');
    const bracket = document.getElementById('scannerBrackets');

    if (!detection.descriptor || detection.descVersion < 5) {
      if (bracket) bracket.className = 'scanner-corners';
      if (statusEl && !this.scanCooldown) {
        statusEl.innerHTML = detection.isNeuralReady
          ? `🟡 Wajah Terdeteksi • Memindai Biometrik AI 128D...`
          : `⏳ Memuat Model AI Biometrik 128D...`;
      }
      return;
    }

    if (this.scanCooldown) return;

    if (!this.isServedOverHttp()) {
      if (statusEl) statusEl.textContent = '⚠️ Buka aplikasi melalui start.bat atau server web yang mendukung PHP.';
      return;
    }

    const isLive = detection.liveness ? detection.liveness.isLive : true;
    if (!isLive) {
      if (bracket) bracket.className = 'scanner-corners live-warning';
      if (statusEl) {
        statusEl.innerHTML = '🟡 <strong class="text-amber-400">Anti-Spoofing:</strong> Harap berkedip / gerakkan wajah...';
      }
      return;
    }

    const geoCheck = this.checkLocalGeofence();
    if (!geoCheck.allowed) {
      this.pendingMatch = null;
      if (bracket) bracket.className = 'scanner-corners live-warning';
      if (statusEl) {
        statusEl.innerHTML = `🚫 <strong class="text-rose-400">Lokasi Ditolak:</strong> ${this.escapeHtml(geoCheck.error)}`;
      }
      return;
    }

    if (Date.now() - this.lastMatchRequestAt < 500) return;
    this.lastMatchRequestAt = Date.now();

    let result;
    try {
      const response = await fetch('api/match.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          descriptor: detection.descriptor,
          descVersion: detection.descVersion,
          location: this.currentLocation
        })
      });
      result = await this.readJsonResponse(response, 'api/match.php');
      if (response.status === 403 && result && result.error) {
        this.pendingMatch = null;
        if (bracket) bracket.className = 'scanner-corners live-warning';
        if (statusEl) {
          statusEl.innerHTML = `🚫 <strong class="text-rose-400">Lokasi Ditolak:</strong> ${this.escapeHtml(result.error)}`;
        }
        return;
      }
      if (!response.ok || !result || result.success !== true) {
        throw new Error((result && result.error) || `Status ${response.status}`);
      }
    } catch (error) {
      console.warn('Pencocokan wajah ke server gagal:', error);
      if (statusEl) statusEl.textContent = '⚠️ Server pencocokan wajah tidak tersedia.';
      return;
    }

    if (this.scanCooldown) return;
    if (result.match) {
      const matchedEmp = result.match.employee;
      const now = Date.now();
      const isSamePending =
        this.pendingMatch &&
        this.pendingMatch.nip === matchedEmp.nip &&
        now - this.pendingMatch.lastAt < 2500;

      const count = isSamePending ? this.pendingMatch.count + 1 : 1;
      this.pendingMatch = { nip: matchedEmp.nip, count, lastAt: now };

      if (count < 2) {
        if (bracket) bracket.className = 'scanner-corners';
        if (statusEl) {
          statusEl.innerHTML = `🟡 Memverifikasi biometrik: <strong class="text-cyan-300">${this.escapeHtml(matchedEmp.name)}</strong>...`;
        }
        return;
      }

      this.pendingMatch = null;
      const empNo = this.getEmployeeOrderNumber(matchedEmp);
      const noPrefix = empNo ? `No. ${empNo} • ` : '';
      if (bracket) bracket.className = 'scanner-corners matched-bracket';
      if (statusEl) {
        statusEl.innerHTML = `🟢 Terverifikasi (Wajah Asli): <strong class="text-emerald-400">${noPrefix}${this.escapeHtml(matchedEmp.name)}</strong> (${this.escapeHtml(result.match.confidence)}%)`;
      }
      this.recordAttendance(matchedEmp, result.match.confidence, video);
    } else {
      this.pendingMatch = null;
      if (bracket) bracket.className = 'scanner-corners';
      if (statusEl) {
        statusEl.innerHTML = this.employees.length === 0
          ? '⚠️ Belum ada data pegawai terdaftar di server.'
          : '🔴 Wajah Tidak Dikenali / Belum Terdaftar';
      }
    }
  },

  handleNoFace() {
    this.pendingMatch = null;
    const statusEl = document.getElementById('scannerStatusText');
    const bracket = document.getElementById('scannerBrackets');
    if (bracket) bracket.className = 'scanner-corners';

    if (statusEl && !this.scanCooldown) {
      statusEl.innerHTML = `⚪ Arahkan wajah Anda ke pemindai kamera...`;
    }
  },

  // Manual Trigger: Klik tombol langsung untuk absen instan
  triggerManualNow() {
    const geoCheck = this.checkLocalGeofence();
    if (!geoCheck.allowed) {
      PLNDialog.alert(geoCheck.error, { title: 'Di Luar Jangkauan Lokasi', type: 'warning' });
      return;
    }

    const video = document.getElementById('scannerVideo');
    if (!video || video.readyState < 2) {
      PLNDialog.alert('Kamera belum siap! Pastikan webcam aktif.', { type: 'warning' });
      return;
    }

    if (this.employees.length === 0) {
      PLNDialog.alert('Belum ada data pegawai! Silakan klik "+ Daftar Pegawai Baru" terlebih dahulu.', { type: 'warning' });
      return;
    }

    // Ambil pegawai terakhir yang terdaftar (prioritas pegawai yang baru didaftarkan)
    const emp = this.employees[0];
    this.recordAttendance(emp, 99, video);
  },

  // Simpan Absensi (1x IN dan 1x OUT per hari, peringatan modal tepat 1 kali)
  recordAttendance(emp, confidence, video) {
    const geoCheck = this.checkLocalGeofence();
    if (!geoCheck.allowed) {
      const statusEl = document.getElementById('scannerStatusText');
      if (statusEl) {
        statusEl.innerHTML = `🚫 <strong class="text-rose-400">Lokasi Ditolak:</strong> ${this.escapeHtml(geoCheck.error)}`;
      }
      return;
    }
    this.scanCooldown = true;

    const now = new Date();
    const timeStr = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const dateStr = this.getTodayString(now);

    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    const [inH, inM] = this.getEffectiveJamMasuk(now).split(':').map(Number);
    const inLimitMinutes = inH * 60 + inM;
    const [outH, outM] = (this.settings.jamBukaPulang || '16:00').split(':').map(Number);
    const outLimitMinutes = outH * 60 + outM;

    // ── GUARD 1: BLOKIR ABSEN PULANG JIKA BELUM JAM BUKA (default: 16:00 WIB) ──
    if (this.mode === 'OUT' && this.settings.lockEarlyOut !== false && currentMinutes < outLimitMinutes) {
      const openTime = this.settings.jamBukaPulang || '16:00';
      this.showEarlyOutModal(emp, openTime, timeStr);
      this.playWarning();
      const empNo = this.getEmployeeOrderNumber(emp);
      const empNoSpeech = empNo ? `Pegawai nomor ${empNo}, ` : '';
      const voiceWarn = `Perhatian, ${empNoSpeech}${emp.name}. Jam kerja belum selesai. Absensi kepulangan baru dibuka pukul ${openTime} WIB.`;
      this.speak(voiceWarn);

      const statusEl = document.getElementById('scannerStatusText');
      if (statusEl) {
        statusEl.innerHTML = `⛔ <strong class="text-rose-400">Absen Pulang Belum Dibuka:</strong> Baru dibuka pukul ${this.escapeHtml(openTime)} WIB`;
      }

      setTimeout(() => { this.scanCooldown = false; }, 3500);
      return;
    }

    // ── GUARD 2: Guard Duplikasi: 1x IN + 1x OUT per orang per hari ──
    const alreadyDone = this.records.find(
      (r) => this.isRecordForEmployee(r, emp) && r.date === dateStr && r.mode === this.mode
    );
    if (alreadyDone) {
      const warnKey = `${dateStr}_${this.getEmployeeIdentity(emp)}_${this.mode}`;
      const modeLabel = this.mode === 'IN' ? 'masuk' : 'pulang';

      // Peringatan modal HANYA 1 KALI SAJA muncul untuk orang ini hari ini
      if (!this.warnedKeys.has(warnKey)) {
        this.warnedKeys.add(warnKey);
        this.showWarningModal(emp, alreadyDone);
        this.playWarning();
        const empNo = this.getEmployeeOrderNumber(emp);
        const empNoSpeech = empNo ? `Pegawai nomor ${empNo}, ` : '';
        const voiceWarn = `Perhatian, ${empNoSpeech}${emp.name} sudah melakukan presensi ${modeLabel} hari ini.`;
        this.speak(voiceWarn);
      } else {
        // Jika sudah diperingatkan 1 kali, selanjutnya cukup update status bar (tidak spam popup)
        const statusEl = document.getElementById('scannerStatusText');
        if (statusEl) {
          statusEl.innerHTML = `🔵 ${this.escapeHtml(emp.name)} sudah absen ${modeLabel} hari ini`;
        }
      }

      setTimeout(() => { this.scanCooldown = false; }, 3500);
      return;
    }

    const snapshot = window.faceEngine.captureSnapshot(video);

    // ── KETENTUAN JAM KERJA PLN PUSHARLIS ──
    // Batas Masuk: sampai jamMasuk (07:30 WIB), selebihnya Terlambat
    const isLate = this.mode === 'IN' && currentMinutes > inLimitMinutes;
    const status = this.mode === 'IN' ? (isLate ? 'Terlambat' : 'Tepat Waktu') : 'Selesai Bertugas';

    const empNo = this.getEmployeeOrderNumber(emp);

    const newRecord = {
      id: 'pln-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      empNo,
      nip: emp.nip,
      name: emp.name,
      department: emp.department || 'PLN PUSHARLIS',
      mode: this.mode,
      time: timeStr,
      date: dateStr,
      status,
      confidence,
      distanceMeters: typeof geoCheck.distanceMeters === 'number' ? geoCheck.distanceMeters : null,
      location: this.currentLocation
        ? {
            lat: this.currentLocation.lat,
            lng: this.currentLocation.lng,
            accuracy: this.currentLocation.accuracy
          }
        : null,
      snapshot: snapshot || emp.photo
    };

    this.records.unshift(newRecord);
    this.saveRecords(newRecord);

    // Sound & Voice
    this.playChime();
    this.triggerConfetti();

    const empNoSpeech = empNo ? `Pegawai nomor ${empNo}, ` : '';
    const voiceMsg = this.mode === 'IN'
      ? `${empNoSpeech}${emp.name}, telah masuk.`
      : `${empNoSpeech}${emp.name}, telah keluar.`;
    this.speak(voiceMsg);

    // Show Popup Modal
    this.showSuccessModal(newRecord);

    this.renderStats();
    this.renderLogTable();

    // Cooldown 5 detik agar tidak beruntun
    setTimeout(() => {
      this.scanCooldown = false;
    }, 5000);
  },

  getEmployeeOrderNumber(emp) {
    if (!emp || !Array.isArray(this.employees)) return null;
    const idx = this.employees.findIndex(
      (e) => (emp.nip && e.nip === emp.nip) || (emp.name && e.name === emp.name)
    );
    return idx >= 0 ? idx + 1 : null;
  },

  showSuccessModal(rec) {
    const modal = document.getElementById('modalSuccess');
    if (!modal) return;

    const photoEl = document.getElementById('mPhoto');
    if (photoEl) photoEl.src = rec.snapshot || 'assets/img/pln-logo.png';
    document.getElementById('mName').textContent = rec.name;
    const empNo = rec.empNo || this.getEmployeeOrderNumber(rec);
    const empNoEl = document.getElementById('mEmpNo');
    if (empNoEl) {
      if (empNo) {
        empNoEl.textContent = `Pegawai No. ${empNo}`;
        empNoEl.classList.remove('hidden');
      } else {
        empNoEl.classList.add('hidden');
      }
    }
    document.getElementById('mNip').textContent = `NIP: ${rec.nip} • ${rec.department || 'PLN PUSHARLIS'}`;

    const formattedTime = String(rec.time || '').replace(/\./g, ':');
    const dateParts = String(rec.date || '').split('-');
    const formattedDate = dateParts.length === 3 ? `${dateParts[2]}/${dateParts[1]}/${dateParts[0]}` : rec.date;
    document.getElementById('mTime').textContent = `${formattedTime} WIB • ${formattedDate}`;

    const badge = document.getElementById('mModeBadge');
    if (rec.mode === 'IN') {
      badge.textContent = '⚡ PRESENSI MASUK (IN)';
      badge.className = 'inline-block px-3.5 py-1 rounded-full text-[11px] font-black mb-3 border bg-cyan-500/15 text-cyan-300 border-cyan-500/40 tracking-wide uppercase';
    } else if (rec.mode === 'ABSENT') {
      badge.textContent = '📝 PENGAJUAN TIDAK HADIR';
      badge.className = 'inline-block px-3.5 py-1 rounded-full text-[11px] font-black mb-3 border bg-indigo-500/15 text-indigo-300 border-indigo-500/40 tracking-wide uppercase';
    } else {
      badge.textContent = '🚪 PRESENSI PULANG (OUT)';
      badge.className = 'inline-block px-3.5 py-1 rounded-full text-[11px] font-black mb-3 border bg-amber-500/15 text-amber-300 border-amber-500/40 tracking-wide uppercase';
    }

    const statusBadge = document.getElementById('mStatusBadge');
    if (statusBadge) {
      if (rec.mode === 'ABSENT') {
        statusBadge.textContent = `📝 ${rec.status}${rec.note ? ` • ${rec.note}` : ''}`;
        statusBadge.className = 'inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30';
      } else if (rec.status === 'Terlambat') {
        statusBadge.textContent = '⏰ Terlambat';
        statusBadge.className = 'inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30';
      } else if (rec.status === 'Selesai Bertugas') {
        statusBadge.textContent = '✓ Selesai Bertugas';
        statusBadge.className = 'inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30';
      } else {
        statusBadge.textContent = '✓ Tepat Waktu';
        statusBadge.className = 'inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
      }
    }

    const confBadge = document.getElementById('mConfidenceBadge');
    if (confBadge) {
      confBadge.textContent = `🎯 ${rec.confidence ?? 98}% Match`;
    }

    modal.classList.remove('hidden');
    setTimeout(() => {
      modal.classList.add('hidden');
    }, 4500);
  },

  closeModal() {
    const modal = document.getElementById('modalSuccess');
    if (modal) modal.classList.add('hidden');
  },

  openKioskAbsentModal() {
    this.scanCooldown = true;
    this.kioskAbsentPhotoData = '';
    this.kioskAbsentPhotoManual = false;
    this.kioskAbsentLetterData = '';
    this.kioskAbsentLetterName = '';
    this.kioskAbsentLetterType = '';

    const modal = document.getElementById('modalKioskAbsent');
    const select = document.getElementById('kioskAbsentEmpNip');
    const dateInput = document.getElementById('kioskAbsentDate');
    const noteEl = document.getElementById('kioskAbsentNote');

    if (select) {
      const options = this.employees
        .slice()
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'id'))
        .map((emp) => `<option value="${this.escapeHtml(emp.nip)}">${this.escapeHtml(emp.name)} (${this.escapeHtml(emp.nip)})</option>`)
        .join('');
      select.innerHTML = `<option value="">-- Pilih Pegawai --</option>${options}`;
      select.value = '';
    }

    if (dateInput) dateInput.value = this.getTodayString();
    if (noteEl) noteEl.value = '';

    const defaultRadio = document.querySelector('input[name="kioskAbsentStatus"][value="Izin"]');
    if (defaultRadio) defaultRadio.checked = true;

    this.clearKioskAbsentLetter();

    const video = document.getElementById('scannerVideo');
    const autoSnap = video && window.faceEngine ? window.faceEngine.captureSnapshot(video) : null;
    if (autoSnap) {
      this.kioskAbsentPhotoData = autoSnap;
      this.updateKioskAbsentPhotoPreview(autoSnap, 'Foto diambil otomatis dari kamera');
    } else {
      this.updateKioskAbsentPhotoPreview('assets/img/pln-logo.png', 'Pilih pegawai atau ambil/upload foto wajah');
    }

    if (modal) modal.classList.remove('hidden');
  },

  updateKioskAbsentPhotoPreview(src, statusText) {
    const img = document.getElementById('kioskAbsentPhotoPreview');
    const statusEl = document.getElementById('kioskAbsentPhotoStatus');
    if (img) img.src = src || 'assets/img/pln-logo.png';
    if (statusEl) statusEl.textContent = statusText || '';
  },

  onKioskAbsentEmployeeChange() {
    if (this.kioskAbsentPhotoManual) return;
    const nip = document.getElementById('kioskAbsentEmpNip')?.value || '';
    const emp = this.employees.find((item) => item.nip === nip);
    if (emp && emp.photo) {
      this.kioskAbsentPhotoData = emp.photo;
      this.updateKioskAbsentPhotoPreview(emp.photo, `Foto profil: ${emp.name}`);
    } else if (!this.kioskAbsentPhotoData) {
      this.updateKioskAbsentPhotoPreview('assets/img/pln-logo.png', 'Belum ada foto wajah diambil');
    }
  },

  captureKioskAbsentPhoto() {
    const video = document.getElementById('scannerVideo');
    const snap = video && window.faceEngine ? window.faceEngine.captureSnapshot(video) : null;
    if (!snap) {
      PLNDialog.alert('Kamera belum siap atau tidak aktif. Silakan gunakan tombol Upload Foto.', { type: 'warning' });
      return;
    }
    this.kioskAbsentPhotoData = snap;
    this.kioskAbsentPhotoManual = true;
    this.updateKioskAbsentPhotoPreview(snap, '✓ Foto wajah berhasil diambil dari kamera');
  },

  handleKioskAbsentPhotoUpload(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      PLNDialog.alert('Format foto harus berupa gambar (JPG/PNG).', { type: 'warning' });
      event.target.value = '';
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      PLNDialog.alert('Ukuran foto maksimal 2 MB.', { type: 'warning' });
      event.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      this.kioskAbsentPhotoData = String(reader.result || '');
      this.kioskAbsentPhotoManual = true;
      this.updateKioskAbsentPhotoPreview(this.kioskAbsentPhotoData, `✓ Foto diupload: ${file.name}`);
    };
    reader.readAsDataURL(file);
  },

  handleKioskAbsentLetterUpload(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;
    const isImage = file.type.startsWith('image/');
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isImage && !isPdf) {
      PLNDialog.alert('Format surat harus berupa gambar (JPG/PNG) atau PDF.', { type: 'warning' });
      event.target.value = '';
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      PLNDialog.alert('Ukuran file surat maksimal 2 MB.', { type: 'warning' });
      event.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      this.kioskAbsentLetterData = String(reader.result || '');
      this.kioskAbsentLetterName = file.name;
      this.kioskAbsentLetterType = file.type || (isPdf ? 'application/pdf' : 'image/jpeg');

      const box = document.getElementById('kioskAbsentLetterPreviewBox');
      const img = document.getElementById('kioskAbsentLetterImg');
      const icon = document.getElementById('kioskAbsentLetterIcon');
      const nameEl = document.getElementById('kioskAbsentLetterName');

      if (nameEl) nameEl.textContent = file.name;
      if (isImage && img) {
        img.src = this.kioskAbsentLetterData;
        img.classList.remove('hidden');
        if (icon) icon.classList.add('hidden');
      } else {
        if (img) img.classList.add('hidden');
        if (icon) icon.classList.remove('hidden');
      }
      if (box) box.classList.remove('hidden');
    };
    reader.readAsDataURL(file);
  },

  clearKioskAbsentLetter() {
    this.kioskAbsentLetterData = '';
    this.kioskAbsentLetterName = '';
    this.kioskAbsentLetterType = '';
    const input = document.getElementById('kioskAbsentLetterInput');
    const box = document.getElementById('kioskAbsentLetterPreviewBox');
    const img = document.getElementById('kioskAbsentLetterImg');
    if (input) input.value = '';
    if (img) {
      img.src = '';
      img.classList.add('hidden');
    }
    if (box) box.classList.add('hidden');
  },

  closeKioskAbsentModal() {
    const modal = document.getElementById('modalKioskAbsent');
    if (modal) modal.classList.add('hidden');
    const form = document.getElementById('formKioskAbsent');
    if (form) form.reset();
    const photoInput = document.getElementById('kioskAbsentPhotoInput');
    if (photoInput) photoInput.value = '';
    this.clearKioskAbsentLetter();
    this.kioskAbsentPhotoData = '';
    this.kioskAbsentPhotoManual = false;
    setTimeout(() => {
      this.scanCooldown = false;
    }, 1000);
  },

  submitKioskAbsent(e) {
    e.preventDefault();
    const nip = document.getElementById('kioskAbsentEmpNip')?.value || '';
    const date = document.getElementById('kioskAbsentDate')?.value || '';
    const status = document.querySelector('input[name="kioskAbsentStatus"]:checked')?.value || 'Izin';
    const note = (document.getElementById('kioskAbsentNote')?.value || '').trim();

    if (!nip || !date) {
      PLNDialog.alert('Mohon pilih pegawai dan tanggal terlebih dahulu.', { type: 'warning' });
      return;
    }

    const emp = this.employees.find((item) => item.nip === nip);
    if (!emp) {
      PLNDialog.alert('Data pegawai tidak ditemukan.', { type: 'error' });
      return;
    }

    const alreadyCheckedIn = this.records.find(
      (r) => r.date === date && r.mode === 'IN' && this.isRecordForEmployee(r, emp)
    );
    if (alreadyCheckedIn) {
      PLNDialog.alert(`Pegawai "${emp.name}" sudah melakukan presensi Masuk (IN) pada tanggal ${date}.`, { type: 'warning' });
      return;
    }

    const existingAbsent = this.records.find(
      (r) => r.date === date && r.mode === 'ABSENT' && this.isRecordForEmployee(r, emp)
    );
    if (existingAbsent) {
      PLNDialog.alert(`Pegawai "${emp.name}" sudah tercatat Tidak Hadir (${existingAbsent.status}) pada tanggal ${date}.`, { type: 'warning' });
      return;
    }

    const nowTime = new Date().toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });

    const newRecord = {
      id: 'pln-abs-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      nip: emp.nip,
      name: emp.name,
      department: emp.department || 'PLN PUSHARLIS',
      mode: 'ABSENT',
      time: nowTime,
      date,
      status,
      note,
      confidence: '-',
      snapshot: this.kioskAbsentPhotoData || emp.photo || '',
      attachment: this.kioskAbsentLetterData || '',
      attachmentName: this.kioskAbsentLetterName || '',
      attachmentType: this.kioskAbsentLetterType || '',
      hasAttachment: Boolean(this.kioskAbsentLetterData)
    };

    this.records.unshift(newRecord);
    this.saveRecords(newRecord);

    this.closeKioskAbsentModal();

    this.playChime();
    this.triggerConfetti();
    this.speak(`Status ${status} berhasil dicatat untuk ${emp.name}.`);
    this.showSuccessModal(newRecord);
    this.renderStats();
    this.renderLogTable();
  },

  showWarningModal(emp, existingRecord) {
    const modal = document.getElementById('modalWarning');
    if (!modal) return;

    const modeName = existingRecord.mode === 'IN'
      ? 'ABSEN MASUK (IN)'
      : (existingRecord.mode === 'ABSENT' ? `TIDAK HADIR (${existingRecord.status})` : 'ABSEN PULANG (OUT)');
    const badgeEl = document.getElementById('wBadge');
    if (badgeEl) {
      badgeEl.textContent = `SUDAH ${modeName} HARI INI`;
      badgeEl.className = 'inline-block px-4 py-1 rounded-full text-xs font-black mb-3 border bg-amber-950/80 text-amber-400 border-amber-500/40 tracking-wide uppercase';
    }

    const nameEl = document.getElementById('wName');
    if (nameEl) nameEl.textContent = emp.name;

    const empNo = this.getEmployeeOrderNumber(emp);
    const empNoEl = document.getElementById('wEmpNo');
    if (empNoEl) {
      if (empNo) {
        empNoEl.textContent = `Pegawai No. ${empNo}`;
        empNoEl.classList.remove('hidden');
      } else {
        empNoEl.classList.add('hidden');
      }
    }

    const nipEl = document.getElementById('wNip');
    if (nipEl) nipEl.textContent = `NIP: ${emp.nip} • ${emp.department || 'PLN PUSHARLIS'}`;

    const msgEl = document.getElementById('wMessage');
    if (msgEl) msgEl.textContent = `Anda sudah tercatat melakukan ${modeName} pada hari ini.`;

    const timeEl = document.getElementById('wTime');
    if (timeEl) timeEl.textContent = `Waktu Absensi: ${existingRecord.time} WIB (${existingRecord.date})`;

    modal.classList.remove('hidden');

    if (this.warningTimeout) clearTimeout(this.warningTimeout);
    this.warningTimeout = setTimeout(() => {
      this.closeWarningModal();
    }, 4500);
  },

  // Modal Peringatan Absen Pulang Belum Dibuka
  showEarlyOutModal(emp, openTime, currentTime) {
    const modal = document.getElementById('modalWarning');
    if (!modal) return;

    const badgeEl = document.getElementById('wBadge');
    if (badgeEl) {
      badgeEl.textContent = 'ABSENSI PULANG BELUM DIBUKA';
      badgeEl.className = 'inline-block px-4 py-1 rounded-full text-xs font-black mb-3 border bg-rose-950/80 text-rose-400 border-rose-500/40 tracking-wide uppercase';
    }

    const nameEl = document.getElementById('wName');
    if (nameEl) nameEl.textContent = emp.name;

    const empNo = this.getEmployeeOrderNumber(emp);
    const empNoEl = document.getElementById('wEmpNo');
    if (empNoEl) {
      if (empNo) {
        empNoEl.textContent = `Pegawai No. ${empNo}`;
        empNoEl.classList.remove('hidden');
      } else {
        empNoEl.classList.add('hidden');
      }
    }

    const nipEl = document.getElementById('wNip');
    if (nipEl) nipEl.textContent = `NIP: ${emp.nip} • ${emp.department || 'PLN PUSHARLIS'}`;

    const msgEl = document.getElementById('wMessage');
    if (msgEl) {
      msgEl.innerHTML = `Mohon maaf, jam kerja belum selesai. Absensi kepulangan baru dibuka pukul <strong class="text-amber-400">${this.escapeHtml(openTime)} WIB</strong>.<br><span class="text-slate-400 text-[11px] mt-1 block">Silakan kembali saat jam operasional kepulangan telah tiba.</span>`;
    }

    const timeEl = document.getElementById('wTime');
    if (timeEl) timeEl.textContent = `Waktu Saat Ini: ${currentTime} WIB • Jam Buka: ${openTime} WIB`;

    modal.classList.remove('hidden');

    if (this.warningTimeout) clearTimeout(this.warningTimeout);
    this.warningTimeout = setTimeout(() => {
      this.closeWarningModal();
    }, 4500);
  },

  closeWarningModal() {
    const modal = document.getElementById('modalWarning');
    if (modal) modal.classList.add('hidden');
    if (this.warningTimeout) {
      clearTimeout(this.warningTimeout);
      this.warningTimeout = null;
    }
  },

  // ── AUTENTIKASI ADMIN BERBASIS SESSION SERVER ──
  openAdminLoginModal() {
    const modal = document.getElementById('modalAdminLogin');
    const errEl = document.getElementById('adminLoginError');
    if (errEl) errEl.classList.add('hidden');
    if (modal) {
      modal.classList.remove('hidden');
      const userInput = document.getElementById('adminUserInput');
      if (userInput) setTimeout(() => userInput.focus(), 100);
    }
  },

  closeAdminLoginModal() {
    const modal = document.getElementById('modalAdminLogin');
    if (modal) modal.classList.add('hidden');
  },

  async submitAdminLogin(e) {
    e.preventDefault();
    const user = document.getElementById('adminUserInput').value.trim();
    const pass = document.getElementById('adminPassInput').value;
    const errEl = document.getElementById('adminLoginError');
    if (errEl) {
      errEl.classList.add('hidden');
      errEl.textContent = '⚠️ Username atau password salah!';
    }
    if (!this.isServedOverHttp()) {
      if (errEl) {
        errEl.textContent = '⚠️ Buka aplikasi melalui start.bat atau server web yang mendukung PHP; jangan buka file HTML langsung.';
        errEl.classList.remove('hidden');
      }
      return;
    }

    try {
      const res = await fetch('api/auth.php', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'login', username: user, password: pass })
      });
      const data = await this.readJsonResponse(res, 'api/auth.php');
      if (!res.ok || !data || data.success !== true) {
        throw new Error((data && data.error) || 'Username atau password salah.');
      }
      document.getElementById('adminPassInput').value = '';
      window.location.href = 'admin.html';
    } catch (error) {
      if (errEl) {
        errEl.textContent = `⚠️ ${error.message || 'Login gagal.'}`;
        errEl.classList.remove('hidden');
      }
    }
  },

  playWarning() {
    try {
      if (!this.audioCtx) this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const ctx = this.audioCtx;
      if (ctx.state === 'suspended') ctx.resume();

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.setValueAtTime(240, now + 0.15);
      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.35);
    } catch (e) {}
  },

  // Audio & Speech
  playChime() {
    try {
      if (!this.audioCtx) this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const ctx = this.audioCtx;
      if (ctx.state === 'suspended') ctx.resume();

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now); // C5
      osc.frequency.setValueAtTime(659.25, now + 0.1); // E5
      osc.frequency.setValueAtTime(783.99, now + 0.2); // G5
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.45);
    } catch (e) {}
  },

  speak(text) {
    if (!window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'id-ID';
      u.rate = 1.05;
      window.speechSynthesis.speak(u);
    } catch (e) {}
  },

  triggerConfetti() {
    if (typeof window.confetti === 'function') {
      window.confetti({ particleCount: 50, spread: 60, origin: { y: 0.6 } });
    }
  },

  // Render Ringkasan
  renderStats() {
    const today = this.getTodayString();
    const todayRecs = this.records.filter((r) => r.date === today);

    const totalIn = this.employees.filter((emp) =>
      todayRecs.some((r) => r.mode === 'IN' && this.isRecordForEmployee(r, emp))
    ).length;
    const totalOut = this.employees.filter((emp) =>
      todayRecs.some((r) => r.mode === 'OUT' && this.isRecordForEmployee(r, emp))
    ).length;
    const totalPegawai = this.employees.length;

    const elTotal = document.getElementById('statTotal');
    const elIn = document.getElementById('statIn');
    const elOut = document.getElementById('statOut');

    if (elTotal) elTotal.textContent = totalPegawai;
    if (elIn) elIn.textContent = totalIn;
    if (elOut) elOut.textContent = totalOut;
  },

  // Render Log Table
  renderLogTable() {
    const tbody = document.getElementById('logTableBody');
    if (!tbody) return;

    if (this.records.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-center py-8 text-slate-400 text-xs">Belum ada riwayat absensi hari ini.</td></tr>`;
      return;
    }

    tbody.innerHTML = this.records.slice(0, 10).map((r) => {
      const isIn = r.mode === 'IN';
      const isAbsentMode = r.mode === 'ABSENT';
      const modeBadgeCls = isIn
        ? 'bg-cyan-100 text-cyan-800'
        : (isAbsentMode ? 'bg-indigo-100 text-indigo-800' : 'bg-amber-100 text-amber-800');
      const modeLabel = isIn ? '⚡ MASUK' : (isAbsentMode ? '📝 TIDAK HADIR' : '⚡ PULANG');
      return `
        <tr class="hover:bg-slate-50 transition-colors border-b border-slate-100 last:border-0 text-xs">
          <td class="py-3 px-3">
            <div class="flex items-center space-x-2.5">
              <img src="${this.escapeHtml(r.snapshot || 'assets/img/pln-logo.png')}" class="w-9 h-9 shrink-0 rounded-full object-cover object-center border border-slate-200 bg-slate-100" />
              <div>
                <div class="font-bold text-slate-800 leading-tight">${this.escapeHtml(r.name)}</div>
                <div class="text-[10px] font-mono text-slate-400">${this.escapeHtml(r.nip || 'PLN PUSHARLIS')}</div>
              </div>
            </div>
          </td>
          <td class="py-3 px-3">
            <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black ${modeBadgeCls}">
              ${modeLabel}
            </span>
          </td>
          <td class="py-3 px-3 font-mono text-slate-600 font-semibold">
            ${this.escapeHtml(r.time)}
          </td>
          <td class="py-3 px-3">
            <span class="inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
              r.status === 'Terlambat' ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'
            }">
              ${this.escapeHtml(r.status)}
            </span>
            ${(r.attachment || r.hasAttachment) ? `<div class="text-[10px] text-indigo-600 font-semibold mt-0.5">📎 ${this.escapeHtml(r.attachmentName || 'Surat terlampir')}</div>` : ''}
            ${typeof r.distanceMeters === 'number' ? `<div class="text-[10px] text-slate-400 font-mono mt-0.5">📍 ${this.escapeHtml(r.distanceMeters)} m</div>` : ''}
          </td>
          <td class="py-3 px-3 text-[10px] text-teal-700 font-bold">
            ${this.escapeHtml(r.confidence)}%
          </td>
        </tr>
      `;
    }).join('');
  },

  // Export Excel (.xlsx) rapi & terformat
  exportCSV() {
    if (this.records.length === 0) {
      PLNDialog.alert('Belum ada data untuk diekspor!', { type: 'warning' });
      return;
    }

    if (window.PLNExcelExport && window.PLNExcelExport.exportAttendanceExcel) {
      window.PLNExcelExport.exportAttendanceExcel({
        records: this.records,
        employees: this.employees,
        startDate: this.getTodayString(),
        endDate: this.getTodayString(),
        filterMode: 'ALL',
        filenamePrefix: 'PLN_PUSHARLIS_Absensi'
      });
      return;
    }

    PLNDialog.alert('Modul Export Excel sedang dimuat, silakan coba sesaat lagi.', { type: 'info' });
  },

  // Modal Registrasi Pegawai Baru (Camera Handoff Bebas Konflik)
  openRegisterModal() {
    // 1. Matikan kamera scanner utama agar hardware kamera bebas digunakan
    this.stopMainCamera();

    document.getElementById('modalRegister').classList.remove('hidden');
    this.startRegCamera();
  },

  closeRegisterModal() {
    document.getElementById('modalRegister').classList.add('hidden');

    // 2. Matikan kamera registrasi dan bersihkan stream
    if (this.regStream) {
      this.regStream.getTracks().forEach((t) => t.stop());
      this.regStream = null;
    }
    const regVideo = document.getElementById('regVideo');
    if (regVideo) regVideo.srcObject = null;

    // 3. Beri jeda 400ms agar hardware webcam dilepas penuh oleh Windows sebelum dinyalakan ulang
    setTimeout(() => {
      this.initCamera();
    }, 400);
  },

  async startRegCamera() {
    const video = document.getElementById('regVideo');
    if (!video) return;

    try {
      this.regStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 480 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false
      });
      video.srcObject = this.regStream;
      video.onloadedmetadata = () => {
        video.play().catch((e) => console.warn('Reg video play delayed:', e));
      };
    } catch (e) {
      console.warn('Gagal membuka kamera registrasi:', e);
      const badge = document.getElementById('regStatusBadge');
      if (badge) {
        badge.textContent = 'Gagal mengakses webcam. Pastikan izin kamera aktif.';
        badge.className = 'text-xs text-rose-500 mt-2 font-bold';
      }
    }
  },

  async captureRegFace() {
    const video = document.getElementById('regVideo');
    const preview = document.getElementById('regPreview');
    const badge = document.getElementById('regStatusBadge');

    if (!video || video.readyState < 2) {
      PLNDialog.alert('Kamera belum siap, mohon tunggu sebentar.', { type: 'warning' });
      return;
    }

    const vw = video.videoWidth || 480;
    const vh = video.videoHeight || 480;

    const canvas = document.createElement('canvas');
    canvas.width = vw;
    canvas.height = vh;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, vw, vh);

    const photoUrl = canvas.toDataURL('image/jpeg', 0.9);
    preview.src = photoUrl;
    preview.classList.remove('hidden');
    video.classList.add('hidden');

    if (badge) {
      badge.textContent = '⏳ Memverifikasi struktur wajah AI Neural 128D...';
      badge.className = 'text-xs font-bold text-amber-400 mt-2';
    }

    document.getElementById('btnRegCapture').classList.add('hidden');
    document.getElementById('btnRegRetake').classList.remove('hidden');

    // Ekstraksi Neural ResNet-34 128-D langsung dari foto yang diambil
    const desc = await window.faceEngine.extractNeuralDescriptorFromSource(canvas);

    if (!desc || desc.length !== 128) {
      this.tempDescriptor = null;
      this.tempPhoto = null;
      if (badge) {
        badge.textContent = '⚠️ Wajah tidak terdeteksi jelas! Klik "Foto Ulang" & menghadap kamera.';
        badge.className = 'text-xs font-bold text-rose-400 mt-2';
      }
      return;
    }

    this.tempDescriptor = desc;
    this.tempPhoto = photoUrl;

    if (badge) {
      badge.textContent = '✓ Wajah & Biometrik AI 128 Titik Berhasil Direkam!';
      badge.className = 'text-xs font-bold text-emerald-400 mt-2';
    }
  },

  retakeRegFace() {
    const video = document.getElementById('regVideo');
    const preview = document.getElementById('regPreview');
    const badge = document.getElementById('regStatusBadge');

    if (preview) preview.classList.add('hidden');
    if (video) video.classList.remove('hidden');
    if (badge) {
      badge.textContent = 'Arahkan wajah pas di dalam kotak';
      badge.className = 'text-xs text-slate-400 mt-2';
    }

    document.getElementById('btnRegCapture').classList.remove('hidden');
    document.getElementById('btnRegRetake').classList.add('hidden');
    this.tempDescriptor = null;
    this.tempPhoto = null;
  },

  submitRegister(e) {
    e.preventDefault();
    const name = document.getElementById('regName').value.trim();

    if (!name) {
      PLNDialog.alert('Nama pegawai wajib diisi!', { type: 'warning' });
      return;
    }

    if (!this.tempDescriptor || !this.tempPhoto) {
      PLNDialog.alert('Wajah belum terverifikasi AI! Silakan tekan "Ambil Foto Biometrik" (atau "Foto Ulang" jika wajah gagal terdeteksi).', { type: 'warning' });
      return;
    }

    // Generate NIP unik yang tidak bertabrakan dengan pegawai lain
    let nip = 'PLN-' + Math.floor(1000 + Math.random() * 9000);
    while (this.employees.some((emp) => emp.nip === nip)) {
      nip = 'PLN-' + Math.floor(1000 + Math.random() * 9000);
    }

    const newEmp = {
      nip,
      name,
      department: 'PLN PUSHARLIS',
      position: 'Pegawai',
      photo: this.tempPhoto,
      faceDescriptor: this.tempDescriptor,
      descVersion: 5
    };

    // Tambahkan di urutan pertama & sinkronkan langsung ke server
    this.employees.unshift(newEmp);
    this.saveEmployees();
    this.renderStats();

    PLNDialog.alert(`Pegawai "${name}" berhasil didaftarkan ke sistem Face ID!`, { title: 'Pendaftaran Berhasil', type: 'success' });
    this.closeRegisterModal();
    this.retakeRegFace();
    document.getElementById('formRegister').reset();
  },

  // Modal Kelola Pegawai
  openEmployeesModal() {
    this.renderEmployeesList();
    document.getElementById('modalEmployees').classList.remove('hidden');
  },

  closeEmployeesModal() {
    document.getElementById('modalEmployees').classList.add('hidden');
  },

  renderEmployeesList() {
    const container = document.getElementById('employeesListContainer');
    if (!container) return;

    if (this.employees.length === 0) {
      container.innerHTML = `<div class="text-center py-6 text-slate-400 text-xs">Belum ada pegawai terdaftar.</div>`;
      return;
    }

    container.onclick = (event) => {
      const button = event.target.closest('[data-delete-employee]');
      if (button) this.deleteEmployeeByNip(button.getAttribute('data-delete-employee'));
    };

    container.innerHTML = this.employees.map((emp) => {
      const hasBio = emp.descVersion >= 5 && emp.faceDescriptor && emp.faceDescriptor.length === 128;
      return `
        <div class="flex items-center justify-between p-3 rounded-2xl bg-slate-800/80 border border-slate-700">
          <div class="flex items-center space-x-3">
            <img src="${this.escapeHtml(emp.photo)}" class="w-10 h-10 rounded-xl object-cover border border-slate-600" />
            <div>
              <div class="font-bold text-white text-xs sm:text-sm leading-tight">${this.escapeHtml(emp.name)}</div>
              <div class="text-[10px] font-mono text-slate-400">${this.escapeHtml(emp.nip)} • ${hasBio ? '<span class="text-emerald-400">Biometrik AI 128D</span>' : '<span class="text-amber-400">Kalibrasi AI...</span>'}</div>
            </div>
          </div>
          <button data-delete-employee="${this.escapeHtml(emp.nip)}" class="px-3 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-xs font-bold transition-all border border-rose-500/30">
            Hapus
          </button>
        </div>
      `;
    }).join('');
  },

  async deleteEmployeeByNip(nip) {
    const idx = this.employees.findIndex((e) => e.nip === nip);
    if (idx === -1) return;
    const emp = this.employees[idx];

    if (await PLNDialog.confirm(`Yakin ingin menghapus pegawai "${emp.name}"?`, { title: 'Hapus Pegawai', confirmText: 'Ya, Hapus' })) {
      this.employees.splice(idx, 1);
      this.saveEmployees();
      this.renderEmployeesList();
      this.renderStats();
    }
  },

  // Test scan cepat untuk demo
  quickTest(idx = 0) {
    if (this.employees.length > idx) {
      const dummyVid = document.getElementById('scannerVideo') || document.createElement('video');
      this.recordAttendance(this.employees[idx], 99, dummyVid);
    }
  }
};

window.App = App;
document.addEventListener('DOMContentLoaded', () => App.init());
