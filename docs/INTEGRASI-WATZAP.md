# Integrasi WhatsApp lewat Watzap (WABA resmi)

Watzap adalah koneksi bawaan AMNAN LIVE. Convia tetap bisa dipilih (`docs/INTEGRASI-CONVIA.md`).
Koneksi lama lewat Baileys (scan QR) sudah dihapus. Pengaturan lama `waProvider: "baileys"` otomatis dialihkan ke Watzap.

## 1. Yang perlu disiapkan di Watzap

1. Paket Watzap yang mendukung API (Plus/Premium), dengan **WhatsApp Business API (WABA)** sudah tersambung.
2. **API Key**: Member Area → INTEGRATIONS → API Key.
3. **WABA ID**: hanya dibutuhkan untuk mendaftarkan webhook.

## 2. Isi `.env`

```env
WA_PROVIDER=watzap                # opsional; kosong = watzap
WATZAP_API_KEY=isi-api-key-watzap
WATZAP_WEBHOOK_TOKEN=buat-token-acak-minimal-16-karakter
PUBLIC_URL=https://domain-anda.id # alamat HTTPS publik server ini
# WATZAP_HOST=domain-anda.id      # opsional: aktifkan cek kunci berkala (/checking_key; domain harus diizinkan di Watzap)
# WATZAP_NUMBER=62812xxxxxxx      # opsional: nomor yang ditampilkan di dashboard
# WATZAP_BASE_URL=https://api.watzap.id/v1
```

Buat token acak, misalnya dengan:

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

Restart server setelah mengubah `.env`.

## 3. Daftarkan webhook

Alamat webhook:

```
https://domain-anda.id/webhooks/watzap/<WATZAP_WEBHOOK_TOKEN>
```

Daftarkan lewat dashboard Watzap, atau lewat API `set_webhook`:

```bash
curl -X POST https://api.watzap.id/v1/set_webhook \
  -H "Content-Type: application/json" \
  -d '{"api_key":"API_KEY","waba_id":"WABA_ID","endpoint_url":"https://domain-anda.id/webhooks/watzap/TOKEN"}'
```

Server mendengarkan `127.0.0.1` secara bawaan. Alamat HTTPS publik disediakan reverse proxy atau tunnel (Caddy, Nginx, Cloudflare Tunnel) yang meneruskan ke port aplikasi.

**Keamanan:** Watzap tidak mendokumentasikan tanda tangan webhook, jadi pengirim dibuktikan lewat token di URL. Perlakukan URL webhook seperti kata sandi. Token disamarkan di log server. Bila bocor, ganti `WATZAP_WEBHOOK_TOKEN` lalu daftarkan ulang webhook.

## 4. Perilaku

| Hal | Perilaku |
|---|---|
| Kirim teks | `POST /waba_send_message`. Status dibaca dari body (`"status":"200"`), karena HTTP selalu 200 untuk sebagian galat. |
| Batas Watzap | 30 permintaan per menit per akun. Pengirim internal dibatasi `sendRateLimitPerMinute` (bawaan 20). Galat 1008 dicoba ulang. |
| Jendela 24 jam | Pesan bebas hanya dalam 24 jam sejak pesan terakhir customer. Follow-up dan pengingat di luar jendela tidak dikirim; percakapan ditandai "perlu perhatian". |
| Kunci/paket bermasalah | Galat 1002, 1003, 1004, 1009, atau 3001 mengubah status dashboard menjadi Terputus, beserta pesan penyebabnya. |
| Status pesan | Dicek berkala ke log Watzap (lihat bagian 5), karena Watzap tidak meneruskan status ke webhook. |
| Pesan dari aplikasi WA Business | Bila diteruskan (echo), tercatat sebagai pesan admin. |
| Media masuk | Webhook Meta hanya membawa ID media. Bila payload memuat URL https, media diunduh. Bila tidak, pesan tampil sebagai `[Gambar]` dan sejenisnya, dengan keterangan "belum bisa diunduh". |
| Gambar QRIS keluar | Belum dikirim otomatis (API butuh URL publik); admin diminta mengirim manual. |

