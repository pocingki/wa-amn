// Fasad WhatsApp: memilih provider API resmi (watzap | convia) dan meneruskan semua panggilan ke sana.
// Jalur Baileys (scan QR) sudah dihapus. Nilai lama 'baileys' di pengaturan dialihkan ke bawaan (watzap).
//
// Mode: env WA_PROVIDER menang atas settings.waProvider; keduanya kosong -> 'watzap'.
// Konfigurasi tidak lengkap GAGAL TEGAS (status 'misconfigured'), tidak beralih diam-diam ke provider lain.
// Jaringan: server mendengarkan BIND_HOST (default 127.0.0.1). Webhook butuh URL HTTPS publik lewat
// reverse proxy/tunnel yang meneruskan ke POST /webhooks/watzap/<token> atau /webhooks/convia.
import * as settingsMod from './settings.js';

export const MODES = ['watzap', 'convia'];
export const DEFAULT_MODE = 'watzap';
const LEGACY = new Set(['baileys']); // nilai lama yang dialihkan ke DEFAULT_MODE
const clean = (v) => String(v ?? '').trim();

/** Tentukan mode. Nilai tak dikenal -> 'invalid' (gagal tegas), nilainya tidak dicetak. */
export function resolveProviderMode({ env = process.env, getSettings = () => settingsMod.get() } = {}) {
  let raw = clean(env.WA_PROVIDER).toLowerCase();
  let source = 'env';
  if (!raw) {
    source = 'setting';
    try { raw = clean(getSettings()?.waProvider).toLowerCase(); } catch { raw = ''; }
  }
  if (!raw) return { mode: DEFAULT_MODE, source: 'default' };
  if (LEGACY.has(raw)) return { mode: DEFAULT_MODE, source, legacy: raw };
  if (MODES.includes(raw)) return { mode: raw, source };
  const where = source === 'env' ? 'WA_PROVIDER' : 'setting waProvider';
  return { mode: 'invalid', source, error: `Nilai provider WhatsApp tidak dikenal (${where}). Pakai 'watzap' atau 'convia'.` };
}

/** Konfigurasi Convia dari env. `missing` hanya berisi NAMA env, tidak pernah nilainya. */
export function conviaConfigFromEnv(env = process.env) {
  const apiKey = clean(env.CONVIA_API_KEY);
  const webhookSecret = clean(env.CONVIA_WEBHOOK_SECRET) || clean(env.CONVIA_SIGNING_SECRET); // alias diterima
  const missing = [];
  if (!apiKey) missing.push('CONVIA_API_KEY');
  if (!webhookSecret) missing.push('CONVIA_WEBHOOK_SECRET (atau CONVIA_SIGNING_SECRET)');
  const config = { apiKey, webhookSecret };
  const phoneNumberId = clean(env.CONVIA_PHONE_NUMBER_ID);
  if (phoneNumberId) config.phoneNumberId = phoneNumberId;
  const baseUrl = clean(env.CONVIA_BASE_URL);
  if (baseUrl) config.baseUrl = baseUrl;
  return { ok: missing.length === 0, missing, config };
}

/** Konfigurasi Watzap dari env. Token webhook minimal 16 karakter (dipakai di URL webhook). */
export function watzapConfigFromEnv(env = process.env) {
  const apiKey = clean(env.WATZAP_API_KEY);
  const webhookToken = clean(env.WATZAP_WEBHOOK_TOKEN);
  const missing = [];
  if (!apiKey) missing.push('WATZAP_API_KEY');
  if (webhookToken.length < 16 || !/^[A-Za-z0-9_-]+$/.test(webhookToken)) missing.push('WATZAP_WEBHOOK_TOKEN (min. 16 karakter: huruf, angka, _ atau -)');
  const config = { apiKey, webhookToken };
  const baseUrl = clean(env.WATZAP_BASE_URL);
  if (baseUrl) config.baseUrl = baseUrl;
  const host = clean(env.WATZAP_HOST);
  if (host) config.host = host;
  const number = clean(env.WATZAP_NUMBER);
  if (number) config.number = number;
  return { ok: missing.length === 0, missing, config };
}

const LABEL = { watzap: 'Watzap', convia: 'Convia' };
const CONFIG_OF = { watzap: watzapConfigFromEnv, convia: conviaConfigFromEnv };

// Fasad untuk mode yang tidak bisa jalan: status 'misconfigured', pesan jelas, tidak melempar saat start/logout.
function misconfiguredFacade(mode, message, now) {
  const wa = { status: 'misconfigured', qr: null, number: null, error: message, since: now(), reconnectAttempts: 0 };
  const notConfigured = () => { const e = new Error(message); e.code = 'WA_NOT_CONNECTED'; e.retryable = false; return e; };
  return {
    wa,
    start: async () => { console.error('[wa]', message); },
    stop: async () => {},
    logout: async () => ({ message }),
    sendText: async () => { throw notConfigured(); },
    sendTemplate: async () => { throw notConfigured(); },
    sendButtons: async () => { throw notConfigured(); },
    sendList: async () => { throw notConfigured(); },
    getAdapter: () => null,
    handleWebhook: async () => ({ status: 503, body: { error: 'Provider WhatsApp belum dikonfigurasi' } }), // pengirim boleh mencoba ulang
    provider: null,
    mode,
  };
}

