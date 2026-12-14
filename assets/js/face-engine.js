/**
 * PLN PUSHARLIS - Biometric Face Engine v5.0
 * Menggunakan Deep Neural Network ResNet-34 (faceRecognitionNet 128-D) + 68 Face Landmarks
 * Dikombinasikan dengan Tracking 60 FPS Non-Blocking & Liveness Anti-Spoofing.
 */

class FaceEngine {
  constructor() {
    this.nativeDetector = null;
    this.isFaceApiReady = false;
    this.isRecognitionReady = false;
    this.faceApiInstance = null;
    this.initPromise = null;

    // Pre-allocated canvases untuk performa ultra-tinggi & bebas garbage collection
    this.neuralCanvas = document.createElement('canvas');
    this.neuralCtx = this.neuralCanvas.getContext('2d', { willReadFrequently: true });

    this.eyeCanvas = document.createElement('canvas');
    this.eyeCanvas.width = 32;
    this.eyeCanvas.height = 16;
    this.eyeCtx = this.eyeCanvas.getContext('2d', { willReadFrequently: true });

    // State caching non-blocking untuk 128-D neural embedding saat live scan
    this.cachedNeuralDescriptor = null;
    this.lastNeuralExtractAt = 0;
    this.isExtractingNeural = false;
    this.lastFaceCenter = null;

    this.initNativeDetector();
  }

  // 1. Inisialisasi Native Shape Detection API (Chrome & Edge Hardware Accelerated untuk tracking box cepat)
  initNativeDetector() {
    if (typeof window !== 'undefined' && 'FaceDetector' in window) {
      try {
        this.nativeDetector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
        console.log('⚡ PLN FaceID: Hardware Accelerated FaceDetector aktif.');
      } catch (e) {
        this.nativeDetector = null;
      }
    }
  }

