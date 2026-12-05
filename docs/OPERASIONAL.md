# Operasional Server: Log, Monitoring, dan Konfigurasi Production — WA-AMN

Untuk teknisi. Panduan pengguna: `docs/PANDUAN-ADMIN.md`. Backup: `docs/BACKUP-RESTORE.md`.

## 1. Daftar periksa `.env` production

| Variabel | Nilai production | Alasan |
|---|---|---|
| `NODE_ENV` | `production` | Mengaktifkan peringatan konfigurasi saat start. |
| `TRUST_PROXY` | `1` (satu reverse proxy/tunnel di depan) | Cookie `Secure` saat HTTPS, HSTS, batas login per IP asli. Header proxy hanya dipercaya bila koneksi datang dari loopback/jaringan privat (atur dengan `TRUST_PROXY_FROM`). |
| `DATA_KEY` | 64 karakter hex | Enkripsi data tersimpan. Simpan salinannya terpisah. |
| `BACKUP_COPY_DIR` | folder di disk/mesin lain | Backup tidak hanya di disk yang sama. |
| `WA_PROVIDER` | `watzap` (bawaan) atau `convia` | Hanya API resmi. |
| `LOGIN_USER_MAX_FAILS` | bawaan 100 | Batas gagal login per akun dari alamat asing (lihat §4). |

Saat `NODE_ENV=production`, server mencetak `[config] PERINGATAN ...` bila `DATA_KEY`/`BACKUP_COPY_DIR` kosong atau `TRUST_PROXY=0`. Bila `TRUST_PROXY=0` tetapi permintaan membawa header proxy, log mencetak sekali `[auth] PERINGATAN: permintaan datang lewat proxy/tunnel tetapi TRUST_PROXY=0`.

## 2. Log

- **Docker:** `docker compose logs -f --tail 200 amnan`. Rotasi sudah diatur di `docker-compose.yml` (5 x 10 MB).
- **pm2:** `pm2 logs amnan`. Pasang rotasi sekali: `pm2 install pm2-logrotate` lalu `pm2 set pm2-logrotate:max_size 10M` dan `pm2 set pm2-logrotate:retain 7`.
- **systemd** (`deploy/amnan.service`): `journalctl -u amnan -f`. Batasi ukuran journal di `/etc/systemd/journald.conf`: `SystemMaxUse=500M`.
- **Laptop (npm start):** log hanya di jendela terminal. Untuk penggunaan harian, pakai pm2.

Log tidak memuat password, API key, atau isi pesan lengkap. Awalan yang penting:

| Awalan | Arti |
|---|---|
| `[watzap]` / `[convia]` | Kirim/terima WhatsApp, cek status pesan, galat API penyedia. |
| `[acesio]` | Pengajuan & sinkron status Acesio (memuat correlation ID `cid`). |
| `[db]` | Backup harian, salinan kedua (`salinan kedua GAGAL` = periksa disk tujuan). |
| `[auth]` | Peringatan proxy, login. |
| `[jsonfile]` | Berkas data rusak/dipulihkan dari `.bak`. |

## 3. Monitoring

- **Health check:** `GET /healthz` → `{"status":"ok","uptime":...,"wa":{"status":"connected|disconnected|disabled|misconfigured"}}`. Tanpa login, tanpa data pelanggan.
  - Pasang di UptimeRobot/Better Stack/healthchecks (interval 1–5 menit) ke alamat publik `https://<domain>/healthz`.
  - Alarm bila HTTP bukan 200, **atau** `wa.status` bukan `connected` lebih dari 10 menit.
- **Docker** memakai `/healthz` sebagai healthcheck dan me-restart kontainer bila mati (`restart: unless-stopped`).
- **Status data (admin, perlu login):** `GET /api/data/status` → jumlah lead, cadangan terakhir (`lastBackupAt`), salinan kedua (`backupCopy.ok`), enkripsi (`encrypted`). Periksa mingguan: `lastBackupAt` tidak lebih tua dari 24 jam.
- **Disk:** sisakan minimal 2 GB di disk `DATA_DIR`. Media dan backup adalah pemakai terbesar.

## 4. Perlindungan login (ringkas)

- Lapisan 1: per alamat IP + nama pengguna (5 gagal gratis, lalu jeda bertambah).
- Lapisan 2: per alamat IP (20 gagal gratis).
- Lapisan 3: per akun dari alamat **asing** (`LOGIN_USER_MAX_FAILS`). Alamat yang pernah login sukses ke akun itu dikecualikan, jadi penyerang dari banyak IP tidak mengunci admin yang bekerja dari kantor.
- Uji: `test/security-http.test.js` ("Lockout: akun admin diserang ...").

## 5. Batasan yang diketahui

- Penanda balasan admin dari HP (takeover otomatis) pada Watzap belum terverifikasi: Watzap tidak terbukti meneruskan pesan keluar dari HP ke webhook. Admin perlu klik **Take over admin** di dashboard.
- Status pesan Watzap tidak dikirim lewat webhook; sistem mengeceknya berkala (1, 3, 10, 30 menit setelah kirim). Antrean pengecekan disimpan di `DATA_DIR/watzap-status-queue.json` sehingga berlanjut setelah restart.
- Webhook Convia belum punya perlindungan replay berbasis waktu (format timestamp tanda tangan Convia belum terdokumentasi). Duplikat tetap dibuang oleh dedupe ID pesan.
- Media yang diunduh dibatasi `MEDIA_MAX_MB` (bawaan 100 MB), dicek sebelum dan selama unduhan.