/**
 * Rakit fasad sesuai mode. Semua dependensi bisa diinjeksi (tes memakai provider palsu).
 * factories: { watzap?: (cfg) => provider, convia?: (cfg) => provider }; loadErrors: { mode: Error }.
 */
export function createWhatsAppFacade({ env = process.env, getSettings, factories = {}, loadErrors = {}, now = Date.now } = {}) {
  const sel = resolveProviderMode({ env, ...(getSettings ? { getSettings } : {}) });
  if (sel.mode === 'invalid') return misconfiguredFacade('invalid', sel.error, now);
  if (sel.legacy) console.warn(`[wa] koneksi '${sel.legacy}' sudah dihapus; memakai ${LABEL[sel.mode]}. Ubah di Pengaturan > WhatsApp.`);

  const { mode } = sel;
  const label = LABEL[mode];
  const cfg = CONFIG_OF[mode](env);
  if (!cfg.ok) return misconfiguredFacade(mode, `Mode ${label} butuh env: ${cfg.missing.join(', ')}. Lengkapi .env lalu restart.`, now);
  const factory = factories[mode];
  if (loadErrors[mode] || typeof factory !== 'function') return misconfiguredFacade(mode, `Modul provider ${label} tidak bisa dimuat.`, now);

  let provider;
  try {
    provider = factory(cfg.config);
  } catch (e) {
    console.error(`[wa] provider ${label} gagal dibuat:`, e?.code || e?.name || 'Error'); // tanpa pesan galat: bisa memuat nilai konfigurasi
    return misconfiguredFacade(mode, `Provider ${label} gagal dibuat dari konfigurasi env. Periksa nilai ${mode.toUpperCase()}_*.`, now);
  }
  return {
    wa: provider.wa,
    start: () => provider.start(),
    stop: () => provider.stop(),
    logout: () => provider.logout(),
    sendText: (jid, text) => provider.sendText(jid, text),
    sendTemplate: (jid, name, language, parameter) => {
      if (typeof provider.sendTemplate !== 'function') {
        const e = new Error(`Template WhatsApp belum didukung pada koneksi ${label}.`); e.code = 'NOT_SUPPORTED'; e.retryable = false;
        return Promise.reject(e);
      }
      return provider.sendTemplate(jid, name, language, parameter);
    },
    sendButtons: (jid, text, buttons) => {
      if (typeof provider.sendButtons !== 'function') {
        const e = new Error(`Pesan bertombol belum didukung pada koneksi ${label}.`); e.code = 'NOT_SUPPORTED'; e.retryable = false;
        return Promise.reject(e);
      }
      return provider.sendButtons(jid, text, buttons);
    },
    sendList: (jid, text, buttonText, rows, opts) => {
      if (typeof provider.sendList !== 'function') {
        const e = new Error(`Pesan daftar belum didukung pada koneksi ${label}.`); e.code = 'NOT_SUPPORTED'; e.retryable = false;
        return Promise.reject(e);
      }
      return provider.sendList(jid, text, buttonText, rows, opts);
    },
    getAdapter: () => provider.getAdapter(),
    handleWebhook: (...a) => provider.handleWebhook(...a),
    provider,
    mode,
  };
}

// Modul provider dimuat hanya untuk mode yang aktif dan env-nya lengkap.
const factories = {};
const loadErrors = {};
const active = resolveProviderMode();
if (active.mode === 'watzap' && watzapConfigFromEnv().ok) {
  try { ({ createWatzapProvider: factories.watzap } = await import('./wa-watzap-provider.js')); } catch (e) {
    loadErrors.watzap = e;
    console.error('[wa] modul provider Watzap gagal dimuat:', e?.code || e?.name || 'Error');
  }
}
if (active.mode === 'convia' && conviaConfigFromEnv().ok) {
  try { ({ createConviaProvider: factories.convia } = await import('./wa-convia-provider.js')); } catch (e) {
    loadErrors.convia = e;
    console.error('[wa] modul provider Convia gagal dimuat:', e?.code || e?.name || 'Error');
  }
}

const inst = createWhatsAppFacade({ factories, loadErrors });
export const { wa, start, stop, logout, sendText, sendTemplate, sendButtons, sendList, getAdapter, handleWebhook, provider, mode } = inst;

/** Kirim gambar (QRIS): belum didukung pada API resmi (butuh URL publik). Pipeline meminta admin mengirim manual. */
export const sendImage = () => {
  const e = new Error('Pengiriman gambar belum didukung pada koneksi ini.'); e.code = 'NOT_SUPPORTED'; e.retryable = false;
  return Promise.reject(e);
};
