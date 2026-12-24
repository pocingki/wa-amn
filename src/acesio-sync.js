// Penjaga integrasi Acesio (berjalan berkala, mati bila tidak ada yang perlu dikerjakan):
//  1. Ajukan ulang otomatis lead Won yang pengajuannya gagal (hanya yang ditandai acesioAuto, dengan jeda).
//  2. Sinkron keputusan admin Acesio (diterima/ditolak + jadwal) ke lead dan percakapan.
//  3. Kirim penilaian lewat chat (lead.feedbacks yang belum terkirim) ke Kritik & Saran di Acesio.
// Semua ketergantungan diinjeksi agar bisa diuji tanpa jaringan.
const RETRY_GAP_MS = 5 * 60_000;
const MAX_TRIES = 12;

export function createSync({ leads, submit, statuses, update, flag, postFeedback = null, enabled = () => true, now = Date.now, log = () => {} }) {
  let busy = false;
  const due = (f) => f && !f.sentAt && (f.tries || 0) < MAX_TRIES && (!f.lastTryAt || now() - f.lastTryAt >= RETRY_GAP_MS);
  const same = (a, b) => a.ref === b.ref && a.at === b.at;
  async function feedback() {
    if (!postFeedback) return;
    for (const l of leads()) {
      const pending = (Array.isArray(l.feedbacks) ? l.feedbacks : []).filter(due);
      if (!pending.length) continue;
      const done = [];
      for (const f of pending) {
        const r = await postFeedback({ schedule_id: f.ref, phone: l.phone, rating: f.rating, text: f.text || '', at: new Date(f.at).toISOString(), wa_lead_id: l.id });
        if (r?.ok) done.push({ ...f, sentAt: now() });
        else if (r?.permanent) { done.push({ ...f, sentAt: -1, error: r.error, tries: (f.tries || 0) + 1 }); log('penilaian ditolak Acesio:', r.error); }
        else done.push({ ...f, tries: (f.tries || 0) + 1, lastTryAt: now(), error: r?.error || '' });
      }
      // Dibaca ulang: penilaian baru yang masuk selama pengiriman tidak tertimpa.
      const fresh = leads().find((x) => x.id === l.id) || l;
      const next = (Array.isArray(fresh.feedbacks) ? fresh.feedbacks : []).map((f) => done.find((x) => same(x, f)) || f);
      update(l.id, { feedbacks: next });
    }
  }
  async function retry() {
    for (const l of leads()) {
      if (!l.acesioAuto || l.acesioStatus === 'sent' || l.hotStage !== 'Won') continue;
      if ((l.acesioAutoTries || 0) >= MAX_TRIES) continue;
      if (l.acesioLastAttemptAt && now() - l.acesioLastAttemptAt < RETRY_GAP_MS) continue;
      try { await submit(l.id); } catch (e) { log('ajukan ulang gagal:', e?.name || 'galat'); }
    }
  }
  async function sync() {
    const open = leads().filter((l) => l.acesioStatus === 'sent' && l.acesioDecision !== 'accepted' && l.acesioDecision !== 'rejected');
    for (let i = 0; i < open.length; i += 50) {
      const batch = open.slice(i, i + 50);
      const res = await statuses(batch.map((l) => l.id));
      if (!res) return; // Acesio tidak terjangkau: coba lagi nanti
      for (const l of batch) {
        const s = res[l.id];
        if (!s || (s.status !== 'accepted' && s.status !== 'rejected')) continue;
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
  }
  async function tick() {
    if (busy || !enabled()) return;
    busy = true;
    try { await retry(); await sync(); await feedback(); } catch (e) { log('sinkron gagal:', e?.name || 'galat'); } finally { busy = false; }
  }
  let timer = null;
  return {
    tick,
    start(ms = 60_000) { if (!timer) { timer = setInterval(() => tick().catch(() => {}), ms); timer.unref?.(); } },
    stop() { clearInterval(timer); timer = null; },
  };
}
