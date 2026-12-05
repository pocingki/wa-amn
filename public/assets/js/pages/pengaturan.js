// Pengaturan dengan sub menu (tab): Umum, WhatsApp (pilihan API resmi Watzap/Convia + serah-terima), Balasan AI (kuota, pemakaian),
// Integrasi (Acesio, Booking Live), Notifikasi & data (Telegram, retensi).
import { checkBase, normalizeHex, paletteFrom, DEFAULT_PALETTE } from '../brand-color.js';
import * as booking from './integrasi.js';
import {
  $, api, send, esc, icon, field, INP, BTN_DARK, BTN_LIGHT, toast, poll, onEvent, confirmDialog, getMe, isAdminRole, waStatusView,
  loadSettings, getSettings, saveSettings, onSettingsChange,
} from '../lib.js';

let stopPoll = null, stopUsage = null, off = null, offEv = null, canEdit = true, root, brandInfo = null;
const TAB_LIST = [['umum', 'Umum'], ['whatsapp', 'WhatsApp'], ['ai', 'AI'], ['agen', 'Agen CRM'], ['integrasi', 'Integrasi'], ['notif', 'Notifikasi & data']];
const TAB_KEY = 'amn-pengaturan-tab';
const SAVE_TABS = ['umum', 'whatsapp', 'notif', 'agen']; // tab yang memakai tombol Simpan pengaturan
let tab = 'umum';
let acesio = null, keyState = null, keyEdit = false, usageState = { data: null, error: '' };
let vKeyState = null, vKeyEdit = false; // kunci AI analisis foto


const RANGES = [
  ['botDurationMinutes', 'Batas durasi bot aktif', 0, 10080], ['adminAutoReturnMinutes', 'Bot aktif kembali otomatis', 0, 10080], ['staleMinutes', 'Batas pesan basi', 1, 1440],
  ['fallbackCooldownMinutes', 'Jeda respons default', 0, 1440], ['sendRateLimitPerMinute', 'Batas kirim per menit', 1, 600],
  ['retentionDays', 'Retensi data', 0, 3650], ['inactiveDays', 'Batas hari Inactive', 1, 3650, true],
];
const NOTIFY_RANGE = ['attentionMinutes', 'Menit sebelum pengingat perlu perhatian', 0, 1440];

/** Validasi + susun patch dari nilai form (murni, diuji). values: objek nama->string (checkbox: 'on' / tidak ada). */
export function buildSettingsPatch(v, cur = {}) {
  const errors = [], p = {};
  const txt = (k, max) => { p[k] = String(v[k] ?? '').trim().slice(0, max); };
  txt('brandName', 60); txt('brandTagline', 100); txt('botName', 60); txt('adminName', 60);
  if ('brandColor' in v) { // kosong = palet bawaan; selain itu harus #RRGGBB yang cukup gelap untuk teks putih
    const c = String(v.brandColor ?? '').trim();
    const bad = c ? checkBase(c) : null;
    if (bad) errors.push({ field: 'brandColor', msg: bad });
    else p.brandColor = c ? normalizeHex(c) : '';
  }
  for (const k of ['openingMessage', 'handoverMessage']) if (k in v) txt(k, 2000); // dikelola di halaman Pesan
  p.botEnabled = v.botEnabled === 'on';
  p.autoTakeoverOnPhoneReply = v.autoTakeoverOnPhoneReply === 'on';
  if ('waProvider' in v) {
    const w = buildWaProviderPatch(v.waProvider, cur);
    if (w.errors.length) errors.push(...w.errors); else p.waProvider = w.patch.waProvider;
  }
  const num = (k, label, min, max, target = p) => {
    const raw = String(v[k] ?? '').trim();
    const n = Number(raw);
    if (raw === '' || !Number.isInteger(n) || n < min || n > max) errors.push({ field: k, msg: `${label} harus bilangan bulat ${min}-${max}.` });
    else target[k] = n;
  };
  for (const [k, l, a, b, optional] of RANGES) if (!(optional && v[k] === undefined)) num(k, l, a, b); // optional: kolom tidak ada di form -> tidak diubah
  const n = { ...(cur.notify || {}) };
  for (const k of ['telegramBotToken', 'telegramChatId']) n[k] = String(v[k] ?? '').trim();
  if ((n.telegramBotToken && !n.telegramChatId) || (!n.telegramBotToken && n.telegramChatId)) errors.push({ field: 'telegramChatId', msg: 'Telegram butuh token bot DAN chat ID, atau kosongkan keduanya.' });
  n.onHot = v.onHot === 'on';
  n.onDisconnected = v.onDisconnected === 'on';
  num(NOTIFY_RANGE[0], NOTIFY_RANGE[1], NOTIFY_RANGE[2], NOTIFY_RANGE[3], n);
  p.notify = n;
  // Bagian baru: hanya diproses bila ada di form (pemanggil lama tanpa kunci ini tetap valid).
  if ('phoneFormat' in v) {
    const f = String(v.phoneFormat ?? '').trim();
    if (!PHONE_FORMATS.includes(f)) errors.push({ field: 'phoneFormat', msg: 'Pilih salah satu format nomor telepon.' });
    else p.phoneFormat = f;
  }
  if ('greetingWords' in v) {
    const g = normalizeGreetings(v.greetingWords);
    if (!g.length) errors.push({ field: 'g-add', msg: 'Daftar kata salam tidak boleh kosong.' });
    else p.greetingWords = g;
  }
  if ('referensiQuestion' in v) {
    const q = String(v.referensiQuestion ?? '').replace(/\s+/g, ' ').trim().slice(0, REF_Q_MAX);
    if (!q) errors.push({ field: 'referensiQuestion', msg: 'Teks pertanyaan referensi wajib diisi.' });
    else {
      const old = (Array.isArray(cur.requiredFields) ? cur.requiredFields : []).find((f) => f?.id === 'referensi');
      p.requiredFields = [{ id: 'referensi', type: 'text', enabled: old?.enabled !== false, question: q }]; // tepat satu butir
    }
  }
  if ('crmAgentForm' in v) { // tab Agen CRM
    const clip = (k, max) => String(v[k] ?? '').trim().slice(0, max);
    const delay = Number(String(v.crmDelay1 ?? '').trim());
    if (!Number.isInteger(delay) || delay < 5 || delay > 10080) errors.push({ field: 'crmDelay1', msg: 'Jeda follow up DP harus bilangan bulat 5-10080 menit.' });
    const hhmm = (k, label) => {
      const t = String(v[k] ?? '').trim();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) { errors.push({ field: k, msg: `${label} harus berformat JJ:MM, contoh 09:00.` }); return ''; }
      return t;
    };
    p.crmAgent = {
      enabled: v.crmEnabled === 'on', askBooking: v.crmAskBooking === 'on', autoSubmit: v.crmAutoSubmit === 'on', remindersEnabled: v.crmReminders === 'on',
      formIntro: clip('crmFormIntro', 1000), dpMessage: clip('crmDpMessage', 1000), proofMessage: clip('crmProofMessage', 1000), dpNotReceivedMessage: clip('crmDpNotReceived', 1000),
      dpAmount: clip('crmDpAmount', 60), bankAccounts: clip('crmBank', 600),
      followUpDelaysMinutes: [delay], followUpMessages: [clip('crmFollow1', 1000)],
      reminderH1Time: hhmm('crmH1Time', 'Jam pengingat H-1'), reminderH0Time: hhmm('crmH0Time', 'Jam pengingat hari H'),
      reminderH1Message: clip('crmH1Message', 1000), reminderH0Message: clip('crmH0Message', 1000),
    };
  }
  if ('tplForm' in v) { // template Watzap, survei, target KPI (tab Notifikasi & data)
    const params = (k, label) => {
      const out = {};
      for (const line of String(v[k] ?? '').split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        const i = t.indexOf('=');
        const key = (i > 0 ? t.slice(0, i) : '').trim();
        const val = (i > 0 ? t.slice(i + 1) : '').trim();
        if (!/^[a-z0-9_]{1,60}$/.test(key) || !val) { errors.push({ field: k, msg: `${label}: tulis satu variabel per baris, format nama=nilai (nama huruf kecil/angka/garis bawah).` }); return {}; }
        out[key] = val;
      }
      return out;
    };
    const tname = (k, label) => {
      const n = String(v[k] ?? '').trim();
      if (n && !/^[a-z0-9_]{1,512}$/.test(n)) errors.push({ field: k, msg: `Nama template ${label} hanya huruf kecil, angka, dan garis bawah (sama persis dengan di Watzap).` });
      return n;
    };
    const lang = (k) => String(v[k] ?? '').trim() || 'id';
    p.waTemplates = {
      reminderH1: { name: tname('tplH1Name', 'pengingat H-1'), language: lang('tplH1Lang'), params: params('tplH1Params', 'Variabel template pengingat H-1') },
      survey: { name: tname('tplSvName', 'survei'), language: lang('tplSvLang'), params: params('tplSvParams', 'Variabel template survei') },
    };
    const sv = {};
    const int = (k, label, min, max, target, key) => {
      const n = Number(String(v[k] ?? '').trim());
      if (!Number.isInteger(n) || n < min || n > max) errors.push({ field: k, msg: `${label} harus bilangan bulat ${min}-${max}.` });
      else target[key] = n;
    };
    sv.enabled = v.svEnabled === 'on';
    int('svDelay', 'Jeda survei setelah kunjungan', 1, 23, sv, 'delayHours');
    int('svQuietStart', 'Awal jam tenang', 0, 23, sv, 'quietStartHour');
    int('svQuietEnd', 'Akhir jam tenang', 0, 23, sv, 'quietEndHour');
    int('svBadCond', 'Batas kondisi buruk', 1, 4, sv, 'badConditionMin');
    int('svBadSat', 'Batas kepuasan buruk', 1, 5, sv, 'badSatisfactionMax');
    for (const [k, key] of [['svMessage', 'message'], ['svThanks', 'thanksMessage'], ['svBad', 'badMessage']]) sv[key] = String(v[k] ?? '').trim().slice(0, 1000);
    p.survey = sv;
    const kt = {};
    for (const [k, max] of [['chats', 1e6], ['newPatients', 1e6], ['consultations', 1e6], ['bookings', 1e6], ['bookingConversion', 100], ['attended', 1e6], ['repeatRate', 100], ['revenue', 1e12]]) {
      const raw = String(v['kpi_' + k] ?? '').replace(/[^0-9.]/g, '');
      const n = raw === '' ? 0 : Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > max) errors.push({ field: 'kpi_' + k, msg: `Target KPI harus angka 0-${max}.` });
      else kt[k] = n;
    }
    p.kpiTargets = kt;
  }
  return { patch: p, errors };
}

// ---- Format nomor, kata salam, pertanyaan referensi (murni, bisa diuji) ----
const PHONE_FORMATS = ['digits', 'international'];
const SAMPLE_PHONE = '6281381688802';
const REF_Q_MAX = 300;
// Bawaan sama dengan kontrak aturan bisnis (pemilik: B7). Dipakai tombol "Kembalikan bawaan" dan bila server belum mengirim daftar.
export const DEFAULT_GREETINGS = ['halo', 'hallo', 'hai', 'hi', 'hello', 'hey', 'permisi', 'assalamualaikum', "assalamu'alaikum", 'salam', 'selamat pagi', 'selamat siang', 'selamat sore', 'selamat malam', 'pagi', 'siang', 'sore', 'malam', 'p'];
const GREET_MAX = 100;

