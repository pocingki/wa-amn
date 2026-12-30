// Data booking dari Acesio (lewat kunci API): daftar layanan, slot jadwal per tanggal, status pengajuan.
// Semua fungsi tidak melempar galat: Acesio mati/tidak dikonfigurasi -> null (pemanggil memutuskan cadangan).
import fs from 'node:fs';
import path from 'node:path';
import { getLink } from './acesio-link.js';
import { dataDir } from './auth.js';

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

// Salinan terakhir daftar layanan (<DATA_DIR>/acesio-services.json). Dipakai bila Acesio sedang tidak terjangkau,
// supaya formulir booking tetap mencocokkan layanan dengan nama persis di Acesio. Terikat ke alamat Acesio:
// salinan dari alamat lain tidak dipakai.
export const servicesCacheFile = () => path.join(dataDir(), 'acesio-services.json');
function readCache(url, file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    return c && c.url === url && Array.isArray(c.services) && c.services.length ? c.services.map(String) : null;
  } catch { return null; }
}
function writeCache(url, services, file) {
  try {
    if (JSON.stringify(readCache(url, file)) === JSON.stringify(services)) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ url, services, at: Date.now() }));
    fs.renameSync(tmp, file);
  } catch { /* salinan hanya cadangan: gagal menulis tidak mengganggu booking */ }
}

/** Nama layanan aktif. Acesio tidak terjangkau -> salinan terakhir (bila ada), selain itu null. */
export async function fetchServices(opts = {}) {
  const { url, key } = getLink();
  if (!key) return null; // Acesio tidak dikonfigurasi: tidak memakai salinan
  const file = opts.cacheFile || servicesCacheFile();
  const j = await get('/api/bot/services', opts);
  if (!j || !Array.isArray(j.services)) return readCache(url, file);
  const list = j.services.map((s) => String(s?.name ?? '').trim()).filter(Boolean);
  if (list.length) writeCache(url, list, file);
  return list;
}

/** Slot satu tanggal: { supported, step_minutes, slots:[{time,available}] } atau null. */
export async function fetchSlots(day, opts) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) return null;
  const j = await get(`/api/bot/slots?date=${day}`, opts);
  if (!j || j.supported !== true || !Array.isArray(j.slots)) return null;
  return { day, step: Number(j.step_minutes) || 60, slots: j.slots.map((s) => ({ time: String(s.time), available: s.available === true })) };
}

/**
 * Jadwal mendatang customer di Acesio (status baru, hari ini atau setelahnya), untuk "Kirim pengingat jadwal".
 * -> { configured:false } bila Acesio belum disambungkan; { configured:true, schedules:null } bila tidak terjangkau;
 *    selain itu { configured:true, schedules:[{ id, day, start_time, end_time, customer, services }] }.
 */
export async function fetchUpcomingSchedules(phone, opts = {}) {
  if (!getLink().key) return { configured: false, schedules: null };
  const p = String(phone || '').replace(/\D/g, '');
  const j = p ? await get(`/api/bot/upcoming-schedules?phone=${encodeURIComponent(p)}`, opts) : null;
  if (!j || !Array.isArray(j.schedules)) return { configured: true, schedules: null };
  return {
    configured: true,
    schedules: j.schedules.filter((s) => s && /^\d{4}-\d{2}-\d{2}$/.test(String(s.day))).map((s) => ({
      id: Number(s.id), day: String(s.day), start_time: String(s.start_time || '').slice(0, 5), end_time: String(s.end_time || '').slice(0, 5),
      customer: String(s.customer || ''), services: String(s.services || ''),
    })),
  };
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

