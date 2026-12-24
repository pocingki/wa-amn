# Audit Teknis & Kesiapan Serah Terima — WA-AMN

- **Tanggal audit:** 5 Desember 2026
- **Commit yang diaudit:** `fb8ae20` (branch `main`)
- **Lingkup:** repository aktif, konfigurasi lokal, instance yang sedang berjalan di laptop developer, dan pemeriksaan non-invasif domain production.
- **Batasan:** tidak ada kode yang diubah. Tidak ada pesan WhatsApp yang dikirim selama audit. Tidak ada data yang dihapus. Rahasia tidak dicantumkan.

> **Pembaruan 5 Des 2026 (setelah perbaikan P1–P3):** lihat `docs/UAT-SERAH-TERIMA.md`.
> - Selesai di kode + tes: TRUST_PROXY hanya dari proxy tepercaya (S1), lockout tidak mengunci admin dari IP dikenal, validasi alamat Acesio + `npm run acesio:check`, pemilihan kolom ke Acesio, penugasan lead / Tugas saya, salinan backup kedua `BACKUP_COPY_DIR` + pemulihan penuh (S6), peringatan DATA_KEY kosong di production (S2), batas ukuran media sebelum/selama unduh (S5), antrean cek status Watzap bertahan setelah restart, isolasi tes bot-pipeline, rotasi log Docker, dokumen admin/operasional/backup, dokumen Baileys lama ditandai historis.
> - P3 (badge WA nonaktif, symlink Windows, cookie CSRF HttpOnly) terverifikasi sudah tertutup.
> - **Masih terbuka:** P0 production belum berjalan; Acesio nyata belum diuji (kunci belum ada); `DATA_KEY` & `BACKUP_COPY_DIR` belum diisi di `.env` instance ini; replay webhook Convia; takeover dari HP pada Watzap.
> - Keputusan: **masih NO-GO untuk production** sampai item P0 dan uji Acesio nyata selesai. Kode siap dipasang di staging.

Status yang dipakai: **PASS** (terbukti), **FAIL** (terbukti gagal/tidak ada), **PARTIAL**, **NOT VERIFIED** (tidak bisa dibuktikan), **N/A**.

---

## 1. Executive Summary

**Keputusan: NO-GO** untuk serah terima production saat ini.

Kualitas kode inti tergolong baik: 810 tes otomatis (795 lulus, 14 dilewati, 1 gagal karena bergantung data lokal), CI GitHub lulus untuk `fb8ae20`, lint bersih, `npm audit` 0 kerentanan, autentikasi scrypt + CSRF + rate limit, dan pipeline pesan masuk yang idempoten.

Yang menghalangi serah terima bukan kualitas kode, tetapi **operasional yang belum terbukti**:

1. **Deployment production tidak dapat diverifikasi.** `amnan.id`, `wa.amnan.id`, dan `api.amnan.id` mengarah ke `103.93.162.85`, tetapi tidak menjawab HTTP maupun HTTPS (timeout 10 detik). Instance yang hidup saat ini berjalan di laptop developer lewat `npm start` + ngrok, sehingga bergantung pada terminal yang terus terbuka.
2. **Integrasi Acesio belum tersambung di instance yang berjalan** (kunci Acesio kosong, alamat bawaan `127.0.0.1:3000`). Alur WA-AMN ↔ Acesio hanya terbukti lewat tes otomatis dengan Acesio palsu.
3. **Aturan "kirim hanya field yang dipilih dan disetujui admin" tidak diimplementasikan.** WA-AMN mengirim seluruh data lead ke Acesio. Fitur "Tugas Saya" dan penugasan lead ke admin juga tidak ada.
4. **Backup hanya di disk yang sama**, tanpa salinan di luar server dan tanpa enkripsi data (DATA_KEY kosong). Prosedur restore belum diuji dalam audit ini.

Jalan ke **CONDITIONAL GO** cukup jelas dan terbatas (lihat bagian 10): pasang di server production yang hidup terus, sambungkan dan uji Acesio secara nyata, perbaiki `TRUST_PROXY`, siapkan backup di luar server, dan putuskan bersama client soal aturan field terpilih.

---

## 2. Project Inventory

### 2.1 Arsitektur aktual vs. arsitektur di instruksi audit

Instruksi audit menyebut Laravel, Filament, Next.js, Baileys, Supabase, dan Nginx/Caddy. **Tidak ada satu pun yang dipakai repository ini.**

