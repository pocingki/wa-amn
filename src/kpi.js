// KPI klinik per bulan (WIB): nilai aktual vs target yang diatur di Pengaturan.
// Definisi (semua dihitung dari data WA-AMN; kunjungan dari data Acesio):
//  - chats              : jumlah customer (percakapan) yang mengirim pesan pada bulan itu.
//  - newPatients        : customer yang kunjungan PERTAMA-nya tercatat pada bulan itu.
//  - consultations      : konsultasi gratis lewat WhatsApp = keluhan customer pertama kali tercatat pada bulan itu.
//  - bookings           : lead yang mencapai tahap Won (DP lunas / booking dikonfirmasi admin) pada bulan itu.
//  - bookingConversion  : bookings / chats x 100%.
//  - attended           : jumlah kunjungan pasien (hadir) yang tercatat di Acesio pada bulan itu.
//  - repeatRate         : dari pasien yang hadir bulan itu, persentase yang sudah berkunjung >= 2 kali.
//  - revenue            : pendapatan lewat WhatsApp = nominal bukti transfer lead Won (dibaca AI, bisa dikoreksi admin).
//  - packages           : belum ada data (paket belum tercatat di sistem).
export const KPI_KEYS = ['chats', 'newPatients', 'consultations', 'bookings', 'bookingConversion', 'attended', 'repeatRate', 'revenue'];
export const KPI_TARGET_DEFAULTS = Object.fromEntries(KPI_KEYS.map((k) => [k, 0]));
export const KPI_LABELS = {
  chats: 'Chat masuk', newPatients: 'Pasien baru', consultations: 'Konsultasi gratis (WhatsApp)', bookings: 'Booking',
  bookingConversion: 'Konversi booking (%)', attended: 'Pasien hadir', repeatRate: 'Pasien kembali (%)', revenue: 'Pendapatan lewat WhatsApp (Rp)',
  packages: 'Paket terjual',
};
const MAX = { bookingConversion: 100, repeatRate: 100, revenue: 1e12 };

const fail = (msg) => Object.assign(new Error(msg), { code: 'VALIDATION' });
export function sanitizeKpiTargets(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw fail('Target KPI tidak valid.');
  const o = {};
  for (const k of KPI_KEYS) {
    if (!(k in x)) continue;
    const raw = x[k] === '' || x[k] == null ? 0 : Number(x[k]);
    const max = MAX[k] ?? 1e6;
    if (!Number.isFinite(raw) || raw < 0 || raw > max) throw fail(`Target "${KPI_LABELS[k]}" harus angka 0-${max.toLocaleString('id-ID')}.`);
    o[k] = k === 'revenue' ? Math.round(raw) : Math.round(raw * 10) / 10;
  }
  return o;
}

const TZ_OFFSET = 7 * 3600_000;
/** Rentang bulan WIB: 'YYYY-MM' -> { from, to, month }. */
export function monthRange(month, now = Date.now()) {
  let y, m;
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) [y, m] = month.split('-').map(Number);
  else { const d = new Date(now + TZ_OFFSET); y = d.getUTCFullYear(); m = d.getUTCMonth() + 1; }
  const from = Date.UTC(y, m - 1, 1) - TZ_OFFSET;
  const to = Date.UTC(y, m, 1) - TZ_OFFSET;
  return { from, to, month: `${y}-${String(m).padStart(2, '0')}` };
}

const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

/** Hitung KPI. leads: array lead; convs: array percakapan. Murni. */
export function computeKpi({ leads, convs, targets = {}, month, now = Date.now() }) {
  const r = monthRange(month, now);
  const inR = (ts) => typeof ts === 'number' && ts >= r.from && ts < r.to;
  const live = leads.filter((l) => !l.blocked);

  let chats = 0;
  for (const c of convs) if ((c.lastMessageAt == null || c.lastMessageAt >= r.from) && (c.messages || []).some((m) => m.by === 'customer' && m.type !== 'reaction' && m.type !== 'system' && inR(m.ts))) chats++;

  const newPatients = live.filter((l) => inR(l.firstVisitAt)).length;
  const consultations = live.filter((l) => inR(l.complaint?.createdAt)).length;
  const bookings = live.filter((l) => inR(l.wonAt)).length;
  let attended = 0;
  let attendedPatients = 0, repeatPatients = 0;
  for (const l of live) {
    const log = Array.isArray(l.visitLog) ? l.visitLog : (l.lastVisitAt ? [l.lastVisitAt] : []);
    const n = log.filter(inR).length;
    if (!n) continue;
    attended += n;
    attendedPatients++;
    if ((Number(l.visitCount) || 0) >= 2) repeatPatients++;
  }
  const revLeads = live.filter((l) => l.revenue && Number.isFinite(l.revenue.amount) && inR(l.revenue.at));
  const revenue = revLeads.reduce((a, l) => a + l.revenue.amount, 0);

  const values = {
    chats, newPatients, consultations, bookings,
    bookingConversion: pct(bookings, chats),
    attended,
    repeatRate: pct(repeatPatients, attendedPatients),
    revenue: revLeads.length ? revenue : null,
  };
  const items = KPI_KEYS.map((k) => {
    const target = Number(targets?.[k]) || 0;
    const value = values[k];
    let state;
    if (value == null) state = 'nodata';
    else if (!target) state = 'notarget';
    else state = value >= target ? 'achieved' : 'below';
    return { key: k, label: KPI_LABELS[k], value, target, state };
  });
  items.push({ key: 'packages', label: KPI_LABELS.packages, value: null, target: 0, state: 'nodata', note: 'Belum ada data paket' });
  return { month: r.month, from: r.from, to: r.to, items };
}
