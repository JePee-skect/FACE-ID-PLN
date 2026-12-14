/**
 * PLN PUSHARLIS - Face ID Admin Controller
 * Mengelola Database Pegawai, Perekaman Wajah Baru, & Rekapitulasi Presensi
 */

const AdminApp = {
  activeTab: 'employees',
  empFilterToday: 'all',
  employees: [],
  records: [],
  settings: {
    jamMasuk: '07:30',
    jamMasukJumat: '07:00',
    jamBukaPulang: '16:00',
    lockEarlyOut: true
  },
  regStream: null,
  tempDescriptor: null,
  tempPhoto: null,
  pendingPhotoUploadNip: null,
  lastLocalMutationAt: 0,
  isRefreshingDescriptors: false,
  isSyncingFromServer: false,
  isAuthenticated: false,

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

  init() {
    this.checkAuth();
    this.loadStorage();
    this.initClock();
    this.renderStats();
    this.renderEmployeesTable();
    this.renderRecordsTable();
    this.renderSettingsForm();

    // 1. Sinkronisasi Pertama Kali Saat Web Dibuka
    this.syncFromServer(true);

    // 2. Real-Time Background Auto-Sync Tanpa Pencet Tombol (Setiap 2.5 Detik)
    setInterval(() => {
      this.syncFromServer(true);
    }, 2500);

    if (window.faceEngine) {
      window.faceEngine.init().then((ready) => {
        if (ready) {
          console.log('⚡ PLN Admin: AI Neural Face Engine Siap.');
          this.refreshDescriptorsFromPhotos();
        }
      });
    }
  },

  // ── AUTENTIKASI ADMIN BERBASIS SESSION SERVER ──
  async checkAuth() {
    const overlay = document.getElementById('adminAuthOverlay');
    const errEl = document.getElementById('directLoginError');
    if (overlay) overlay.classList.remove('hidden');

    if (!this.isServedOverHttp()) {
      if (errEl) {
        errEl.textContent = '⚠️ Buka aplikasi melalui start.bat atau server web yang mendukung PHP; jangan buka file HTML langsung.';
        errEl.classList.remove('hidden');
      }
      return;
    }

    try {
      const res = await fetch('api/auth.php', { cache: 'no-store', credentials: 'same-origin' });
      const data = await this.readJsonResponse(res, 'api/auth.php');
      if (!res.ok || !data || data.success !== true) {
        throw new Error((data && data.error) || `Status ${res.status}`);
      }
      if (data.authenticated) {
        this.isAuthenticated = true;
        if (overlay) overlay.classList.add('hidden');
        this.syncFromServer(true);
        return;
      }
      this.isAuthenticated = false;
    } catch (e) {
      console.warn('Pemeriksaan autentikasi gagal:', e);
      if (errEl) {
        errEl.textContent = `⚠️ ${e.message || 'Tidak dapat memeriksa autentikasi server.'}`;
        errEl.classList.remove('hidden');
      }
    }

    if (overlay) overlay.classList.remove('hidden');
    const uInput = document.getElementById('directUserInput');
    if (uInput) setTimeout(() => uInput.focus(), 150);
  },

  async submitDirectLogin(e) {
    e.preventDefault();
    const user = document.getElementById('directUserInput').value.trim();
    const pass = document.getElementById('directPassInput').value;
    const errEl = document.getElementById('directLoginError');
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
      this.isAuthenticated = true;
      const overlay = document.getElementById('adminAuthOverlay');
      if (overlay) overlay.classList.add('hidden');
      document.getElementById('directPassInput').value = '';
      await this.syncFromServer(true);
      this.refreshDescriptorsFromPhotos();
    } catch (error) {
      if (errEl) {
        errEl.textContent = `⚠️ ${error.message || 'Login gagal.'}`;
        errEl.classList.remove('hidden');
      }
    }
  },

  async logout() {
    try {
      const res = await fetch('api/auth.php', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'logout' })
      });
      const data = await this.readJsonResponse(res, 'api/auth.php');
      if (!res.ok || !data || data.success !== true) {
        throw new Error((data && data.error) || 'Logout gagal.');
      }
      this.isAuthenticated = false;
      window.location.href = 'index.html';
    } catch (error) {
      console.error('Logout gagal:', error);
      PLNDialog.alert(error.message || 'Tidak dapat mengakhiri sesi admin.', { type: 'error' });
    }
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
    }

    const savedRec = localStorage.getItem('pln_pusharlis_records');
    if (savedRec) {
      try {
        this.records = JSON.parse(savedRec).map((record) => this.getPublicRecordData(record));
        localStorage.setItem('pln_pusharlis_records', JSON.stringify(this.records));
      } catch (e) {
        this.records = [];
      }
    }

    const defaultSettings = {
      jamMasuk: '07:30',
      jamMasukJumat: '07:00',
      jamBukaPulang: '16:00',
      lockEarlyOut: true
    };
    const savedSettings = localStorage.getItem('pln_pusharlis_settings');
    if (savedSettings) {
      try {
        this.settings = Object.assign(defaultSettings, JSON.parse(savedSettings));
      } catch (e) {
        this.settings = defaultSettings;
      }
    } else {
      this.settings = defaultSettings;
    }
  },

  getPublicEmployeeData(employee) {
    const { faceDescriptor, descVersion, photo, ...publicData } = employee;
    return publicData;
  },

  getPublicRecordData(record) {
    const { snapshot, ...publicData } = record;
    return publicData;
  },

  saveSettings() {
    this.lastLocalMutationAt = Date.now();
    localStorage.setItem('pln_pusharlis_settings', JSON.stringify(this.settings));
    this.syncToServer({ settings: this.settings });
  },

  saveEmployees(serverAction) {
    this.lastLocalMutationAt = Date.now();
    localStorage.setItem('pln_pusharlis_employees', JSON.stringify(this.employees.map((employee) => this.getPublicEmployeeData(employee))));
    this.syncToServer(serverAction || { employees: this.employees });
  },

  saveRecords(serverAction) {
    this.lastLocalMutationAt = Date.now();
    localStorage.setItem('pln_pusharlis_records', JSON.stringify(this.records.map((record) => this.getPublicRecordData(record))));
    if (serverAction) this.syncToServer(serverAction);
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
  async refreshDescriptorsFromPhotos() {
    if (this.isRefreshingDescriptors) return;
    if (!this.isAuthenticated) return;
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
              console.log(`⚡ PLN Admin: Biometrik AI Neural v5.0 siap untuk ${emp.name}`);
            }
          } catch (err) {
            console.warn(`Gagal regenerasi biometrik AI untuk ${emp.name}:`, err);
          }
        }
      }

      if (updated) {
        this.saveEmployees();
        this.renderEmployeesTable();
      }
    } finally {
      this.isRefreshingDescriptors = false;
    }
  },

  // ── SINKRONISASI DATABASE SERVER OTOMATIS (LAPTOP & HP) ──
  async syncFromServer(silent = true) {
    if (!this.isServedOverHttp()) {
      this.updateSyncBadge(false);
      return;
    }
    if (!this.isAuthenticated) {
      return;
    }
    if (this.isSyncingFromServer) return;
    if (silent && Date.now() - this.lastLocalMutationAt < 2500) return;

    this.isSyncingFromServer = true;
    try {
      const nocache = Date.now() + '_' + Math.floor(Math.random() * 100000);
      let res = await fetch('api/sync.php?t=' + nocache, { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) {
        res = await fetch('api/api.php?t=' + nocache, { cache: 'no-store', credentials: 'same-origin' });
      }
      if (!res.ok) throw new Error('Status: ' + res.status);

      const data = await this.readJsonResponse(res, 'api/sync.php');
      if (silent && Date.now() - this.lastLocalMutationAt < 2500) return;
      if (!data || data.success !== true) {
        throw new Error((data && data.error) || 'Server menolak sinkronisasi.');
      }

      let changed = false;
      let employeesChanged = false;

      // 1. Sinkronisasi Data Pegawai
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

      // 2. Sinkronisasi Riwayat Presensi
      if (Array.isArray(data.records)) {
        const sRecJson = JSON.stringify(data.records);
        const lRecJson = JSON.stringify(this.records);
        if (sRecJson !== lRecJson) {
          this.records = data.records;
          localStorage.setItem('pln_pusharlis_records', JSON.stringify(this.records.map((record) => this.getPublicRecordData(record))));
          changed = true;
        }
      }

      // 3. Sinkronisasi Pengaturan Jam Kerja
      if (data.settings && data.settings.jamMasuk) {
        const sSetJson = JSON.stringify(data.settings);
        const lSetJson = JSON.stringify(this.settings);
        if (sSetJson !== lSetJson) {
          this.settings = Object.assign(this.settings, data.settings);
          localStorage.setItem('pln_pusharlis_settings', JSON.stringify(this.settings));
          this.renderSettingsForm();
        }
      }

      if (changed) {
        this.renderStats();
        this.renderEmployeesTable();
        this.renderRecordsTable();
        if (this.activeTab === 'monthly') {
          this.renderMonthlyRecap();
        }
        if (employeesChanged) {
          this.refreshDescriptorsFromPhotos();
        }
      }

      this.updateSyncBadge(true);

      if (!silent) {
        PLNDialog.alert(`Terhubung ke Server Hosting!\n\nJumlah Pegawai: ${this.employees.length} orang\nJumlah Riwayat Presensi: ${this.records.length} data\n\nSemua perubahan di laptop langsung tersinkron ke HP secara otomatis.`, { title: 'Sinkronisasi Berhasil', type: 'success' });
      }
    } catch (e) {
      console.warn('Sync gagal:', e);
      this.updateSyncBadge(false);
      if (!silent) {
        PLNDialog.alert('Gagal menghubungi server hosting: ' + (e.message || e), { type: 'error' });
      }
    } finally {
      this.isSyncingFromServer = false;
    }
  },

  updateSyncBadge(isOnline) {
    const iconEl = document.getElementById('cloudSyncIcon');
    const textEl = document.getElementById('cloudSyncText');
    const btnEl = document.getElementById('btnCloudSync');
    if (!iconEl || !textEl) return;

    if (isOnline) {
      iconEl.textContent = '🟢';
      textEl.textContent = 'Cloud Terhubung (Auto-Sync)';
      if (btnEl) {
        btnEl.className = 'px-3 py-2 rounded-xl bg-emerald-950/70 hover:bg-emerald-900/80 text-emerald-300 font-bold text-xs border border-emerald-500/40 transition-all flex items-center space-x-1.5 shadow-sm';
      }
    } else {
      iconEl.textContent = '🟠';
      textEl.textContent = 'Mencoba Terhubung...';
      if (btnEl) {
        btnEl.className = 'px-3 py-2 rounded-xl bg-amber-950/70 hover:bg-amber-900/80 text-amber-300 font-bold text-xs border border-amber-500/40 transition-all flex items-center space-x-1.5 shadow-sm';
      }
    }
  },

  async manualCloudSync() {
    const iconEl = document.getElementById('cloudSyncIcon');
    const textEl = document.getElementById('cloudSyncText');
    if (iconEl) iconEl.textContent = '⏳';
    if (textEl) textEl.textContent = 'Memeriksa Server...';
    await this.syncFromServer(false);
  },

  async syncToServer(payload) {
    if (!this.isServedOverHttp()) {
      this.updateSyncBadge(false);
      return null;
    }
    for (const endpoint of ['api/sync.php', 'api/api.php']) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const json = await this.readJsonResponse(res, endpoint);
        if (res.ok && json && json.success === true) {
          this.updateSyncBadge(true);
          return json;
        }
        console.warn(`Gagal menyimpan ke ${endpoint}:`, (json && json.error) || `Status ${res.status}`);
      } catch (e) {
        console.warn(`Gagal menghubungi ${endpoint}:`, e);
      }
    }
    this.updateSyncBadge(false);
    return null;
  },

  initClock() {
    const clockEl = document.getElementById('adminClock');
    const dateEl = document.getElementById('adminDate');
    const update = () => {
      const now = new Date();
      if (clockEl) {
        clockEl.textContent = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' WIB';
      }
      if (dateEl) {
        dateEl.textContent = now.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      }
    };
    update();
    setInterval(update, 1000);
  },

  renderStats() {
    const today = this.getTodayString();
    const todayRecs = this.records.filter((r) => r.date === today);
    const totalIn = this.employees.filter((emp) =>
      todayRecs.some((r) => r.mode === 'IN' && this.isRecordForEmployee(r, emp))
    ).length;
    const totalAbsentStatus = this.employees.filter((emp) =>
      !todayRecs.some((r) => r.mode === 'IN' && this.isRecordForEmployee(r, emp)) &&
      todayRecs.some((r) => r.mode === 'ABSENT' && this.isRecordForEmployee(r, emp))
    ).length;
    const totalOut = this.employees.filter((emp) =>
      todayRecs.some((r) => r.mode === 'OUT' && this.isRecordForEmployee(r, emp))
    ).length;
    const totalAbsent = Math.max(0, this.employees.length - totalIn - totalAbsentStatus);

    const elTotal = document.getElementById('admStatTotal');
    const elIn = document.getElementById('admStatIn');
    const elAbsent = document.getElementById('admStatAbsent');
    const elOut = document.getElementById('admStatOut');
    const elRecs = document.getElementById('admStatRecords');
    const badgeEmp = document.getElementById('badgeEmpCount');
    const badgeRec = document.getElementById('badgeRecCount');

    const badgeFilterAll = document.getElementById('empBadgeAll');
    const badgeFilterPresent = document.getElementById('empBadgePresent');
    const badgeFilterAbsent = document.getElementById('empBadgeAbsent');
    const badgeFilterAbsentStatus = document.getElementById('empBadgeAbsentStatus');

    if (elTotal) elTotal.textContent = this.employees.length;
    if (elIn) elIn.textContent = totalIn;
    if (elAbsent) elAbsent.textContent = totalAbsent;
    if (elOut) elOut.textContent = totalOut;
    if (elRecs) elRecs.textContent = this.records.length;
    if (badgeEmp) badgeEmp.textContent = this.employees.length;
    if (badgeRec) badgeRec.textContent = this.records.length;

    if (badgeFilterAll) badgeFilterAll.textContent = this.employees.length;
    if (badgeFilterPresent) badgeFilterPresent.textContent = totalIn;
    if (badgeFilterAbsent) badgeFilterAbsent.textContent = totalAbsent;
    if (badgeFilterAbsentStatus) badgeFilterAbsentStatus.textContent = totalAbsentStatus;
  },

  switchTab(tab) {
    this.activeTab = tab;
    const tabs = {
      employees: { sec: document.getElementById('tabEmployees'), btn: document.getElementById('tabBtnEmployees') },
      records: { sec: document.getElementById('tabRecords'), btn: document.getElementById('tabBtnRecords') },
      settings: { sec: document.getElementById('tabSettings'), btn: document.getElementById('tabBtnSettings') },
      monthly: { sec: document.getElementById('tabMonthly'), btn: document.getElementById('tabBtnMonthly') }
    };

    for (const key of Object.keys(tabs)) {
      const item = tabs[key];
      if (!item.sec || !item.btn) continue;
      if (key === tab) {
        item.sec.classList.remove('hidden');
        item.btn.className = 'shrink-0 whitespace-nowrap py-3 px-3 sm:px-5 font-black text-xs sm:text-sm border-b-2 border-pln-cyan text-pln-cyan flex items-center space-x-2 transition-all';
      } else {
        item.sec.classList.add('hidden');
        item.btn.className = 'shrink-0 whitespace-nowrap py-3 px-3 sm:px-5 font-bold text-xs sm:text-sm border-b-2 border-transparent text-slate-400 hover:text-slate-200 flex items-center space-x-2 transition-all';
      }
    }

    if (tab === 'settings') {
      this.renderSettingsForm();
    } else if (tab === 'monthly') {
      this.renderMonthlyRecap();
    }
  },

  renderMonthlyRecap() {
    const tbody = document.getElementById('adminMonthlyTable');
    const monthInput = document.getElementById('monthlyRecapMonth');
    if (!tbody) return;

    const now = new Date();
    const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const selectedMonth = (monthInput && monthInput.value) || defaultMonth;
    if (monthInput && !monthInput.value) {
      monthInput.value = selectedMonth;
    }

    if (this.employees.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" class="text-center py-8 text-slate-400 text-xs font-semibold">Belum ada pegawai terdaftar.</td></tr>';
      return;
    }

    const monthRecords = this.records.filter((r) => String(r.date || '').startsWith(selectedMonth));
    const uniqueWorkDays = new Set(monthRecords.map((r) => r.date)).size || 1;

    tbody.innerHTML = this.employees.map((emp, index) => {
      const empRecs = monthRecords.filter((r) => this.isRecordForEmployee(r, emp));
      const inRecs = empRecs.filter((r) => r.mode === 'IN');
      const outRecs = empRecs.filter((r) => r.mode === 'OUT');
      const absentRecs = empRecs.filter((r) => r.mode === 'ABSENT');
      const onTimeCount = inRecs.filter((r) => r.status === 'Tepat Waktu').length;
      const lateCount = inRecs.filter((r) => r.status === 'Terlambat').length;
      const totalIn = inRecs.length;
      const attendancePct = Math.min(100, Math.round((totalIn / uniqueWorkDays) * 100));
      const pctCls = attendancePct >= 80
        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
        : (attendancePct >= 50 ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' : 'bg-rose-500/15 text-rose-300 border-rose-500/30');

      return `
        <tr class="hover:bg-slate-800/40 transition-colors">
          <td class="py-3 px-4 text-center font-mono text-xs font-bold text-slate-400">${index + 1}</td>
          <td class="py-3 px-4 font-bold text-white text-sm">${this.escapeHtml(emp.name)}</td>
          <td class="py-3 px-4 font-mono text-xs text-slate-300">${this.escapeHtml(emp.nip)}</td>
          <td class="py-3 px-4 text-center font-mono text-xs font-bold text-emerald-400">${onTimeCount}</td>
          <td class="py-3 px-4 text-center font-mono text-xs font-bold text-rose-400">${lateCount}</td>
          <td class="py-3 px-4 text-center font-mono text-xs font-bold text-cyan-300">${totalIn}</td>
          <td class="py-3 px-4 text-center font-mono text-xs font-bold text-indigo-300">${absentRecs.length}</td>
          <td class="py-3 px-4 text-center font-mono text-xs font-bold text-amber-300">${outRecs.length}</td>
          <td class="py-3 px-4 text-center">
            <span class="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-mono font-bold border ${pctCls}">
              ${attendancePct}% (${totalIn}/${uniqueWorkDays} hari)
            </span>
          </td>
        </tr>
      `;
    }).join('');
  },

  // ── PENGATURAN JAM KERJA FLEKSIBEL ──
  renderSettingsForm() {
    const inEl = document.getElementById('settingJamMasuk');
    const inJumatEl = document.getElementById('settingJamMasukJumat');
    const outEl = document.getElementById('settingJamBukaPulang');
    const lockEl = document.getElementById('settingLockEarlyOut');
    const latEl = document.getElementById('settingGeofenceLat');
    const lngEl = document.getElementById('settingGeofenceLng');
    const radEl = document.getElementById('settingGeofenceRadius');

    if (inEl) inEl.value = this.settings.jamMasuk || '07:30';
    if (inJumatEl) inJumatEl.value = this.settings.jamMasukJumat || '07:00';
    if (outEl) outEl.value = this.settings.jamBukaPulang || '16:00';
    if (lockEl) lockEl.checked = this.settings.lockEarlyOut !== false;
    if (latEl) latEl.value = typeof this.settings.geofenceLat === 'number' ? this.settings.geofenceLat : -7.2887424082680266;
    if (lngEl) lngEl.value = typeof this.settings.geofenceLng === 'number' ? this.settings.geofenceLng : 112.74931154685987;
    if (radEl) radEl.value = typeof this.settings.geofenceRadiusMeters === 'number' ? this.settings.geofenceRadiusMeters : 200;

    this.updateSettingsPreview();
  },

  useCurrentGpsForGeofence() {
    if (!navigator.geolocation) {
      PLNDialog.alert('Browser ini tidak mendukung GPS / Geolocation.', { type: 'warning' });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const latEl = document.getElementById('settingGeofenceLat');
        const lngEl = document.getElementById('settingGeofenceLng');
        if (latEl) latEl.value = pos.coords.latitude;
        if (lngEl) lngEl.value = pos.coords.longitude;
        PLNDialog.alert(`Koordinat GPS berhasil diambil (${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}, akurasi ±${Math.round(pos.coords.accuracy || 0)} m). Klik "Simpan Pengaturan" untuk menerapkan.`, { title: 'Lokasi GPS Diambil', type: 'success' });
      },
      () => {
        PLNDialog.alert('Gagal membaca lokasi GPS. Pastikan izin lokasi browser diaktifkan.', { type: 'warning' });
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  },

  updateSettingsPreview() {
    const masuk = this.settings.jamMasuk || '07:30';
    const masukJumat = this.settings.jamMasukJumat || '07:00';
    const pulang = this.settings.jamBukaPulang || '16:00';

    const pInBadge = document.getElementById('previewJamMasukBadge');
    const pIn1 = document.getElementById('previewJamMasukText');
    const pIn2 = document.getElementById('previewJamMasukText2');
    const pInJumat1 = document.getElementById('previewJamMasukJumatText');
    const pInJumat2 = document.getElementById('previewJamMasukJumatText2');
    const pOutBadge = document.getElementById('previewJamPulangBadge');
    const pOut1 = document.getElementById('previewJamPulangText');
    const pOut2 = document.getElementById('previewJamPulangText2');

    if (pInBadge) pInBadge.textContent = `${masuk} / Jumat ${masukJumat} WIB`;
    if (pIn1) pIn1.textContent = masuk;
    if (pIn2) pIn2.textContent = masuk;
    if (pInJumat1) pInJumat1.textContent = masukJumat;
    if (pInJumat2) pInJumat2.textContent = masukJumat;

    if (pOutBadge) pOutBadge.textContent = `${pulang} WIB`;
    if (pOut1) pOut1.textContent = pulang;
    if (pOut2) pOut2.textContent = pulang;
  },

  saveSettingsForm(e) {
    if (e && e.preventDefault) e.preventDefault();
    const inEl = document.getElementById('settingJamMasuk');
    const inJumatEl = document.getElementById('settingJamMasukJumat');
    const outEl = document.getElementById('settingJamBukaPulang');
    const lockEl = document.getElementById('settingLockEarlyOut');
    const latEl = document.getElementById('settingGeofenceLat');
    const lngEl = document.getElementById('settingGeofenceLng');
    const radEl = document.getElementById('settingGeofenceRadius');

    const jamMasuk = inEl ? inEl.value : '07:30';
    const jamMasukJumat = inJumatEl ? inJumatEl.value : '07:00';
    const jamBukaPulang = outEl ? outEl.value : '16:00';
    const lockEarlyOut = lockEl ? lockEl.checked : true;
    const geofenceLat = latEl ? Number(latEl.value) : -7.2887424082680266;
    const geofenceLng = lngEl ? Number(lngEl.value) : 112.74931154685987;
    const geofenceRadiusMeters = radEl ? Number(radEl.value) : 200;

    if (!jamMasuk || !jamMasukJumat || !jamBukaPulang) {
      PLNDialog.alert('Mohon masukkan jam masuk normal, jam masuk Jumat, dan jam buka pulang dengan format jam yang benar.', { type: 'warning' });
      return;
    }

    if (!Number.isFinite(geofenceLat) || !Number.isFinite(geofenceLng) || geofenceLat < -90 || geofenceLat > 90 || geofenceLng < -180 || geofenceLng > 180) {
      PLNDialog.alert('Koordinat Latitude / Longitude kantor tidak valid.', { type: 'warning' });
      return;
    }

    if (!Number.isFinite(geofenceRadiusMeters) || geofenceRadiusMeters < 50 || geofenceRadiusMeters > 2000) {
      PLNDialog.alert('Radius geofence harus antara 50 sampai 2000 meter.', { type: 'warning' });
      return;
    }

    this.settings = {
      jamMasuk,
      jamMasukJumat,
      jamBukaPulang,
      lockEarlyOut,
      geofenceLat,
      geofenceLng,
      geofenceRadiusMeters: Math.round(geofenceRadiusMeters)
    };
    this.saveSettings();
    this.updateSettingsPreview();

    const alertEl = document.getElementById('settingSaveAlert');
    const alertText = document.getElementById('settingSaveAlertText');
    if (alertText) alertText.textContent = `Pengaturan jam kerja disimpan: Masuk normal ${jamMasuk} WIB, khusus Jumat ${jamMasukJumat} WIB, Pulang buka ${jamBukaPulang} WIB!`;
    if (alertEl) {
      alertEl.classList.remove('hidden');
      setTimeout(() => {
        alertEl.classList.add('hidden');
      }, 4000);
    }
  },

  async resetSettingsDefault() {
    if (!(await PLNDialog.confirm('Kembalikan ketentuan jam kerja ke standar PLN (Masuk Normal 07:30 WIB, Khusus Jumat 07:00 WIB, Buka Pulang 16:00 WIB)?', { title: 'Reset Jam Kerja' }))) {
      return;
    }
    this.settings = {
      jamMasuk: '07:30',
      jamMasukJumat: '07:00',
      jamBukaPulang: '16:00',
      lockEarlyOut: true,
      geofenceLat: -7.2887424082680266,
      geofenceLng: 112.74931154685987,
      geofenceRadiusMeters: 200
    };
    this.saveSettings();
    this.renderSettingsForm();

    const alertEl = document.getElementById('settingSaveAlert');
    const alertText = document.getElementById('settingSaveAlertText');
    if (alertText) alertText.textContent = 'Pengaturan berhasil direset ke standar PLN (07:30, Jumat 07:00 & 16:00 WIB)!';
    if (alertEl) {
      alertEl.classList.remove('hidden');
      setTimeout(() => {
        alertEl.classList.add('hidden');
      }, 4000);
    }
  },

  // ── FILTER STATUS HARI INI & PENCARIAN ──
  filterEmployeesToday(filter) {
    this.empFilterToday = filter;

    const btnAll = document.getElementById('empFilterAllBtn');
    const btnPres = document.getElementById('empFilterPresentBtn');
    const btnAbs = document.getElementById('empFilterAbsentBtn');
    const btnAbsStatus = document.getElementById('empFilterAbsentStatusBtn');

    const activeCls = 'px-3.5 py-1.5 rounded-xl text-xs font-bold bg-pln-cyan text-slate-950 transition-all flex items-center space-x-1.5 shadow-sm';
    const inactiveCls = 'px-3.5 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-300 hover:text-white transition-all flex items-center space-x-1.5';
    const inactiveAbsCls = 'px-3.5 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-300 hover:text-rose-300 transition-all flex items-center space-x-1.5';
    const inactiveAbsStatusCls = 'px-3.5 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-300 hover:text-amber-300 transition-all flex items-center space-x-1.5';

    if (btnAll) btnAll.className = filter === 'all' ? activeCls : inactiveCls;
    if (btnPres) btnPres.className = filter === 'present' ? activeCls : inactiveCls;
    if (btnAbs) btnAbs.className = filter === 'absent' ? activeCls : inactiveAbsCls;
    if (btnAbsStatus) btnAbsStatus.className = filter === 'absent_status' ? activeCls : inactiveAbsStatusCls;

    if (this.activeTab !== 'employees') {
      this.switchTab('employees');
    }

    this.renderEmployeesTable();
  },

  copyAbsentEmployeesList() {
    const today = this.getTodayString();
    const absentList = [];
    const excusedList = [];

    this.employees.forEach((emp) => {
      const todayIn = this.records.find(
        (r) => r.date === today && r.mode === 'IN' && this.isRecordForEmployee(r, emp)
      );
      if (todayIn) return;
      const todayAbsent = this.records.find(
        (r) => r.date === today && r.mode === 'ABSENT' && this.isRecordForEmployee(r, emp)
      );
      if (todayAbsent) {
        excusedList.push({ emp, record: todayAbsent });
      } else {
        absentList.push(emp);
      }
    });

    if (absentList.length === 0 && excusedList.length === 0) {
      PLNDialog.alert('Luar biasa! Seluruh pegawai PLN PUSHARLIS sudah hadir (IN) hari ini.', { title: 'Semua Pegawai Hadir', type: 'success' });
      return;
    }

    const nowStr = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) + ' WIB';
    let text = `📋 LAPORAN MONITORING PRESENSI (BELUM HADIR / TIDAK HADIR)\n`;
    text += `Unit : PT PLN (Persero) PUSHARLIS\n`;
    text += `Tanggal: ${today} (Pukul ${nowStr})\n`;
    text += `Belum Hadir: ${absentList.length} | Izin/Sakit/Cuti/Dinas: ${excusedList.length} (dari ${this.employees.length} Pegawai)\n`;
    text += `----------------------------------------\n`;

    if (absentList.length > 0) {
      text += `⚠️ BELUM HADIR (TANPA KETERANGAN):\n`;
      absentList.forEach((emp, i) => {
        text += `${i + 1}. ${emp.name} | NIP: ${emp.nip} | ${emp.department || 'PLN PUSHARLIS'}\n`;
      });
    }

    if (excusedList.length > 0) {
      if (absentList.length > 0) text += `\n`;
      text += `📝 TIDAK HADIR (IZIN / SAKIT / CUTI / DINAS):\n`;
      excusedList.forEach(({ emp, record }, i) => {
        const noteText = record.note ? ` - ${record.note}` : '';
        text += `${i + 1}. ${emp.name} (${record.status}${noteText}) | NIP: ${emp.nip}\n`;
      });
    }

    text += `----------------------------------------\n`;
    text += `Generated by Sistem Face ID PLN PUSHARLIS`;

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        PLNDialog.alert('Berhasil menyalin daftar pegawai belum/tidak hadir ke clipboard! Siap dipaste ke WhatsApp / Chat.', { title: 'Disalin ke Clipboard', type: 'success' });
      }).catch(() => {
        prompt('Salin teks daftar belum hadir di bawah:', text);
      });
    } else {
      prompt('Salin teks daftar belum hadir di bawah:', text);
    }
  },

  // ── MANAJEMEN PEGAWAI ──
  renderEmployeesTable() {
    const tbody = document.getElementById('adminEmployeesTable');
    if (!tbody) return;

    if (this.employees.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center py-8 text-slate-400 text-xs font-semibold">Belum ada pegawai yang terdaftar. Klik "+ Daftar Pegawai & Rekam Wajah Baru" di atas.</td></tr>`;
      return;
    }

    const today = this.getTodayString();
    const query = (document.getElementById('empSearchInput')?.value || '').toLowerCase().trim();

    // Petakan status presensi hari ini
    const mapped = this.employees.map((emp, originalIndex) => {
      const todayIn = this.records.find(
        (r) => r.date === today && r.mode === 'IN' && this.isRecordForEmployee(r, emp)
      );
      const todayOut = this.records.find(
        (r) => r.date === today && r.mode === 'OUT' && this.isRecordForEmployee(r, emp)
      );
      const todayAbsent = !todayIn
        ? this.records.find(
            (r) => r.date === today && r.mode === 'ABSENT' && this.isRecordForEmployee(r, emp)
          )
        : null;
      return {
        emp,
        originalIndex,
        todayIn,
        todayOut,
        todayAbsent,
        isAbsent: !todayIn && !todayAbsent
      };
    });

    // Filter berdasarkan search query
    let filtered = mapped.filter(({ emp }) => {
      if (!query) return true;
      const matchName = emp.name.toLowerCase().includes(query);
      const matchNip = emp.nip.toLowerCase().includes(query);
      const matchDept = (emp.department || '').toLowerCase().includes(query);
      return matchName || matchNip || matchDept;
    });

    // Filter berdasarkan status tab presensi hari ini
    if (this.empFilterToday === 'present') {
      filtered = filtered.filter((item) => Boolean(item.todayIn));
    } else if (this.empFilterToday === 'absent') {
      filtered = filtered.filter((item) => item.isAbsent);
    } else if (this.empFilterToday === 'absent_status') {
      filtered = filtered.filter((item) => Boolean(item.todayAbsent));
    }

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center py-8 text-slate-400 text-xs font-semibold">Tidak ditemukan pegawai dengan filter "${this.escapeHtml(this.empFilterToday)}" / pencarian "${this.escapeHtml(query)}".</td></tr>`;
      return;
    }

    tbody.onclick = (event) => {
      const deleteBtn = event.target.closest('[data-delete-employee]');
      if (deleteBtn) {
        this.deleteEmployeeByNip(deleteBtn.getAttribute('data-delete-employee'));
        return;
      }
      const uploadBtn = event.target.closest('[data-upload-photo]');
      if (uploadBtn) {
        this.triggerEmployeePhotoUpload(uploadBtn.getAttribute('data-upload-photo'));
        return;
      }
      const absentBtn = event.target.closest('[data-mark-absent]');
      if (absentBtn) {
        this.openAbsentModal(absentBtn.getAttribute('data-mark-absent'));
      }
    };

    tbody.innerHTML = filtered.map(({ emp, todayIn, todayOut, todayAbsent }, index) => {
      const hasNeuralBio = emp.descVersion >= 5 && emp.faceDescriptor && emp.faceDescriptor.length === 128;
      const hasLegacyBio = emp.faceDescriptor && emp.faceDescriptor.length === 128;

      let bioBadge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-400 border border-rose-500/30">Belum Ada Biometrik</span>';
      if (hasNeuralBio) {
        bioBadge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">✓ AI Neural 128D</span>';
      } else if (hasLegacyBio) {
        bioBadge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-amber-500/15 text-amber-300 border border-amber-500/30">⏳ Kalibrasi AI 128D...</span>';
      }

      let kehadiranHtml = '';
      if (todayIn) {
        const isLate = todayIn.status === 'Terlambat';
        const badgeColor = isLate
          ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
          : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';

        kehadiranHtml = `
          <div class="space-y-1">
            <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold ${badgeColor}">
              ✓ Masuk ${this.escapeHtml(todayIn.time)} (${this.escapeHtml(todayIn.status || 'Hadir')})
            </span>
            ${todayOut ? `<div class="text-[10px] text-cyan-300 font-mono font-bold flex items-center space-x-1"><span>🚪 Pulang:</span><span>${this.escapeHtml(todayOut.time)}</span></div>` : ''}
          </div>
        `;
      } else if (todayAbsent) {
        const absentCls = this.getAbsentStatusBadgeClass(todayAbsent.status);
        kehadiranHtml = `
          <div class="space-y-1">
            <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold ${absentCls}">
              📝 Tidak Hadir: ${this.escapeHtml(todayAbsent.status)}
            </span>
            ${todayAbsent.note ? `<div class="text-[10px] text-slate-400 truncate max-w-[190px]" title="${this.escapeHtml(todayAbsent.note)}">${this.escapeHtml(todayAbsent.note)}</div>` : ''}
          </div>
        `;
      } else {
        kehadiranHtml = `
          <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-300 border border-rose-500/30">
            ⚠️ Belum Hadir
          </span>
        `;
      }

      const initials = String(emp.name || '?')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w[0] || '')
        .join('')
        .toUpperCase();
      const avatarHtml = emp.photo
        ? `<img src="${this.escapeHtml(emp.photo)}" class="w-11 h-11 rounded-xl object-cover border border-slate-700 shadow-sm" />`
        : `<div class="w-11 h-11 rounded-xl bg-cyan-950/80 border border-cyan-500/30 flex items-center justify-center font-black text-cyan-300 text-xs">${this.escapeHtml(initials || '?')}</div>`;

      return `
        <tr class="hover:bg-slate-800/40 transition-colors">
          <td class="py-3 px-4 text-center font-mono text-xs font-bold text-slate-400">
            ${index + 1}
          </td>
          <td class="py-3 px-4">
            ${avatarHtml}
          </td>
          <td class="py-3 px-4 font-bold text-white text-sm">
            ${this.escapeHtml(emp.name)}
          </td>
          <td class="py-3 px-4 font-mono text-xs text-slate-300">
            ${this.escapeHtml(emp.nip)}
          </td>
          <td class="py-3 px-4 text-xs text-slate-400">
            ${this.escapeHtml(emp.department || 'PLN PUSHARLIS')}
          </td>
          <td class="py-3 px-4 text-xs">
            ${kehadiranHtml}
          </td>
          <td class="py-3 px-4 text-xs">
            ${bioBadge}
          </td>
          <td class="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
            ${!todayIn ? `<button data-mark-absent="${this.escapeHtml(emp.nip)}" title="Catat Izin/Sakit/Cuti/Dinas" class="px-2.5 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-xs font-bold transition-all border border-amber-500/30">📝 Izin/Sakit</button>` : ''}
            <button data-upload-photo="${this.escapeHtml(emp.nip)}" title="Upload / Ganti Foto Wajah" class="px-2.5 py-1.5 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 text-xs font-bold transition-all border border-indigo-500/30">
              📁 Foto
            </button>
            <button data-delete-employee="${this.escapeHtml(emp.nip)}" class="px-2.5 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-xs font-bold transition-all border border-rose-500/30">
              🗑️ Hapus
            </button>
          </td>
        </tr>
      `;
    }).join('');

  },

  async deleteEmployeeByNip(nip) {
    const index = this.employees.findIndex((e) => e.nip === nip);
    if (index === -1) return;
    const emp = this.employees[index];

    if (await PLNDialog.confirm(`Yakin ingin menghapus pegawai "${emp.name}" (NIP: ${emp.nip}) dari database?`, { title: 'Hapus Pegawai', confirmText: 'Ya, Hapus' })) {
      this.employees.splice(index, 1);
      this.saveEmployees({ action: 'delete_employee', nip });
      this.renderEmployeesTable();
      this.renderStats();
    }
  },

  // ── MODAL REGISTRASI WEBCAM ──
  openRegisterModal() {
    document.getElementById('modalRegister').classList.remove('hidden');
    this.startRegCamera();
  },

  closeRegisterModal() {
    document.getElementById('modalRegister').classList.add('hidden');
    if (this.regStream) {
      this.regStream.getTracks().forEach((t) => t.stop());
      this.regStream = null;
    }
    const regVideo = document.getElementById('regVideo');
    if (regVideo) regVideo.srcObject = null;
    this.retakeRegFace();
    document.getElementById('formRegister').reset();
  },

  async startRegCamera() {
    const video = document.getElementById('regVideo');
    if (!video) return;

    try {
      this.regStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: false
      });
      video.srcObject = this.regStream;
      video.onloadedmetadata = () => {
        video.play().catch(() => {});
      };
    } catch (e) {
      console.warn('Gagal membuka webcam registrasi:', e);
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

    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;

    const canvas = document.createElement('canvas');
    canvas.width = vw;
    canvas.height = vh;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, vw, vh);

    const photoUrl = canvas.toDataURL('image/jpeg', 0.9);
    preview.src = photoUrl;
    preview.classList.add('-scale-x-100');
    preview.classList.remove('hidden');
    video.classList.add('hidden');

    if (badge) {
      badge.textContent = '⏳ Mengekstrak Biometrik AI Neural 128D...';
      badge.className = 'text-xs font-bold text-amber-400 mt-2';
    }

    document.getElementById('btnRegCapture').classList.add('hidden');
    const btnUpload = document.getElementById('btnRegUpload');
    if (btnUpload) btnUpload.classList.add('hidden');
    document.getElementById('btnRegRetake').classList.remove('hidden');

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
      badge.textContent = '✓ Wajah & Biometrik AI Neural 128D Terverifikasi!';
      badge.className = 'text-xs font-bold text-emerald-400 mt-2';
    }
  },

  retakeRegFace() {
    const video = document.getElementById('regVideo');
    const preview = document.getElementById('regPreview');
    const badge = document.getElementById('regStatusBadge');
    const fileInput = document.getElementById('regPhotoUpload');

    if (preview) {
      preview.classList.add('hidden');
      preview.classList.add('-scale-x-100');
    }
    if (video) video.classList.remove('hidden');
    if (fileInput) fileInput.value = '';
    if (badge) {
      badge.textContent = 'Arahkan wajah pas di dalam kotak kamera atau upload foto';
      badge.className = 'text-xs text-slate-400 mt-2';
    }

    const btnCap = document.getElementById('btnRegCapture');
    const btnUpload = document.getElementById('btnRegUpload');
    const btnRet = document.getElementById('btnRegRetake');
    if (btnCap) btnCap.classList.remove('hidden');
    if (btnUpload) btnUpload.classList.remove('hidden');
    if (btnRet) btnRet.classList.add('hidden');
    this.tempDescriptor = null;
    this.tempPhoto = null;
  },

  async extractPhotoDescriptorFromFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      throw new Error('File harus berupa gambar (JPG, PNG, atau WebP).');
    }

    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
      reader.readAsDataURL(file);
    });

    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Gambar tidak valid atau rusak.'));
      image.src = dataUrl;
    });

    const maxDim = 640;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const photoUrl = canvas.toDataURL('image/jpeg', 0.9);
    const desc = window.faceEngine
      ? await window.faceEngine.extractNeuralDescriptorFromSource(canvas)
      : null;

    return { photoUrl, desc };
  },

  async handleRegPhotoUpload(event) {
    const file = event.target?.files?.[0];
    if (!file) return;

    const video = document.getElementById('regVideo');
    const preview = document.getElementById('regPreview');
    const badge = document.getElementById('regStatusBadge');
    const btnCap = document.getElementById('btnRegCapture');
    const btnUpload = document.getElementById('btnRegUpload');
    const btnRet = document.getElementById('btnRegRetake');

    if (badge) {
      badge.textContent = '⏳ Memproses foto & mengekstrak Biometrik AI Neural 128D...';
      badge.className = 'text-xs font-bold text-amber-400 mt-2';
    }

    try {
      const { photoUrl, desc } = await this.extractPhotoDescriptorFromFile(file);

      if (preview) {
        preview.src = photoUrl;
        preview.classList.remove('-scale-x-100');
        preview.classList.remove('hidden');
      }
      if (video) video.classList.add('hidden');
      if (btnCap) btnCap.classList.add('hidden');
      if (btnUpload) btnUpload.classList.add('hidden');
      if (btnRet) btnRet.classList.remove('hidden');

      if (!desc || desc.length !== 128) {
        this.tempDescriptor = null;
        this.tempPhoto = null;
        if (badge) {
          badge.textContent = '⚠️ Wajah tidak terdeteksi jelas pada foto! Klik "Foto Ulang" & pilih foto lain.';
          badge.className = 'text-xs font-bold text-rose-400 mt-2';
        }
        return;
      }

      this.tempDescriptor = desc;
      this.tempPhoto = photoUrl;
      if (badge) {
        badge.textContent = '✓ Foto & Biometrik AI Neural 128D Terverifikasi!';
        badge.className = 'text-xs font-bold text-emerald-400 mt-2';
      }
    } catch (err) {
      this.tempDescriptor = null;
      this.tempPhoto = null;
      if (badge) {
        badge.textContent = `⚠️ ${err.message || 'Gagal memproses foto.'}`;
        badge.className = 'text-xs font-bold text-rose-400 mt-2';
      }
    } finally {
      if (event.target) event.target.value = '';
    }
  },

  triggerEmployeePhotoUpload(nip) {
    this.pendingPhotoUploadNip = nip;
    const input = document.getElementById('empQuickPhotoUpload');
    if (input) {
      input.value = '';
      input.click();
    }
  },

  async handleEmployeeQuickPhotoUpload(event) {
    const file = event.target?.files?.[0];
    const nip = this.pendingPhotoUploadNip;
    this.pendingPhotoUploadNip = null;
    if (!file || !nip) return;

    const empIndex = this.employees.findIndex((e) => e.nip === nip);
    if (empIndex === -1) return;

    try {
      const { photoUrl, desc } = await this.extractPhotoDescriptorFromFile(file);
      if (!desc || desc.length !== 128) {
        PLNDialog.alert('Wajah tidak terdeteksi jelas pada foto! Gunakan foto wajah yang menghadap depan dengan pencahayaan cukup.', { type: 'warning' });
        return;
      }

      const updatedEmp = Object.assign({}, this.employees[empIndex], {
        photo: photoUrl,
        faceDescriptor: desc,
        descVersion: 5
      });
      this.employees[empIndex] = updatedEmp;
      this.saveEmployees({ action: 'upsert_employee', employee: updatedEmp });
      this.renderEmployeesTable();
      PLNDialog.alert(`Foto wajah "${updatedEmp.name}" berhasil diperbarui & terverifikasi AI 128D!`, { title: 'Foto Diperbarui', type: 'success' });
    } catch (err) {
      PLNDialog.alert(err.message || 'Gagal mengunggah foto pegawai.', { type: 'error' });
    } finally {
      if (event.target) event.target.value = '';
    }
  },

  // ── MODAL STATUS TIDAK HADIR (IZIN / SAKIT / CUTI / DINAS) ──
  getAbsentStatusBadgeClass(status) {
    const s = String(status || '').trim();
    if (s === 'Sakit') return 'bg-purple-500/20 text-purple-300 border border-purple-500/30';
    if (s === 'Cuti') return 'bg-amber-500/20 text-amber-300 border border-amber-500/30';
    if (s === 'Dinas') return 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30';
    return 'bg-blue-500/20 text-blue-300 border border-blue-500/30';
  },

  viewAttachment(idx) {
    const rec = this.records[idx];
    if (!rec || !rec.attachment) {
      PLNDialog.alert('Lampiran surat tidak ditemukan.', { type: 'warning' });
      return;
    }
    const win = window.open();
    if (win) {
      const title = this.escapeHtml(rec.attachmentName || `Surat_${rec.name}_${rec.date}`);
      const isPdf = rec.attachmentType === 'application/pdf' || rec.attachment.startsWith('data:application/pdf');
      win.document.write(`<!DOCTYPE html><html><head><title>${title}</title></head><body style="margin:0;background:#0f172a;display:flex;justify-content:center;align-items:center;min-height:100vh;">${
        isPdf
          ? `<iframe src="${rec.attachment}" style="width:100%;height:100vh;border:0;"></iframe>`
          : `<img src="${rec.attachment}" style="max-width:100%;max-height:100vh;object-fit:contain;" />`
      }</body></html>`);
      win.document.close();
      return;
    }
    const link = document.createElement('a');
    link.href = rec.attachment;
    link.download = rec.attachmentName || `surat-${rec.nip || 'pegawai'}-${rec.date}`;
    link.click();
  },

  openAbsentModal(preselectedNip = '') {
    const modal = document.getElementById('modalAbsent');
    const select = document.getElementById('absentEmpNip');
    const dateInput = document.getElementById('absentDate');
    const noteInput = document.getElementById('absentNote');

    if (select) {
      const options = this.employees
        .slice()
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'id'))
        .map((emp) => `<option value="${this.escapeHtml(emp.nip)}">${this.escapeHtml(emp.name)} (${this.escapeHtml(emp.nip)})</option>`)
        .join('');
      select.innerHTML = `<option value="">-- Pilih Pegawai --</option>${options}`;
      if (preselectedNip) select.value = preselectedNip;
    }

    if (dateInput) dateInput.value = this.getTodayString();
    if (noteInput) noteInput.value = '';
    const defaultRadio = document.querySelector('input[name="absentStatus"][value="Izin"]');
    if (defaultRadio) defaultRadio.checked = true;

    if (modal) modal.classList.remove('hidden');
  },

  closeAbsentModal() {
    const modal = document.getElementById('modalAbsent');
    if (modal) modal.classList.add('hidden');
    const form = document.getElementById('formAbsent');
    if (form) form.reset();
  },

  submitAbsentForm(e) {
    e.preventDefault();
    const nip = document.getElementById('absentEmpNip')?.value || '';
    const date = document.getElementById('absentDate')?.value || '';
    const status = document.querySelector('input[name="absentStatus"]:checked')?.value || 'Izin';
    const note = (document.getElementById('absentNote')?.value || '').trim();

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

    const existingAbsentIdx = this.records.findIndex(
      (r) => r.date === date && r.mode === 'ABSENT' && this.isRecordForEmployee(r, emp)
    );
    if (existingAbsentIdx !== -1) {
      const [removed] = this.records.splice(existingAbsentIdx, 1);
      this.saveRecords({ action: 'delete_record', recordId: removed.id, record: removed });
    }

    const nowTime = new Date().toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).replace(/\./g, ':');

    const newRecord = {
      id: `abs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      nip: emp.nip,
      name: emp.name,
      department: emp.department || 'PLN PUSHARLIS',
      mode: 'ABSENT',
      date,
      time: nowTime,
      status,
      note,
      confidence: '-',
      snapshot: emp.photo || ''
    };

    this.records.unshift(newRecord);
    this.saveRecords({ action: 'add_record', record: newRecord });
    this.renderStats();
    this.renderEmployeesTable();
    this.renderRecordsTable();

    PLNDialog.alert(`Status "${status}" untuk "${emp.name}" pada tanggal ${date} berhasil disimpan!`, { title: 'Status Disimpan', type: 'success' });
    this.closeAbsentModal();
  },

  submitRegister(e) {
    e.preventDefault();
    const name = document.getElementById('regName').value.trim();

    if (!name) {
      PLNDialog.alert('Nama pegawai wajib diisi!', { type: 'warning' });
      return;
    }

    if (!this.tempDescriptor || !this.tempPhoto) {
      PLNDialog.alert('Wajah belum terverifikasi AI! Silakan tekan "Ambil Foto Biometrik" atau "Upload Foto" (atau "Foto Ulang" jika wajah tidak terdeteksi).', { type: 'warning' });
      return;
    }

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

    this.employees.unshift(newEmp);
    this.saveEmployees({ action: 'upsert_employee', employee: newEmp });
    this.renderStats();
    this.renderEmployeesTable();

    PLNDialog.alert(`Pegawai "${name}" berhasil didaftarkan ke sistem Face ID!`, { title: 'Pendaftaran Berhasil', type: 'success' });
    this.closeRegisterModal();
  },

  // ── MANAJEMEN LOG PRESENSI DENGAN FILTER TANGGAL ──
  setDatePreset(type) {
    const startInput = document.getElementById('filterStartDate');
    const endInput = document.getElementById('filterEndDate');
    const now = new Date();
    const todayStr = this.getTodayString(now);

    if (type === 'today') {
      if (startInput) startInput.value = todayStr;
      if (endInput) endInput.value = todayStr;
    } else if (type === '7days') {
      const past = new Date();
      past.setDate(past.getDate() - 6);
      if (startInput) startInput.value = this.getTodayString(past);
      if (endInput) endInput.value = todayStr;
    } else if (type === 'month') {
      const year = now.getFullYear();
      const month = String(now.getMonth() + 1).padStart(2, '0');
      if (startInput) startInput.value = `${year}-${month}-01`;
      if (endInput) endInput.value = todayStr;
    } else if (type === 'all') {
      if (startInput) startInput.value = '';
      if (endInput) endInput.value = '';
    }
    this.renderRecordsTable();
  },

  getFilteredRecords() {
    const filterMode = document.getElementById('filterMode')?.value || 'ALL';
    const startDate = document.getElementById('filterStartDate')?.value || '';
    const endDate = document.getElementById('filterEndDate')?.value || '';

    return this.records.filter((r) => {
      // 1. Filter Mode (IN / OUT / ALL)
      if (filterMode !== 'ALL' && r.mode !== filterMode) return false;

      // 2. Filter Rentang Tanggal (YYYY-MM-DD)
      if (startDate && r.date < startDate) return false;
      if (endDate && r.date > endDate) return false;

      return true;
    });
  },

  renderRecordsTable() {
    const tbody = document.getElementById('adminRecordsTable');
    if (!tbody) return;

    const filtered = this.getFilteredRecords();
    const labelResult = document.getElementById('filterResultLabel');
    if (labelResult) {
      labelResult.textContent = `Menampilkan ${filtered.length} dari ${this.records.length} data`;
    }

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="text-center py-8 text-slate-400 text-xs font-semibold">Tidak ada riwayat presensi yang sesuai dengan rentang tanggal dan filter ini.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((rec) => {
      const isLate = rec.status === 'Terlambat';
      const isOut = rec.mode === 'OUT';
      const isAbsentMode = rec.mode === 'ABSENT';
      const origIdx = this.records.indexOf(rec);

      let modeBadge = '<span class="px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-400 border border-cyan-500/30">⚡ MASUK</span>';
      if (isOut) {
        modeBadge = '<span class="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-400 border border-amber-500/30">🚪 PULANG</span>';
      } else if (isAbsentMode) {
        modeBadge = '<span class="px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">📝 TIDAK HADIR</span>';
      }

      const statusBadgeCls = isAbsentMode
        ? this.getAbsentStatusBadgeClass(rec.status)
        : (isLate ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30' : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30');

      const empPhoto = rec.snapshot || this.employees.find((e) => this.isRecordForEmployee(rec, e))?.photo || 'assets/img/pln-logo.png';
      const timeText = isAbsentMode ? '-' : `${this.escapeHtml(rec.time)} WIB`;
      const confText = isAbsentMode || rec.confidence === '-' || rec.confidence == null ? 'Manual' : `${this.escapeHtml(rec.confidence)}%`;

      return `
        <tr class="hover:bg-slate-800/40 transition-colors">
          <td class="py-2.5 px-4">
            <img src="${this.escapeHtml(empPhoto)}" class="w-10 h-10 rounded-xl object-cover border border-slate-700 shadow-sm" />
          </td>
          <td class="py-2.5 px-4 font-bold text-white text-xs sm:text-sm">
            <div>${this.escapeHtml(rec.name)}</div>
            <div class="text-[10px] font-mono text-slate-400">${this.escapeHtml(rec.nip)}</div>
          </td>
          <td class="py-2.5 px-4 text-xs font-black">
            ${modeBadge}
          </td>
          <td class="py-2.5 px-4 font-mono text-xs text-white">
            ${timeText}
          </td>
          <td class="py-2.5 px-4 text-xs text-slate-400 font-mono">
            ${this.escapeHtml(rec.date)}
          </td>
          <td class="py-2.5 px-4 text-xs">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${statusBadgeCls}">
              ${this.escapeHtml(rec.status)}
            </span>
            ${rec.note ? `<div class="text-[10px] text-slate-400 mt-0.5 max-w-[180px] truncate" title="${this.escapeHtml(rec.note)}">${this.escapeHtml(rec.note)}</div>` : ''}
            ${typeof rec.distanceMeters === 'number' ? `<div class="text-[10px] text-cyan-300 font-mono mt-0.5">📍 ${this.escapeHtml(rec.distanceMeters)} m dari kantor</div>` : ''}
            ${rec.attachment ? `<button type="button" onclick="AdminApp.viewAttachment(${origIdx})" class="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/30 text-[10px] font-bold transition-all">📎 ${this.escapeHtml(rec.attachmentName || 'Lihat Surat')}</button>` : ''}
          </td>
          <td class="py-2.5 px-4 text-xs text-slate-400 font-mono">
            ${confText}
          </td>
          <td class="py-2.5 px-4 text-right">
            <button data-delete-record-id="${this.escapeHtml(rec.id)}" data-delete-record-index="${origIdx}" class="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-xs font-bold transition-all border border-rose-500/30">
              ✕
            </button>
          </td>
        </tr>
      `;
    }).join('');

    tbody.onclick = (event) => {
      const button = event.target.closest('[data-delete-record-index]');
      if (!button) return;
      const recordId = button.getAttribute('data-delete-record-id');
      const recordIndex = Number(button.getAttribute('data-delete-record-index'));
      this.deleteRecord(recordId || recordIndex, recordIndex);
    };
  },

  filterRecords() {
    this.renderRecordsTable();
  },

  async deleteRecord(recIdOrIdx, fallbackIdx) {
    let idx = -1;
    if (typeof recIdOrIdx === 'string') {
      idx = this.records.findIndex((r) => r.id === recIdOrIdx);
    }
    if (idx === -1 && typeof fallbackIdx === 'number' && fallbackIdx >= 0 && fallbackIdx < this.records.length) {
      idx = fallbackIdx;
    } else if (idx === -1 && typeof recIdOrIdx === 'number') {
      idx = recIdOrIdx;
    }
    if (idx === -1) return;

    if (await PLNDialog.confirm('Hapus baris catatan presensi ini?', { title: 'Hapus Catatan', confirmText: 'Ya, Hapus' })) {
      const [deletedRecord] = this.records.splice(idx, 1);
      this.saveRecords({ action: 'delete_record', recordId: deletedRecord.id, record: deletedRecord });
      this.renderRecordsTable();
      this.renderStats();
    }
  },

  async clearRecords() {
    if (await PLNDialog.confirm('Peringatan: Yakin ingin menghapus SELURUH riwayat presensi yang tersimpan?', { title: 'Hapus Semua Riwayat', confirmText: 'Ya, Hapus Semua' })) {
      this.records = [];
      this.saveRecords({ action: 'clear_records' });
      this.renderRecordsTable();
      this.renderStats();
    }
  },

  // Export Excel (.xlsx) rapi & terformat sesuai rentang tanggal & mode yang sedang difilter
  exportCSV() {
    const targetRecords = this.getFilteredRecords();

    if (targetRecords.length === 0) {
      PLNDialog.alert('Tidak ada data riwayat presensi yang sesuai dengan filter tanggal yang dipilih untuk diekspor!', { type: 'warning' });
      return;
    }

    const startDate = document.getElementById('filterStartDate')?.value || '';
    const endDate = document.getElementById('filterEndDate')?.value || '';
    const filterMode = document.getElementById('filterMode')?.value || 'ALL';

    if (window.PLNExcelExport && window.PLNExcelExport.exportAttendanceExcel) {
      window.PLNExcelExport.exportAttendanceExcel({
        records: targetRecords,
        employees: this.employees,
        startDate,
        endDate,
        filterMode,
        filenamePrefix: 'rekap_presensi_pusharlis'
      });
      return;
    }

    PLNDialog.alert('Modul Export Excel sedang dimuat, silakan coba sesaat lagi.', { type: 'info' });
  },

  // ── CETAK LAPORAN RESMI SDM / PDF (Kop Surat Resmi PLN PUSHARLIS) ──
  printOfficialReport() {
    const targetRecords = this.getFilteredRecords();

    if (targetRecords.length === 0) {
      PLNDialog.alert('Tidak ada data riwayat presensi yang sesuai dengan filter tanggal yang dipilih untuk dicetak!', { type: 'warning' });
      return;
    }

    const startDate = document.getElementById('filterStartDate')?.value || 'Semua Tanggal';
    const endDate = document.getElementById('filterEndDate')?.value || 'Semua Tanggal';
    const filterMode = document.getElementById('filterMode')?.value || 'SEMUA (IN & OUT)';

    const printWin = window.open('', '_blank', 'width=1000,height=800');
    if (!printWin) {
      PLNDialog.alert('Browser memblokir pop-up jendela cetak. Mohon izinkan pop-up untuk situs ini.', { type: 'warning' });
      return;
    }

    const todayStr = new Date().toLocaleDateString('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });

    const rowsHtml = targetRecords.map((r, i) => {
      const isAbsentMode = r.mode === 'ABSENT';
      const modeLabel = r.mode === 'IN' ? 'Masuk (IN)' : (isAbsentMode ? 'Tidak Hadir' : 'Pulang (OUT)');
      const statusColor = r.status === 'Tepat Waktu'
        ? '#059669'
        : (r.status === 'Terlambat' ? '#d97706' : (isAbsentMode ? '#7c3aed' : '#2563eb'));
      const statusDisplay = isAbsentMode && r.note ? `${this.escapeHtml(r.status)} (${this.escapeHtml(r.note)})` : this.escapeHtml(r.status);
      const timeDisplay = isAbsentMode ? '-' : `${this.escapeHtml(r.time)} WIB`;
      const confDisplay = isAbsentMode || r.confidence === '-' || r.confidence == null ? '-' : `${this.escapeHtml(r.confidence)}%`;
      return `
        <tr style="border-bottom: 1px solid #e2e8f0; font-size: 11px;">
          <td style="padding: 6px 8px; text-align: center;">${i + 1}</td>
          <td style="padding: 6px 8px; font-weight: bold;">${this.escapeHtml(r.name)}</td>
          <td style="padding: 6px 8px; font-family: monospace;">${this.escapeHtml(r.nip)}</td>
          <td style="padding: 6px 8px;">${this.escapeHtml(r.department || 'PLN PUSHARLIS')}</td>
          <td style="padding: 6px 8px; text-align: center; font-weight: bold;">${modeLabel}</td>
          <td style="padding: 6px 8px; text-align: center; font-family: monospace;">${timeDisplay}</td>
          <td style="padding: 6px 8px; text-align: center;">${this.escapeHtml(r.date)}</td>
          <td style="padding: 6px 8px; text-align: center; font-weight: bold; color: ${statusColor};">${statusDisplay}</td>
          <td style="padding: 6px 8px; text-align: center;">${confDisplay}</td>
        </tr>
      `;
    }).join('');

    // Hitung ringkasan
    const totalIn = targetRecords.filter(r => r.mode === 'IN').length;
    const totalOut = targetRecords.filter(r => r.mode === 'OUT').length;
    const totalLate = targetRecords.filter(r => r.mode === 'IN' && r.status === 'Terlambat').length;
    const totalOnTime = targetRecords.filter(r => r.mode === 'IN' && r.status === 'Tepat Waktu').length;
    const totalAbsentStatus = targetRecords.filter(r => r.mode === 'ABSENT').length;

    const htmlContent = `
      <!DOCTYPE html>
      <html lang="id">
      <head>
        <meta charset="UTF-8">
        <title>Laporan Rekapitulasi Presensi - PT PLN (Persero) PUSHARLIS</title>
        <style>
          @page {
            size: A4 portrait;
            margin: 15mm 15mm 15mm 15mm;
          }
          body {
            font-family: Arial, Helvetica, sans-serif;
            color: #0f172a;
            margin: 0;
            padding: 20px;
            background: #ffffff;
          }
          .header-table {
            width: 100%;
            border-bottom: 3px double #007799;
            padding-bottom: 12px;
            margin-bottom: 16px;
          }
          .title-text {
            text-align: center;
          }
          .title-text h1 {
            font-size: 16px;
            margin: 0;
            color: #004d66;
            text-transform: uppercase;
            letter-spacing: 0.5px;
          }
          .title-text h2 {
            font-size: 14px;
            margin: 4px 0 0 0;
            color: #0f172a;
          }
          .title-text p {
            font-size: 10px;
            color: #64748b;
            margin: 4px 0 0 0;
          }
          .meta-table {
            width: 100%;
            font-size: 11px;
            margin-bottom: 14px;
          }
          .meta-table td {
            padding: 3px 0;
          }
          .summary-boxes {
            display: flex;
            gap: 10px;
            margin-bottom: 16px;
          }
          .summary-box {
            flex: 1;
            padding: 8px 10px;
            border: 1px solid #cbd5e1;
            border-radius: 6px;
            background: #f8fafc;
            font-size: 11px;
          }
          .summary-box strong {
            display: block;
            font-size: 14px;
            color: #007799;
            margin-top: 2px;
          }
          table.data-table {
            width: 100%;
            border-collapse: collapse;
            font-size: 11px;
            margin-bottom: 24px;
          }
          table.data-table th {
            background-color: #007799;
            color: #ffffff;
            padding: 8px;
            text-align: center;
            font-size: 10px;
            text-transform: uppercase;
            border: 1px solid #005a73;
          }
          table.data-table td {
            border: 1px solid #cbd5e1;
          }
          .signature-section {
            width: 100%;
            margin-top: 30px;
            page-break-inside: avoid;
          }
          .signature-section td {
            vertical-align: top;
            width: 50%;
            text-align: center;
            font-size: 11px;
          }
          .signature-space {
            height: 70px;
          }
          @media print {
            .no-print { display: none; }
            body { padding: 0; }
          }
        </style>
      </head>
      <body>

        <!-- Tombol Aksi Jendela Cetak -->
        <div class="no-print" style="margin-bottom: 20px; text-align: right; background: #f1f5f9; padding: 10px; border-radius: 8px; border: 1px solid #cbd5e1;">
          <span style="font-size: 12px; margin-right: 15px; font-weight: bold; color: #475569;">Siap Cetak / Simpan sebagai PDF:</span>
          <button onclick="window.print()" style="padding: 8px 16px; background: #007799; color: white; border: none; border-radius: 6px; font-weight: bold; cursor: pointer;">
            🖨️ Cetak Dokumen / Simpan PDF
          </button>
          <button onclick="window.close()" style="padding: 8px 14px; background: #64748b; color: white; border: none; border-radius: 6px; font-weight: bold; cursor: pointer; margin-left: 8px;">
            Tutup
          </button>
        </div>

        <!-- KOP SURAT RESMI PLN PUSHARLIS -->
        <table class="header-table">
          <tr>
            <td style="width: 75px; text-align: left; vertical-align: middle;">
              <img src="${new URL('assets/img/pln-logo.png?v=2', window.location.href).href}" style="width: 55px; height: auto;" alt="Logo PLN" />
            </td>
            <td class="title-text" style="vertical-align: middle;">
              <h1>PT PLN (PERSERO)</h1>
              <h2>PUSAT PEMELIHARAAN KETENAGALISTRIKAN (PUSHARLIS)</h2>
              <p>Jl. Banten No. 10, Bandung, Jawa Barat | Sistem Presensi Wajah Biometrik (Face ID)</p>
            </td>
            <td style="width: 75px; text-align: right; font-size: 9px; color: #64748b; vertical-align: top;">
              <strong>KODE FORMULIR:</strong><br/>PLN-PSH-SDM-04
            </td>
          </tr>
        </table>

        <!-- JUDUL LAPORAN & PERIODE -->
        <div style="text-align: center; margin-bottom: 14px;">
          <h3 style="margin: 0; font-size: 13px; text-transform: uppercase; text-decoration: underline;">
            LAPORAN REKAPITULASI PRESENSI BIOMETRIK PEGAWAI
          </h3>
          <div style="font-size: 11px; color: #475569; margin-top: 4px;">
            Periode: <strong>${this.escapeHtml(startDate)}</strong> s/d <strong>${this.escapeHtml(endDate)}</strong> | Filter Mode: <strong>${this.escapeHtml(filterMode)}</strong>
          </div>
        </div>

        <!-- KOTAK RINGKASAN DATA -->
        <div class="summary-boxes">
          <div class="summary-box">
            Total Log Presensi:
            <strong>${targetRecords.length} Log</strong>
          </div>
          <div class="summary-box">
            Presensi Masuk (IN):
            <strong>${totalIn} Log</strong>
          </div>
          <div class="summary-box">
            Presensi Pulang (OUT):
            <strong>${totalOut} Log</strong>
          </div>
          <div class="summary-box">
            Tepat Waktu:
            <strong style="color: #059669;">${totalOnTime} Pegawai</strong>
          </div>
          <div class="summary-box">
            Terlambat Masuk:
            <strong style="color: #d97706;">${totalLate} Pegawai</strong>
          </div>
          <div class="summary-box">
            Tidak Hadir (Izin/Sakit/Cuti/Dinas):
            <strong style="color: #7c3aed;">${totalAbsentStatus} Log</strong>
          </div>
        </div>

        <!-- TABEL RINCIAN KEHADIRAN -->
        <table class="data-table">
          <thead>
            <tr>
              <th style="width: 30px;">No</th>
              <th>Nama Lengkap</th>
              <th style="width: 80px;">NIP</th>
              <th>Unit / Bidang</th>
              <th style="width: 85px;">Presensi</th>
              <th style="width: 70px;">Waktu</th>
              <th style="width: 75px;">Tanggal</th>
              <th style="width: 85px;">Status</th>
              <th style="width: 50px;">Akurasi</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>

        <!-- BAGIAN TANDA TANGAN RESMI SDM & ATASAN -->
        <table class="signature-section">
          <tr>
            <td>
              Mengetahui,<br/>
              <strong>Manager Bagian Keuangan & Umum / SDM</strong>
              <div class="signature-space"></div>
              <u>( ........................................................... )</u><br/>
              NIP. ...................................................
            </td>
            <td>
              Bandung, ${todayStr}<br/>
              <strong>Petugas Administrator Presensi (Face ID)</strong>
              <div class="signature-space"></div>
              <u>( ........................................................... )</u><br/>
              NIP. ...................................................
            </td>
          </tr>
        </table>

      </body>
      </html>
    `;

    printWin.document.open();
    printWin.document.write(htmlContent);
    printWin.document.close();
  }
};

window.AdminApp = AdminApp;
document.addEventListener('DOMContentLoaded', () => AdminApp.init());
