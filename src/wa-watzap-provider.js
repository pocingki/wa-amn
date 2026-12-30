// Provider WhatsApp API resmi lewat Watzap (WABA): merangkai klien API, parser webhook, inbound (dedupe+retry)
// dan pengirim (wa-send.js). Membuat instans TIDAK memulai koneksi dan tidak menyentuh jaringan.
//
// Status koneksi:
//  - Tanpa WATZAP_HOST: tidak ada cek berkala (/checking_key butuh domain yang diizinkan). Status 'connected' setelah
//    start, turun ke 'disconnected' bila kiriman ditolak karena kunci/paket/WABA, naik lagi saat kiriman berhasil.
//  - Dengan WATZAP_HOST: /checking_key dipanggil berkala.
import * as waSend from './wa-send.js';
import crypto from 'node:crypto';
import { verifyToken, parseWebhook } from './wa-watzap-webhook.js';
import { createStatusPoller } from './wa-watzap-status-poller.js';

/** Antrean cek status disimpan di DATA_DIR/watzap-status-queue.json (terenkripsi bila DATA_KEY diisi). */
async function defaultPollPersist() {
  const jf = await import('./jsonfile.js');
  const NAME = 'watzap-status-queue.json';
  return { load: () => jf.load(NAME, []), save: (rows) => jf.save(NAME, rows) };
}

const sameSecret = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a ?? '').trim()).digest();
  const y = crypto.createHash('sha256').update(String(b ?? '').trim()).digest();
  return crypto.timingSafeEqual(x, y);
};

const DEFAULT_POLL_MS = 5 * 60_000;
const DOWN_KINDS = new Set(['auth', 'config']); // galat yang berarti sambungan Watzap/WABA bermasalah

const fail = (code, message, retryable, cause) => {
  const e = new Error(message);
  e.code = code;
  e.retryable = retryable;
  if (cause) e.cause = cause;
  return e;
};

/** Digit nomor dari jid (`628xx@s.whatsapp.net` -> `628xx`). */
export function phoneFromJid(jid) {
  const s = String(jid || '');
  const local = s.includes('@') ? s.slice(0, s.indexOf('@')) : s;
  const d = local.replace(/\D/g, '');
  if (d.length < 8 || d.length > 15) throw fail('INVALID_JID', 'Tujuan WhatsApp tidak valid.', false);
  return d;
}

