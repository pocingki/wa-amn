// Penjaga integrasi Acesio (berjalan berkala, mati bila tidak ada yang perlu dikerjakan):
//  1. Ajukan ulang otomatis lead Won yang pengajuannya gagal (hanya yang ditandai acesioAuto, dengan jeda).
//  2. Sinkron keputusan admin Acesio (diterima/ditolak + jadwal) ke lead dan percakapan. Pengajuan yang diterima
//     tanpa jadwal tetap dipantau (maks. 7 hari) sampai jadwalnya dibuat.
//  3. SOP: jadwal dibuat setelah DP. DP sudah dibayar SCHEDULE_LATE_MS lalu tetapi jadwal belum dibuat di Acesio ->
//     percakapan ditandai perlu perhatian (sekali per booking). Acesio memberi notifikasi yang sama ke stafnya.
// Semua ketergantungan diinjeksi agar bisa diuji tanpa jaringan.
const RETRY_GAP_MS = 5 * 60_000;
const MAX_TRIES = 12;
export const SCHEDULE_LATE_MS = 60 * 60_000;
const TRACK_ACCEPTED_MS = 7 * 86_400_000;

export function createSync({ leads, submit, statuses, update, flag, enabled = () => true, now = Date.now, log = () => {} }) {
  let busy = false;
  async function retry() {
    for (const l of leads()) {
      if (!l.acesioAuto || l.acesioStatus === 'sent' || l.hotStage !== 'Won') continue;
      if ((l.acesioAutoTries || 0) >= MAX_TRIES) continue;
      if (l.acesioLastAttemptAt && now() - l.acesioLastAttemptAt < RETRY_GAP_MS) continue;
      try { await submit(l.id); } catch (e) { log('ajukan ulang gagal:', e?.name || 'galat'); }
    }
  }
  async function sync() {
    const open = leads().filter((l) => l.acesioStatus === 'sent' && l.acesioDecision !== 'rejected'
      && !(l.acesioDecision === 'accepted' && (l.acesioSchedule || now() - (l.acesioDecisionAt || 0) > TRACK_ACCEPTED_MS)));
    for (let i = 0; i < open.length; i += 50) {
      const batch = open.slice(i, i + 50);
      const res = await statuses(batch.map((l) => l.id));
      if (!res) return false; // Acesio tidak terjangkau: coba lagi nanti
      for (const l of batch) {
        const s = res[l.id];
        if (!s || (s.status !== 'accepted' && s.status !== 'rejected')) continue;
        if (l.acesioDecision === 'accepted') { // sudah diterima tanpa jadwal: tunggu jadwalnya saja
          if (s.status === 'accepted' && s.schedule) update(l.id, { acesioSchedule: { day: s.schedule.day, start_time: s.schedule.start_time, worker: s.schedule.worker || '' } });
          continue;
        }
        const patch = { acesioDecision: s.status, acesioDecisionAt: now() };
        if (s.status === 'rejected') {
          patch.acesioRejectReason = String(s.rejection_reason || '').slice(0, 300);
          flag(l, `Pengajuan ditolak Acesio${patch.acesioRejectReason ? ': ' + patch.acesioRejectReason : ''}. Hubungi customer atau perbaiki data lalu ajukan ulang.`);
        } else if (s.schedule) {
          patch.acesioSchedule = { day: s.schedule.day, start_time: s.schedule.start_time, worker: s.schedule.worker || '' };
        }
        update(l.id, patch);
      }
    }
    return true;
  }
  function late() {
    for (const l of leads()) {
      if (l.hotStage !== 'Won' || l.acesioStatus !== 'sent' || l.acesioDecision === 'rejected' || l.acesioSchedule) continue;
      if (!l.dpPaidAt || now() - l.dpPaidAt < SCHEDULE_LATE_MS) continue;
      const key = l.bookingId || String(l.dpPaidAt);
      if (l.scheduleLateFlagged === key) continue;
      flag(l, 'DP sudah dibayar lebih dari 1 jam, tetapi jadwal belum dibuat di Acesio. Ingatkan admin Acesio untuk menjadwalkan (konfirmasi jadwal hanya gratis dalam 24 jam sejak chat terakhir customer).');
      update(l.id, { scheduleLateFlagged: key });
    }
  }
  async function tick() {
    if (busy || !enabled()) return;
    busy = true;
    // status Acesio tidak diketahui (tidak terjangkau) -> jangan memberi peringatan jadwal palsu
    try { await retry(); if (await sync()) late(); } catch (e) { log('sinkron gagal:', e?.name || 'galat'); } finally { busy = false; }
  }
  let timer = null;
  return {
    tick,
    start(ms = 60_000) { if (!timer) { timer = setInterval(() => tick().catch(() => {}), ms); timer.unref?.(); } },
    stop() { clearInterval(timer); timer = null; },
  };
}