| Komponen di instruksi | Kondisi aktual | Bukti |
|---|---|---|
| Laravel (backend) | Node.js ≥20 murni, ESM, server HTTP bawaan tanpa framework | `package.json`, `server.js` |
| Filament (admin panel) | SPA vanilla JS + Tailwind | `public/index.html`, `public/assets/js/pages/*.js` |
| Next.js (landing page) | Tidak ada | tidak ada `next.config*` |
| Baileys | **Dihapus** di `fb8ae20`. Diganti Watzap WABA (bawaan) atau Convia | `src/whatsapp.js`, `package.json` (dependensi hanya `better-sqlite3`) |
| Supabase | SQLite lokal (`better-sqlite3`), file `DATA_DIR/amnan.db` | `src/db.js` |
| Nginx/Caddy | Tidak ada konfigurasi proxy di repo. Disebut di dokumentasi saja | `docs/INTEGRASI-WATZAP.md` |

### 2.2 Struktur

- `server.js`: HTTP, login/sesi, header keamanan, webhook, siklus hidup proses.
- `src/` (±11.000 baris): bot (`bot-*.js`), CRM/lead (`leads.js`, `crm-*.js`), WhatsApp (`wa-watzap-*.js`, `wa-convia-*.js`, `wa-send.js`), Acesio (`acesio-*.js`), AI (`ai-*.js`), data (`db.js`, `store.js`, `retention.js`), API (`src/api/*.js`).
- `test/`: 65 file tes (`node --test`).
- `deploy/`: unit systemd, konfigurasi pm2. Root: `Dockerfile`, `docker-compose.yml`.
- `.github/workflows/ci.yml`: lint, build CSS, tes, `npm audit --audit-level=high` di Node 20 dan 22.

### 2.3 Integrasi

| Integrasi | Arah | Mekanisme |
|---|---|---|
| Watzap WABA | dua arah | REST `api.watzap.id/v1` (kirim), webhook `/webhooks/watzap/<token>` (terima), polling status `/messages` |
| Convia | dua arah | REST + webhook HMAC `/webhooks/convia` |
| Acesio | WA-AMN → Acesio | `POST /api/bot/incoming-leads`, `GET /api/bot/customer-form`, `/services`, `/slots`, `/incoming-leads/status` (header `X-API-Key`) |
| Aplikasi luar (Amnan Connect) | dua arah | `/api/v1/*` dengan API key ber-scope + Idempotency-Key |
| Penyedia AI | keluar | `src/ai-providers.js` (opsional) |

### 2.4 Lingkungan yang ditemukan

| Lingkungan | Status | Bukti |
|---|---|---|
| Laptop developer (Windows) | **Berjalan**: `/healthz` → `{"status":"ok","wa":{"status":"connected"}}` | `curl http://127.0.0.1:8080/healthz` |
| Akses publik sementara | ngrok `*.ngrok-free.dev` → `/healthz` HTTP 200 | `curl` lewat ngrok |
| Production (`*.amnan.id` → 103.93.162.85) | **Tidak menjawab** HTTP/HTTPS (timeout) | `curl -m 10` ke tiga domain |
| Staging | Tidak ditemukan | — |

---

## 3. Feature Readiness Matrix