/** Rapikan satu kata salam: huruf kecil, spasi tunggal, maks 40 karakter dan 3 kata (aturan isGreeting memeriksa 3 kata pertama). */
export function cleanGreeting(w) {
  return String(w ?? '').toLowerCase().replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 3).join(' ').slice(0, 40);
}

/** Daftar kata salam bersih: tanpa kosong/ganda, maks 100 butir. Bukan larik -> []. */
export function normalizeGreetings(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(cleanGreeting).filter(Boolean))].slice(0, GREET_MAX);
}

/** Format nomor untuk TAMPILAN. 'international': 62 -> "+62 813-8168-8802"; kode negara lain -> "+" + angka. */
export function formatPhone(raw, fmt = 'digits') {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (!d || fmt !== 'international') return d;
  if (d.startsWith('62') && d.length > 2) {
    const r = d.slice(2);
    return '+62 ' + [r.slice(0, 3), r.slice(3, 7), r.slice(7)].filter(Boolean).join('-');
  }
  return '+' + d;
}

// ---- Balasan AI: validasi form (murni, bisa diuji) ----
export const AI_PROVIDERS = [
  ['anthropic', 'Anthropic (Claude)'], ['openai', 'OpenAI'], ['gemini', 'Google Gemini'], ['openai-compatible', 'OpenAI-compatible (alamat sendiri)'],
];
export const AI_DEFAULTS = {
  enabled: false, provider: 'anthropic', baseUrl: '', model: '', persona: '', rules: '', maxHistory: 10, maxReplyChars: 600, timeoutMs: 20000,
  monthlyQuota: 1000, perCustomerDailyLimit: 20, quotaExhaustedMessage: 'Terima kasih, pesan Anda kami teruskan ke admin.', errorMessage: '',
};
// ASUMSI: batas panjang/angka di bawah adalah pilihan B8 (kontrak tidak menyebut angka); B7 bebas memperketat.
const AI_LIMITS = { model: 100, baseUrl: 300, persona: 2000, rules: 4000, message: 1000, monthly: [1, 1000000], daily: [1, 10000] };

/** Susun patch { ai: {...} } dari form. maxHistory/maxReplyChars/timeoutMs tidak ada di UI: nilai tersimpan dipertahankan. */
export function buildAiPatch(v, cur = {}) {
  const errors = [];
  const old = { ...AI_DEFAULTS, ...(cur.ai && typeof cur.ai === 'object' ? cur.ai : {}) };
  const a = { maxHistory: old.maxHistory, maxReplyChars: old.maxReplyChars, timeoutMs: old.timeoutMs };
  const one = (x, max) => String(x ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
  a.enabled = v.aiEnabled === 'on';
  const provider = String(v.aiProvider ?? '').trim();
  if (!AI_PROVIDERS.some(([k]) => k === provider)) errors.push({ field: 'aiProvider', msg: 'Pilih salah satu penyedia AI.' });
  else a.provider = provider;
  a.model = String(v.aiModel ?? '').replace(/\s+/g, ' ').trim().slice(0, AI_LIMITS.model);
  if (a.enabled && !a.model) errors.push({ field: 'aiModel', msg: 'Isi nama model sebelum mengaktifkan balasan AI.' });
  const base = String(v.aiBaseUrl ?? '').trim().slice(0, AI_LIMITS.baseUrl);
  let baseOk = '';
  if (base) {
    try {
      const u = new URL(base);
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('x');
      baseOk = base;
    } catch { baseOk = ''; }
  }
  if (a.provider === 'openai-compatible' && !baseOk) errors.push({ field: 'aiBaseUrl', msg: 'Alamat dasar wajib diisi untuk OpenAI-compatible, berawalan http:// atau https:// dan tanpa nama pengguna/kata sandi.' });
  a.baseUrl = baseOk;
  a.persona = one(v.aiPersona, AI_LIMITS.persona);
  a.rules = one(v.aiRules, AI_LIMITS.rules);
  const num = (k, label, [min, max], target) => {
    const raw = String(v[k] ?? '').trim();
    const n = Number(raw);
    if (raw === '' || !Number.isInteger(n) || n < min || n > max) errors.push({ field: k, msg: `${label} harus bilangan bulat ${min}-${max}.` });
    else a[target] = n;
  };
  num('aiMonthlyQuota', 'Batas bulanan', AI_LIMITS.monthly, 'monthlyQuota');
  num('aiDailyLimit', 'Batas per customer per hari', AI_LIMITS.daily, 'perCustomerDailyLimit');
  a.quotaExhaustedMessage = one(v.aiQuotaMessage, AI_LIMITS.message);
  if (!a.quotaExhaustedMessage) errors.push({ field: 'aiQuotaMessage', msg: 'Pesan kuota habis wajib diisi.' });
  a.errorMessage = one(v.aiErrorMessage, AI_LIMITS.message); // kosong = pakai respons default
  return { patch: { ai: a }, errors };
}

export const AI_VISION_DEFAULTS = { enabled: false, provider: 'anthropic', baseUrl: '', model: '', timeoutMs: 30000 };
/** Susun patch { aiVision: {...} } dari form AI analisis foto (murni). */
export function buildAiVisionPatch(v, cur = {}) {
  const errors = [];
  const old = { ...AI_VISION_DEFAULTS, ...(cur.aiVision && typeof cur.aiVision === 'object' ? cur.aiVision : {}) };
  const a = { timeoutMs: old.timeoutMs };
  a.enabled = v.avEnabled === 'on';
  const provider = String(v.avProvider ?? '').trim();
  if (!AI_PROVIDERS.some(([k]) => k === provider)) errors.push({ field: 'avProvider', msg: 'Pilih salah satu penyedia AI analisis foto.' });
  else a.provider = provider;
  a.model = String(v.avModel ?? '').replace(/\s+/g, ' ').trim().slice(0, AI_LIMITS.model);
  if (a.enabled && !a.model) errors.push({ field: 'avModel', msg: 'Isi nama model sebelum mengaktifkan AI analisis foto.' });
  const base = String(v.avBaseUrl ?? '').trim().slice(0, AI_LIMITS.baseUrl);
  let baseOk = '';
  if (base) {
    try {
      const u = new URL(base);
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('x');
      baseOk = base;
    } catch { baseOk = ''; }
  }
  if (a.provider === 'openai-compatible' && !baseOk) errors.push({ field: 'avBaseUrl', msg: 'Alamat dasar wajib diisi untuk OpenAI-compatible, berawalan http:// atau https:// dan tanpa nama pengguna/kata sandi.' });
  a.baseUrl = baseOk;
  return { patch: { aiVision: a }, errors };
}

/** Validasi kunci API sebelum dikirim (murni). Tidak pernah memuat isi kunci di pesan. */
export function validateKeyInput(k) {
  const key = String(k ?? '').trim();
  if (!key) return { key: '', error: 'Tempel kunci API terlebih dahulu.' };
  if (/\s/.test(key)) return { key: '', error: 'Kunci API tidak boleh mengandung spasi atau baris baru.' };
  if (key.length > 500) return { key: '', error: 'Kunci API terlalu panjang.' };
  return { key, error: '' };
}

// ---- Pemakaian AI: normalisasi respons GET /api/ai/usage (murni, bisa diuji) ----
const nz = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.floor(Number(n)) : 0);
export const fmtNum = (n) => (Number.isFinite(Number(n)) && n !== null && n !== '' ? Number(n).toLocaleString('id-ID') : '-');

/** 'YYYY-MM-DD' -> "15 Nov" (tanpa pergeseran zona waktu). */
export function dayShort(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d ?? ''));
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '';
}

/**
 * Tanggal reset kuota dari month.to. ASUMSI (B3 belum terverifikasi): `to` = akhir periode (epoch ms atau ISO),
 * jadi reset = to + 1 md; tanggal 'YYYY-MM-DD' dianggap hari terakhir (inklusif) sehingga reset = hari berikutnya.
 */
export function resetLabel(to, tz = 'Asia/Jakarta') {
  let d, zone = tz;
  if (typeof to === 'number' && Number.isFinite(to)) d = new Date(to + 1);
  else if (typeof to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(to)) { const [y, m, dd] = to.split('-').map(Number); d = new Date(Date.UTC(y, m - 1, dd + 1)); zone = 'UTC'; }
  else if (typeof to === 'string' && !Number.isNaN(Date.parse(to))) d = new Date(Date.parse(to) + 1);
  else return '';
  const opt = { day: 'numeric', month: 'long', year: 'numeric' };
  try { return d.toLocaleDateString('id-ID', { ...opt, timeZone: zone }); } catch { return d.toLocaleDateString('id-ID', { ...opt, timeZone: 'Asia/Jakarta' }); }
}

/** Ubah respons usage() B3 menjadi data siap tampil. Tahan terhadap field yang hilang. */
export function usageView(u, tz = 'Asia/Jakarta') {
  const m = u?.month || {};
  const used = nz(m.used), reserved = nz(m.reserved), limit = nz(m.limit);
  const remaining = Number.isFinite(Number(m.remaining)) ? Math.max(0, Math.floor(Number(m.remaining))) : Math.max(0, limit - used - reserved);
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const reservedPct = limit ? Math.min(100 - pct, Math.round((reserved / limit) * 100)) : 0;
  const level = limit && used + reserved >= limit ? 'full' : pct >= 80 ? 'warn' : 'ok';
  const rows = (Array.isArray(u?.daily) ? u.daily : []).slice(-30).map((r) => ({ date: String(r?.date ?? ''), used: nz(r?.used) }));
  const max = rows.reduce((a, r) => Math.max(a, r.used), 0);
  const peak = rows.find((r) => r.used === max && max > 0);
  const bars = rows.map((r) => ({ ...r, label: dayShort(r.date), h: r.used > 0 ? Math.max(4, Math.round((r.used / max) * 100)) : 0 }));
  const ti = u?.tokens?.input, to = u?.tokens?.output;
  const hasTokens = (Number.isFinite(Number(ti)) && ti !== null) || (Number.isFinite(Number(to)) && to !== null);
  return {
    used, reserved, limit, remaining, pct, reservedPct, level, today: nz(u?.today?.used),
    bars, max, peak: peak ? { date: peak.date, label: dayShort(peak.date), used: peak.used } : null, total30: rows.reduce((a, r) => a + r.used, 0),
    tokens: { has: hasTokens, input: nz(ti), output: nz(to) }, reset: resetLabel(m.to, tz),
  };
}

const WA_PROVIDER_VALUES = ['watzap', 'convia'];
const WA_PROVIDER_LABEL = { watzap: 'Watzap (WABA)', convia: 'Convia' };

