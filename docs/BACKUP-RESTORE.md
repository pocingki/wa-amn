# Backup dan Pemulihan (Disaster Recovery) — WA-AMN

Dokumen ini untuk teknisi/IT yang memegang server. Admin harian cukup membaca bagian "Ringkas" di `docs/PANDUAN-ADMIN.md`.

## 1. Apa yang dicadangkan, kapan, di mana

| Cadangan | Isi | Kapan | Lokasi |
|---|---|---|---|
| Database harian | `amnan-YYYY-MM-DD.db` (lead, percakapan, pesan) | otomatis, sekali sehari (dicek tiap jam, 5 detik setelah start) | `DATA_DIR/backups/` |
| Snapshot data harian | `data-YYYY-MM-DD/`: database + pengguna, pengaturan, kunci integrasi, media | bersamaan dengan di atas | `DATA_DIR/backups/` |
| **Salinan kedua** | salinan snapshot di atas | setiap snapshot dibuat | `BACKUP_COPY_DIR/<CLIENT_ID atau nama folder>/` |
| Manual | sama dengan harian, bercap jam | `npm run backup` (aman saat server hidup) | sama |

- Rotasi: cadangan di `DATA_DIR/backups` disimpan 14 hari (yang terbaru tidak pernah dihapus). Salinan kedua disimpan `BACKUP_COPY_KEEP` buah (bawaan 14).
- **`DATA_KEY` TIDAK ikut dicadangkan.** Simpan kunci itu terpisah (password manager perusahaan / brankas). Tanpa kunci yang sama, cadangan dari instance terenkripsi tidak bisa dibuka.
- Status salinan kedua terlihat di `GET /api/data/status` (admin): `backupCopy.configured`, `backupCopy.ok`, `backupCopy.error`, dan `encrypted`.

## 2. Wajib untuk production

1. **Isi `DATA_KEY`** (32 byte hex): `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
   - Isi SEBELUM data pelanggan pertama masuk. Data lama yang belum terenkripsi tetap terbaca dan dienkripsi saat ditulis ulang.
   - Simpan salinan kunci di luar server dan di luar folder backup.
2. **Isi `BACKUP_COPY_DIR`** ke lokasi di **disk/mesin lain**, misalnya:
   - Windows: disk eksternal `E:/cadangan-amnan`, atau folder Google Drive/OneDrive for Desktop yang tersinkron.
   - Linux/VPS: mount NFS/SMB, atau folder yang disinkron `rclone` ke object storage.
   - Server menolak `BACKUP_COPY_DIR` yang berada di dalam `DATA_DIR`.
3. Saat start dengan `NODE_ENV=production`, server memberi peringatan bila `DATA_KEY` atau `BACKUP_COPY_DIR` kosong.
4. Bila salinan kedua gagal (disk tercabut, izin ditolak), backup utama tetap dibuat; galat tercatat di log `[db] salinan kedua GAGAL` dan di `backupCopy.error`.

> Folder sinkron cloud berisi data pelanggan. Pakai akun perusahaan, bukan akun pribadi, dan batasi siapa yang punya akses.

## 3. Memulihkan

**Hentikan server dulu** (`Ctrl+C`, `pm2 stop`, atau `docker compose stop`). Semua perintah memindahkan berkas lama ke akhiran `.before-restore-*`; tidak ada yang dihapus.

### A. Hanya database rusak/salah (server sama)
```
npm run restore                 # daftar cadangan
npm run restore -- latest       # pulihkan yang terbaru (minta ketik YA)
npm run restore -- amnan-2026-12-04.db
```

### B. Server/disk hilang: pulihkan SELURUH instance dari salinan kedua
1. Pasang aplikasi di mesin baru (`docs/PASANG-MANDIRI.md`), salin `.env` lama. **`DATA_KEY` harus sama.**
2. Ambil folder snapshot terbaru dari `BACKUP_COPY_DIR`, misalnya `E:/cadangan-amnan/amnan/data-2026-12-04`.
3. Jalankan:
   ```
   node scripts/restore.js --from-snapshot E:/cadangan-amnan/amnan/data-2026-12-04
   ```
   Ketik `YA`. Database, pengguna, pengaturan, kunci integrasi, dan media dipulihkan. Snapshot rusak ditolak tanpa mengubah apa pun.
4. Start server, login, cek CRM dan Percakapan. Atur ulang webhook Watzap bila alamat publik berubah (`docs/INTEGRASI-WATZAP.md`).

### C. Berkas tertentu rusak dan tidak ada cadangan
`node scripts/restore.js --accept-empty <amnan.db|nama.json>` memindahkan berkas rusak dan membiarkan server mulai kosong untuk berkas itu.

## 4. Uji pemulihan (lakukan sebulan sekali)

Jangan menguji di folder data produksi. Gunakan folder uji:
```
set DATA_DIR=C:\uji-pulih\data        (PowerShell: $env:DATA_DIR="C:\uji-pulih\data")
node scripts/restore.js --from-snapshot <folder snapshot terbaru>
set PORT=8099 && set DISABLE_WA=1 && npm start
```
Buka `http://127.0.0.1:8099`, pastikan jumlah lead dan percakapan sesuai, lalu hapus folder uji.

Uji otomatis: `test/backup-copy.test.js` (salinan kedua, penolakan lokasi di dalam DATA_DIR, pemulihan penuh, snapshot rusak) dan `test/data-events.test.js` (backup harian, rotasi, pemulihan database).

## 5. Target pemulihan

- RPO (data maksimum yang bisa hilang): sampai 24 jam, karena backup harian. Untuk RPO lebih kecil, jadwalkan `npm run backup` lebih sering (Task Scheduler/cron). **Keputusan bisnis: perlu ditetapkan klien.**
- RTO (waktu pulih): sekitar 30–60 menit bila salinan kedua dan `.env` tersedia.
