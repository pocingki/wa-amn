// Identifikasi keluhan customer (klinik). AI menanyakan keluhan secara kontekstual lalu menandai hasilnya
// dengan baris tersembunyi di akhir jawaban; baris itu dibuang sebelum dikirim ke customer:
//   [KELUHAN] kategori: <kategori> | cerita: <ringkasan> | lama: <durasi>
//   [DARURAT] <alasan singkat>
// Kategori dan tanda bahaya berasal dari basis pengetahuan AI (diisi klinik), bukan dari kode.

const MAX = { category: 60, story: 300, duration: 60 };
const clean = (v, n) => Array.from(String(v ?? '').replace(/\s+/g, ' ').trim()).slice(0, n).join('').trim();
const EMPTY = /^(-|—|tidak diketahui|belum diketahui|belum|tidak ada|n\/a|na|unknown|\?)$/i;
const val = (v, n) => { const c = clean(v, n); return c && !EMPTY.test(c) ? c : ''; };

const TAG_LINE = /^[ \t>*_-]*\[(KELUHAN|DARURAT)\][ \t:]*(.*)$/gim;

// Niat booking (Agen CRM): AI menulis [BOOKING], di baris sendiri atau di akhir kalimat.
const BOOKING_TAG = /[ \t>*_-]*\[BOOKING\][ \t]*/gi;

/** Pisahkan tanda dari teks AI. -> { text, complaint: {category,story,duration}|null, emergency: string|null, booking: boolean } */
export function extractTags(raw) {
  let complaint = null, emergency = null, booking = false;
  const text = String(raw ?? '').replace(BOOKING_TAG, () => { booking = true; return ''; }).replace(TAG_LINE, (_, kind, rest) => {
    if (kind.toUpperCase() === 'DARURAT') emergency = clean(rest, 200) || 'Tanda bahaya terdeteksi';
    else {
      const c = { category: '', story: '', duration: '' };
      for (const part of String(rest).split('|')) {
        const m = part.match(/^\s*(kategori|cerita|lama|durasi)\s*[:=]\s*(.*)$/i);
        if (!m) continue;
        const k = m[1].toLowerCase();
        if (k === 'kategori') c.category = val(m[2], MAX.category);
        else if (k === 'cerita') c.story = val(m[2], MAX.story);
        else c.duration = val(m[2], MAX.duration);
      }
      if (c.category || c.story || c.duration) complaint = c;
    }
    return '';
  }).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, complaint, emergency, booking };
}

/** Gabungkan keluhan baru ke yang lama: nilai kosong tidak menghapus nilai yang ada. -> objek baru atau null bila tidak berubah. */
export function mergeComplaint(prev, next, now = Date.now(), by = 'ai') {
  if (!next) return null;
  const p = prev && typeof prev === 'object' ? prev : {};
  const out = { category: p.category || '', story: p.story || '', duration: p.duration || '' };
  let changed = false;
  for (const k of ['category', 'story', 'duration']) {
    const v = val(next[k], MAX[k]);
    if (v && v !== out[k]) { out[k] = v; changed = true; }
  }
  if (!changed) return null;
  return { ...out, updatedAt: now, by, ...(p.createdAt ? { createdAt: p.createdAt } : { createdAt: now }) };
}

/** Validasi isian manual admin. -> objek keluhan, null (dihapus), atau lempar Error berpesan. */
export function sanitizeComplaint(input, now = Date.now()) {
  if (input === null) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Keluhan tidak valid');
  const out = { category: clean(input.category, MAX.category), story: clean(input.story, MAX.story), duration: clean(input.duration, MAX.duration) };
  if (!out.category && !out.story && !out.duration) return null;
  return { ...out, updatedAt: now, by: 'admin', createdAt: now };
}

export const complaintKnown = (c) => !!(c && (c.category || c.story));

/** Teks satu baris untuk catatan Acesio / CSV. */
export function complaintText(c) {
  if (!complaintKnown(c) && !c?.duration) return '';
  return [c.category && `Kategori: ${c.category}`, c.story && `Cerita: ${c.story}`, c.duration && `Lama: ${c.duration}`].filter(Boolean).join('; ');
}

/** Ringkasan profil untuk prompt AI (tanpa data pribadi). */
export function profileText({ complaint, status, inForm } = {}) {
  const lines = [];
  lines.push(complaintKnown(complaint) ? `Keluhan sudah tercatat (${complaintText(complaint)}). Jangan menanyakannya lagi kecuali customer menambah informasi.` : 'Keluhan customer belum diketahui.');
  if (status) lines.push(`Status CRM: ${status}.`);
  if (inForm) lines.push('Customer sedang mengisi data booking.');
  return lines.join('\n');
}

// Aturan keras saat Agen CRM menyala: jadwal hanya lewat formulir booking + admin, AI cukup menandai niatnya.
export const BOOKING_RULES = [
  'Kamu TIDAK BOLEH mengatur, menawarkan, menyarankan, atau menyetujui tanggal, jam, slot, atau jadwal terapi, dan jangan menanyakan kapan customer ingin datang. Jadwal hanya diatur lewat formulir booking lalu dikonfirmasi admin.',
  'Bila customer menunjukkan niat datang, booking, daftar, terapi, mencoba layanan, atau menanyakan jadwal/slot yang tersedia: tulis satu kalimat singkat bahwa formulir booking akan dikirim, lalu tambahkan SATU baris di paling akhir jawaban dengan format persis: [BOOKING]. Baris ini tidak terlihat oleh customer. Aturan ini lebih utama daripada menanyakan keluhan.',
  'Pertanyaan umum seperti jam buka klinik, lokasi, harga, atau penjelasan layanan bukan niat booking: jawab biasa tanpa [BOOKING].',
];

// Aturan keras tambahan untuk AI (ditambahkan ke hardRules).
export const COMPLAINT_RULES = [
  'Pahami alur percakapan sebelum menanyakan keluhan. Jangan menanyakan keluhan ketika customer sedang membahas harga, biaya, lokasi, atau jadwal; jawab dulu pertanyaannya.',
  'Tanyakan keluhan secara alami bila customer mulai bercerita tentang kondisinya, meminta saran, atau ingin booking. Bila customer ingin booking dan keluhan belum diketahui, tanyakan keluhannya satu kali saja dengan sopan. Bila customer tidak mau menjawab, jangan memaksa.',
  'Gali tiga hal secara bertahap, satu pertanyaan per pesan: keluhan utama, ceritanya (sejak kapan, apa yang dirasakan), dan sudah berapa lama.',
  'Gunakan kategori keluhan dari basis pengetahuan bila ada; bila tidak cocok, tulis kategori singkat sesuai cerita customer.',
  'Setiap kali customer memberi informasi keluhan baru, tambahkan SATU baris di paling akhir jawaban dengan format persis: [KELUHAN] kategori: ... | cerita: ... | lama: ... (isi "-" bila belum diketahui). Baris ini tidak terlihat oleh customer.',
  'Bila keluhan cocok dengan tanda bahaya di basis pengetahuan atau terdengar darurat, tambahkan SATU baris di paling akhir: [DARURAT] alasan singkat.',
];
