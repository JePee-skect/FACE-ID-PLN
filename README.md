# ⚡ PLN PUSHARLIS - Face ID Presensi (E-Absensi)

Aplikasi Web Presensi Biometrik Wajah Cerdas bertema **PT PLN (Persero) - Pusat Pemeliharaan Ketenagalistrikan (PUSHARLIS)** dengan mode sederhana **IN (Masuk)** & **OUT (Pulang)**.

---

## 🌟 Fitur Utama
- **Mode Sederhana IN / OUT**: Tombol besar yang jelas untuk beralih antara Absen Masuk dan Absen Pulang.
- **Biometrik AI & Liveness Anti-Spoofing**: Mendeteksi wajah secara real-time dan mencegah kecurangan menggunakan foto cetak atau layar HP.
- **Sambutan Suara Bahasa Indonesia**: Mengumumkan nama pegawai saat absen masuk/pulang berhasil.
- **Pendaftaran Pegawai Baru**: Ambil foto wajah via webcam langsung dan simpan NIP/Bidang.
- **Unduh Laporan Excel / CSV**: Ekspor riwayat presensi harian langsung ke file CSV.
- **Ringan & Cepat (Zero-Dependency)**: Berjalan langsung dengan Node.js standar.

---

## 🚀 Cara Menjalankan
Cukup klik ganda (double-click) file:
```
start.bat
```
Browser akan otomatis terbuka dan memuat aplikasi di:
```
http://localhost:3001
```

### Konfigurasi Login Admin

Password admin tidak disimpan di JavaScript. Atur environment variable `PLN_ADMIN_PASSWORD` pada proses Node.js lokal dan pada environment PHP hosting sebelum memakai login admin. Username dapat diatur melalui `PLN_ADMIN_USERNAME` dan default-nya `admin`. Login ditolak jika password belum dikonfigurasi.

Pada Hostinger, jika environment variable PHP tidak tersedia, letakkan file `password.env` satu folder di atas folder yang berisi `auth.php` (jika `auth.php` berada di `public_html`, letakkan `password.env` sejajar dengan folder `public_html`, di luar web root). Isinya:

```dotenv
PLN_ADMIN_PASSWORD=GANTI_DENGAN_PASSWORD_RAHASIA
```

File `password.env` dan konfigurasi PHP lama `pln-admin-config.php` tidak termasuk repository. Jangan meletakkan file rahasia di `public_html`, menyimpan password di JavaScript/HTML, atau mengunggah password ke repository.

### Privasi Data Biometrik

Kiosk hanya mengirim descriptor wajah yang sedang dipindai ke `match.php`; pencocokan terhadap descriptor pegawai dilakukan di server. Endpoint sinkronisasi untuk kiosk hanya mengirim data pegawai non-biometrik dan catatan tanpa foto snapshot. Data biometrik lengkap hanya dikirim ke halaman admin setelah sesi admin terautentikasi.

Jika menggunakan Apache, `.htaccess` memblokir akses langsung ke `face_id_db.json` dan folder `data/`. Server Node.js juga memblokir akses langsung ke lokasi tersebut. Pastikan aturan `.htaccess` aktif di hosting dan jangan memindahkan database ke lokasi yang dapat diunduh publik.