| Fitur | Implementasi | Pengujian | Status | Bukti |
|---|---|---|---|---|
| Koneksi WhatsApp (Watzap) | Ada | Nyata: terima teks + foto, kirim teks (5 Des 2026) | **PASS** | `src/wa-watzap-provider.js`, `test/wa-watzap.test.js` |
| QR pairing / sesi perangkat | Dihapus (API resmi tanpa QR) | — | **N/A** | `src/api/wa.js` (`qr: null`) |
| Reconnect / deteksi putus | Status turun saat galat kunci/paket. Cek berkala hanya bila `WATZAP_HOST` diisi | Unit | **PARTIAL** | `src/wa-watzap-provider.js` (`DOWN_KINDS`, `checkHealth`) |
| Multi-sesi WhatsApp | Satu instance = satu nomor (desain) | — | **N/A** | `deploy/ecosystem.config.cjs`, `docs/MULTI-CLIENT.md` |
| Media masuk | Unduh dari `media_info.cdn_url` | Nyata: 1 foto | **PASS** | `src/wa-watzap-webhook.js` |
| Media keluar (gambar/QRIS) | Tidak dikirim otomatis. Admin diminta kirim manual | — | **FAIL (by design)** | `src/whatsapp.js` (`sendImage` → NOT_SUPPORTED) |
| Status terkirim/sampai/dibaca | Polling ke log Watzap (webhook status tidak diteruskan Watzap) | Nyata: `delivered` terbaca. Unit | **PARTIAL** | `src/wa-watzap-status-poller.js`. Antrean hilang saat restart |
| Pesan duplikat | Dedupe `waId` + guard inflight | Unit | **PASS** | `src/wa-convia-inbound.js:112-116`, `test/wa-reliability.test.js` |
| Pesan gagal diproses | Retry 2x, tidak ditandai seen, webhook jawab 500 | Unit | **PASS** | `src/wa-convia-inbound.js:150`, `src/wa-watzap-provider.js` |
| Bot: keyword/intent + template | Ada | Unit | **PASS** | `src/bot-plan.js`, `test/bot-plan.test.js` |
| Bot: Required Fields | Ada (formulir dari Acesio, cadangan lokal) | Unit | **PASS** (Acesio nyata NOT VERIFIED) | `src/acesio-form.js`, `src/crm-form.js` |
| Bot: fallback / handover | Ada | Unit | **PASS** | `src/bot-plan.js:55` |
| Bot mode vs admin mode | Admin wajib take over sebelum membalas dari dashboard | Unit | **PASS** | `src/api/bot.js:79` |
| Auto-takeover saat admin membalas dari HP | Ada untuk pesan `fromPhone` | Watzap tidak terbukti mengirim echo | **NOT VERIFIED** | `src/bot-pipeline.js:262-268` |
| Lead create/update/status/Won/Lost | Ada | Unit | **PASS** | `src/leads.js`, `test/leads-*.test.js` |
| Penugasan lead ke admin / "Tugas Saya" | **Tidak ada** | — | **FAIL** | tidak ada `assignee`/`assignedTo` di `src/` |
| Verifikasi profil + pilih field sebelum approval | **Tidak ada** | — | **FAIL** | `src/api/crm.js:293-345` |
| Dashboard statistik (default harian, tz) | Ada (`period=day`, tz Asia/Jakarta) | Unit | **PASS** | `src/api/crm.js:486-491`, `test/crm-api.test.js` |
| Statistik per admin | Tidak ada (tidak ada penugasan) | — | **FAIL** | — |
| Follow-up CRM & pengingat (24 jam) | Dihapus | - | - | Pengingat H-1/hari H dan template Watzap dihapus (ditunda) |
| Backup | Snapshot per jam di `DATA_DIR/backups` | Unit | **PARTIAL** | `src/db.js:422-431` |
| Retensi / hak hapus | Ada | Unit | **PASS** | `src/retention.js`, `test/data-retensi.test.js` |

---

## 4. Security Findings

| # | Temuan | Severity | Bukti | Dampak | Rekomendasi |
|---|---|---|---|---|---|
| S1 | `TRUST_PROXY=0` padahal aplikasi diakses lewat ngrok/proxy | **High** (untuk deployment saat ini) | `.env` `TRUST_PROXY=0`. `src/auth.js:225-228` (`isHttps`), `src/auth.js:212` (`clientIp`), `src/auth.js:473` | Cookie sesi tanpa flag `Secure` dan tanpa HSTS. Semua pengunjung terlihat sebagai `127.0.0.1`, sehingga satu penyerang yang gagal login berulang bisa **mengunci login semua admin**, dan IP di audit log salah | Set `TRUST_PROXY=1` hanya bila port aplikasi tidak bisa dijangkau langsung (bind 127.0.0.1 + proxy/tunnel) |
| S2 | Data at-rest tidak terenkripsi (`DATA_KEY` kosong) | **Medium** | `.env` (`DATA_KEY` tidak terisi). `src/acesio-link.js` (enkripsi hanya bila DATA_KEY aktif) | Siapa pun yang mendapat salinan folder `data/` atau backup bisa membaca percakapan, data customer, dan kunci integrasi | Isi `DATA_KEY` di production. Simpan kunci terpisah dari backup |
| S3 | Webhook Watzap tanpa tanda tangan | **Medium** (sudah dimitigasi) | `docs/INTEGRASI-WATZAP.md` bagian 3. `src/wa-watzap-provider.js` (cek `account_id`) | Bila URL webhook bocor, pihak lain bisa memalsukan pesan masuk, kecuali mereka juga tahu API key. Mitigasi: token 32 karakter di URL (dibandingkan waktu-konstan) + `account_id` harus sama dengan `WATZAP_API_KEY` | Perlakukan URL webhook sebagai rahasia. Ganti token bila bocor |
| S4 | Webhook Convia tanpa proteksi replay berbasis timestamp | **Low** | `src/wa-convia-webhook.js:4-11,142` (timestamp hanya diparse) | Request lama bertanda tangan sah bisa dikirim ulang. Dampak dibatasi dedupe `waId` | Tolak timestamp di luar ±5 menit bila Convia mendokumentasikan formatnya |
| S5 | Unduhan media dibaca penuh ke memori sebelum batas ukuran dicek | **Low** | `src/wa-convia-inbound.js:75-77` (`arrayBuffer()`), batas baru dicek di `src/media.js:23-24` | File sangat besar memakan RAM. Sumber dibatasi pengirim webhook yang sudah terautentikasi | Batasi via `content-length`/stream sebelum membaca |
| S6 | Backup di disk yang sama, tanpa salinan luar | **Medium** | `src/db.js:324,350,405` (`DATA_DIR/backups`) | Disk rusak, server hilang, atau ransomware menghapus data sekaligus backup-nya | Salin backup terenkripsi ke lokasi lain secara terjadwal |
| S7 | Autentikasi & sesi | Informational (PASS) | `src/auth.js:29-42` (scrypt), `server.js:402` (CSRF untuk semua write via sesi), `server.js:295,332,393` (429), `server.js:131-136` (CSP, X-Frame-Options, HSTS saat HTTPS) | — | — |
| S8 | Bind interface | Informational (PASS) | `server.js:38` (bawaan `127.0.0.1`), `docker-compose.yml` (`127.0.0.1:8080:8080`) | — | — |
| S9 | Peran | Informational | `src/auth.js:26` (`admin`, `agent`), `test/role-access.test.js` | Tidak ada pembatasan per lead/per agent (semua agent melihat semua percakapan) | Putuskan dengan client apakah perlu |
| S10 | Dependensi | Informational (PASS) | `npm audit --omit=dev` → 0 kerentanan. Dependensi produksi hanya `better-sqlite3` | — | — |

