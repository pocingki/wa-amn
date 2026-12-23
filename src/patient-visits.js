// Status Patient / Inactive dari data kunjungan Acesio.
//  - Patient : customer pernah berkunjung (kunjungan tercatat di Acesio) dan kunjungan terakhir <= inactiveDays hari.
//  - Inactive: pernah berkunjung, tetapi kunjungan terakhir > inactiveDays hari (bawaan 90).
// Sumber data kunjungan:
//  1. Dorong: Acesio "WhatsApp keluar" -> PUT /api/v1/contacts/{phone} data { visits, lastVisitAt } (setiap approve kunjungan).
//  2. Tarik : saat customer chat dan data kunjungan belum dicek 24 jam terakhir -> GET riwayat dari Acesio.
// Aturan saat customer chat (lihat leads.classify): Patient tidak turun ke Cold/Warm, tetapi bisa naik ke Hot (booking lagi);
// Inactive yang chat lagi menjadi Warm, atau Hot bila ada sinyal transaksi.
import path from 'node:path';
import * as store from './store.js';
import * as settings from './settings.js';

const DAY = 86400000;
export const CHECK_EVERY_MS = DAY; // jeda minimal antar penarikan riwayat per lead

export const inactiveDays = (S = settings.get()) => {
  const n = Number(S?.inactiveDays);
  return Number.isInteger(n) && n >= 1 ? n : 90;
};

/** 'Patient' | 'Inactive' | null (belum pernah berkunjung). */
export function visitStatus(lead, now = Date.now(), days = inactiveDays()) {
  const v = Number(lead?.visitCount) || 0;
  const last = Number(lead?.lastVisitAt) || 0;
  if (v < 1 || !last) return null;
  return now - last > days * DAY ? 'Inactive' : 'Patient';
}

/**
 * Hitung patch dari data kunjungan baru. Murni (tidak menyimpan).
 * -> { patch, newVisit } ; patch null bila tidak ada perubahan.
 */
export function visitPatch(lead, { visits, lastVisitAt, source = 'acesio' }, now = Date.now(), days = inactiveDays()) {
  const v = Math.max(0, Math.floor(Number(visits) || 0));
  const last = Number.isFinite(Number(lastVisitAt)) ? Number(lastVisitAt) : Date.parse(lastVisitAt);
  const prevLast = Number(lead.lastVisitAt) || 0;
  const prevCount = Number(lead.visitCount) || 0;
  const patch = { visitCheckedAt: now };
  if (!(v >= 1) || !Number.isFinite(last)) return { patch, newVisit: false };
  const newVisit = last > prevLast;
  if (newVisit || v !== prevCount) Object.assign(patch, { visitCount: Math.max(v, prevCount), lastVisitAt: Math.max(last, prevLast), visitSource: source });
  if (newVisit) {
    // KPI: kunjungan pertama (pasien baru) dan log waktu kunjungan (pasien hadir). Data tarik riwayat lama tidak dihitung sebagai kunjungan baru bulan ini bila sudah >1 kali.
    if (!lead.firstVisitAt && (prevCount === 0 && v === 1)) patch.firstVisitAt = last;
    else if (!lead.firstVisitAt && prevCount === 0) patch.firstVisitAt = null;
    patch.visitLog = [...(Array.isArray(lead.visitLog) ? lead.visitLog : []), last].slice(-50);
  }
  const after = { ...lead, ...patch };
  const want = visitStatus(after, now, days);
  let status = lead.status;
  if (want === 'Patient' && newVisit) status = 'Patient'; // kunjungan baru selalu menjadikan Patient
  else if (want === 'Patient' && !['Hot Leads', 'Patient'].includes(lead.status)) status = 'Patient';
  else if (want === 'Inactive' && ['Patient', 'Cold Leads'].includes(lead.status) && !lead.statusManual) {
    // pasien lama: tanpa chat baru -> Inactive; Cold karena baru chat -> minimal Warm (pasien lama kembali)
    status = lead.status === 'Patient' || !lead.lastCustomerMessageAt || now - lead.lastCustomerMessageAt > DAY ? 'Inactive' : 'Warm Leads';
  }
  if (status !== lead.status) {
    const reason = status === 'Patient' ? (newVisit ? 'Kunjungan tercatat di Acesio' : 'Pernah berkunjung (data Acesio)')
      : status === 'Inactive' ? `Tidak berkunjung lebih dari ${days} hari` : 'Pasien lama kembali menghubungi';
    const hist = Array.isArray(lead.statusHistory) ? [...lead.statusHistory] : [];
    hist.push({ status, ts: now, reason });
    Object.assign(patch, { status, statusReason: reason, statusHistory: hist, statusManual: false, hotCandidate: null });
    if (status !== 'Hot Leads') patch.hotStage = null;
  }
  return { patch, newVisit };
}

