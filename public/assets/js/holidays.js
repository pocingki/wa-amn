// Hari libur nasional (tanggal merah + cuti bersama): klinik tutup. Dipakai server (settings.js, ai-reply.js) dan halaman Pesan.
// Bila aktif, AI selalu menerima blok "klinik tutup pada tanggal berikut" + tanggal hari ini (zona Asia/Jakarta),
// supaya pertanyaan seperti "besok buka?" dijawab benar. Fungsi murni, tanpa jaringan/DB.

export const HOLIDAY_LIMITS = Object.freeze({ dates: 100, name: 80, note: 500 });
const TZ = 'Asia/Jakarta';
const AHEAD_DAYS = 400; // hanya tanggal hari ini s.d. ~13 bulan ke depan yang dikirim ke AI

// SKB 3 Menteri No. 1205, 3, 2 Tahun 2026 (ditandatangani 15 Sep 2026): 18 libur nasional + 8 cuti bersama.
export const HOLIDAYS_2027 = Object.freeze([
  ['2027-01-01', 'Tahun Baru Masehi'],
  ['2027-01-05', 'Isra Mikraj Nabi Muhammad SAW'],
  ['2027-02-05', 'Cuti bersama Tahun Baru Imlek'],
  ['2027-02-06', 'Tahun Baru Imlek 2578 Kongzili'],
  ['2027-03-08', 'Hari Suci Nyepi (Tahun Baru Saka 1949)'],
  ['2027-03-09', 'Cuti bersama Idul Fitri'],
  ['2027-03-10', 'Idul Fitri 1448 H'],
  ['2027-03-11', 'Idul Fitri 1448 H'],
  ['2027-03-12', 'Cuti bersama Idul Fitri'],
  ['2027-03-15', 'Cuti bersama Idul Fitri'],
  ['2027-03-25', 'Cuti bersama Wafat Yesus Kristus'],
  ['2027-03-26', 'Wafat Yesus Kristus'],
  ['2027-03-28', 'Kebangkitan Yesus Kristus (Paskah)'],
  ['2027-05-01', 'Hari Buruh Internasional'],
  ['2027-05-06', 'Kenaikan Yesus Kristus'],
  ['2027-05-17', 'Idul Adha 1448 H'],
  ['2027-05-18', 'Cuti bersama Idul Adha'],
  ['2027-05-19', 'Cuti bersama Hari Raya Waisak'],
  ['2027-05-20', 'Hari Raya Waisak 2571 BE'],
  ['2027-06-01', 'Hari Lahir Pancasila'],
  ['2027-06-06', 'Tahun Baru Islam 1449 H'],
  ['2027-08-15', 'Maulid Nabi Muhammad SAW'],
  ['2027-08-17', 'Hari Kemerdekaan RI'],
  ['2027-12-24', 'Cuti bersama Natal'],
  ['2027-12-25', 'Hari Raya Natal'],
  ['2027-12-26', 'Isra Mikraj Nabi Muhammad SAW'],
].map(([date, name]) => Object.freeze({ date, name })));

export const HOLIDAY_DEFAULTS = Object.freeze({
  enabled: false,
  note: 'Klinik tutup pada hari libur nasional dan cuti bersama berikut. Tidak ada layanan dan jadwal tidak bisa dibuat di tanggal tersebut.',
  // Hari tutup mingguan: 0 = Minggu ... 6 = Sabtu.
  closedWeekdays: Object.freeze([0]),
  dates: HOLIDAYS_2027,
});

export const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