Tidak ditemukan temuan **Critical**. Infrastruktur server production (firewall, SSH, TLS, port) **NOT VERIFIED** karena server tidak bisa dijangkau.

---

## 5. Integration Readiness (Acesio)

### 5.1 Acesio → WA-AMN

| Kebutuhan | Status | Bukti |
|---|---|---|
| Formulir/field customer bisa diambil dari Acesio | **PASS (kode + tes)** | `src/acesio-form.js`: hanya field yang boleh ditanyakan, field terlarang dibuang |
| Status keputusan admin Acesio (diterima/ditolak + jadwal) masuk ke lead | **PASS (kode + tes)** | `src/acesio-sync.js:18-36`, polling per 60 detik, batch 50 |
| Data dari aplikasi luar tidak menimpa data lokal | **PASS** | `src/api/v1.js:68-92`: disimpan di `apps[<app>]`, nama hanya diisi bila kosong |
| Customer tidak terduplikasi | **PASS (tes)** | `test/leads-identity.test.js`, pencarian lead per nomor/lid |
| Acesio gagal tidak merusak data lokal | **PASS** | `src/acesio-booking.js`: semua fungsi mengembalikan `null` tanpa melempar |
| Sambungan nyata di instance yang berjalan | **FAIL** | kunci Acesio kosong, alamat bawaan `127.0.0.1:3000` |

### 5.2 WA-AMN → Acesio

| Kebutuhan | Status | Bukti |
|---|---|---|
| Hanya data yang disetujui admin yang dikirim | **PARTIAL** | Pengiriman hanya untuk lead **Hot Leads tahap Won**. Won diset admin (konfirmasi DP di `src/api/bot.js:96-113`, atau ubah tahap di CRM `src/api/crm.js:673`). Setelah itu pengiriman berjalan otomatis bila `autoSubmit` aktif (bawaan `true`, `src/crm-agent.js:10`) |
| Admin memilih field yang dikirim | **FAIL** | Payload selalu berisi `name`, `phone`, `platform`, `keyword`, `note`, dan **seluruh** `data` (`src/api/crm.js:318-328`). Tidak ada UI/API pemilihan field |
| Data yang tidak berubah tidak ikut dikirim | **FAIL** | Payload penuh, bukan selisih |
| Data resmi Acesio tidak tertimpa | **NOT VERIFIED** | Bergantung pada Acesio. WA-AMN menangani jawaban `replayed:true` sebagai "sudah ada di Acesio (tidak diperbarui)" (`src/api/crm.js:378-392`). Perilaku sisi Acesio tidak bisa diperiksa dari repo ini |
| Kegagalan API ditangani | **PASS** | timeout, 4xx/5xx, tak terjangkau → status `failed`, pesan jelas + correlation ID (`src/api/crm.js:331-370`) |
| Retry tanpa duplikasi | **PASS (sisi WA-AMN)** | guard inflight per lead (`acesioInflight`), retry maks. 12x dengan jeda 5 menit (`src/acesio-sync.js:5-16`), `wa_lead_id` dikirim sebagai kunci. Idempotensi di sisi Acesio NOT VERIFIED |
| Status sinkronisasi terlacak | **PASS** | `acesioStatus`, `acesioLastError`, `acesioDecision`, audit `lead.send_to_acesio*` |
| Tidak ada loop sinkronisasi | **PASS** | Tidak ada webhook dari Acesio. Sync satu arah berbasis polling status |