export function createWatzapProvider({ apiKey, webhookToken, baseUrl, host = '', number = '', deps = {} } = {}) {
  const log = deps.log || ((...a) => console.error(...a));
  const now = deps.now || Date.now;
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_MS;
  const setIntervalFn = deps.setInterval || setInterval;
  const clearIntervalFn = deps.clearInterval || clearInterval;

  const wa = { status: 'disconnected', qr: null, number: String(number || '').replace(/\D/g, '') || null, error: null, since: now(), reconnectAttempts: 0 };
  const setStatus = (s, error = null) => {
    if (s !== wa.status) { wa.status = s; wa.since = now(); }
    wa.error = error;
  };

  let ready = null;
  let api = null;
  let inbound = null;
  let sender = null;
  let timer = null;
  let stopped = false;
  let poller = null; // cek status berkala (Watzap tidak meneruskan status ke webhook)

  async function build() {
    const emit = deps.emit || (await import('./events.js')).emit;
    const convsMod = deps.convs ? null : await import('./conversations.js');
    const convs = deps.convs || { seenMessage: (id) => convsMod.seenMessage(id), markSeen: (id) => convsMod.markSeen(id) };
    const botMod = deps.handleIncoming && deps.onStatusUpdate ? null : await import('./bot.js');
    const handleIncoming = deps.handleIncoming || ((m, s) => botMod.handleIncoming(m, s));
    const onStatusUpdate = deps.onStatusUpdate || ((u) => botMod.onStatusUpdate(u));
    const mediaMod = deps.saveMedia ? null : await import('./media.js');
    const saveMedia = deps.saveMedia || ((b, o) => mediaMod.saveMedia(b, o));
    const settingsMod = deps.getSettings ? null : await import('./settings.js');
    const getSettings = deps.getSettings || (() => settingsMod.get());

    if (deps.api) api = deps.api;
    else {
      const { createWatzapApi } = await import('./wa-watzap-api.js');
      api = createWatzapApi({ apiKey, baseUrl, fetchImpl: deps.fetchImpl });
    }

    const transport = {
      sendText: async (jid, text) => {
        try {
          const res = await api.sendText(phoneFromJid(jid), text);
          if (wa.status !== 'connected' && !stopped) setStatus('connected');
          if (res?.messageId) poller?.track(res.messageId, `watzap:${res.messageId}`);
          return { waId: res?.messageId ? `watzap:${res.messageId}` : undefined }; // sama dengan waId status/echo masuk
        } catch (err) {
          if (DOWN_KINDS.has(err?.kind) && !stopped) setStatus('disconnected', err.message);
          throw err;
        }
      },
      // Watzap tidak punya indikator mengetik; jeda simulasi di wa-send tetap berjalan.
      sendPresence: async () => {},
      isConnected: () => wa.status === 'connected',
    };
    sender = deps.sender || waSend.createSender({ transport, getSettings, sleep, now });

    const pollTickMs = deps.statusPollTickMs ?? 20_000;
    if (pollTickMs > 0 && typeof api.messageStatus === 'function') {
      poller = createStatusPoller({
        checkStatus: (wamid) => api.messageStatus(wamid),
        onStatus: (u) => onStatusUpdate(u),
        now, log, tickMs: pollTickMs,
        setIntervalFn: setIntervalFn, clearIntervalFn: clearIntervalFn,
        ...(deps.statusPollScheduleMs ? { scheduleMs: deps.statusPollScheduleMs } : {}),
        persist: deps.statusPollPersist === undefined ? await defaultPollPersist() : deps.statusPollPersist,
      });
    }

    if (deps.inbound) inbound = deps.inbound;
    else {
      const { createInbound } = await import('./wa-convia-inbound.js'); // pipeline masuk generik (dedupe, inflight, retry)
      inbound = createInbound({
        handleIncoming, saveMedia, convs, emit, now, fetchImpl: deps.fetchImpl ?? globalThis.fetch,
        retryDelaysMs: deps.retryDelaysMs ?? [1000, 4000], sleep,
        mediaTimeoutMs: deps.mediaTimeoutMs ?? 20000, sendText: (jid, text) => providerSendText(jid, text),
      });
    }
    return { onStatusUpdate };
  }

  const init = () => (ready ||= build().catch((e) => { ready = null; throw e; }));

  // Template resmi (di luar 24 jam). Belum dipakai fitur mana pun (pengingat H-1 ditunda); disimpan untuk fitur berikutnya.
  async function providerSendTemplate(jid, name, language, parameter) {
    await init();
    const res = await api.sendTemplate(phoneFromJid(jid), name, language, parameter);
    if (res?.messageId) poller?.track(res.messageId, `watzap:${res.messageId}`);
    return { waId: res?.messageId ? `watzap:${res.messageId}` : undefined };
  }

  // Pesan bertombol (S&K). Langsung lewat API; gagal dilempar ke pemanggil (yang lalu mengirim teks biasa).
  async function providerSendButtons(jid, text, buttons) {
    await init();
    const res = await api.sendButtons(phoneFromJid(jid), text, buttons);
    if (res?.messageId) poller?.track(res.messageId, `watzap:${res.messageId}`);
    return { waId: res?.messageId ? `watzap:${res.messageId}` : undefined };
  }

  // Pesan daftar pilihan (penilaian). Gagal dilempar ke pemanggil (yang lalu mengirim teks biasa).
  async function providerSendList(jid, text, buttonText, rows, opts) {
    await init();
    const res = await api.sendList(phoneFromJid(jid), text, buttonText, rows, opts);
    if (res?.messageId) poller?.track(res.messageId, `watzap:${res.messageId}`);
    return { waId: res?.messageId ? `watzap:${res.messageId}` : undefined };
  }

  async function providerSendText(jid, text) {
    await init();
    try {
      return await sender.sendText(jid, text);
    } catch (e) {
      const kind = e?.kind || e?.cause?.kind;
      if (kind === 'window_closed') {
        throw fail('WINDOW_CLOSED', 'Jendela percakapan WhatsApp sudah tertutup; pesan tidak dikirim (template tidak dikirim otomatis).', false, e);
      }
      throw e;
    }
  }

  async function checkHealth() {
    const h = await api.health(host);
    if (stopped) return;
    if (h?.ok) { wa.reconnectAttempts = 0; setStatus('connected'); }
    else { wa.reconnectAttempts++; setStatus('disconnected', `Watzap menolak cek kunci (${h?.kind || 'error'})`); }
  }

  async function start() {
    stopped = false;
    setStatus('connecting');
    try { await init(); } catch (e) {
      setStatus('disconnected', `Provider Watzap gagal dimulai (${e?.kind || e?.code || 'error'})`);
      log('[watzap] gagal inisialisasi:', e?.kind || e?.code || 'error');
      return;
    }
    if (!stopped) poller?.start();
    if (!host) { setStatus('connected'); return; }
    await checkHealth().catch(() => {});
    if (pollIntervalMs > 0 && !timer && !stopped) {
      timer = setIntervalFn(() => { checkHealth().catch(() => {}); }, pollIntervalMs);
      timer?.unref?.();
    }
  }

  async function stop() {
    stopped = true;
    if (timer) { clearIntervalFn(timer); timer = null; }
    poller?.stop();
    setStatus('disconnected');
  }

  async function logout() {
    return { ok: false, message: 'Mode API resmi (Watzap) tidak memakai QR; tidak ada sesi untuk diputus. Ganti nomor lewat dashboard Watzap.' };
  }

  const reply = (status, body) => ({ status, body });

  /** Webhook masuk. token = segmen path setelah /webhooks/watzap/. */
  async function handleWebhook(rawBody, token) {
    if (!verifyToken(token, webhookToken)) return reply(401, { ok: false, error: 'invalid_token' });
    let ctx;
    try { ctx = await init(); } catch (e) {
      log('[watzap] webhook: init gagal:', e?.kind || e?.code || 'error');
      return reply(500, { ok: false, error: 'provider_unavailable' });
    }
    const parsed = parseWebhook(rawBody, { now });
    if (!parsed.ok) {
      // Format belum dikenal: catat STRUKTUR kunci saja (tanpa nilai) supaya parser bisa disesuaikan.
      if (parsed.reason === 'unknown_format') log('[watzap] format webhook belum dikenal, struktur:', JSON.stringify(parsed.shape).slice(0, 800));
      return reply(200, { ok: true, skipped: parsed.reason }); // 200: jangan memicu kirim ulang tanpa akhir untuk body yang tidak bisa dipakai
    }
    // Payload Watzap membawa API key pemilik akun (account_id/licenses_key): harus sama dengan WATZAP_API_KEY.
    if (parsed.accountKey && !sameSecret(parsed.accountKey, apiKey)) {
      log('[watzap] webhook ditolak: akun pengirim tidak cocok dengan WATZAP_API_KEY');
      return reply(401, { ok: false, error: 'account_mismatch' });
    }

    // Ringkasan tiap kiriman (jumlah + nama kunci, tanpa isi/nomor): membedakan pesan customer, gema balasan admin, dan status.
    const echoes = parsed.messages.filter((m) => m.fromMe).length;
    log(`[watzap] webhook: pesan=${parsed.messages.length - echoes} gema_admin=${echoes} status=${parsed.statuses.length} lewati=${parsed.skipped} kunci=${(parsed.fields || []).join(',') || '-'} data=${(parsed.top || []).join(',') || '-'}`);
    for (const s of parsed.statuses) {
      try { await ctx.onStatusUpdate(s); } catch (e) { log('[watzap] status update gagal:', e?.name || 'error'); }
    }
    let failed = 0;
    for (const env of parsed.messages) {
      if (env.fromMe && sender?.wasSentBySystem?.(env.waId)) continue; // gema pesan yang dikirim sistem ini sendiri
      let r;
      try { r = await inbound.processEnvelope(env); } catch { r = 'failed'; }
      if (r === 'failed') failed++;
    }
    if (failed) return reply(500, { ok: false, error: 'process_failed', failed }); // minta Watzap/Meta mengirim ulang
    return reply(200, { ok: true, messages: parsed.messages.length, statuses: parsed.statuses.length });
  }

  return {
    wa, start, stop, logout, handleWebhook,
    _statusPoller: () => poller, // untuk tes
    sendText: providerSendText,
    sendTemplate: providerSendTemplate,
    sendButtons: providerSendButtons,
    sendList: providerSendList,
    getAdapter: () => ({ provider: 'watzap', sendText: (jid, text) => providerSendText(jid, text), lidToPhone: async () => null }),
  };
}