## 5. Format webhook (terverifikasi dari kiriman asli)

Watzap mengirim `POST` JSON dengan `User-Agent: WatzapWebhook/1.0`:

```json
{
  "source": "official", "event": "incoming_chat", "event_type": "message",
  "account_id": "<API key pemilik akun>", "licenses_key": "<API key>", "waba_id": "...", "official_number": "62...",
  "data": {
    "phone": "62...", "message_type": "image", "message_text": "[Image]", "has_media": true,
    "media_info": { "id": "...", "mime_type": "image/jpeg", "cdn_url": "https://digivospaces.b-cdn.net/..." },
    "message_raw": { "...pesan Meta..." },
    "root_value": { "messaging_product": "whatsapp", "contacts": [ ... ], "messages": [ ... ] }
  }
}
```

- `data.root_value` adalah objek `value` webhook Meta yang asli. Parser membaca pesan dan nama profil dari situ.
- Media diunduh dari `media_info.cdn_url`, salinan https publik dari Watzap. URL Meta (`lookaside.fbsbx.com`) tidak dipakai karena butuh token Meta.
- `account_id`/`licenses_key` harus sama dengan `WATZAP_API_KEY`. Kalau tidak sama, webhook ditolak `401`.
- Pesan yang gagal sampai dari Meta (`type: "unsupported"`, galat `131060`) tampil sebagai "Pesan tidak bisa dibaca WhatsApp" dan ditandai perlu perhatian.

Pesan teks (`message_type: "text"`, `root_value.messages[].text.body`) dan gambar sudah terverifikasi dari kiriman asli.

**Status pesan tidak diteruskan Watzap** (diuji 5 Des 2026): Watzap mencatat `sent` dan `delivered` di log pesannya (`POST /messages` `action: status`), tetapi tidak mengirimnya ke webhook utama maupun Webhook v2, walaupun event `message.sent`/`message.delivered`/`message.read` dicentang. Karena itu aplikasi **mengecek status sendiri** (`src/wa-watzap-status-poller.js`):

- Setiap pesan yang berhasil dikirim dicek lewat `POST /messages` `action: "status"` pada 1, 3, 10, dan 30 menit setelah dikirim.
- `delivered`/`read` memperbarui centang di dashboard. `failed` menandai pesan gagal, memberi tanda "perlu perhatian", dan memunculkan tombol kirim ulang.
- Bila setelah 30 menit masih `sent`, pengecekan berhenti (HP pelanggan mungkin mati; Meta mengantar belakangan).
- Maksimal 6 pengecekan per menit, supaya kuota Watzap (30 per menit) tetap cukup untuk mengirim. Galat 1008 menjeda pengecekan 1 menit.
- Antrean hanya di memori: pesan yang terkirim sebelum server di-restart tidak dicek lagi.

Status `read` hanya muncul bila pelanggan menyalakan laporan dibaca (centang biru) di WhatsApp-nya. Parser webhook tetap menerima `root_value.statuses[]` seandainya Watzap mulai meneruskannya.

## 6. Mode rekam (untuk mengetahui format asli)

1. Tambahkan `WATZAP_WEBHOOK_RECORD=1` di `.env`, lalu restart server. Log menampilkan `MODE REKAM AKTIF`.
2. Buat alamat HTTPS publik sementara: `cloudflared tunnel --url http://localhost:8080`. Ambil URL `https://....trycloudflare.com` yang muncul.
3. Daftarkan webhook `https://....trycloudflare.com/webhooks/watzap/<WATZAP_WEBHOOK_TOKEN>` di Watzap.
4. Kirim pesan uji dari nomor sendiri: teks, gambar, lalu biarkan balasan dibaca.
5. Setiap kiriman tersimpan sebagai file JSON di `data/watzap-rekaman/` (maksimal 200 file). Bot tidak membalas selama mode ini.
6. Setelah parser disesuaikan, hapus `WATZAP_WEBHOOK_RECORD`, restart, dan hapus folder `data/watzap-rekaman/`, karena berisi nomor dan isi chat.
