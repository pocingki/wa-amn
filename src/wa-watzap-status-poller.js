// Pengecekan status pesan keluar Watzap secara berkala.
// Alasan: Watzap mencatat status Meta (sent/delivered/read/failed) di log pesannya, tetapi TIDAK meneruskannya ke
// webhook (diuji 5 Des 2026). Tanpa ini, pesan yang ditolak Meta SETELAH diterima Watzap tetap tampil "terkirim".
//
// Cara kerja: setiap pesan yang berhasil dikirim dicatat (track). Pesan dicek pada jadwal `scheduleMs` sejak dikirim
// (bawaan 1, 3, 10, 30 menit) lewat POST /messages action:status. Berhenti saat delivered/read/failed atau jadwal habis
// (status tetap "terkirim": HP pelanggan mungkin mati; Meta mengantar belakangan).
// Hemat kuota: maksimal `perTick` cek setiap `tickMs` (bawaan 2 per 20 detik = 6/menit dari batas Watzap 30/menit).
// Antrean hanya di memori (hilang saat restart) dan dibatasi `maxQueue` (yang terlama dibuang).
// Modul murni: waktu, timer, API, dan log diinjeksi. Tidak mencatat nomor/isi pesan.

const FINAL = new Set(['delivered', 'read', 'failed']);
const KNOWN = new Set(['sent', 'delivered', 'read', 'failed']);

export function createStatusPoller({
  checkStatus, // async (wamid) -> { status: 'sent'|'delivered'|'read'|'failed'|null }
  onStatus, // ({ waId, status }) -> void
  now = Date.now,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  log = () => {},
  scheduleMs = [60_000, 3 * 60_000, 10 * 60_000, 30 * 60_000],
  tickMs = 20_000,
  perTick = 2,
  maxQueue = 500,
  rateLimitPauseMs = 60_000,
} = {}) {
  if (typeof checkStatus !== 'function' || typeof onStatus !== 'function') throw new Error('checkStatus dan onStatus wajib');
  const queue = new Map(); // wamid -> { waId, sentAt, attempt, dueAt }
  let timer = null;
  let running = false;
  let pausedUntil = 0;

  function track(wamid, waId = `watzap:${wamid}`) {
    const id = String(wamid || '').trim();
    if (!id || queue.has(id)) return;
    if (queue.size >= maxQueue) queue.delete(queue.keys().next().value); // buang yang terlama
    const sentAt = now();
    queue.set(id, { waId, sentAt, attempt: 0, dueAt: sentAt + scheduleMs[0] });
  }

  function reschedule(id, item) {
    item.attempt += 1;
    if (item.attempt >= scheduleMs.length) { queue.delete(id); return; }
    item.dueAt = item.sentAt + scheduleMs[item.attempt];
  }

  /** Satu putaran pengecekan. Dikembalikan untuk tes. */
  async function tick() {
    if (running) return;
    const t = now();
    if (t < pausedUntil) return;
    running = true;
    try {
      const due = [...queue.entries()].filter(([, it]) => it.dueAt <= t).sort((a, b) => a[1].dueAt - b[1].dueAt).slice(0, perTick);
      for (const [id, item] of due) {
        let res;
        try {
          res = await checkStatus(id);
        } catch (e) {
          if (e?.kind === 'rate_limit') { pausedUntil = now() + rateLimitPauseMs; return; }
          if (e?.kind === 'auth' || e?.kind === 'config') { log('[watzap] cek status dihentikan sementara:', e.kind); pausedUntil = now() + rateLimitPauseMs; return; }
          reschedule(id, item); // galat sementara/tidak ditemukan: coba di jadwal berikutnya
          continue;
        }
        const st = String(res?.status || '').toLowerCase();
        if (!queue.has(id)) continue;
        if (KNOWN.has(st) && st !== 'sent') {
          try { await onStatus({ waId: item.waId, status: st }); } catch (e) { log('[watzap] simpan status gagal:', e?.name || 'error'); }
        }
        if (FINAL.has(st)) queue.delete(id);
        else reschedule(id, item);
      }
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer || tickMs <= 0) return;
    timer = setIntervalFn(() => { tick().catch(() => {}); }, tickMs);
    timer?.unref?.();
  }

  function stop() {
    if (timer) { clearIntervalFn(timer); timer = null; }
  }

  return { track, tick, start, stop, size: () => queue.size };
}