**Kesimpulan:** mekanisme pengiriman kuat dan aman terhadap kegagalan. Tetapi **aturan mutlak di instruksi audit ("kirim hanya field terpilih yang disetujui admin, tanpa full overwrite") tidak dipenuhi oleh WA-AMN.** WA-AMN mengirim lead baru secara utuh ke antrean `incoming-leads`, lalu admin Acesio yang menerima atau menolak. Apakah desain ini memenuhi kebutuhan client harus diputuskan bersama client.

---

## 6. Infrastructure Readiness

| Aspek | Ada di kode | Dikonfigurasi | Berjalan di production | Teruji | Bukti / catatan |
|---|---|---|---|---|---|
| Process manager | Ya (systemd, pm2, Docker `restart: unless-stopped`) | NOT VERIFIED | NOT VERIFIED | Tidak | `deploy/amnan.service`, `deploy/ecosystem.config.cjs`, `docker-compose.yml` |
| Tahan restart server | Ya (lewat systemd/pm2/Docker) | Laptop: **tidak** (manual `npm start` + ngrok) | NOT VERIFIED | Tidak | — |
| HTTPS / reverse proxy | Dokumentasi saja | ngrok (sementara) | Domain tidak menjawab | Tidak | bagian 2.4 |
| Health check | Ya `/healthz` + Docker HEALTHCHECK | Ya | Lokal saja | Ya (lokal) | `server.js:366`, `Dockerfile` |
| Graceful shutdown | Ya (SIGTERM/SIGINT, flush data) | Ya | — | Unit | `server.js:462-470`, `test/data-shutdown.test.js` |
| Backup database | Ya (per jam, rotasi) | Ya (lokal) | NOT VERIFIED | Unit | `src/db.js:422-431`. Satu disk, tanpa salinan luar |
| Restore | Ya (`npm run restore`) | — | — | **Tidak diuji dalam audit ini** | `scripts/restore.js` |
| Monitoring & alerting | Tidak ada (hanya log console + `/healthz`) | — | — | — | — |
| Log rotation | Tidak ada di repo (bergantung journald/pm2/Docker) | NOT VERIFIED | NOT VERIFIED | — | — |
| Deployment & rollback | Dokumentasi (`docs/README-UPDATE.md`, `.bat`) | — | NOT VERIFIED | Tidak | — |
| Webhook Watzap terdaftar | — | Ke URL ngrok (sementara) | — | Ya (nyata) | URL ngrok berubah bila tunnel diganti |

---

## 7. Testing Results

### 7.1 Otomatis (dijalankan saat audit)

| Pemeriksaan | Hasil | Bukti |
|---|---|---|
| `npm test` (lokal) | 810 tes: **795 lulus, 1 gagal, 14 dilewati** | output `node --test` |
| Tes yang gagal | `makeRealDeps menyediakan d.ai...` (`test/bot-pipeline.test.js`) gagal karena membaca `data/settings.json` asli (AI aktif). Masalah isolasi tes, bukan bug produksi | lulus di CI (tanpa data lokal) |
| Tes dilewati | `test/responsive.test.js`, `test/acesio-queue-ui.test.js` (Playwright/Chromium tidak tersedia), 2 tes kontrak opsional | `test/responsive.test.js:17`, `test/integration-kontrak.test.js:66,75` |
| CI GitHub (`fb8ae20`) | **success** (lint, build CSS, tes, audit; Node 20 & 22) | GitHub Actions API |
| `eslint .` | exit 0 | — |
| `npm audit --omit=dev` | 0 kerentanan | — |
| Type checking | N/A (JavaScript tanpa TypeScript) | — |

### 7.2 Matriks alur bisnis kritis

