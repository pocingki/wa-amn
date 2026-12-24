# Panduan Admin Harian — AMNAN LIVE (WA-AMN)

Untuk admin/CS yang memakai dashboard setiap hari. Tidak perlu pengetahuan teknis. Bagian bertanda **(IT)** dikerjakan teknisi.

## 1. Menu utama

| Menu | Untuk apa |
|---|---|
| **Percakapan Masuk** | Membaca dan membalas chat WhatsApp customer, mengambil alih dari bot. |
| **CRM** | Daftar lead (calon customer), status Cold/Warm/Hot/Patient/Inactive, follow-up, penugasan, pengajuan ke Acesio. |
| **Pesan** | Template dan pesan bot. |
| **Pengaturan** | WhatsApp, Balasan AI, Agen CRM, Integrasi (Acesio), Notifikasi & data. Sebagian hanya untuk admin. |

Titik status di kanan atas menunjukkan sambungan WhatsApp: hijau = tersambung; abu-abu "dimatikan" = WhatsApp sengaja dinonaktifkan; merah/kuning = terputus atau salah konfigurasi (lihat Troubleshooting).

## 2. Rutinitas harian

1. **Pagi:** buka CRM, centang **Perlu dibalas** dan **Follow-up lewat**. Kerjakan dari atas.
2. Pilih filter **Penanggung jawab → Tugas saya** untuk melihat lead yang ditugaskan kepada Anda. Angka di dalam kurung = jumlah tugas aktif.
3. **Membalas customer:** buka Percakapan Masuk, pilih chat. Bila bot sedang menangani dan Anda ingin membalas sendiri, klik **Take over admin**. Setelah selesai, klik **Kembalikan ke bot**.
   - WhatsApp resmi hanya mengizinkan pesan bebas dalam **24 jam** sejak pesan terakhir customer. Lewat dari itu, tunggu customer menulis lagi.
4. **Booking lewat bot:** customer mengisi form data diri → bot mengirim **ringkasan booking + S&K** dengan tombol **Saya Setuju** / **Ubah Data** (atau customer membalas SETUJU) → bot mengirim info DP dan percakapan langsung dialihkan ke admin. Cek bukti transfer, lalu klik **Selesaikan percakapan** di Percakapan Masuk:
   - **Sudah bayar DP** → lead menjadi **Calon Customer** (Won). Data diri, booking, S&K, dan waktu DP dikirim ke Acesio; admin Acesio memilih terapis dan jam. Saat jadwal dibuat, customer otomatis menerima konfirmasi jadwal dan diminta memberi nilai lewat chat (gratis bila masih dalam 24 jam; lewat dari itu Acesio meminta staf menghubungi manual).
   - **Tidak jadi** → pilih alasan dan wajib isi catatan detail. Lead menjadi Lost dan catatannya tersimpan.
   - Setelah itu percakapan kembali ke bot. Tidak ada balasan otomatis "bukti diterima" maupun pengingat DP otomatis.
5. **Sore:** pastikan tidak ada lead "Perlu dibalas" yang tertinggal; isi tanggal dan catatan follow-up untuk besok.

## 3. Mengajukan data ke Acesio secara manual

1. Buka lead (status Hot Leads, tahap Won).
2. Panel **Acesio** menunjukkan data yang masih kurang. Lengkapi dulu (nama, referensi, data customer).
3. Klik **Ajukan ke Acesio**. Muncul dialog **Pilih data yang diajukan**:
   - Nama, nomor WhatsApp, dan referensi **selalu** dikirim.
   - Hapus centang data yang tidak ingin dikirim (misalnya tanggal lahir), atau catatan percakapan.
4. Klik **Ajukan ke Acesio**. Setelah berhasil, panel menampilkan data apa saja yang terkirim.
5. Bila gagal, pesan galat muncul dan sistem mencoba ulang otomatis. Kotak **Pengajuan ke Acesio** di atas CRM menampilkan antrean dan tombol **Ajukan semua**.

## 3a. Arti status lead

| Status | Kapan |
|---|---|
| **Cold Leads** | Pesan pertama dari nomor baru. |
| **Warm Leads** | Customer menanyakan harga atau layanan (atau percakapan sudah cukup aktif). Pasien Inactive yang chat lagi juga menjadi Warm. |
| **Hot Leads** | Ada sinyal transaksi: booking, DP, transfer, lunas. |
| **Patient** | Kunjungan customer tercatat di Acesio (saat jadwal di-approve). Patient yang chat lagi tetap Patient, dan naik ke Hot bila booking/transfer lagi. |
| **Inactive** | Patient yang tidak berkunjung lebih dari batas hari (**Pengaturan → Notifikasi & data → Status pasien**, bawaan 90 hari). |

