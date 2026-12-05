# Laporan UAT & Perbaikan P1–P3 — WA-AMN

Tanggal: 5 Desember 2026 · Lingkungan: laptop Windows 11, Node 24, repo `main` (perubahan belum di-commit).

**Label:** `NYATA` = layanan sungguhan. `LOKAL` = instance uji di laptop (port 8090, folder data sementara, `DISABLE_WA=1`, akun & lead fiktif). `MOCK` = layanan pihak ketiga disimulasikan (Acesio palsu lokal), **bukan bukti integrasi nyata**. `BELUM` = tidak dapat diuji, alasan dicatat.

Tidak ada pesan WhatsApp dikirim selama UAT ini, tidak ada data produksi diubah/dihapus, tidak ada deployment.

## 1. Ringkasan hasil

| Area | Hasil | Jenis |
|---|---|---|
| Login, peran, CSRF, cookie | 9/9 lulus | LOKAL |
| CRM, penugasan, Tugas saya, follow-up | 6/6 lulus | LOKAL |
| Acesio: pilih kolom, galat sambungan, validasi | 5/5 lulus | MOCK |
| Backup manual, status data, status WA "nonaktif" | 4/4 lulus | LOKAL |
| Restart server: data, penugasan, status Acesio bertahan | 7/7 lulus | LOKAL |
| Backup ke lokasi kedua + pulihkan seluruh instance | lulus (tes otomatis) | LOKAL |
| Responsif 320/390/768/1024/1366/1920 px × CRM/Percakapan/Pengaturan/Pesan | 24/24 tanpa overflow, menu terjangkau | LOKAL (Chrome headless) |
| WhatsApp kirim/terima, webhook, status polling | lulus 5 Des (sebelum UAT ini) | NYATA |
| Bot/takeover dari dashboard | lulus (tes otomatis) | MOCK |
| Takeover otomatis saat admin membalas dari HP (Watzap) | BELUM | — |
| Acesio nyata | BELUM: kunci Acesio belum tersedia | — |
| Server production / domain | BELUM: VPS belum berjalan | — |

Tes otomatis: `npm test` 828 tes, **814 lulus, 0 gagal, 14 dilewati** (semua tes UI Playwright: Chromium Playwright tidak terpasang; digantikan uji responsif Chrome headless di atas). `npx eslint .` bersih. `npm audit --omit=dev`: 0 kerentanan.

## 2. Rincian skenario

### Login & peran (LOKAL)
- Password salah ditolak; admin & agen login; cookie sesi `HttpOnly` + `SameSite`; tanpa `Secure` di http lokal (login lokal tetap jalan).
- Agen ditolak (403) untuk: manajemen pengguna, pengaturan Acesio, status data/backup, mengubah penugasan.
- Permintaan tanpa CSRF token ditolak 403. Logout berhasil.
- Lockout: serangan dari banyak IP tidak mengunci admin dari IP yang dikenal (tes otomatis `security-http.test.js`).

### CRM (LOKAL)
- 4 lead uji tampil; admin menugaskan lead ke agen; label `PJ: nama` tampil; filter **Tugas saya** menampilkan 1 lead untuk agen, 0 untuk admin.
- Agen mengubah status dan follow-up.

### Acesio (MOCK)
- Ajukan dengan kolom terpilih: Acesio palsu hanya menerima `domicile`, tanpa catatan; lead mencatat `acesioSentFields`.
- Kolom tidak dikenal ditolak 400 tanpa menghubungi Acesio. `http://` ke host internet ditolak.
- Acesio mati: lead ditandai `failed` (`ECONNREFUSED`), antrean menampilkan "Coba lagi", server tidak crash.
- Dialog pilih kolom tampil di UI; **Batal** tidak mengirim apa pun.

### Restart & backup (LOKAL)
- Setelah server dihentikan dan dinyalakan ulang: login, 4 lead, penugasan, status, status Acesio, kolom terkirim, hitungan Tugas saya bertahan.
- Backup manual via API membuat database + snapshot. Tes `backup-copy.test.js`: salinan ke `BACKUP_COPY_DIR`, tolak lokasi di dalam `DATA_DIR`, pemulihan penuh dari salinan, snapshot rusak tidak mengubah apa pun.

### Responsif (LOKAL)
Chrome terpasang dijalankan headless dan dikendalikan lewat DevTools Protocol (tanpa unduhan). Di setiap lebar dan halaman: tidak ada scroll horizontal; semua menu (Pesan, Percakapan, CRM, Tester, Pengaturan) terlihat. HP memakai navigasi bawah, kartu satu kolom.

## 3. Belum dapat diuji & yang dibutuhkan

| Item | Kebutuhan |
|---|---|
| Acesio nyata | Alamat + kunci bot Acesio. Prosedur: `docs/INTEGRASI.md` → "Uji integrasi Acesio nyata" (`npm run acesio:check`). |
| Production (HTTPS, proxy, cookie Secure, monitoring) | VPS/domain aktif. Daftar periksa: `docs/OPERASIONAL.md`. |
| Takeover otomatis dari HP (Watzap) | Watzap tidak terbukti meneruskan pesan keluar dari HP ke webhook. Prosedur sementara: admin klik **Take over admin**. |
| Uji pemulihan di server production | Lakukan setelah `BACKUP_COPY_DIR` diisi (`docs/BACKUP-RESTORE.md` §4). |