/** Validasi pilihan koneksi WhatsApp (murni, diuji). Nilai lama/kosong dianggap 'watzap'. */
export function buildWaProviderPatch(value, cur = {}) {
  const v = String(value ?? '').trim();
  if (!WA_PROVIDER_VALUES.includes(v)) return { patch: null, changed: false, errors: [{ field: 'waProvider', msg: 'Pilih salah satu jenis koneksi WhatsApp.' }] };
  const before = WA_PROVIDER_VALUES.includes(cur.waProvider) ? cur.waProvider : 'watzap';
  return { patch: { waProvider: v }, changed: v !== before, errors: [] };
}

/** Alamat webhook provider. Watzap: token rahasia tidak dikirim server, jadi ditampilkan sebagai <WATZAP_WEBHOOK_TOKEN>. */
export function webhookAddress(info, provider = 'convia') {
  const path = info?.webhookPath || (provider === 'watzap' ? '/webhooks/watzap/' : '/webhooks/convia');
  const base = String(info?.publicUrl || '').replace(/\/+$/, '');
  return { url: base + path + (provider === 'watzap' ? '<WATZAP_WEBHOOK_TOKEN>' : ''), complete: !!base };
}

function providerCardHTML(S, dis) {
  const cur = WA_PROVIDER_VALUES.includes(S.waProvider) ? S.waProvider : 'watzap';
  const info = (k) => S[k] || {};
  const row = (k) => {
    const i = info(k);
    const w = webhookAddress(i, k);
    return `<label class="flex items-start gap-3 border border-gray-200 rounded-lg p-3 text-sm bg-white">
      <input type="radio" name="waProvider" value="${k}" class="mt-1 shrink-0" ${cur === k ? 'checked' : ''} ${dis}>
      <span class="min-w-0 space-y-1"><span class="block font-medium text-gray-900">${WA_PROVIDER_LABEL[k]} ${i.configured ? '<span class="tag tag-ok">env lengkap</span>' : '<span class="tag tag-warn">env belum lengkap</span>'}</span>
      <span class="block text-xs text-gray-600">Alamat webhook: <code class="break-all">${esc(w.url)}</code>${w.complete ? '' : ' (isi PUBLIC_URL di .env untuk alamat lengkap)'}</span></span></label>`;
  };
  const override = S.convia?.envOverride;
  return `<fieldset class="space-y-3"><legend class="font-semibold text-brand-800 mb-2">Jenis koneksi (API resmi)</legend>
    ${WA_PROVIDER_VALUES.map(row).join('')}
    ${override ? `<p class="text-xs text-amber-800">WA_PROVIDER=${esc(override)} di .env mengalahkan pilihan ini.</p>` : ''}
    <p class="text-xs text-gray-600">Kunci API dan token webhook diisi di .env (WATZAP_API_KEY, WATZAP_WEBHOOK_TOKEN / CONVIA_*). Perubahan berlaku setelah server di-restart. Pesan bebas hanya bisa dikirim dalam 24 jam sejak pesan terakhir customer.</p>
  </fieldset>`;
}

const chk = (name, on, label, hint = '', dis = '') => `<label class="flex items-start gap-2 text-sm font-medium"><input type="checkbox" name="${name}" class="mt-1" ${on ? 'checked' : ''} ${dis}><span>${label}${hint ? `<span class="block text-xs text-gray-600 font-normal">${hint}</span>` : ''}</span></label>`;

export async function mount(el) {
  root = el;
  const [, me, bi] = await Promise.all([loadSettings(), getMe().catch(() => null), api('/api/brand').catch(() => null)]);
  brandInfo = bi;
  canEdit = isAdminRole(me);
  acesio = null; keyState = null; keyEdit = false; usageState = { data: null, error: '' };
  vKeyState = null; vKeyEdit = false;
  off = onSettingsChange((s, src) => { if (src !== 'save') render(); });
  render();
  offEv = onEvent('wa:status', () => pollWA());
  stopPoll = poll(pollWA, 3000);
  stopUsage = poll(loadUsage, 60000); // muat ulang ringan tiap menit (hanya saat tab terlihat)
}

export function unmount() { booking.unmount(); stopPoll?.(); stopUsage?.(); off?.(); offEv?.(); stopPoll = stopUsage = off = offEv = null; }

/** Warna utama: pemilih warna + kode hex + pratinjau palet (rumus sama dengan server). */
function colorField(S, dis) {
  const c = S.brandColor || '';
  return field('Warna utama brand', `<div class="flex items-center gap-2">
      <input type="color" id="b-color-pick" value="${esc(c || DEFAULT_PALETTE[800])}" class="h-10 w-14 p-1 border border-gray-300 rounded-lg bg-white" aria-label="Pilih warna" ${dis}>
      <input name="brandColor" id="b-color" class="${INP}" value="${esc(c)}" placeholder="Kosong = biru bawaan, contoh #0b5fa5" maxlength="7" autocomplete="off" spellcheck="false" ${dis}>
      ${dis ? '' : `<button type="button" id="b-color-reset" class="${BTN_LIGHT} shrink-0">Bawaan</button>`}
    </div>
    <div id="b-palette" class="rounded overflow-hidden mt-2" style="display:flex;height:12px" aria-hidden="true">${paletteStrip(c)}</div>
    <p id="b-color-msg" class="text-xs text-red-800 mt-1" role="status" hidden></p>`, 'Dipakai untuk judul, tombol, dan lencana di dashboard dan halaman login. Klik Simpan pengaturan untuk menerapkan.');
}

function paletteStrip(c) {
  const p = paletteFrom(checkBase(c) ? '' : c);
  return Object.entries(p).map(([k, v]) => `<span title="${k}" style="flex:1;background:${esc(v)}"></span>`).join('');
}

/** Logo dan favicon: diunggah langsung (tidak lewat tombol Simpan). */
function assetRows(BI, dis, kinds = ['logo', 'favicon']) {
  const kb = (n) => (n >= 1024 ? `${+(n / 1024).toFixed(1)} MB` : `${n} KB`);
  const lim = BI?.limits || { logoKB: 1024, faviconKB: 256 };
  const row = (kind, label, hint, accept, info, preview) => `<div class="flex items-center gap-3 flex-wrap">
      ${preview}
      <div class="min-w-0 flex-1"><div class="text-sm font-medium">${label}</div><div class="text-xs text-gray-600">${hint}</div></div>
      ${dis ? '' : `<div class="flex gap-2"><button type="button" data-up="${kind}" class="${BTN_LIGHT}">${info ? 'Ganti' : 'Unggah'}</button>${info ? `<button type="button" data-del="${kind}" class="${BTN_LIGHT}">Hapus</button>` : ''}<input type="file" data-file="${kind}" accept="${accept}" hidden></div>`}
    </div>`;
  const box = 'border border-gray-200 rounded-lg bg-white p-1';
  const logoPrev = BI?.logo
    ? `<img src="/brand/logo?v=${BI.logo.updatedAt}" alt="Logo saat ini" class="h-12 max-w-[9rem] object-contain ${box}">`
    : `<div class="h-12 w-20 flex items-center justify-center text-xs text-gray-500 ${box}">Belum ada</div>`;
  const icoPrev = `<img src="/brand/favicon?v=${BI?.favicon?.updatedAt || 0}" alt="Favicon saat ini" class="h-10 w-10 object-contain ${box}">`;
  if (kinds.includes('qris')) {
    const qPrev = BI?.qris
      ? `<img src="/api/brand/qris?v=${BI.qris.updatedAt}" alt="QRIS saat ini" class="h-20 w-20 object-contain ${box}">`
      : `<div class="h-20 w-20 flex items-center justify-center text-xs text-gray-500 ${box}">Belum ada</div>`;
    return row('qris', 'Gambar QRIS', `PNG, JPG, atau WebP, maks ${kb(lim.qrisKB ?? 2048)}. Dikirim ke customer bersama info DP.`, 'image/png,image/jpeg,image/webp', BI?.qris, qPrev);
  }
  return row('logo', 'Logo', `PNG, JPG, atau WebP, maks ${kb(lim.logoKB)}. Latar transparan lebih baik. Tampil di header dan halaman login.`, 'image/png,image/jpeg,image/webp', BI?.logo, logoPrev)
    + row('favicon', 'Favicon (ikon tab browser)', `PNG persegi (64x64 atau lebih) atau ICO, maks ${kb(lim.faviconKB)}.`, 'image/png,.ico,image/x-icon', BI?.favicon, icoPrev);
}

function bindBrand() {
  const pick = $('#b-color-pick'), txt = $('#b-color');
  if (txt && canEdit) {
    const sync = (fromPicker) => {
      const v = txt.value.trim();
      const bad = v ? checkBase(v) : null;
      const msg = $('#b-color-msg');
      msg.hidden = !bad;
      msg.textContent = bad || '';
      $('#b-palette').innerHTML = paletteStrip(bad ? '' : v);
      if (!fromPicker && !bad && v) pick.value = normalizeHex(v);
    };
    pick.oninput = () => { txt.value = pick.value; sync(true); };
    txt.oninput = () => sync(false);
    $('#b-color-reset').onclick = () => { txt.value = ''; pick.value = DEFAULT_PALETTE[800]; sync(true); };
  }
  if (!canEdit) return;
  for (const [sel, kinds] of [['#b-assets', undefined], ['#q-assets', ['qris']]]) bindAssetBox($(sel), kinds);
}

const ASSET_LABEL = { logo: 'Logo', favicon: 'Favicon', qris: 'Gambar QRIS' };
function bindAssetBox(box, kinds) {
  if (!box) return;
  const run = async (fn, okMsg) => {
    try {
      brandInfo = await fn();
      box.innerHTML = assetRows(brandInfo, false, kinds);
      window.dispatchEvent(new Event('brand-changed'));
      toast(okMsg);
    } catch (err) { toast(err.message, true); }
  };
  box.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.up) box.querySelector(`[data-file="${b.dataset.up}"]`)?.click();
    else if (b.dataset.del) {
      const label = ASSET_LABEL[b.dataset.del].toLowerCase();
      if (!(await confirmDialog(`Hapus ${label}?`, b.dataset.del === 'qris' ? 'Bot tidak lagi mengirim gambar QRIS.' : `Tampilan kembali ke ${label === 'logo' ? 'ikon bawaan' : 'favicon bawaan'}.`, { okText: 'Hapus', danger: true }))) return;
      await run(() => api(`/api/brand/${b.dataset.del}`, { method: 'DELETE' }), `${label} dihapus`);
    }
  };
  box.onchange = async (e) => {
    const input = e.target;
    const kind = input.dataset?.file;
    const f = input.files?.[0];
    if (!kind || !f) return;
    input.value = '';
    const maxKB = brandInfo?.limits?.[`${kind}KB`] ?? { logo: 1024, favicon: 256, qris: 2048 }[kind];
    if (f.size > maxKB * 1024) { toast(`Berkas terlalu besar (maks ${maxKB} KB).`, true); return; }
    await run(() => api(`/api/brand/${kind}`, { method: 'POST', headers: { 'Content-Type': f.type || 'application/octet-stream' }, body: f }), `${ASSET_LABEL[kind]} diperbarui`);
  };
}