- Kolom **Kunjungan** di CRM menampilkan jumlah hari kunjungan dan kunjungan terakhir dari Acesio. Data ini juga ikut di ekspor CSV.
- Patient/Inactive butuh sambungan Acesio: integrasi **WhatsApp keluar** di Acesio (mengirim kunjungan otomatis), dan kunci bot Acesio di Pengaturan (untuk mengecek riwayat pasien lama saat mereka chat, maksimal sekali sehari per nomor).
- "Data Leads" (New/Existing) sudah tidak dipakai. Saat pembaruan pertama dijalankan, lead Existing otomatis menjadi **Patient** setelah backup database dibuat. Lead yang statusnya diubah manual tidak disentuh.
- Status yang dipilih manual tetap dikunci, sama seperti sebelumnya.

## 3b. Keluhan customer

- Bot AI menanyakan keluhan **sesuai alur percakapan**: tidak saat customer membahas harga/jadwal/lokasi, dan sekali sebelum booking bila belum diketahui. Satu pertanyaan per pesan: keluhan utama, ceritanya, sudah berapa lama.
- Hasilnya tersimpan di lead (**Keluhan**: kategori, cerita, lama), tampil sebagai label ungu di CRM, bisa difilter, ikut ekspor CSV, dan **ikut terkirim ke catatan Acesio** saat pengajuan. Admin bisa mengoreksinya di detail lead.
- Kategori keluhan dan **tanda bahaya** diambil dari **basis pengetahuan AI** (Pengaturan → Balasan AI). Tulis daftar kategori dan tanda bahaya klinik di sana.
- Bila keluhan cocok dengan tanda bahaya: bot menyarankan segera ke IGD/dokter, **bot berhenti (admin mengambil alih)**, percakapan ditandai perlu perhatian, dan lead diberi label merah "Tanda bahaya". Segera hubungi customer.
- Konsultasi gratis hanya lewat WhatsApp dari basis pengetahuan; bot selalu menyampaikan bahwa itu informasi awal dan customer bisa menghubungi admin. Bot tidak mendiagnosis, tidak menjanjikan kesembuhan, dan tidak menyarankan obat.

## 3c. S&K, pesan DP, dan konfirmasi jadwal

Diatur di **Pengaturan → Agen CRM**:
- **Kapan formulir booking dikirim**: begitu customer menyatakan mau terapi/booking (mis. "mau booking", "saya mau terapi besok", "pengen coba terapi", "bisa terapi hari Minggu?"), atau saat lead sudah Hot. Daftarnya diatur di **Kata pemicu formulir booking** (satu frasa per baris). Frasa dua kata boleh disisipi kata lain ("mau terapi" juga cocok dengan "mau coba terapi"). Tidak memicu bila didahului penyangkal ("belum mau terapi", "ga jadi booking") atau berupa "mau tanya …". Bila pesannya juga berisi pertanyaan, AI menjawab dulu lalu formulir menyusul. Kosongkan daftar = formulir hanya untuk lead Hot.
- **Saat admin memegang chat**: bot tetap diam. Bila customer menulis kalimat booking, chat diberi tanda **Perlu perhatian: Customer mau booking**. Di atas chat ada tombol **Kirim formulir booking**: bot mengirim formulir, lalu S&K dan info DP seperti biasa; setelah customer setuju S&K, chat kembali ke admin. Admin juga boleh mengurus booking secara manual. Tombol yang sama ada di Bot Tester saat mode admin disimulasikan.
- **Syarat & Ketentuan (wajib)**: teks pendek (maks 700 karakter), tampil di bawah ringkasan booking. Tidak bisa dimatikan dan tidak bisa dikosongkan setelah diisi. Setiap perubahan menjadi versi baru; versi dan teks yang disetujui tersimpan di lead per booking. Bila belum diisi, bot langsung mengalihkan booking ke admin.
- **Pembayaran DP**: pesan setelah customer setuju S&K (nominal, rekening, QRIS).
- **Konfirmasi jadwal + penilaian lewat chat**: pesan yang dikirim Acesio saat jadwal dibuat. Placeholder: `{nama}` `{tanggal}` `{jam}` `{layanan}` `{klinik}`. Jangan sebut nama terapis.
  - Di bawahnya ditambahkan **pertanyaan nilai** dengan tombol daftar **Beri nilai**: customer tinggal menekan 1 sampai 5 (atau mengetik angkanya). Lalu bot menanyakan **kritik & saran** (boleh dibalas LEWATI) dan menutup dengan **ucapan terima kasih**. Ketiga teks itu bisa diubah.
  - Hasilnya dikirim ke menu **Kritik & Saran** di Acesio (dicoba ulang otomatis bila Acesio sedang mati). Nilai rendah tidak dialihkan ke admin.
  - Penilaian berlaku 24 jam. Bila customer malah bertanya hal lain, penilaian ditutup dan bot menjawab seperti biasa. Bila admin sedang menangani chat, nilai dicatat tanpa pertanyaan lanjutan.

