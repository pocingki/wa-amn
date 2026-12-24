// Penilaian lewat chat (pengganti link Kritik & Saran). Ikut di pesan konfirmasi jadwal dari Acesio:
//  1. Pesan konfirmasi + pertanyaan nilai, dengan daftar pilihan WhatsApp "Beri nilai" (1-5). Customer cukup menekan.
//     Pilihan masuk sebagai teks judul baris ("5 - Sangat puas"); mengetik angka 1-5 juga diterima.
//  2. Setelah nilai: "Ada kritik atau saran?" Customer menulis, atau membalas LEWATI.
//  3. Nilai + teks disimpan di lead (feedbacks) lalu dikirim ke Acesio (menu Kritik & Saran) oleh penjaga sinkron.
// Satu nilai saja (pelayanan admin/booking). Nilai rendah TIDAK dialihkan ke admin: ini hanya penilaian.
// Pesan lain yang bukan jawaban (mis. pertanyaan) menutup penilaian dan dibalas bot seperti biasa.
// Berlaku 24 jam sejak ditanyakan. Dalam mode admin, nilai dicatat diam-diam tanpa pertanyaan kritik.

export const FEEDBACK_TTL_MS = 24 * 3600_000;
export const RATING_BUTTON = 'Beri nilai';
export const RATING_ROWS = Object.freeze([
  { id: 'nilai_5', title: '5 - Sangat puas' },
  { id: 'nilai_4', title: '4 - Puas' },
  { id: 'nilai_3', title: '3 - Cukup' },
  { id: 'nilai_2', title: '2 - Kurang puas' },
  { id: 'nilai_1', title: '1 - Sangat tidak puas' },
]);
export const FEEDBACK_DEFAULTS = Object.freeze({
  ratingQuestion: 'Bagaimana pelayanan admin kami selama proses booking ini? Tekan *Beri nilai* lalu pilih 1 sampai 5.',
  commentQuestion: 'Terima kasih atas nilainya, Kak! Ada kritik atau saran untuk kami? Silakan tulis di sini, atau balas *LEWATI*.',
  thanksMessage: 'Terima kasih, masukan Kakak sudah kami terima dan sangat berarti bagi kami. Sampai jumpa di klinik!',
});
const TEXT_MAX = 2000;
const fallbackHint = 'Balas angka *1* sampai *5* (5 = sangat puas).';
const SKIP_RX = /^(lewati|skip|tidak|tidak ada|ga ada|gak ada|nggak ada|enggak|ga|gak|nggak|no|nope|-|cukup|sudah|udah|tidak usah|ga usah|gak usah|gausah|nanti aja|nanti saja)[\s.!]*$/i;

/** Angka 1-5 dari jawaban ("5", "5 - Sangat puas", "nilai 4"), atau 0. */
export function parseRating(text) {
  const t = String(text ?? '').trim();
  const row = RATING_ROWS.find((r) => r.title.toLowerCase() === t.toLowerCase());
  if (row) return Number(row.id.slice(-1));
  // Hanya bentuk yang jelas jawaban nilai; "2 orang bisa?" BUKAN nilai.
  const m = t.match(/^(?:nilai\s*)?([1-5])\s*(?:bintang|dari\s*5|\/\s*5|[-–—.:)!]\s*[^?]*)?$/i);
  return m ? Number(m[1]) : 0;
}
export const isSkip = (text) => SKIP_RX.test(String(text ?? '').trim().replace(/[\s,]+(kak|ka|kk|min|admin|sis|ya|yaa|deh|kok)[\s.!]*$/i, ''));
// Kalimat tanya pendek: dianggap pertanyaan baru, bukan kritik (dijawab bot seperti biasa).
const isQuestion = (t) => /\?\s*$/.test(t) && t.length <= 160;

/** Teks bagian penilaian dari Pengaturan (Agen CRM), dengan cadangan bawaan. */
export function feedbackTexts(A) {
  const pick = (k) => String(A?.[k] || '').trim() || FEEDBACK_DEFAULTS[k];
  return { ratingQuestion: pick('ratingQuestion'), commentQuestion: pick('commentQuestion'), thanksMessage: pick('thanksMessage') };
}
/** Petunjuk cadangan bila daftar pilihan tidak bisa dikirim (customer mengetik angka). */
export const textFallback = (question) => `${question}\n${fallbackHint}`;

/** Mulai menunggu nilai. ref = id jadwal di Acesio. */
export function startFeedback(conv, { ref, bookingId = '', now = Date.now() }) {
  conv.feedback = { stage: 'rating', ref: String(ref), bookingId: String(bookingId || ''), askedAt: now };
}

/**
 * Satu pesan customer saat penilaian aktif.
 * -> { consumed: false } (bukan jawaban; penilaian ditutup bila tahap nilai) |
 *    { consumed: true, replies: [text], submit?: {ref, rating, text, bookingId} }
 */
export function feedbackStep(conv, { text, kind = 'text', mode = 'bot', A, now = Date.now() }) {
  const f = conv.feedback;
  if (!f) return { consumed: false };
  if (now - (f.askedAt || 0) > FEEDBACK_TTL_MS) { conv.feedback = null; return { consumed: false }; }
  const T = feedbackTexts(A);
  const t = String(text ?? '').trim();
  if (f.stage === 'rating') {
    const rating = kind === 'text' ? parseRating(t) : 0;
    if (!rating) { conv.feedback = null; return { consumed: false }; }
    if (mode !== 'bot') { // admin sedang menangani: catat nilai saja, tanpa balasan bot
      conv.feedback = null;
      return { consumed: true, replies: [], submit: { ref: f.ref, bookingId: f.bookingId, rating, text: '' } };
    }
    conv.feedback = { ...f, stage: 'comment', rating, ratedAt: now };
    return { consumed: true, replies: [T.commentQuestion], tpl: 'comment' };
  }
  // stage comment
  const submit = { ref: f.ref, bookingId: f.bookingId, rating: f.rating, text: '' };
  conv.feedback = null;
  if (kind !== 'text' || !t || isQuestion(t)) return { consumed: false, submit }; // pesan baru: dijawab seperti biasa
  if (!isSkip(t)) submit.text = t.slice(0, TEXT_MAX);
  return { consumed: true, replies: mode === 'bot' ? [T.thanksMessage] : [], submit, tpl: 'thanks' };
}

/** Catatan penilaian di lead (maks 20 terakhir), menunggu dikirim ke Acesio. */
export function feedbackEntry(submit, now = Date.now()) {
  return { ref: submit.ref, bookingId: submit.bookingId || '', rating: submit.rating, text: submit.text || '', at: now, sentAt: 0, tries: 0 };
}