const oneLine = (v, max) => String(v ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** 'YYYY-MM-DD' yang benar-benar ada di kalender. */
export function isIsoDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** "Jumat, 1 Januari 2027" dari 'YYYY-MM-DD'. */
export function formatHolidayDate(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Tanggal hari ini di Jakarta, 'YYYY-MM-DD'. */
export function todayJakarta(nowMs = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs));
}

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** Pesan galat pertama untuk isian pengguna, atau '' bila sah. */
export function holidaySettingsProblem(h) {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return 'Pengaturan hari libur tidak valid.';
  if ('dates' in h && !Array.isArray(h.dates)) return 'Daftar hari libur harus berupa daftar.';
  const list = Array.isArray(h.dates) ? h.dates : [];
  if (list.length > HOLIDAY_LIMITS.dates) return `Maksimal ${HOLIDAY_LIMITS.dates} hari libur.`;
  for (const [i, x] of list.entries()) {
    if (!x || typeof x !== 'object') return `Hari libur #${i + 1}: format tidak valid.`;
    if (!isIsoDate(x.date)) return `Hari libur #${i + 1}: tanggal tidak valid.`;
    if (!oneLine(x.name, HOLIDAY_LIMITS.name)) return `Hari libur ${formatHolidayDate(x.date)}: nama wajib diisi.`;
  }
  if (String(h.note ?? '').length > HOLIDAY_LIMITS.note) return `Catatan maksimal ${HOLIDAY_LIMITS.note} karakter.`;
  if ('closedWeekdays' in h && !(Array.isArray(h.closedWeekdays) && h.closedWeekdays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) return 'Hari tutup mingguan tidak valid.';
  return '';
}

/** Rapikan: tanggal sah saja, urut, satu entri per tanggal (yang pertama menang), nama/catatan dipotong. */
export function cleanHolidaySettings(h, base = HOLIDAY_DEFAULTS) {
  const src = h && typeof h === 'object' && !Array.isArray(h) ? h : {};
  const b = base && typeof base === 'object' ? base : HOLIDAY_DEFAULTS;
  const enabled = 'enabled' in src ? src.enabled === true : b.enabled === true;
  const noteSrc = 'note' in src ? src.note : b.note;
  const note = String(noteSrc ?? '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim().slice(0, HOLIDAY_LIMITS.note);
  const wk = Array.isArray(src.closedWeekdays) ? src.closedWeekdays : Array.isArray(b.closedWeekdays) ? b.closedWeekdays : [];
  const closedWeekdays = [...new Set(wk.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  const list = Array.isArray(src.dates) ? src.dates : Array.isArray(b.dates) ? b.dates : [];
  const seen = new Set();
  const dates = [];
  for (const x of list) {
    if (!x || typeof x !== 'object' || !isIsoDate(x.date) || seen.has(x.date)) continue;
    const name = oneLine(x.name, HOLIDAY_LIMITS.name);
    if (!name) continue;
    seen.add(x.date);
    dates.push({ date: x.date, name });
  }
  dates.sort((p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : 0));
  return { enabled, note, closedWeekdays, dates: dates.slice(0, HOLIDAY_LIMITS.dates) };
}

/** Tambahkan daftar bawaan ke daftar sekarang tanpa menimpa tanggal yang sudah ada. */
export function mergeHolidayDefaults(dates) {
  return cleanHolidaySettings({ dates: [...(Array.isArray(dates) ? dates : []), ...HOLIDAYS_2027] }).dates;
}

/**
 * Blok basis pengetahuan untuk AI. '' bila nonaktif.
 * Memuat tanggal hari ini (Jakarta) dan tanggal libur dari hari ini s.d. ~13 bulan ke depan.
 */
export function buildHolidayContext(h, nowMs = Date.now()) {
  if (!h || h.enabled !== true) return '';
  const today = todayJakarta(nowMs);
  const until = addDays(today, AHEAD_DAYS);
  const tomorrow = addDays(today, 1);
  const upcoming = (Array.isArray(h.dates) ? h.dates : [])
    .filter((x) => x && isIsoDate(x.date) && x.date >= today && x.date <= until);
  const note = String(h.note ?? '').trim() || HOLIDAY_DEFAULTS.note;
  const weekly = (Array.isArray(h.closedWeekdays) ? h.closedWeekdays : []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  const weekdayOf = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
  const listed = (iso) => upcoming.some((x) => x.date === iso);
  const closedMark = (iso) => (weekly.includes(weekdayOf(iso)) || listed(iso) ? ' (klinik TUTUP)' : '');
  const lines = [
    '### Hari libur nasional (klinik tutup)',
    `Hari ini: ${formatHolidayDate(today)}${closedMark(today)}. Besok: ${formatHolidayDate(tomorrow)}${closedMark(tomorrow)}.`,
  ];
  if (weekly.length) lines.push(`Klinik TUTUP setiap hari ${[...new Set(weekly)].sort().map((d) => DAYS[d]).join(', ')}. Tidak ada layanan dan jadwal tidak bisa dibuat di hari itu.`);
  if (!upcoming.length) {
    lines.push('Tidak ada hari libur nasional yang tercatat dalam waktu dekat. Ikuti jam buka biasa.');
    return lines.join('\n');
  }
  lines.push(note);
  for (const x of upcoming) {
    const mark = x.date === today ? ' (HARI INI)' : x.date === tomorrow ? ' (BESOK)' : '';
    lines.push(`- ${formatHolidayDate(x.date)}: ${oneLine(x.name, HOLIDAY_LIMITS.name)}${mark}`);
  }
  lines.push(weekly.length ? 'Di luar tanggal dan hari tutup di atas, klinik buka seperti biasa sesuai jam buka.' : 'Di luar tanggal di atas, klinik buka seperti biasa sesuai jam buka.');
  return lines.join('\n');
}