Tombol S&K memakai pesan interaktif Watzap (gratis dalam 24 jam). Bila gagal terkirim, bot mengirim teks biasa dan customer cukup membalas SETUJU.

## 3c-1. Tombol, daftar pilihan, dan bubble tambahan

Setiap teks template di halaman **Pesan** (pembuka, pertanyaan referensi, pesan setelah data terkumpul,
serah-terima ke admin, respons default) dan **Pengaturan > Agen CRM** (pengantar formulir, S&K, info DP,
konfirmasi jadwal, pertanyaan kritik, ucapan terima kasih) bisa diberi:

- **Pilihan** untuk bubble 1: *Tanpa*, *Tombol* (maks. 3, judul maks. 20 karakter), atau *Daftar*
  (maks. 10, judul maks. 24 karakter, plus teks tombol daftar maks. 20 karakter). Batas dari WhatsApp.
- **Bubble tambahan** (maks. 5): tambah, hapus, naik/turun. Dikirim berurutan setelah bubble 1, variabel
  ({nama} dll.) tetap berlaku. Setiap bubble tambahan juga bisa diberi pilihan.
- **Pratinjau di WhatsApp** di bawah editor menunjukkan hasilnya dengan contoh nama.

Pilihan yang ditekan customer dibaca bot seperti pesan yang diketik (kata kunci, AI, Status Lead).
"Tanya admin" / "Bicara dengan admin" langsung mengalihkan ke admin. Di daftar sumber referensi, pilihan
yang diawali "Lain" membuat bot bertanya "Boleh disebutkan dari mana, Kak?". Bila tombol/daftar gagal
terkirim (atau koneksi Convia), pesan dikirim sebagai teks bernomor dan balasan angka dipetakan ke pilihan.
Tombol S&K (Saya Setuju / Ubah Data) dan daftar nilai 1-5 dikunci sistem; bubble tambahan tetap bisa ditambah.
Semua pesan ini balasan dalam 24 jam setelah customer chat, jadi gratis (bukan template berbayar).

## 3d. Template WhatsApp (pengingat H-1)

WhatsApp resmi hanya mengizinkan pesan bebas dalam 24 jam sejak pesan terakhir customer. Di luar itu harus memakai **template** yang disetujui Meta (berbayar per pesan). Saat ini hanya **pengingat H-1** yang memakai template (belum didaftarkan di Watzap); konfirmasi jadwal dan Kritik & Saran tidak pernah memakai template.

1. Di dashboard Watzap: **WABA Official → Templates → Template baru**, kategori **Utility**, bahasa Indonesia. Tulis isi pesan dengan variabel bernama, misalnya `{{nama}}`, `{{tanggal}}`, `{{jam}}`. Variabel tidak boleh di awal/akhir pesan, tidak boleh berdampingan, dan wajib diberi contoh. Kirim dan tunggu status **Approved**.
2. Di WA-AMN: **Pengaturan → Notifikasi & data → Template WhatsApp**. Isi nama template persis sama, bahasa (`id`), dan variabel satu per baris, misalnya:
   ```
   nama={nama}
   tanggal={tanggal}
   jam={jam}
   ```
   Nilai yang tersedia: `{nama}` `{tanggal}` `{jam}` `{layanan}` `{klinik}` `{admin}`.
3. Simpan, lalu pakai **Kirim uji** ke nomor Anda sendiri (mengirim 1 pesan template sungguhan, berbayar).

Survei kepuasan lama dan Form Pernyataan (tanda tangan) sudah dihapus. Kepuasan customer dikumpulkan lewat penilaian di chat (satu nilai 1–5 untuk pelayanan admin saat booking, plus kritik & saran), yang ikut di pesan konfirmasi jadwal. Tidak ada link form lagi.

## 3e. Pendapatan lewat WhatsApp & KPI

- WA-AMN memakai **dua AI terpisah**, keduanya diatur di **Pengaturan → AI**:
  - **AI 1 · Balas chat**: menjawab dari basis pengetahuan, menggali keluhan, mengenali tanda bahaya. Memakai kuota AI.
  - **AI 2 · Analisis foto**: hanya membaca nominal bukti transfer. Penyedia, model, dan kunci API sendiri (boleh berbeda dari AI 1). Model wajib mendukung gambar. Tidak memotong kuota AI 1. Tombol **Uji koneksi + gambar** mengirim gambar uji kecil untuk memastikan model menerima gambar.
