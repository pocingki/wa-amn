// Deteksi niat booking/terapi dari pesan customer (dipakai Agen CRM dan bot-plan; modul terpisah agar tidak ada impor melingkar).
// Kata/frasa pemicu formulir booking (bisa diubah di Pengaturan > Agen CRM). Frasa dua kata boleh disisipi
// hingga 2 kata, mis. "mau terapi" cocok dengan "mau coba terapi" dan "pengen melakukan terapi".
export const BOOKING_TRIGGERS = [
  'booking', 'boking', 'reservasi', 'jadwalkan', 'janji temu', 'appointment',
  'mau daftar', 'daftar terapi', 'ambil jadwal', 'atur jadwal', 'pesan jadwal', 'minta jadwal',
  'mau terapi', 'ingin terapi', 'pengen terapi', 'pingin terapi', 'pengin terapi', 'mo terapi', 'bisa terapi', 'jadi terapi',
  'mau treatment', 'mau perawatan', 'mau pijat', 'mau konsultasi', 'mau datang', 'mau ke klinik',
];
export const TRIGGERS_MAX = 60;

const NOT_INTENT = new Set(['tanya', 'nanya', 'info', 'informasi', 'tau', 'tahu', 'lihat', 'liat', 'harga', 'biaya']);
const NEGATION = new Set(['tidak', 'tdk', 'ga', 'gak', 'gk', 'nggak', 'ngga', 'enggak', 'engga', 'belum', 'blm', 'batal', 'jangan', 'bukan']);
const words = (t) => String(t || '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [];

/**
 * Customer menyatakan mau terapi/booking? Cocok bila kata-kata frasa muncul berurutan (sela <= 2 kata,
 * tanpa kata seperti "tanya"/"info" di selanya) dan tidak didahului penyangkal ("ga jadi booking", "belum mau terapi").
 */
export function bookingIntent(text, triggers = BOOKING_TRIGGERS) {
  const w = words(text);
  if (!w.length) return '';
  for (const phrase of triggers || []) {
    const p = words(phrase);
    if (!p.length) continue;
    for (let i = 0; i < w.length; i++) {
      if (w[i] !== p[0]) continue;
      let at = i, ok = true;
      for (let k = 1; k < p.length && ok; k++) {
        let j = at + 1;
        while (j < w.length && j - at <= 3 && w[j] !== p[k]) { if (NOT_INTENT.has(w[j])) { j = w.length; break; } j++; }
        if (j < w.length && j - at <= 3 && w[j] === p[k]) at = j; else ok = false;
      }
      if (!ok) continue;
      const before = w.slice(Math.max(0, i - 3), i);
      if (before.some((x) => NEGATION.has(x))) continue;
      return phrase;
    }
  }
  return '';
}