/** Terapkan data kunjungan ke lead tersimpan. -> { lead, newVisit } atau null bila lead tidak ada. */
export function applyVisits(leadId, data, now = Date.now()) {
  const lead = store.all().find((l) => l.id === leadId);
  if (!lead) return null;
  const { patch, newVisit } = visitPatch(lead, data, now);
  const updated = store.update(leadId, patch) || lead;
  return { lead: updated, newVisit };
}

/** Patient yang kunjungan terakhirnya lewat batas -> Inactive. Dipanggil berkala. -> jumlah lead yang berubah. */
export function refreshInactive(now = Date.now(), days = inactiveDays()) {
  let n = 0;
  for (const l of store.all()) {
    if (l.status !== 'Patient' || l.statusManual) continue;
    if (visitStatus(l, now, days) !== 'Inactive') continue;
    const reason = `Tidak berkunjung lebih dari ${days} hari`;
    store.update(l.id, { status: 'Inactive', statusReason: reason, statusHistory: [...(l.statusHistory || []), { status: 'Inactive', ts: now, reason }] });
    n++;
  }
  return n;
}

/**
 * Tarik riwayat kunjungan dari Acesio untuk satu lead (bila belum dicek CHECK_EVERY_MS terakhir).
 * fetchHistory(phone) -> { found, visits, lastVisitAt } | null (Acesio tidak terjangkau: tidak menandai sudah dicek).
 */
export async function checkFromAcesio(leadId, { fetchHistory, now = Date.now(), force = false } = {}) {
  const lead = store.all().find((l) => l.id === leadId);
  if (!lead?.phone || typeof fetchHistory !== 'function') return null;
  if (!force && lead.visitCheckedAt && now - lead.visitCheckedAt < CHECK_EVERY_MS) return null;
  let h;
  try { h = await fetchHistory(lead.phone); } catch { h = null; }
  if (!h) return null;
  if (!h.found || !(h.visits >= 1)) { store.update(leadId, { visitCheckedAt: now }); return { lead, newVisit: false }; }
  return applyVisits(leadId, { visits: h.visits, lastVisitAt: h.lastVisitAt, source: 'acesio-riwayat' }, now);
}

// ---------- kait kunjungan baru (onNewVisit; saat ini tanpa pendengar bawaan) ----------
const listeners = new Set();
export function onNewVisit(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function notifyNewVisit(lead, info = {}) {
  for (const fn of listeners) {
    try { fn(lead, info); } catch (e) { console.error('[kunjungan] kait gagal:', e?.message || e); }
  }
}

// ---------- migrasi sekali jalan: Data Leads "Existing" -> status Patient ----------
// Keputusan klien: konsep Existing diganti Patient/Inactive. Backup database dibuat DULU; gagal backup -> migrasi dibatalkan.
// Status manual yang sudah dipilih admin tidak ditimpa. Ditandai di meta agar tidak berjalan dua kali.
export const MIGRATION_KEY = 'migration.existingToPatient';
export function migrateExistingToPatient({ db, now = Date.now() } = {}) {
  if (!db || db.getMeta(MIGRATION_KEY)) return { ran: false, changed: 0 };
  if (!store.all().length) return { ran: false, changed: 0 }; // instance kosong: tandai nanti, saat sudah ada data
  const targets = store.all().filter((l) => l.dataType === 'Existing' && !l.statusManual && !['Patient', 'Inactive'].includes(l.status));
  let backup = null;
  if (targets.length) {
    backup = db.backupNow({ force: true });
    if (!backup) throw new Error('Backup gagal dibuat; migrasi Existing -> Patient dibatalkan.');
  }
  const reason = 'Migrasi: sebelumnya Data Leads Existing (customer lama)';
  for (const l of targets) {
    store.update(l.id, {
      status: 'Patient', statusReason: reason, hotStage: null, hotCandidate: null,
      statusHistory: [...(Array.isArray(l.statusHistory) ? l.statusHistory : []), { status: 'Patient', ts: now, reason }],
      visitCheckedAt: null, // tarik data kunjungan Acesio pada chat berikutnya
    });
  }
  db.setMeta(MIGRATION_KEY, JSON.stringify({ at: now, changed: targets.length, backup: backup ? path.basename(String(backup)) : null }));
  return { ran: true, changed: targets.length, backup };
}