- Saat admin mengubah lead ke tahap **Won**, AI 2 membaca **nominal** dari gambar bukti transfer terakhir customer (maks 14 hari sebelumnya).
- Hasilnya tampil di detail lead → **Pendapatan lewat WhatsApp**. Bila AI tidak aktif, tidak ada gambar, atau nominal tidak terbaca, isi nominal manual. **Koreksi admin selalu menang** dan langsung mengubah KPI.
- **KPI Bulanan** tampil paling atas di CRM: chat masuk, pasien baru, konsultasi gratis, booking, konversi booking, pasien hadir, pasien kembali, pendapatan lewat WhatsApp, paket (belum ada data). Warna teks: **hijau = tercapai**, **merah = belum**, abu-abu = tanpa target / belum ada data. Target diatur di **Pengaturan → Notifikasi & data → Target KPI bulanan**.

| KPI | Cara hitung |
|---|---|
| Chat masuk | Customer yang mengirim pesan pada bulan itu |
| Pasien baru | Kunjungan pertama tercatat di Acesio pada bulan itu |
| Konsultasi gratis | Keluhan customer pertama kali tercatat pada bulan itu |
| Booking | Lead yang mencapai tahap Won pada bulan itu |
| Konversi booking | Booking ÷ chat masuk |
| Pasien hadir | Kunjungan tercatat di Acesio pada bulan itu |
| Pasien kembali | Dari pasien yang hadir, yang sudah berkunjung ≥ 2 kali |
| Pendapatan lewat WhatsApp | Jumlah nominal lead Won (tanggal Won) |

## 4. Penugasan lead (khusus admin)

- Buka lead → **Penanggung jawab** → pilih petugas → Simpan. Lead muncul di "Tugas saya" milik petugas itu, dengan label `PJ: nama` di daftar.
- Pilih **Belum ditugaskan** untuk melepas tugas. Filter **Belum ditugaskan** menampilkan lead yang belum punya penanggung jawab.
- Agen tetap bisa melihat semua lead; hanya admin yang bisa mengubah penugasan.

## 5. Pengguna dan password **(IT)**

```
npm run users -- list
npm run users -- add sari --role agent      (password ditanya, tidak terlihat saat diketik)
npm run users -- passwd sari
npm run users -- remove sari
```
- Peran: `admin` (semua menu, hapus/blokir lead, penugasan, pengaturan) dan `agent` (percakapan & CRM).
- Jangan berbagi satu akun untuk banyak orang. Jejak audit mencatat nama pengguna.
- Salah password berkali-kali dari satu perangkat memunculkan "Terlalu banyak percobaan, coba lagi dalam ...". Tunggu sesuai waktu yang tertera. Serangan dari alamat lain tidak mengunci admin yang login dari perangkat yang biasa dipakai.

## 6. Backup (ringkas)

- Backup berjalan **otomatis setiap hari**. Tidak ada yang perlu diklik.
- **(IT)** Pastikan salinan kedua (`BACKUP_COPY_DIR`) aktif dan dicek seminggu sekali. Prosedur lengkap: `docs/BACKUP-RESTORE.md`.
- Sebelum perubahan besar (pindah server, update), minta IT menjalankan `npm run backup`.

## 7. Troubleshooting

| Gejala | Kemungkinan penyebab | Yang dilakukan |
|---|---|---|
| Status WhatsApp merah "terputus" / "salah konfigurasi" | API key Watzap salah/kedaluwarsa, server tidak bisa ke internet | **(IT)** cek Pengaturan → WhatsApp; cek log server `[watzap]`. |
| Chat customer tidak muncul di Percakapan | Webhook Watzap tidak sampai (alamat publik berubah, ngrok mati, server mati) | **(IT)** pastikan server & tunnel hidup; cek URL webhook di dashboard Watzap sama dengan alamat publik terbaru. |
| Pesan terkirim tapi ditandai **gagal** | Lewat 24 jam, nomor customer tidak aktif di WhatsApp, atau ditolak Meta | Tunggu customer menulis lagi; hubungi lewat kanal lain. |
| Bot tidak membalas | Percakapan sedang dalam mode admin, atau Balasan AI dimatikan / kuota habis | Klik **Kembalikan ke bot**; admin cek Pengaturan → Balasan AI. |
| "Data belum lengkap" saat ajukan ke Acesio | Nama/referensi/data wajib kosong | Lengkapi di detail lead, lalu ajukan lagi. |
| Pengajuan Acesio gagal "belum dikonfigurasi" / 401 | Alamat atau kunci Acesio belum diisi/salah | **(IT)** Pengaturan → Integrasi; jalankan `npm run acesio:check`. |
| Tidak bisa login, "Terlalu banyak percobaan" | Salah password berulang | Tunggu waktu yang tertera; minta IT reset password bila lupa. |
| Dashboard lambat / tidak terbuka | Server mati atau disk penuh | **(IT)** cek proses, sisa disk, dan log. |

Bila masalah tidak ada di tabel: catat jam kejadian, nomor customer (bila ada), dan tangkapan layar, lalu kirim ke IT. **Jangan** mengirim password atau API key lewat chat.