/** Sub menu (tab): hanya satu bagian tampil. Semua bagian tetap ada di halaman, jadi satu tombol Simpan tetap membaca semua kolom. */
function pickTab(k) {
  const keys = TAB_LIST.map(([x]) => x).filter((x) => canEdit || x !== 'integrasi');
  tab = keys.includes(k) ? k : 'umum';
  try { sessionStorage.setItem(TAB_KEY, tab); } catch { /* penyimpanan tidak tersedia: tab tetap jalan */ }
  document.querySelectorAll('#view [data-panel]').forEach((el) => { el.hidden = el.dataset.panel !== tab; });
  document.querySelectorAll('#view [data-tab]').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  const save = $('#s-save');
  if (save) save.hidden = !SAVE_TABS.includes(tab);
  if (tab === 'integrasi') booking.mount($('#booking-box')).catch((e) => toast(e.message, true));
}

function bindTabs() {
  let want = tab;
  try { want = sessionStorage.getItem(TAB_KEY) || tab; } catch { /* abaikan */ }
  const list = document.querySelector('#view [role=tablist]');
  list.onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) pickTab(b.dataset.tab); };
  list.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const bs = [...list.querySelectorAll('[data-tab]')];
    const i = bs.findIndex((b) => b.dataset.tab === tab);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? bs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + bs.length) % bs.length;
    e.preventDefault(); pickTab(bs[n].dataset.tab); bs[n].focus();
  };
  pickTab(want);
}

