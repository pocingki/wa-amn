// Data booking dari Acesio (lewat kunci API): daftar layanan, slot jadwal per tanggal, status pengajuan.
// Semua fungsi tidak melempar galat: Acesio mati/tidak dikonfigurasi -> null (pemanggil memutuskan cadangan).
import { getLink } from './acesio-link.js';

async function get(path, { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  const { url, key } = getLink();
  if (!key) return null;
  try {
    const r = await fetchImpl(`${url}${path}`, { headers: { 'X-API-Key': key }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

/** Nama layanan aktif, atau null bila Acesio tidak terjangkau. */
export async function fetchServices(opts) {
  const j = await get('/api/bot/services', opts);
  if (!j || !Array.isArray(j.services)) return null;
  return j.services.map((s) => String(s?.name ?? '').trim()).filter(Boolean);
}

/** Slot satu tanggal: { supported, step_minutes, slots:[{time,available}] } atau null. */
export async function fetchSlots(day, opts) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) return null;
  const j = await get(`/api/bot/slots?date=${day}`, opts);
  if (!j || j.supported !== true || !Array.isArray(j.slots)) return null;
  return { day, step: Number(j.step_minutes) || 60, slots: j.slots.map((s) => ({ time: String(s.time), available: s.available === true })) };
}

/** Status pengajuan: { [wa_lead_id]: {status, rejection_reason, schedule} } atau null. Maksimal 50 id per panggilan. */
export async function fetchStatuses(ids, opts) {
  const list = [...new Set(ids)].slice(0, 50);
  if (!list.length) return {};
  const j = await get(`/api/bot/incoming-leads/status?ids=${list.map(encodeURIComponent).join(',')}`, opts);
  if (!j) return null;
  const arr = Array.isArray(j.items) ? j.items : Array.isArray(j.leads) ? j.leads : null;
  if (arr) return Object.fromEntries(arr.map((x) => [String(x.wa_lead_id ?? x.id), x]));
  return j && typeof j === 'object' && j.statuses ? j.statuses : null;
}

/**
 * Riwayat kunjungan customer di Acesio berdasarkan nomor WhatsApp (untuk status Patient/Inactive).
 * Satu nomor bisa dimiliki beberapa customer (mis. keluarga): kunjungan dijumlahkan.
 * Jumlah kunjungan memakai HITUNGAN ACESIO (customers[].visits = jumlah sesi), sama dengan kiriman kunjungan
 * dari Acesio (PUT /api/v1/contacts), supaya kedua jalur menghasilkan angka yang sama.
 * Acesio lama tanpa field visits: cadangan dari riwayat layanan (jumlah hari).
 * -> { found, visits, lastVisitAt (ms) } atau null bila Acesio tidak terjangkau.
 */
export async function fetchVisitHistory(phone, opts = {}) {
  const p = String(phone || '').replace(/\D/g, '');
  if (p.length < 8) return { found: false, visits: 0, lastVisitAt: null };
  const c = await get(`/api/bot/customers?phone=${encodeURIComponent(p)}`, opts);
  if (!c || !Array.isArray(c.customers)) return null;
  if (!c.customers.length) return { found: false, visits: 0, lastVisitAt: null };
  const tz = opts.tz || 'Asia/Jakarta';
  const dayOf = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(ms));
  let visits = 0;
  let last = 0;
  for (const cust of c.customers.slice(0, 5)) {
    if (Number.isFinite(Number(cust?.visits)) && cust.visits !== null && cust.visits !== '') {
      visits += Math.max(0, Math.floor(Number(cust.visits)));
      const ms = Date.parse(cust.last_visit);
      if (Number.isFinite(ms) && ms > last) last = ms;
      continue;
    }
    const days = new Set();
    const h = await get(`/api/bot/customers/${encodeURIComponent(cust.id)}/history`, opts);
    if (!h || !Array.isArray(h.history)) return null; // sebagian gagal: jangan menyimpulkan
    for (const r of h.history) {
      const ms = Date.parse(r?.created_at);
      if (!Number.isFinite(ms)) continue;
      days.add(dayOf(ms));
      if (ms > last) last = ms;
    }
    visits += days.size;
  }
  return { found: true, visits, lastVisitAt: last || null };
}

/**
 * Kirim penilaian lewat chat ke Acesio (menu Kritik & Saran). -> { ok } | { ok:false, permanent, error }.
 * permanent = ditolak Acesio (4xx selain 408/429): tidak dicoba ulang. Tidak melempar galat.
 */
export async function postFeedback(body, { fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const { url, key } = getLink();
  if (!key) return { ok: false, permanent: false, error: 'Acesio belum dikonfigurasi' };
  try {
    const r = await fetchImpl(`${url}/api/bot/feedback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.ok) return { ok: true };
    const j = await r.json().catch(() => ({}));
    const permanent = r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429;
    return { ok: false, permanent, error: `HTTP ${r.status}${j.error ? `: ${String(j.error).slice(0, 200)}` : ''}` };
  } catch (e) {
    return { ok: false, permanent: false, error: String(e?.name || 'galat') };
  }
}