| # | Alur | Expected | Actual | Status | Bukti |
|---|---|---|---|---|---|
| 1 | Customer mengirim pesan | Webhook Watzap diterima | 3 kiriman nyata diterima (teks, foto, pesan rusak 131060) | **PASS** | sesi uji 5 Des 2026, `docs/INTEGRASI-WATZAP.md` bagian 5 |
| 2 | WA-AMN menerima pesan | Diparse menjadi envelope | Teks, nama, foto dari CDN terbaca benar | **PASS** | `test/wa-watzap.test.js` (fixture dari payload asli) |
| 3 | Pesan disimpan | Tersimpan sebelum efek lain | Disimpan durable sebelum seen | **PASS (unit)** | `src/bot-pipeline.js` (`durable`), `test/wa-reliability.test.js` |
| 4 | Bot identifikasi intent | Keyword dikenali | — | **PASS (unit)** | `test/bot-plan.test.js` |
| 5 | Bot kirim template | Balasan terkirim | Kirim nyata lewat API sukses (`wamid` diterima, sampai di HP) | **PASS** | uji kirim 5 Des 2026 |
| 6 | Required Fields dikumpulkan | Field ditanyakan berurutan | — | **PASS (unit)**; field Acesio nyata NOT VERIFIED | `test/crm-agent.test.js` |
| 7 | Fallback | Balasan cadangan / perhatian | — | **PASS (unit)** | `test/bot-plan.test.js` |
| 8 | Dialihkan ke admin | Mode admin, bot diam | — | **PASS (unit)** | `test/bot-api.test.js`, `src/bot-plan.js:85-95` |
| 9 | Admin memproses lead | Update lead | — | **PASS (unit)** | `test/crm-api.test.js` |
| 10 | WON / LOST | Transisi status tanpa hilang histori | — | **PASS (unit)** | `test/leads-hot.test.js`, `test/leads-cycles.test.js` |
| 11 | Customer masuk verifikasi | Antrean verifikasi | Fitur tidak ada | **FAIL** | bagian 3 |
| 12 | Admin menyetujui perubahan terpilih | Pilih field → setujui | Fitur tidak ada (yang ada: konfirmasi DP → Won) | **FAIL** | `src/api/bot.js:96-113` |
| 13 | Kirim perubahan terpilih ke Acesio | Hanya field terpilih | Mengirim seluruh lead | **FAIL** | `src/api/crm.js:318-328` |
| 14 | Acesio menerima | HTTP 2xx dari Acesio nyata | Hanya Acesio palsu di tes | **NOT VERIFIED** | `test/acesio-auto.test.js`, `test/acesio-queue.test.js` |
| 15 | Status sinkron tercatat | `acesioStatus`/`acesioDecision` | — | **PASS (unit)** | `test/acesio-auto.test.js` |

---

## 8. Outstanding Issues

### P0 — Blocker mutlak

1. **Production belum berjalan/terverifikasi.** Domain tidak menjawab. Aplikasi hidup di laptop + ngrok (bergantung terminal terbuka, URL tunnel sementara).
2. **Acesio belum tersambung dan belum diuji end-to-end dengan Acesio nyata** di instance yang akan diserahkan.

### P1 — Wajib sebelum handover

3. **`TRUST_PROXY` salah untuk deployment di balik proxy/tunnel** (S1): risiko login terkunci massal dan cookie tanpa `Secure`.
4. **Backup di luar server + uji restore** (S6): belum ada salinan luar dan restore belum pernah dibuktikan.
5. **Keputusan bersama client soal aturan Acesio "field terpilih"** (bagian 5.2). Bila wajib, ini fitur baru (UI pilih field + payload parsial + kontrak Acesio). Bila tidak, aturan di dokumen kebutuhan perlu direvisi dan perilaku "kirim lead utuh, admin Acesio yang menerima/menolak" didokumentasikan.
6. **Fitur "Tugas Saya" / penugasan lead ke admin**: tidak ada. Perlu dipastikan dengan client apakah termasuk lingkup serah terima.
7. **`DATA_KEY` diisi di production** (S2).
8. **Dokumentasi usang & panduan operasional**: `docs/PRIVASI.md:51`, `docs/INTEGRASI.md:20`, `package.json` (deskripsi) masih menyebut Baileys. `PROJECT_STATUS.md`, `FULL-SAAS-AUDIT-REPORT.md`, dan `docs/E2E-REPORT.md` menggambarkan arsitektur lama. Belum ada panduan admin harian dan SOP troubleshooting yang terpisah dari README instalasi.

### P2 — Dalam periode yang disepakati