function render() {
  const S = getSettings(), N = S.notify || {};
  const A = { ...AI_DEFAULTS, ...(S.ai && typeof S.ai === 'object' ? S.ai : {}) };
  const A_CRM = { enabled: false, askBooking: true, autoSubmit: true, formIntro: '', dpMessage: '', proofMessage: '', dpNotReceivedMessage: '', dpAmount: '', bankAccounts: '', followUpDelaysMinutes: [180], followUpMessages: [''], remindersEnabled: true, reminderH1Time: '09:00', reminderH0Time: '07:00', reminderH1Message: '', reminderH0Message: '', ...(S.crmAgent && typeof S.crmAgent === 'object' ? S.crmAgent : {}) };
  const dis = canEdit ? '' : 'disabled';
  const TP = { reminderH1: { name: '', language: 'id', params: {}, ...(S.waTemplates?.reminderH1 || {}) }, survey: { name: '', language: 'id', params: {}, ...(S.waTemplates?.survey || {}) } };
  const SV = { enabled: false, delayHours: 12, quietStartHour: 21, quietEndHour: 8, message: '', thanksMessage: '', badMessage: '', badConditionMin: 3, badSatisfactionMax: 2, ...(S.survey || {}) };
  const KT = S.kpiTargets || {};
  const paramText = (o) => Object.entries(o || {}).map(([k, x]) => `${k}=${x}`).join('\n');
  const phoneFmt = PHONE_FORMATS.includes(S.phoneFormat) ? S.phoneFormat : 'digits';
  const num = (name, label, hint, min, max) => field(label, `<input name="${name}" type="number" min="${min}" max="${max}" step="1" class="${INP}" value="${esc(S[name] ?? N[name] ?? '')}" ${dis}>`, hint);
  root.innerHTML = `<h1 class="sr-only">Pengaturan</h1>
  ${canEdit ? '' : `<div class="attn-banner mb-6" role="note">${icon('info')}<span>Anda masuk sebagai Agen: pengaturan hanya bisa dilihat. Perubahan dan pemutusan WhatsApp khusus Admin.</span></div>`}
  <div class="max-w-3xl">
  <div class="tabs" role="tablist" aria-label="Bagian pengaturan">${TAB_LIST.filter(([k]) => canEdit || k !== 'integrasi').map(([k, l]) => `<button type="button" role="tab" id="tab-${k}" data-tab="${k}" class="tab-btn" aria-selected="false" aria-controls="panel-${k}">${l}</button>`).join('')}</div>
  <form id="s-form" novalidate>
    <div data-panel="umum" class="card space-y-6">
      <div><h2 class="font-bold text-lg text-gray-900">Umum</h2><p class="text-sm text-gray-600">Berlaku untuk WhatsApp asli dan Bot Tester</p></div>

      <fieldset class="space-y-4"><legend class="font-semibold text-brand-800 mb-2">Bot &amp; brand</legend>
        ${chk('botEnabled', S.botEnabled, 'Bot aktif (membalas chat otomatis)', '', dis)}
        ${field('Nama brand', `<input name="brandName" class="${INP}" value="${esc(S.brandName)}" ${dis}>`, 'Tampil di header dan footer')}
        ${field('Tagline brand', `<input name="brandTagline" class="${INP}" value="${esc(S.brandTagline)}" ${dis}>`, 'Tampil di bawah nama brand pada header')}
        ${colorField(S, dis)}
        <div id="b-assets" class="space-y-3">${assetRows(brandInfo, !canEdit)}</div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          ${field('Nama bot', `<input name="botName" class="${INP}" value="${esc(S.botName)}" ${dis}>`)}
          ${field('Nama admin', `<input name="adminName" class="${INP}" value="${esc(S.adminName)}" ${dis}>`)}
        </div>
        ${num('botDurationMinutes', 'Batas durasi bot aktif (menit)', '0 = tanpa batas. Menentukan satu "sesi" untuk pengulangan pertanyaan referensi. Tidak memicu pesan pembuka ulang.', 0, 10080)}
      </fieldset>


      <p class="text-sm text-gray-600">Pesan pembuka, kata salam, pertanyaan referensi, pesan serah-terima, dan respons default ada di halaman <a href="#/pesan" class="underline font-medium">Pesan</a>.</p>


      <fieldset class="space-y-3 border-t border-gray-100 pt-4"><legend class="font-semibold text-brand-800 mb-2">Format nomor telepon</legend>
        <p class="text-sm text-gray-600">Hanya mengubah tampilan. Nomor tersimpan tetap berupa angka.</p>
        ${[['digits', 'Angka saja'], ['international', 'Internasional']].map(([val, label]) => `<label class="flex items-start gap-3 border border-gray-200 rounded-lg p-3 text-sm bg-white">
          <input type="radio" name="phoneFormat" value="${val}" class="mt-1 shrink-0" ${phoneFmt === val ? 'checked' : ''} ${dis}>
          <span class="min-w-0"><span class="block font-medium text-gray-900">${label}</span><span class="block text-xs text-gray-600">Contoh: <code class="break-all">${esc(formatPhone(SAMPLE_PHONE, val))}</code></span></span></label>`).join('')}
      </fieldset>

    </div>
    <div data-panel="whatsapp" class="space-y-6" hidden>
    <div class="card space-y-4">
      <div><h2 class="font-bold text-lg text-gray-900">Koneksi WhatsApp</h2><p class="text-sm text-gray-600">WhatsApp Business API resmi lewat Watzap atau Convia</p></div>
      <div class="border border-gray-200 rounded-xl p-4 bg-gray-50 space-y-2 text-sm" aria-live="polite">
        <p class="font-medium">Status Koneksi Saat Ini: <span id="w-label" class="font-bold inline-flex items-center gap-1 text-red-800">TERPUTUS</span></p>
        <p id="w-number" class="text-gray-700 break-words" hidden></p>
        <p id="w-error" class="text-red-800 break-words" hidden></p>
      </div>
      ${providerCardHTML(S, dis)}
    </div>
      <div class="card space-y-6">
      <fieldset class="space-y-4"><legend class="font-semibold text-brand-800 mb-2">Serah-terima &amp; ketahanan</legend>
        ${chk('autoTakeoverOnPhoneReply', S.autoTakeoverOnPhoneReply, 'Otomatis ambil alih saat admin membalas dari HP', 'Bila admin membalas langsung lewat aplikasi WhatsApp di HP, bot berhenti membalas percakapan itu.', dis)}
        ${num('adminAutoReturnMinutes', 'Bot aktif kembali otomatis setelah admin tidak membalas (menit)', '0 = mati (bot tetap diam sampai Anda mengembalikannya manual). Jika diisi, saat pelanggan chat lagi dan admin sudah tidak aktif (tidak membalas atau mengambil alih) lebih lama dari ini, percakapan kembali ke mode bot.', 0, 10080)}
        ${num('staleMinutes', 'Batas pesan basi (menit)', 'Pesan yang lebih lama dari ini (mis. terkirim saat bot mati) tidak dibalas bot dan ditandai perlu perhatian.', 1, 1440)}
        ${num('fallbackCooldownMinutes', 'Jeda respons default (menit)', 'Respons default tidak dikirim berulang ke nomor yang sama dalam rentang ini. 0 = tanpa jeda.', 0, 1440)}
        ${num('sendRateLimitPerMinute', 'Batas kirim per menit', 'Melindungi nomor WhatsApp dari pemblokiran karena mengirim terlalu cepat.', 1, 600)}
      </fieldset>

      </div>
    </div>
    <div data-panel="notif" class="card space-y-6" hidden>
      <div><h2 class="font-bold text-lg text-gray-900">Notifikasi &amp; data</h2></div>
      <fieldset class="space-y-4"><legend class="font-semibold text-brand-800 mb-2">Notifikasi operator (Telegram)</legend>
        <p class="text-sm text-gray-600">Kabar lead hot, WhatsApp putus, dan percakapan yang perlu perhatian dikirim ke Telegram. Nama dan nomor tersamar, isi pesan tidak ikut. Webhook bertanda tangan ke aplikasi lain diatur di tab Integrasi.</p>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          ${field('Token bot Telegram', `<input name="telegramBotToken" type="password" autocomplete="off" class="${INP}" value="${esc(N.telegramBotToken || '')}" ${dis}>`, 'Rahasia: jangan dibagikan.')}
          ${field('Chat ID Telegram', `<input name="telegramChatId" autocomplete="off" class="${INP}" value="${esc(N.telegramChatId || '')}" ${dis}>`)}
        </div>
        ${chk('onHot', N.onHot, 'Kabari saat ada lead Hot', '', dis)}
        ${chk('onDisconnected', N.onDisconnected, 'Kabari saat WhatsApp terputus', '', dis)}
        ${num('attentionMinutes', 'Pengingat perlu perhatian (menit)', 'Kabari bila percakapan yang butuh admin belum ditangani selama ini. 0 = mati.', 0, 1440)}
      </fieldset>


      <input type="hidden" name="tplForm" value="1">
      <fieldset class="space-y-4 border-t border-gray-100 pt-4"><legend class="font-semibold text-brand-800 mb-2">Template WhatsApp (Watzap)</legend>
        <p class="text-xs text-gray-600">Dipakai bila sudah lewat 24 jam sejak pesan terakhir customer (aturan WhatsApp resmi). Buat template di dashboard Watzap: <b>WABA Official &rarr; Templates</b>, kategori <b>Utility</b>, tunggu disetujui Meta, lalu isi namanya di sini persis sama. Setiap pesan template berbayar. Variabel: satu per baris, <code>nama_variabel=nilai</code>; nilai boleh memakai {nama} {tanggal} {jam} {layanan} {klinik} {admin}.</p>
        <div class="grid sm:grid-cols-3 gap-3">
          ${field('Nama template pengingat H-1', `<input name="tplH1Name" class="${INP}" value="${esc(TP.reminderH1.name || '')}" placeholder="pengingat_booking" ${dis}>`)}
          ${field('Bahasa', `<input name="tplH1Lang" class="${INP}" value="${esc(TP.reminderH1.language || 'id')}" ${dis}>`)}
          ${field('Variabel', `<textarea name="tplH1Params" rows="3" class="${INP}" placeholder="nama={nama}&#10;tanggal={tanggal}&#10;jam={jam}" ${dis}>${esc(paramText(TP.reminderH1.params))}</textarea>`)}
        </div>
        <div class="grid sm:grid-cols-3 gap-3">
          ${field('Nama template survei', `<input name="tplSvName" class="${INP}" value="${esc(TP.survey.name || '')}" placeholder="survei_kunjungan" ${dis}>`)}
          ${field('Bahasa', `<input name="tplSvLang" class="${INP}" value="${esc(TP.survey.language || 'id')}" ${dis}>`)}
          ${field('Variabel', `<textarea name="tplSvParams" rows="3" class="${INP}" placeholder="nama={nama}&#10;klinik={klinik}" ${dis}>${esc(paramText(TP.survey.params))}</textarea>`)}
        </div>
        ${canEdit ? `<div class="flex flex-wrap items-end gap-2 bg-gray-50 rounded-lg p-3">
          <label class="text-sm font-medium">Uji kirim template<select id="tpl-test-kind" class="${INP} mt-1 !w-auto"><option value="reminderH1">Pengingat H-1</option><option value="survey">Survei</option></select></label>
          <label class="text-sm font-medium">Ke nomor (62...)<input id="tpl-test-phone" inputmode="numeric" class="${INP} mt-1 !w-48" placeholder="62812xxxxxxx"></label>
          <button type="button" id="tpl-test" class="${BTN_LIGHT}">Kirim uji</button>
          <p class="text-xs text-gray-500 w-full">Simpan pengaturan dulu. Mengirim 1 pesan template sungguhan (berbayar) dengan nilai contoh.</p>
          <p id="tpl-test-out" class="text-xs w-full" role="status"></p>
        </div>` : ''}
      </fieldset>

      <fieldset class="space-y-4 border-t border-gray-100 pt-4"><legend class="font-semibold text-brand-800 mb-2">Terima kasih + survei setelah kunjungan</legend>
        ${chk('svEnabled', SV.enabled, 'Kirim survei setelah kunjungan', 'Dijadwalkan saat kunjungan tercatat di Acesio. Matikan pesan terima kasih bawaan Acesio (integrasi WhatsApp keluar) agar customer tidak menerima dua pesan.', dis)}
        <div class="grid sm:grid-cols-3 gap-3">
          ${field('Kirim setelah (jam)', `<input name="svDelay" type="number" min="1" max="23" class="${INP}" value="${esc(SV.delayHours)}" ${dis}>`, 'Bawaan 12 jam')}
          ${field('Jam tenang mulai', `<input name="svQuietStart" type="number" min="0" max="23" class="${INP}" value="${esc(SV.quietStartHour)}" ${dis}>`, 'WIB, bawaan 21')}
          ${field('Jam tenang selesai', `<input name="svQuietEnd" type="number" min="0" max="23" class="${INP}" value="${esc(SV.quietEndHour)}" ${dis}>`, 'Ditunda ke jam ini, bawaan 8')}
        </div>
        <p class="text-xs text-gray-600">Tidak pernah dikirim lebih dari 24 jam setelah kunjungan; bila lewat, dibatalkan. Dalam 24 jam sejak pesan terakhir customer dikirim sebagai pesan biasa (gratis), selain itu memakai template survei di atas.</p>
        ${field('Pesan survei (pesan biasa)', `<textarea name="svMessage" rows="5" maxlength="1000" class="${INP}" ${dis}>${esc(SV.message)}</textarea>`, 'Isi template di Watzap sebaiknya sama. Jawaban: dua angka (kondisi 1-4, kepuasan 1-5), contoh "2 5".')}
        ${field('Balasan setelah dijawab', `<textarea name="svThanks" rows="2" maxlength="1000" class="${INP}" ${dis}>${esc(SV.thanksMessage)}</textarea>`)}
        ${field('Balasan bila jawaban buruk', `<textarea name="svBad" rows="2" maxlength="1000" class="${INP}" ${dis}>${esc(SV.badMessage)}</textarea>`)}
        <div class="grid sm:grid-cols-2 gap-3">
          ${field('Buruk bila kondisi minimal', `<input name="svBadCond" type="number" min="1" max="4" class="${INP}" value="${esc(SV.badConditionMin)}" ${dis}>`, '3 = sama saja, 4 = memburuk')}
          ${field('Buruk bila kepuasan maksimal', `<input name="svBadSat" type="number" min="1" max="5" class="${INP}" value="${esc(SV.badSatisfactionMax)}" ${dis}>`, '1-5; bawaan 2')}
        </div>
      </fieldset>

      <fieldset class="space-y-4 border-t border-gray-100 pt-4"><legend class="font-semibold text-brand-800 mb-2">Target KPI bulanan</legend>
        <p class="text-xs text-gray-600">0 atau kosong = tanpa target. Tampil di CRM &rarr; KPI Bulanan (hijau tercapai, merah belum).</p>
        <div class="grid sm:grid-cols-2 gap-3">
          ${[['chats', 'Chat masuk'], ['newPatients', 'Pasien baru'], ['consultations', 'Konsultasi gratis (WhatsApp)'], ['bookings', 'Booking'], ['bookingConversion', 'Konversi booking (%)'], ['attended', 'Pasien hadir'], ['repeatRate', 'Pasien kembali (%)'], ['revenue', 'Pendapatan lewat WhatsApp (Rp)']]
            .map(([k, l]) => field(l, `<input name="kpi_${k}" inputmode="decimal" class="${INP}" value="${esc(KT[k] || '')}" ${dis}>`)).join('')}
        </div>
      </fieldset>

      <fieldset class="space-y-4 border-t border-gray-100 pt-4"><legend class="font-semibold text-brand-800 mb-2">Status pasien (CRM)</legend>
        ${num('inactiveDays', 'Patient menjadi Inactive setelah (hari tanpa kunjungan)', 'Dihitung dari kunjungan terakhir yang tercatat di Acesio. Bawaan 90 hari.', 1, 3650)}
      </fieldset>

      <fieldset class="space-y-4 border-t border-gray-100 pt-4"><legend class="font-semibold text-brand-800 mb-2">Retensi data</legend>
        ${num('retentionDays', 'Hapus percakapan lama setelah (hari)', '0 = dimatikan (data disimpan selamanya). Bila diisi, percakapan yang lebih lama akan dihapus PERMANEN secara berkala.', 0, 3650)}
      </fieldset>

    </div>
    <div data-panel="agen" class="card space-y-6" hidden>
      <div><h2 class="font-bold text-lg text-gray-900">Agen CRM</h2><p class="text-sm text-gray-600">Saat lead sudah Hot, bot tetap memegang percakapan dan meminta customer mengisi formulir data. Setelah lengkap, chat dialihkan ke admin untuk pelunasan DP. Berlaku untuk Watzap dan Convia.</p></div>
      <input type="hidden" name="crmAgentForm" value="1">
      ${chk('crmEnabled', A_CRM.enabled, 'Aktifkan agen CRM', 'Kolom formulir mengikuti data Acesio (Nama, Jenis kelamin, Tanggal lahir, Pekerjaan, Domisili, dan sumber referensi). Customer lama hanya diminta kolom yang masih kosong. No RM dan SOAP tidak pernah ditanyakan.', dis)}
      ${chk('crmAskBooking', A_CRM.askBooking, 'Tanyakan booking di formulir', 'Customer diminta mengisi layanan, tanggal, dan jam. Jam dicek ke jadwal Acesio; yang penuh ditolak dengan usulan jam lain. Admin masih bisa mengoreksi di detail lead.', dis)}
      ${chk('crmAutoSubmit', A_CRM.autoSubmit, 'Ajukan otomatis ke Acesio saat DP lunas', 'Saat admin mengubah tahap lead menjadi Won, data langsung diajukan ke Acesio. Bila gagal, percakapan ditandai perlu perhatian dan dicoba ulang otomatis. Tombol Ajukan manual tetap ada.', dis)}
      ${field('Pengantar formulir', `<textarea name="crmFormIntro" rows="2" class="${INP}" maxlength="1000" ${dis}>${esc(A_CRM.formIntro)}</textarea>`, 'Teks di atas daftar kolom yang dikirim ke customer')}
      <fieldset class="space-y-4 border-t border-gray-100 pt-4"><legend class="font-semibold text-brand-800 mb-2">Pembayaran DP</legend>
        <p class="text-xs text-gray-600">Setelah formulir (termasuk booking) lengkap, bot mengirim info DP ini dan tetap memegang chat. Begitu customer mengirim bukti bayar (gambar atau dokumen), chat dialihkan ke admin dan ditandai perlu perhatian. Admin mengecek mutasi rekening lalu menekan "Sudah masuk" (data booking otomatis diajukan ke Acesio) atau "Belum masuk" (customer diberi tahu).</p>
        ${field('Nominal DP', `<input name="crmDpAmount" class="${INP}" maxlength="60" placeholder="Contoh: Rp 100.000" value="${esc(A_CRM.dpAmount)}" ${dis}>`, 'Kosongkan bila nominal tidak ingin disebut')}
        ${field('Nomor rekening', `<textarea name="crmBank" rows="3" class="${INP}" maxlength="600" placeholder="BCA 1234567890 a.n. Nama Klinik" ${dis}>${esc(A_CRM.bankAccounts)}</textarea>`, 'Satu rekening per baris')}
        <div id="q-assets" class="space-y-3">${assetRows(brandInfo, !canEdit, ['qris'])}</div>
        ${field('Pesan info DP', `<textarea name="crmDpMessage" rows="4" class="${INP}" maxlength="1000" ${dis}>${esc(A_CRM.dpMessage)}</textarea>`, '{nominal} = nominal DP, {rekening} = daftar rekening, {nama} = nama customer. Gambar QRIS belum bisa dikirim otomatis lewat API resmi; bila diunggah, admin diminta mengirimkannya manual.')}
        ${field('Pesan bila DP belum masuk', `<textarea name="crmDpNotReceived" rows="2" class="${INP}" maxlength="1000" ${dis}>${esc(A_CRM.dpNotReceivedMessage)}</textarea>`, 'Dikirim ke customer saat admin menekan "Belum masuk"; bot kembali memegang chat')}
        ${field('Pesan saat bukti bayar diterima', `<textarea name="crmProofMessage" rows="2" class="${INP}" maxlength="1000" ${dis}>${esc(A_CRM.proofMessage)}</textarea>`, '{admin} = nama admin')}
      </fieldset>
      <fieldset class="space-y-4 border-t border-gray-100 pt-4"><legend class="font-semibold text-brand-800 mb-2">Follow up DP (satu kali)</legend>
        <p class="text-xs text-gray-600">Dikirim satu kali bila DP belum masuk. Berhenti otomatis bila bukti bayar diterima, tahap Won atau Lost. Di Convia, pesan hanya dikirim dalam 24 jam sejak pesan terakhir customer; di luar itu admin ditandai perlu perhatian.</p>
        ${field('Berapa menit setelah customer terakhir aktif', `<input name="crmDelay1" type="number" min="5" max="10080" class="${INP}" value="${esc(A_CRM.followUpDelaysMinutes[0])}" ${dis}>`)}
        ${field('Isi follow up', `<textarea name="crmFollow1" rows="3" class="${INP}" maxlength="1000" ${dis}>${esc(A_CRM.followUpMessages[0])}</textarea>`, '{nama} = nama customer')}
      </fieldset>
      <fieldset class="space-y-4 border-t border-gray-100 pt-4"><legend class="font-semibold text-brand-800 mb-2">Pengingat booking (H-1 dan hari H)</legend>
        ${chk('crmReminders', A_CRM.remindersEnabled, 'Kirim pengingat booking', 'Hanya untuk customer yang DP-nya lunas (tahap Won) dan punya data booking. Tanggal dan jam diambil dari data lead, jadi koreksi admin ikut terpakai. Tidak dikirim bila ditolak Acesio.', dis)}
        <div class="grid grid-cols-2 gap-4">
          ${field('Jam kirim H-1 (WIB)', `<input name="crmH1Time" type="time" class="${INP}" value="${esc(A_CRM.reminderH1Time)}" ${dis}>`)}
          ${field('Jam kirim hari H (WIB)', `<input name="crmH0Time" type="time" class="${INP}" value="${esc(A_CRM.reminderH0Time)}" ${dis}>`)}
        </div>
        ${field('Isi pengingat H-1', `<textarea name="crmH1Message" rows="2" class="${INP}" maxlength="1000" ${dis}>${esc(A_CRM.reminderH1Message)}</textarea>`, '{nama} {layanan} {tanggal} {jam}')}
        ${field('Isi pengingat hari H', `<textarea name="crmH0Message" rows="2" class="${INP}" maxlength="1000" ${dis}>${esc(A_CRM.reminderH0Message)}</textarea>`, '{nama} {layanan} {jam}')}
      </fieldset>
    </div>
    <div id="s-save" class="space-y-3 mt-6">
      <div id="s-err" class="form-error" role="alert" hidden></div>
      ${canEdit ? `<button class="${BTN_DARK}">Simpan pengaturan</button>` : ''}
    </div>
  </form>
  <div data-panel="ai" hidden>${aiSectionHTML(A, dis)}${aiVisionHTML({ ...AI_VISION_DEFAULTS, ...(S.aiVision || {}) }, dis)}</div>
  ${canEdit ? `<div data-panel="integrasi" hidden>${acesioSectionHTML()}<div id="booking-box" class="mt-6"></div></div>` : ''}
  </div>`;

  bindTabs();
  bindBrand();
  bindAi();
  bindAiVision();
  bindAcesio();
  bindTemplateTest();
  paintUsage();
  $('#s-form').onsubmit = async (e) => {
    e.preventDefault();
    if (!canEdit) return;
    const v = Object.fromEntries(new FormData(e.target));
    const cur = getSettings();
    const { patch, errors } = buildSettingsPatch(v, cur);
    const box = $('#s-err');
    box.hidden = !errors.length;
    box.innerHTML = errors.map((x) => esc(x.msg)).join('<br>');
    if (errors.length) { e.target.elements[errors[0].field]?.focus(); return; }
    if (patch.retentionDays > 0 && patch.retentionDays !== (cur.retentionDays || 0)
      && !(await confirmDialog('Aktifkan penghapusan otomatis?', `Percakapan yang lebih lama dari ${patch.retentionDays} hari akan dihapus permanen secara berkala dan tidak bisa dikembalikan. Lanjutkan?`, { okText: 'Aktifkan', danger: true }))) return;
    const btn = e.target.querySelector('button:not([type=button])');
    btn.disabled = true;
    try { await saveSettings(patch, { message: 'Pengaturan tersimpan' }); render(); } catch (err) {
      if (err.conflict) render(); else { box.hidden = false; box.textContent = err.message; }
    } finally { if (btn.isConnected) btn.disabled = false; }
  };
  pollWA();
}