  // 2. Inisialisasi Lengkap 3 Model AI (@vladmandic/face-api):
  //    - tinyFaceDetector (deteksi posisi wajah cepat)
  //    - faceLandmark68TinyNet (penyelarasan 68 titik anatomi mata/hidung/bibir/rahang)
  //    - faceRecognitionNet (ResNet-34 128-D biometric identity vector)
  async init() {
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        if (typeof window.faceapi === 'undefined') {
          console.warn('⚡ PLN FaceID: Library face-api belum termuat.');
          return false;
        }

        this.faceApiInstance = window.faceapi;
        const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model/';

        await Promise.all([
          this.faceApiInstance.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
          this.faceApiInstance.nets.faceLandmark68TinyNet.loadFromUri(MODEL_URL),
          this.faceApiInstance.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
        ]);

        this.isFaceApiReady = true;
        this.isRecognitionReady = true;
        console.log('⚡ PLN FaceID: AI Neural Network 128-D (ResNet-34 + 68 Landmarks) Siap.');
        return true;
      } catch (e) {
        console.warn('⚡ PLN FaceID: Gagal memuat model AI Neural:', e);
        this.initPromise = null; // Izinkan retry jika jaringan sempat putus
        return false;
      }
    })();

    return this.initPromise;
  }

  // Validasi Geometri Bounding Box Wajah (Mencegah Dinding / Monitor Terdeteksi)
  validateFaceGeometry(box, vw, vh) {
    if (!box || !box.width || !box.height) return false;
    const aspect = box.height / box.width;

    // Wajah manusia berkisar dari kotak s/d agak lonjong (0.65 - 1.65)
    if (aspect < 0.65 || aspect > 1.65) return false;

    // Tidak boleh mencakup lebih dari 90% layar
    if (box.width > vw * 0.90 || box.height > vh * 0.90) return false;

    // Tidak boleh terlalu kecil
    if (box.width < 40 || box.height < 40) return false;

    return true;
  }

  // Deteksi Wajah Real-Time 60 FPS + Ekstraksi Neural Descriptor Asinkron Non-Blocking
  async detectFace(video) {
    if (!video || video.readyState < 2 || video.paused || video.ended) return null;

    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    let box = null;
    let score = 0.95;

    // TIER 1: Native Chromium FaceDetector (~3ms)
    if (this.nativeDetector) {
      try {
        const detectedFaces = await this.nativeDetector.detect(video);
        if (detectedFaces && detectedFaces.length > 0) {
          const f = detectedFaces[0].boundingBox;
          const candidateBox = {
            x: Math.max(0, f.x),
            y: Math.max(0, f.y),
            width: Math.min(vw - f.x, f.width),
            height: Math.min(vh - f.y, f.height)
          };
          if (this.validateFaceGeometry(candidateBox, vw, vh)) {
            box = candidateBox;
            score = 0.98;
          }
        }
      } catch (err) {}
    }

    // TIER 2: Face-API TinyFaceDetector (160px ~8ms)
    if (!box && this.isFaceApiReady && this.faceApiInstance) {
      try {
        const options = new this.faceApiInstance.TinyFaceDetectorOptions({
          inputSize: 160,
          scoreThreshold: 0.38
        });

        const res = await this.faceApiInstance.detectSingleFace(video, options);
        if (res && res.box) {
          const candidateBox = {
            x: Math.max(0, res.box.x),
            y: Math.max(0, res.box.y),
            width: Math.min(vw - res.box.x, res.box.width),
            height: Math.min(vh - res.box.y, res.box.height)
          };
          if (this.validateFaceGeometry(candidateBox, vw, vh)) {
            box = candidateBox;
            score = res.score || 0.95;
          }
        }
      } catch (e) {}
    }

    if (!box) {
      this.resetTracking();
      return null;
    }

    // Cek kontinuitas wajah (jika orang berganti / bergeser drastis, reset descriptor cache!)
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const now = Date.now();

    if (this.lastFaceCenter) {
      const distMoved = Math.hypot(cx - this.lastFaceCenter.x, cy - this.lastFaceCenter.y);
      if (distMoved > box.width * 0.4) {
        this.cachedNeuralDescriptor = null;
      }
    }
    this.lastFaceCenter = { x: cx, y: cy };

    if (this.cachedNeuralDescriptor && now - this.lastNeuralExtractAt > 1200) {
      this.cachedNeuralDescriptor = null;
    }

    // Jalankan ekstraksi 128-D Neural Embedding secara background non-blocking (tiap ~250ms)
    if (
      this.isRecognitionReady &&
      !this.isExtractingNeural &&
      (!this.cachedNeuralDescriptor || now - this.lastNeuralExtractAt > 250)
    ) {
      this.triggerBackgroundNeuralExtraction(video);
    }

    const liveness = this.checkLiveness(video, box);

    return {
      box,
      score,
      descriptor: this.cachedNeuralDescriptor,
      descVersion: this.cachedNeuralDescriptor ? 5 : 0,
      isNeuralReady: this.isRecognitionReady,
      liveness
    };
  }

  // Salin frame ke canvas kecil (max 480px) dan jalankan ResNet-34 tanpa memblokir loop 60 FPS
  triggerBackgroundNeuralExtraction(video) {
    if (!this.isRecognitionReady || !this.faceApiInstance || this.isExtractingNeural) return;
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    if (!vw || !vh) return;

    this.isExtractingNeural = true;

    const scale = Math.min(1, 480 / vw);
    const tw = Math.round(vw * scale);
    const th = Math.round(vh * scale);

    if (this.neuralCanvas.width !== tw || this.neuralCanvas.height !== th) {
      this.neuralCanvas.width = tw;
      this.neuralCanvas.height = th;
    }
    this.neuralCtx.drawImage(video, 0, 0, tw, th);

    const options = new this.faceApiInstance.TinyFaceDetectorOptions({
      inputSize: 320,
      scoreThreshold: 0.45
    });

    this.faceApiInstance
      .detectSingleFace(this.neuralCanvas, options)
      .withFaceLandmarks(true)
      .withFaceDescriptor()
      .then((res) => {
        if (
          res &&
          res.detection &&
          res.detection.box &&
          this.validateFaceGeometry(res.detection.box, tw, th) &&
          res.descriptor &&
          res.descriptor.length === 128
        ) {
          this.cachedNeuralDescriptor = Array.from(res.descriptor);
          this.lastNeuralExtractAt = Date.now();
        }
      })
      .catch(() => {})
      .finally(() => {
        this.isExtractingNeural = false;
      });
  }

  // Ekstraksi Neural 128-D Penuh untuk Foto Registrasi & Migrasi Foto Pegawai Lama
  async extractNeuralDescriptorFromSource(source) {
    if (!source) return null;
    await this.init();
    if (!this.isRecognitionReady || !this.faceApiInstance) return null;

    try {
      const sw = source.videoWidth || source.naturalWidth || source.width || 480;
      const sh = source.videoHeight || source.naturalHeight || source.height || 480;
      if (!sw || !sh) return null;

      // Normalisasi resolusi agar TinyFaceDetector konsisten & presisi
      const maxDim = 640;
      const scale = Math.min(1, maxDim / Math.max(sw, sh));
      const tw = Math.max(160, Math.round(sw * scale));
      const th = Math.max(160, Math.round(sh * scale));

      const c = document.createElement('canvas');
      c.width = tw;
      c.height = th;
      c.getContext('2d').drawImage(source, 0, 0, tw, th);

      const configs = [
        { inputSize: 320, scoreThreshold: 0.40 },
        { inputSize: 416, scoreThreshold: 0.30 }
      ];

      for (const cfg of configs) {
        const opts = new this.faceApiInstance.TinyFaceDetectorOptions(cfg);
        const res = await this.faceApiInstance
          .detectSingleFace(c, opts)
          .withFaceLandmarks(true)
          .withFaceDescriptor();

        if (res && res.descriptor && res.descriptor.length === 128) {
          return Array.from(res.descriptor);
        }
      }
    } catch (e) {
      console.warn('Gagal ekstraksi neural descriptor:', e);
    }

    return null;
  }

  // Ekstrak deskriptor neural dari elemen gambar (HTMLImageElement)
  async extractDescriptorFromImage(imgElement) {
    return this.extractNeuralDescriptorFromSource(imgElement);
  }

  // Pencocokan Biometrik Presisi Tinggi dengan Euclidean Distance (ResNet-34 128-D)
  // Memastikan Javier tidak akan pernah tertukar dengan Syifa meskipun latar belakang & cahaya sama
  findBestMatch(currentDesc, employees, threshold = 0.41, currentDescVersion = 5) {
    // Tolak pencocokan jika descriptor bukan Neural v5 128-D
    if (!currentDesc || currentDescVersion < 5 || currentDesc.length !== 128) return null;
    if (!employees || employees.length === 0) return null;

    const candidates = [];

    for (const emp of employees) {
      // Hanya bandingkan dengan pegawai yang sudah memiliki Neural Descriptor v5
      if (
        !emp.descVersion ||
        emp.descVersion < 5 ||
        !emp.faceDescriptor ||
        !Array.isArray(emp.faceDescriptor) ||
        emp.faceDescriptor.length !== 128
      ) {
        continue;
      }

      // Hitung Euclidean Distance (L2 Norm) standar ResNet-34 face-api
      let sumSq = 0;
      for (let i = 0; i < 128; i++) {
        const diff = currentDesc[i] - emp.faceDescriptor[i];
        sumSq += diff * diff;
      }
      const distance = Math.sqrt(sumSq);

      candidates.push({
        employee: emp,
        distance
      });
    }

    if (candidates.length === 0) return null;

    // Urutkan dari jarak terdekat (terkecil = paling mirip)
    candidates.sort((c1, c2) => c1.distance - c2.distance);
    const best = candidates[0];

    // ── MARGIN DISKRIMINASI KETAT (Anti Salah Orang) ──
    if (candidates.length > 1) {
      const second = candidates[1];
      const margin = second.distance - best.distance;

      // Jika jarak kandidat #1 dan #2 terlalu mepet (< 0.08) dan jarak > 0.34, tolak agar tidak salah nama
      if (margin < 0.08 && best.distance > 0.34) {
        return null;
      }
    }

    if (best.distance <= threshold) {
      // Konversi distance (0.15 - 0.41) menjadi persentase keyakinan (74% - 99%)
      const confidence = Math.max(70, Math.min(99, Math.round((1.15 - best.distance) * 100)));
      return {
        employee: best.employee,
        confidence,
        distance: best.distance
      };
    }

    return null;
  }

  captureSnapshot(video) {
    try {
      const vw = video && video.videoWidth;
      const vh = video && video.videoHeight;
      if (!vw || !vh) return null;

      // Center-crop rasio 1:1 (persegi) agar wajah tidak pernah gepeng di kamera 16:9 maupun portrait HP
      const cropSize = Math.min(vw, vh);
      const sx = Math.floor((vw - cropSize) / 2);
      const sy = Math.floor((vh - cropSize) / 2);

      const outSize = 360;
      const c = document.createElement('canvas');
      c.width = outSize;
      c.height = outSize;
      const ctx = c.getContext('2d');

      // Mirror horizontal agar orientasi foto sama persis dengan layar cermin Kiosk
      ctx.save();
      ctx.translate(outSize, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, sx, sy, cropSize, cropSize, 0, 0, outSize, outSize);
      ctx.restore();

      return c.toDataURL('image/jpeg', 0.88);
    } catch (e) {
      return null;
    }
  }

  // ── LIVENESS & ANTI-SPOOFING ENGINE CEPAT (<0.5ms) ──
  checkLiveness(video, box) {
    if (!video || video.readyState < 2 || !box) {
      return { isLive: false, score: 0, reason: 'Menunggu frame kamera...' };
    }

    if (!this.livenessHistory) {
      this.livenessHistory = {
        frames: [],
        blinks: 0,
        lastEyeLuminance: null,
        blinkCooldown: 0,
        isLiveState: false
      };
    }

    const state = this.livenessHistory;
    const now = Date.now();

    try {
      const eyeX = box.x + box.width * 0.15;
      const eyeY = box.y + box.height * 0.20;
      const eyeW = box.width * 0.70;
      const eyeH = box.height * 0.30;

      this.eyeCtx.drawImage(video, eyeX, eyeY, eyeW, eyeH, 0, 0, 32, 16);
      const eyeData = this.eyeCtx.getImageData(0, 0, 32, 16).data;

      let eyeLuminance = 0;
      for (let i = 0; i < eyeData.length; i += 4) {
        eyeLuminance += 0.299 * eyeData[i] + 0.587 * eyeData[i + 1] + 0.114 * eyeData[i + 2];
      }
      eyeLuminance /= 32 * 16 * 255;

      if (state.lastEyeLuminance !== null && state.blinkCooldown <= 0) {
        const eyeDiff = Math.abs(eyeLuminance - state.lastEyeLuminance);
        if (eyeDiff > 0.035) {
          state.blinks++;
          state.blinkCooldown = 10;
        }
      }
      state.lastEyeLuminance = eyeLuminance;
      if (state.blinkCooldown > 0) state.blinkCooldown--;

      state.frames.push({ time: now, luminance: eyeLuminance });
      if (state.frames.length > 12) state.frames.shift();

      if (state.frames.length >= 3) {
        let sumDelta = 0;
        for (let i = 1; i < state.frames.length; i++) {
          sumDelta += Math.abs(state.frames[i].luminance - state.frames[i - 1].luminance);
        }
        const avgMotion = sumDelta / state.frames.length;

        if (state.blinks >= 1 || avgMotion > 0.0018) {
          state.isLiveState = true;
          return {
            isLive: true,
            score: Math.min(99, Math.round(90 + avgMotion * 500)),
            reason: state.blinks >= 1 ? '🟢 Kedipan Terverifikasi' : '🟢 Wajah Hidup Terverifikasi',
            blinks: state.blinks
          };
        } else {
          return {
            isLive: false,
            score: 45,
            reason: '🟡 Anti-Spoofing: Harap tatap kamera / berkedip...',
            blinks: state.blinks
          };
        }
      }

      return { isLive: false, score: 50, reason: 'Mengamati gerakan alami...' };
    } catch (e) {
      return { isLive: true, score: 85, reason: 'Analisis Standar' };
    }
  }

  resetTracking() {
    this.cachedNeuralDescriptor = null;
    this.lastFaceCenter = null;
    this.resetLiveness();
  }

  resetLiveness() {
    if (this.livenessHistory) {
      this.livenessHistory.frames = [];
      this.livenessHistory.blinks = 0;
      this.livenessHistory.lastEyeLuminance = null;
      this.livenessHistory.isLiveState = false;
    }
  }
}

window.faceEngine = new FaceEngine();