9. Auto-takeover saat admin membalas dari HP/WatZap Chat belum terbukti untuk Watzap (tidak ada echo di payload yang direkam).
10. Antrean pengecekan status pesan hanya di memori (hilang saat restart).
11. Monitoring/alerting (minimal uptime check `/healthz` + notifikasi).
12. Log rotation (journald/pm2-logrotate/Docker log driver).
13. Uji tampilan responsif (tes Playwright dilewati) dan uji UI manual per halaman.
14. Isolasi `test/bot-pipeline.test.js` dari `data/settings.json` lokal.
15. Batas ukuran media sebelum diunduh penuh (S5). Proteksi replay Convia (S4).

### P3 — Improvement

16. Gambar keluar (QRIS) lewat `waba_send_image_url`.
17. Statistik per admin (bergantung item 6).
18. Arsipkan laporan lama yang usang.

---

## 9. Client Handover Checklist

| Item | Status |
|---|---|
| Fungsi inti bot & CRM berjalan | PASS (unit + uji nyata Watzap terbatas) |
| Terima/kirim WhatsApp nyata | PASS |
| Status pesan | PARTIAL |
| Integrasi Acesio teruji nyata | NOT VERIFIED |
| Aturan Acesio field terpilih | FAIL |
| Tugas Saya / penugasan admin | FAIL |
| Tidak ada temuan keamanan Critical | PASS |
| Temuan High tertangani | FAIL (S1) |
| Data integrity (dedupe, durable, retry) | PASS (unit) |
| Deployment production terverifikasi | FAIL |
| Tahan restart tanpa terminal manual | NOT VERIFIED |
| HTTPS production | NOT VERIFIED |
| Backup otomatis | PASS (lokal) |
| Backup di luar server | FAIL |
| Restore teruji | NOT VERIFIED |
| Monitoring & alerting | FAIL |
| CI lulus | PASS |
| Dokumentasi instalasi | PASS (`README.md`, `docs/PASANG-MANDIRI.md`) |
| Dokumentasi env (tanpa rahasia) | PASS (`.env.example`) |
| Dokumentasi API/webhook/integrasi | PASS (`docs/INTEGRASI*.md`, `docs/KONTRAK.md`) |
| Panduan admin harian & SOP troubleshooting | FAIL |
| Dokumentasi bebas info usang | FAIL |
| Responsif mobile/tablet | NOT VERIFIED |

---

## 10. Remediation Roadmap

| # | Pekerjaan | Prioritas | File/modul | Dampak | Kriteria selesai |
|---|---|---|---|---|---|
| 1 | Pasang di server production (systemd/pm2/Docker) dengan reverse proxy HTTPS di `wa.amnan.id` | P0 | `deploy/*`, `docker-compose.yml`, server | Aplikasi hidup 24 jam tanpa laptop | `https://wa.amnan.id/healthz` 200 dari luar. Tetap hidup setelah reboot server |
| 2 | Daftarkan ulang webhook Watzap ke domain production | P0 | dashboard/API Watzap | Pesan masuk tidak bergantung ngrok | `get_webhook` menunjuk domain production. Pesan uji masuk |
| 3 | Sambungkan Acesio production dan uji end-to-end (formulir, ajukan lead Won, keputusan diterima/ditolak) | P0 | Pengaturan → Acesio, `src/api/crm.js`, `src/acesio-*.js` | Integrasi terbukti nyata | Satu lead uji tercatat di Acesio. `acesioDecision` tersinkron kembali |
| 4 | `TRUST_PROXY=1` (hanya di balik proxy, port tidak terbuka langsung) | P1 keamanan | `.env` production | Cookie `Secure`, HSTS, rate limit per IP asli | Header `Set-Cookie` memuat `Secure`. IP asli di audit log |
| 5 | Isi `DATA_KEY`. Simpan kunci di luar server | P1 keamanan | `.env`, `src/jsonfile.js` | Data at-rest terenkripsi | Backup tidak bisa dibaca tanpa kunci |
| 6 | Salin backup ke luar server + latihan restore | P1 data integrity | `scripts/backup.js`, `scripts/restore.js`, cron/rclone | Pemulihan saat server hilang | Restore ke mesin bersih berhasil dan terdokumentasi |
| 7 | Keputusan client: aturan field terpilih untuk Acesio | P1 fungsionalitas | `src/api/crm.js`, UI CRM, kontrak Acesio | Kesesuaian kebutuhan | Keputusan tertulis. Bila wajib: payload parsial + UI pilih field + tes |
| 8 | Keputusan client: "Tugas Saya" / penugasan lead | P1 fungsionalitas | `src/leads.js`, UI | Kesesuaian kebutuhan | Keputusan tertulis. Bila wajib: diimplementasikan + tes |
| 9 | Verifikasi auto-takeover Watzap. Persist antrean status | P2 reliability | `src/bot-pipeline.js`, `src/wa-watzap-status-poller.js` | Bot tidak menyela admin | Uji nyata dengan mode rekam |
| 10 | Monitoring uptime + log rotation | P2 deployment | server | Gangguan cepat diketahui | Notifikasi masuk saat `/healthz` gagal |
| 11 | Perbarui dokumen usang. Tulis panduan admin harian + SOP (WA putus, Acesio gagal, backup/restore, ganti token webhook) | P1 dokumentasi | `docs/*`, `package.json` | Client mandiri tanpa developer | Client bisa menjalankan SOP tanpa membaca kode |
| 12 | Final acceptance test di production bersama client (matriks 7.2) | P0 penutup | — | Bukti serah terima | Semua baris 7.2 PASS di production |