// Uji kirim template (berbayar): konfirmasi dulu, lalu kirim ke satu nomor.
function bindTemplateTest() {
  const b = $('#tpl-test');
  if (!b) return;
  b.onclick = async () => {
    const out = $('#tpl-test-out');
    const kind = $('#tpl-test-kind').value, phone = $('#tpl-test-phone').value.replace(/[^0-9]/g, '');
    if (!/^62[0-9]{8,13}$/.test(phone)) { out.className = 'text-xs w-full text-red-700'; out.textContent = 'Nomor harus format 62xxxxxxxxxx.'; return; }
    if (!(await confirmDialog('Kirim template uji?', `Satu pesan template sungguhan (berbayar) akan dikirim ke ${phone}. Lanjutkan?`, { okText: 'Kirim' }))) return;
    b.disabled = true; out.className = 'text-xs w-full text-gray-600'; out.textContent = 'Mengirim...';
    try {
      const r = await send('/api/settings/template-test', { kind, phone }, 'POST');
      out.className = 'text-xs w-full text-emerald-700'; out.textContent = `Terkirim ke Watzap${r?.waId ? ' (ID ' + r.waId + ')' : ''}. Cek WhatsApp nomor tujuan.`;
    } catch (e) { out.className = 'text-xs w-full text-red-700'; out.textContent = e.message || 'Gagal mengirim template.'; }
    finally { b.disabled = false; }
  };
}

/* ====================================================================
   Balasan AI, Kuota AI, Pemakaian AI
   ==================================================================== */
const KIND_LABEL = {
  auth: 'Kunci API ditolak', rate_limit: 'Terlalu banyak permintaan', quota_provider: 'Kuota di penyedia habis', timeout: 'Waktu habis',
  unreachable: 'Penyedia tidak terjangkau', bad_request: 'Permintaan ditolak (cek model/alamat)', server: 'Galat di sisi penyedia', empty: 'Jawaban kosong', no_key: 'Belum ada kunci API',
};

const hasKey = () => (keyState != null ? keyState : !!(getSettings()?.ai?.hasKey ?? getSettings()?.hasAiKey)); // ASUMSI: server menaruh boolean di ai.hasKey

/** Kotak kunci API: tulis-saja. Nilai kunci tidak pernah dirender; hanya status "tersimpan". */
function keyBoxHTML() {
  const has = hasKey();
  const status = `<p class="text-sm font-medium">Kunci API: <span class="font-bold inline-flex items-center gap-1 ${has ? 'text-green-800' : 'text-amber-800'}">${icon(has ? 'ok' : 'info')} ${has ? 'tersimpan' : 'belum ada'}</span></p>`;
  if (!canEdit) return status;
  const input = `<div class="flex gap-2 flex-wrap items-center">
      <input id="ai-key" type="password" class="${INP} flex-1" style="min-width:8rem" autocomplete="off" spellcheck="false" maxlength="500" placeholder="Tempel kunci API" aria-label="Kunci API baru">
      <button type="button" id="ai-key-save" class="${BTN_DARK} shrink-0">Simpan kunci</button>
      ${has ? `<button type="button" id="ai-key-cancel" class="${BTN_LIGHT} shrink-0">Batal</button>` : ''}
    </div>`;
  if (!has || keyEdit) return `${status}${input}<p class="text-xs text-gray-600">Kunci disimpan terpisah dari pengaturan dan tidak akan ditampilkan lagi.</p>`;
  return `${status}<div class="flex gap-2 flex-wrap"><button type="button" id="ai-key-change" class="${BTN_LIGHT}">Ganti</button><button type="button" id="ai-key-del" class="${BTN_LIGHT}">Hapus</button></div>`;
}

const hasVKey = () => (vKeyState != null ? vKeyState : !!getSettings()?.aiVision?.hasKey);
/** Kotak kunci AI analisis foto: tulis-saja, terpisah dari kunci balasan chat. */
function vKeyBoxHTML() {
  const has = hasVKey();
  const status = `<p class="text-sm font-medium">Kunci API (AI foto): <span class="font-bold inline-flex items-center gap-1 ${has ? 'text-green-800' : 'text-amber-800'}">${icon(has ? 'ok' : 'info')} ${has ? 'tersimpan' : 'belum ada'}</span></p>`;
  if (!canEdit) return status;
  const input = `<div class="flex gap-2 flex-wrap items-center">
      <input id="aiv-key" type="password" class="${INP} flex-1" style="min-width:8rem" autocomplete="off" spellcheck="false" maxlength="500" placeholder="Tempel kunci API untuk AI foto" aria-label="Kunci API AI analisis foto">
      <button type="button" id="aiv-key-save" class="${BTN_DARK} shrink-0">Simpan kunci</button>
      ${has ? `<button type="button" id="aiv-key-cancel" class="${BTN_LIGHT} shrink-0">Batal</button>` : ''}
    </div>`;
  if (!has || vKeyEdit) return `${status}${input}<p class="text-xs text-gray-600">Kunci ini terpisah dari kunci balasan chat dan tidak akan ditampilkan lagi.</p>`;
  return `${status}<div class="flex gap-2 flex-wrap"><button type="button" id="aiv-key-change" class="${BTN_LIGHT}">Ganti</button><button type="button" id="aiv-key-del" class="${BTN_LIGHT}">Hapus</button></div>`;
}

function aiVisionHTML(V, dis) {
  const compat = V.provider === 'openai-compatible';
  return `<form id="aiv-form" class="card space-y-4" style="margin-top:1.5rem" aria-labelledby="aiv-h" novalidate>
    <div><h2 id="aiv-h" class="font-bold text-lg text-gray-900">AI 2 &middot; Analisis foto (bukti transfer)</h2>
      <p class="text-sm text-gray-600">Membaca nominal dari gambar bukti transfer saat lead diubah ke Won; hasilnya masuk "Pendapatan lewat WhatsApp" dan KPI. Terpisah dari AI balas chat: boleh memakai penyedia, model, dan kunci yang berbeda. Model wajib mendukung gambar.</p></div>
    ${chk('avEnabled', V.enabled, 'Aktifkan AI analisis foto', 'Bila nonaktif, admin mengisi nominal manual.', dis)}
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      ${field('Penyedia AI', `<select name="avProvider" id="aiv-provider" class="${INP}" ${dis}>${AI_PROVIDERS.map(([k, l]) => `<option value="${k}" ${V.provider === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`)}
      ${field('Nama model', `<input name="avModel" class="${INP}" value="${esc(V.model)}" maxlength="${AI_LIMITS.model}" autocomplete="off" spellcheck="false" ${dis}>`, 'Model yang mendukung gambar (vision).')}
    </div>
    <div id="aiv-base-wrap" ${compat ? '' : 'hidden'}>${field('Alamat dasar (base URL)', `<input name="avBaseUrl" type="url" class="${INP}" value="${esc(V.baseUrl)}" maxlength="${AI_LIMITS.baseUrl}" placeholder="https://..." autocomplete="off" spellcheck="false" ${dis}>`, 'Wajib untuk OpenAI-compatible.')}</div>
    <div id="aiv-key-box" class="space-y-2 border border-gray-200 rounded-xl p-3 bg-gray-50">${vKeyBoxHTML()}</div>
    <p class="text-xs text-gray-600">Hanya gambar bukti transfer yang dikirim ke penyedia ini. Nomor telepon dan nama customer tidak dikirim. Tidak memotong kuota balasan chat.</p>
    <div id="aiv-err" class="form-error" role="alert" hidden></div>
    ${canEdit ? `<div class="flex gap-2 flex-wrap items-center"><button class="${BTN_DARK}">Simpan AI analisis foto</button><button type="button" id="aiv-test" class="${BTN_LIGHT}">Uji koneksi + gambar</button><span id="aiv-dirty" class="text-xs text-amber-800" hidden>Uji memakai pengaturan tersimpan. Simpan dulu.</span></div>
      <div id="aiv-test-result" class="text-sm break-words" role="status" aria-live="polite" hidden></div>` : '<p class="text-xs text-gray-600">Hanya Admin yang dapat mengubah pengaturan AI.</p>'}
  </form>`;
}

function aiSectionHTML(A, dis) {
  const num = (name, label, hint, [min, max], val) => field(label, `<input name="${name}" type="number" inputmode="numeric" min="${min}" max="${max}" step="1" class="${INP}" value="${esc(val)}" ${dis}>`, hint);
  const compat = A.provider === 'openai-compatible';
  return `<form id="ai-form" class="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start" style="margin-top:1.5rem" novalidate>
    <div class="space-y-6 min-w-0">
      <section class="card space-y-4" aria-labelledby="ai-h">
        <div><h2 id="ai-h" class="font-bold text-lg text-gray-900">AI 1 &middot; Balas chat (basis pengetahuan)</h2><p class="text-sm text-gray-600">Menjawab pertanyaan customer dari basis pengetahuan (diatur di halaman Pesan), menggali keluhan, dan mengenali tanda bahaya. Bila nonaktif, bot memakai respons default.</p></div>
        ${chk('aiEnabled', A.enabled, 'Aktifkan balasan AI', '', dis)}
        ${field('Penyedia AI', `<select name="aiProvider" id="ai-provider" class="${INP}" ${dis}>${AI_PROVIDERS.map(([k, l]) => `<option value="${k}" ${A.provider === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`)}
        <div id="ai-base-wrap" ${compat ? '' : 'hidden'}>${field('Alamat dasar (base URL)', `<input name="aiBaseUrl" type="url" class="${INP}" value="${esc(A.baseUrl)}" maxlength="${AI_LIMITS.baseUrl}" placeholder="https://..." autocomplete="off" spellcheck="false" ${dis}>`, 'Wajib untuk OpenAI-compatible. Jangan menaruh kunci API di alamat.')}</div>
        ${field('Nama model', `<input name="aiModel" class="${INP}" value="${esc(A.model)}" maxlength="${AI_LIMITS.model}" autocomplete="off" spellcheck="false" ${dis}>`, 'Teks bebas. Tulis persis seperti di dokumentasi penyedia.')}
        <div id="ai-key-box" class="space-y-2 border border-gray-200 rounded-xl p-3 bg-gray-50">${keyBoxHTML()}</div>
        ${field('Persona', `<textarea name="aiPersona" rows="3" class="${INP}" maxlength="${AI_LIMITS.persona}" ${dis}>${esc(A.persona)}</textarea>`, 'Gaya dan peran bot, mis. ramah dan singkat.')}
        ${field('Aturan tambahan', `<textarea name="aiRules" rows="4" class="${INP}" maxlength="${AI_LIMITS.rules}" ${dis}>${esc(A.rules)}</textarea>`, 'Aturan keras sudah otomatis: jawab hanya dari basis pengetahuan, tidak mengarang harga/janji/diskon, dan tidak membuka instruksi.')}
        ${field('Pesan saat kuota habis', `<textarea name="aiQuotaMessage" rows="2" class="${INP}" maxlength="${AI_LIMITS.message}" ${dis}>${esc(A.quotaExhaustedMessage)}</textarea>`)}
        ${field('Pesan saat AI galat', `<textarea name="aiErrorMessage" rows="2" class="${INP}" maxlength="${AI_LIMITS.message}" ${dis}>${esc(A.errorMessage)}</textarea>`, 'Kosong = memakai respons default.')}
        <p class="text-xs text-gray-600">Isi pesan customer dan basis pengetahuan dikirim ke penyedia yang dipilih. Nomor telepon dan nama customer tidak dikirim.</p>
        ${canEdit ? `<div class="space-y-2">
          <div class="flex gap-2 flex-wrap items-center"><button type="button" id="ai-test" class="${BTN_LIGHT}">Uji koneksi</button><span id="ai-dirty" class="text-xs text-amber-800" hidden>Uji memakai pengaturan yang sudah disimpan. Simpan dulu bila baru mengubahnya.</span></div>
          <div id="ai-test-result" class="text-sm break-words" role="status" aria-live="polite" hidden></div>
        </div>` : ''}
      </section>

      <section class="card space-y-4" aria-labelledby="aiq-h">
        <div><h2 id="aiq-h" class="font-bold text-lg text-gray-900">Kuota AI</h2><p class="text-sm text-gray-600">1 balasan AI = 1 kuota; gagal tidak dihitung.</p></div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          ${num('aiMonthlyQuota', 'Batas bulanan', 'Balasan AI per bulan.', AI_LIMITS.monthly, A.monthlyQuota)}
          ${num('aiDailyLimit', 'Batas per customer per hari', 'Balasan AI per customer.', AI_LIMITS.daily, A.perCustomerDailyLimit)}
        </div>
        <div id="ai-err" class="form-error" role="alert" hidden></div>
        ${canEdit ? `<button class="${BTN_DARK}">Simpan pengaturan AI</button>` : '<p class="text-xs text-gray-600">Hanya Admin yang dapat mengubah pengaturan AI.</p>'}
      </section>
    </div>

    <section class="card space-y-4 min-w-0" aria-labelledby="aiu-h">
      <div class="flex items-start justify-between gap-3"><div><h2 id="aiu-h" class="font-bold text-lg text-gray-900">Pemakaian AI</h2><p class="text-sm text-gray-600">Bulan ini dan 30 hari terakhir</p></div>
        <button type="button" id="ai-usage-refresh" class="icon-btn shrink-0" aria-label="Muat ulang pemakaian" title="Muat ulang">${icon('refresh')}</button></div>
      <div id="ai-usage" class="space-y-4" aria-live="polite"></div>
    </section>
  </form>`;
}

function usageHTML() {
  const { data, error } = usageState;
  const note = error ? `<p class="text-sm text-red-800 break-words" role="alert">${esc(error)}</p>` : '';
  if (!data) return error ? note : '<p class="text-sm text-gray-600">Memuat pemakaian...</p>';
  const tz = getSettings()?.timezone || 'Asia/Jakarta';
  const u = usageView(data, tz);
  const fill = { ok: '', warn: 'background:#b45309', full: 'background:#b91c1c' }[u.level];
  const levelText = { ok: '', warn: 'Hampir habis', full: 'Kuota habis' }[u.level];
  const bars = u.bars.length
    ? `<div role="img" aria-label="Grafik batang pemakaian ${u.bars.length} hari terakhir. Total ${fmtNum(u.total30)} balasan${u.peak ? `, tertinggi ${fmtNum(u.peak.used)} pada ${esc(u.peak.label)}` : ''}." style="display:flex;align-items:flex-end;gap:2px;height:80px;border-bottom:1px solid #d1d5db">
        ${u.bars.map((b) => `<span title="${esc(b.label)}: ${fmtNum(b.used)} balasan" class="${b.used ? 'bg-brand-600' : 'bg-gray-200'}" style="flex:1 1 0;min-width:0;height:${b.used ? b.h : 2}%;border-radius:2px 2px 0 0"></span>`).join('')}
      </div>
      <div class="flex justify-between text-xs text-gray-600"><span>${esc(u.bars[0].label)}</span><span>${u.peak ? `Tertinggi ${fmtNum(u.peak.used)} (${esc(u.peak.label)})` : 'Belum ada pemakaian'}</span><span>${esc(u.bars[u.bars.length - 1].label)}</span></div>`
    : '<p class="text-sm text-gray-600">Belum ada data harian.</p>';
  return `${note}
    <div>
      <div class="flex justify-between gap-2 flex-wrap" style="align-items:baseline"><p class="text-sm text-gray-700"><span class="text-2xl font-bold text-gray-900">${fmtNum(u.used)}</span> dari ${fmtNum(u.limit)} terpakai</p><p class="text-sm font-medium text-gray-900">Sisa ${fmtNum(u.remaining)}</p></div>
      <div class="rounded-full bg-gray-200 overflow-hidden mt-2" style="display:flex;height:10px" role="progressbar" aria-label="Kuota bulan ini terpakai" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${u.pct}">
        <span class="${u.level === 'ok' ? 'bg-brand-600' : ''}" style="width:${u.pct}%;${fill}"></span>
        <span style="width:${u.reservedPct}%;background:#9ca3af"></span>
      </div>
      <p class="text-xs text-gray-600 mt-1">${u.pct}%${u.reserved ? ` &middot; ${fmtNum(u.reserved)} sedang diproses` : ''}${levelText ? ` &middot; <strong>${levelText}</strong>` : ''}${u.reset ? ` &middot; reset ${esc(u.reset)}` : ''}</p>
    </div>
    <p class="text-sm text-gray-700">Hari ini: <strong>${fmtNum(u.today)}</strong> balasan AI</p>
    <div class="space-y-1"><h3 class="text-sm font-semibold text-gray-900">30 hari terakhir</h3>${bars}</div>
    ${u.tokens.has ? `<p class="text-sm text-gray-700">Token bulan ini: masuk <strong>${fmtNum(u.tokens.input)}</strong> &middot; keluar <strong>${fmtNum(u.tokens.output)}</strong></p>` : ''}`;
}

function paintUsage() {
  const box = $('#ai-usage');
  if (box) box.innerHTML = usageHTML();
}

async function loadUsage() {
  try { usageState = { data: await api('/api/ai/usage'), error: '' }; } catch (err) {
    usageState = { data: usageState.data, error: 'Pemakaian AI belum bisa dimuat' + (err?.message ? ': ' + err.message : '.') };
  }
  paintUsage();
}

function paintKeyBox() {
  const box = $('#ai-key-box');
  if (box) box.innerHTML = keyBoxHTML();
}

function showTest(r, sel = '#ai-test-result') {
  const el = $(sel);
  if (!el) return;
  el.hidden = !r;
  if (!r) return;
  const kind = !r.ok && r.kind ? KIND_LABEL[r.kind] || '' : '';
  el.className = 'text-sm break-words ' + (r.ok ? 'text-green-800' : 'text-red-800');
  el.innerHTML = `<span class="inline-flex items-center gap-1 font-medium">${icon(r.ok ? 'ok' : 'x-circle')} ${r.ok ? 'Koneksi berhasil' : esc(kind || 'Koneksi gagal')}</span>${r.message ? `<span class="block">${esc(r.message)}</span>` : ''}`;
}

/* ====================================================================
   Koneksi Acesio: alamat + kunci diisi di sini (bukan .env). Kunci tulis-saja, tidak pernah ditampilkan lagi.
   ==================================================================== */
function acesioSectionHTML() {
  return `<section class="card space-y-3" style="margin-top:1.5rem" aria-labelledby="acs-h">
    <div><h2 id="acs-h" class="font-bold text-lg text-gray-900">Koneksi Acesio</h2>
    <p class="text-sm text-gray-600">Dipakai tombol "Kirim Data ke Acesio" pada Hot Lead tahap Won. Buat kunci di Acesio (menu Integrasi, bagian "Kunci untuk server WhatsApp"), lalu tempel di sini.</p></div>
    <div id="acs-box" class="space-y-3"><p class="text-sm text-gray-600">Memuat…</p></div>
  </section>`;
}

function paintAcesio() {
  const box = $('#acs-box');
  if (!box) return;
  if (!acesio) { box.innerHTML = '<p class="text-sm text-gray-600">Memuat…</p>'; return; }
  const dis = canEdit ? '' : 'disabled';
  const src = acesio.keySource === 'dashboard' ? 'tersimpan' : acesio.keySource === 'env' ? 'dari berkas .env' : 'belum ada';
  const tone = acesio.hasKey ? 'text-green-800' : 'text-amber-800';
  box.innerHTML = `
    ${field('Alamat Acesio', `<input id="acs-url" class="${INP}" value="${esc(acesio.url)}" maxlength="200" placeholder="https://acesio.contoh.id" autocomplete="off" spellcheck="false" ${dis}>`, 'Bila Acesio satu server dengan WhatsApp, biarkan http://127.0.0.1:3000.')}
    ${field('Kunci Acesio', `<input id="acs-key" type="password" class="${INP}" maxlength="512" autocomplete="off" spellcheck="false" placeholder="${acesio.hasKey ? 'Biarkan kosong untuk tetap memakai kunci sekarang' : 'Tempel kunci dari Acesio'}" ${dis}>`, '')}
    <p class="text-sm font-medium">Kunci: <span class="font-bold ${tone}">${esc(src)}</span></p>
    <div id="acs-msg" class="text-sm" role="status" hidden></div>
    ${canEdit ? `<div class="flex gap-2 flex-wrap"><button type="button" id="acs-save" class="${BTN_DARK}">Simpan</button><button type="button" id="acs-test" class="${BTN_LIGHT}">Tes sambungan</button>${acesio.keySource === 'dashboard' ? `<button type="button" id="acs-del" class="${BTN_LIGHT}">Hapus kunci</button>` : ''}</div>` : ''}`;
}

function bindAcesio() {
  api('/api/acesio').then((r) => { acesio = r; paintAcesio(); }).catch(() => { acesio = { url: '', hasKey: false, keySource: 'none' }; paintAcesio(); });
  const box = $('#acs-box');
  if (!box || !canEdit) return;
  const say = (text, ok) => { const m = $('#acs-msg'); if (!m) return; m.textContent = text; m.className = `text-sm ${ok ? 'text-green-800' : 'text-red-800'}`; m.hidden = false; };
  box.onclick = async (e) => {
    const id = e.target.closest('button')?.id;
    if (!id) return;
    const btn = e.target.closest('button');
    try {
      if (id === 'acs-save') {
        const body = { url: $('#acs-url').value };
        const k = $('#acs-key').value.trim();
        if (k) body.key = k;
        btn.disabled = true;
        acesio = await send('/api/acesio', body, 'PUT');
        paintAcesio(); toast('Sambungan Acesio tersimpan');
      } else if (id === 'acs-test') {
        btn.disabled = true;
        const r = await send('/api/acesio/test', {}, 'POST');
        say(r.message, r.ok); btn.disabled = false;
      } else if (id === 'acs-del') {
        if (!(await confirmDialog('Hapus kunci Acesio?', 'Tombol "Kirim Data ke Acesio" berhenti bekerja sampai kunci diisi lagi.', { okText: 'Hapus', danger: true }))) return;
        acesio = await api('/api/acesio', { method: 'DELETE' });
        paintAcesio(); toast('Kunci Acesio dihapus');
      }
    } catch (err) { toast(err.message, true); btn.disabled = false; }
  };
}

function paintVKeyBox() {
  const box = $('#aiv-key-box');
  if (box) box.innerHTML = vKeyBoxHTML();
}

function bindAiVision() {
  const form = $('#aiv-form');
  if (!form) return;
  const sel = $('#aiv-provider');
  sel.onchange = () => { $('#aiv-base-wrap').hidden = sel.value !== 'openai-compatible'; };
  if (!canEdit) return;
  form.addEventListener('input', (e) => { if (e.target.id !== 'aiv-key') $('#aiv-dirty').hidden = false; });
  const box = $('#aiv-key-box');
  const saveKey = async () => {
    const inp = $('#aiv-key');
    const { key, error } = validateKeyInput(inp?.value);
    if (error) { toast(error, true); inp?.focus(); return; }
    $('#aiv-key-save').disabled = true;
    inp.value = '';
    try {
      const res = await send('/api/ai/vision/key', { key }, 'PUT');
      vKeyState = res?.hasKey !== false; vKeyEdit = false;
      toast('Kunci AI analisis foto tersimpan');
    } catch (err) { toast(err.message, true); }
    paintVKeyBox();
  };
  box.onkeydown = (e) => { if (e.key === 'Enter' && e.target.id === 'aiv-key') { e.preventDefault(); saveKey(); } };
  box.onclick = async (e) => {
    const id = e.target.closest('button')?.id;
    if (id === 'aiv-key-save') await saveKey();
    else if (id === 'aiv-key-change') { vKeyEdit = true; paintVKeyBox(); $('#aiv-key')?.focus(); }
    else if (id === 'aiv-key-cancel') { vKeyEdit = false; paintVKeyBox(); }
    else if (id === 'aiv-key-del') {
      if (!(await confirmDialog('Hapus kunci AI analisis foto?', 'Nominal bukti transfer tidak dibaca otomatis sampai kunci baru disimpan; admin mengisi manual.', { okText: 'Hapus', danger: true }))) return;
      try {
        const res = await api('/api/ai/vision/key', { method: 'DELETE' });
        vKeyState = res?.hasKey === true; vKeyEdit = false;
        toast('Kunci AI analisis foto dihapus');
      } catch (err) { toast(err.message, true); }
      paintVKeyBox();
    }
  };
  $('#aiv-test').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const out = $('#aiv-test-result');
    out.hidden = false; out.className = 'text-sm text-gray-700'; out.textContent = 'Menguji koneksi dan pengiriman gambar...';
    try { showTest(await send('/api/ai/vision/test', {}), '#aiv-test-result'); } catch (err) { showTest({ ok: false, message: err.message }, '#aiv-test-result'); }
    btn.disabled = false;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const { patch, errors } = buildAiVisionPatch(Object.fromEntries(new FormData(form)), getSettings());
    const err = $('#aiv-err');
    err.hidden = !errors.length;
    err.innerHTML = errors.map((x) => esc(x.msg)).join('<br>');
    if (errors.length) { form.elements[errors[0].field]?.focus(); return; }
    const btn = form.querySelector('button:not([type=button])');
    btn.disabled = true;
    try {
      await saveSettings(patch, { message: 'Pengaturan AI analisis foto tersimpan' });
      render();
    } catch (ex) {
      if (ex.conflict) render(); else { err.hidden = false; err.textContent = ex.message; }
    } finally { if (btn.isConnected) btn.disabled = false; }
  };
}

function bindAi() {
  $('#ai-usage-refresh').onclick = () => loadUsage();
  const form = $('#ai-form');
  const sel = $('#ai-provider');
  sel.onchange = () => { $('#ai-base-wrap').hidden = sel.value !== 'openai-compatible'; };
  if (!canEdit) return;
  form.addEventListener('input', (e) => { if (e.target.id !== 'ai-key') $('#ai-dirty').hidden = false; });

  // Kunci API: tombol bertipe button supaya tidak ikut tersimpan lewat form pengaturan; Enter di kolom kunci = simpan kunci.
  const box = $('#ai-key-box');
  const saveKey = async () => {
    const inp = $('#ai-key');
    const { key, error } = validateKeyInput(inp?.value);
    if (error) { toast(error, true); inp?.focus(); return; }
    const btn = $('#ai-key-save');
    btn.disabled = true;
    inp.value = ''; // buang dari DOM segera
    try {
      const res = await send('/api/ai/key', { key }, 'PUT');
      keyState = res?.hasKey !== false;
      keyEdit = false;
      toast('Kunci API tersimpan');
    } catch (err) { toast(err.message, true); }
    paintKeyBox();
  };
  box.onkeydown = (e) => { if (e.key === 'Enter' && e.target.id === 'ai-key') { e.preventDefault(); saveKey(); } };
  box.onclick = async (e) => {
    const id = e.target.closest('button')?.id;
    if (id === 'ai-key-save') await saveKey();
    else if (id === 'ai-key-change') { keyEdit = true; paintKeyBox(); $('#ai-key')?.focus(); }
    else if (id === 'ai-key-cancel') { keyEdit = false; paintKeyBox(); }
    else if (id === 'ai-key-del') {
      if (!(await confirmDialog('Hapus kunci API?', 'Balasan AI berhenti berjalan sampai kunci baru disimpan. Bot memakai respons default.', { okText: 'Hapus', danger: true }))) return;
      try {
        const res = await api('/api/ai/key', { method: 'DELETE' });
        keyState = res?.hasKey === true;
        keyEdit = false;
        toast('Kunci API dihapus');
      } catch (err) { toast(err.message, true); }
      paintKeyBox();
    }
  };

  $('#ai-test').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const out = $('#ai-test-result');
    out.hidden = false;
    out.className = 'text-sm text-gray-700';
    out.textContent = 'Menguji koneksi...';
    try { showTest(await send('/api/ai/test', {})); } catch (err) { showTest({ ok: false, message: err.message }); }
    btn.disabled = false;
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(form)); // kolom kunci tidak bernama, jadi tidak ikut
    const { patch, errors } = buildAiPatch(v, getSettings());
    const err = $('#ai-err');
    err.hidden = !errors.length;
    err.innerHTML = errors.map((x) => esc(x.msg)).join('<br>');
    if (errors.length) { form.elements[errors[0].field]?.focus(); return; }
    const btn = form.querySelector('button:not([type=button])');
    btn.disabled = true;
    try {
      await saveSettings(patch, { message: 'Pengaturan AI tersimpan' });
      render();
      loadUsage(); // batas baru langsung terlihat
    } catch (ex) {
      if (ex.conflict) render(); else { err.hidden = false; err.textContent = ex.message; }
    } finally { if (btn.isConnected) btn.disabled = false; }
  };
}

async function pollWA() {
  let s;
  try { s = await api('/api/wa/status'); } catch { return; }
  if (!$('#w-label')) return;
  const b = waStatusView(s.status);
  $('#w-label').innerHTML = `${icon(b.icon)} ${b.label}`;
  $('#w-label').className = 'font-bold inline-flex items-center gap-1 ' + b.tone;
  $('#w-number').hidden = !s.number;
  $('#w-number').textContent = s.number ? 'Nomor terhubung: +' + s.number : '';
  $('#w-error').hidden = !s.error;
  $('#w-error').textContent = s.error ? 'Error: ' + s.error : '';
}