---

## 11. Final Recommendation

- **Siap diserahterimakan?** Belum.
- **Layak dipakai client?** Bisa untuk uji coba terbatas yang diawasi developer, karena alur WhatsApp inti terbukti jalan. Belum untuk operasional mandiri.
- **Layak production?** Belum. Production tidak berjalan atau tidak bisa diverifikasi, backup tidak di luar server, dan ada temuan keamanan High pada konfigurasi proxy.
- **Penghalang serah terima:** item P0 1–2, dan P1 3–8.
- **Wajib diselesaikan:** roadmap 1–8, 11, dan 12.
- **Bisa setelah handover:** roadmap 9–10 serta P3.
- **Sisa pekerjaan (temuan aktual):** 2 P0, 6 P1, 7 P2, 3 P3. Dua item P1 (aturan field terpilih, Tugas Saya) bisa menjadi pekerjaan fitur besar atau cukup keputusan lingkup, tergantung jawaban client.

**Keputusan akhir: NO-GO.** Alasannya, deployment production belum dapat diverifikasi dan integrasi Acesio belum terbukti dengan sistem nyata. Keduanya termasuk syarat NO-GO di kriteria audit. Setelah roadmap 1–6 dan 11 selesai dan keputusan lingkup 7–8 diambil, aplikasi realistis naik ke **CONDITIONAL GO**.

---

## Lampiran: Verifikasi temuan audit sebelumnya

| Temuan lama | Prioritas | Kondisi aktual | Status | Bukti |
|---|---|---|---|---|
| Pesan ditandai read sebelum selesai diproses | P1 | `markSeen` baru dipanggil setelah pemrosesan sukses. Gagal → tidak ditandai, webhook jawab 500. Watzap/Convia tidak mengirim tanda baca ke customer dari aplikasi ini | **Diperbaiki** | `src/wa-convia-inbound.js:112-152` |
| Server terbuka ke semua interface | P1 | Bawaan `BIND_HOST=127.0.0.1`. Docker memetakan `127.0.0.1:8080` | **Diperbaiki** | `server.js:38`, `docker-compose.yml` |
| Sesi WhatsApp & konfigurasi di working folder | P1 | Sesi Baileys tidak ada lagi. Data di `DATA_DIR`: lokal masih `./data` (dalam folder kerja, diabaikan git, izin dikunci `lockdownSensitive`). systemd memakai `/var/lib/amnan` | **Sebagian** | `.env` `DATA_DIR=./data`, `server.js:95`, `deploy/amnan.service` |
| Baileys release candidate | P1 | Baileys dihapus. Dependensi produksi hanya `better-sqlite3` | **Selesai (tidak relevan lagi)** | `package.json` |
| Idempotency key | P2 | `/api/v1` POST wajib `Idempotency-Key`. Webhook didedupe per `waId` | **Diperbaiki** | `src/api/v1.js:217`, `test/idempotency.test.js` |
| Cache invalidation | P2 | Tidak ditemukan lapisan cache khusus yang bisa dievaluasi | **NOT VERIFIED** | — |
| Navigasi mobile/tablet | P2 | Ada tab bar mobile (`#os-tabbar`). Tes responsif dilewati | **NOT VERIFIED** | `public/index.html:81`, `test/responsive.test.js` |
| Backup | P2 | Otomatis per jam + rotasi, tetapi satu disk | **Sebagian** | `src/db.js:422-431` |
| Overlap webhook | P2 | Guard inflight sinkron + seen. Diuji | **Diperbaiki** | `src/wa-convia-inbound.js:112-116`, `test/wa-reliability.test.js` |
