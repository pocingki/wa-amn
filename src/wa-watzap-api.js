// Klien API Watzap WABA (https://api.watzap.id/v1): kirim teks, gambar via URL, cek kunci, atur webhook.
// Semua dependensi (fetch, waktu, timer) diinjeksi. Tidak ada logging di sini; galat TIDAK pernah memuat
// api_key, isi pesan, nomor tujuan, maupun teks galat mentah dari server (bisa memantulkan isi permintaan).
//
// Fakta dari referensi API Watzap:
//  - Semua endpoint POST JSON; autentikasi lewat field body "api_key" (bukan header).
//  - Status ada di BODY ("status"): "200"/200 = diterima. Beberapa galat dikirim dengan HTTP 200
//    (1007 parameter template, 1008 rate limit), jadi HTTP 200 saja TIDAK berarti sukses.
//  - Kode: 1001 parameter salah, 1002 kunci salah, 1003 WABA belum tersambung / lisensi, 1004 kredensial WABA,
//    1005 template/berkas/galat Meta, 1006 galat Meta, 1007 parameter template, 1008 rate limit (30/menit/akun),
//    1009 paket kedaluwarsa, 3001 perlu upgrade paket. /checking_key memakai status:false.
//  - Respons sukses /waba_send_message (contoh resmi api-docs.watzap.id):
//    {"status":"200","message":"Message sent successfully","ack":"successfully","wamid":"wamid.HBgN...","phone_number":"62...","message_sent":"..."}
// ASUMSI (belum ada di referensi):
//  - Endpoint kirim lain (gambar/template) memakai field "wamid" yang sama; bila tidak ada, body ditelusuri mencari wamid.*.
//    Tanpa ID, pesan tetap dianggap terkirim (agar tidak memicu kirim ganda).
//  - /messages action:status -> data.status = status Meta terakhir (contoh asli: "delivered", status_history[]).
//  - Galat Meta "di luar 24 jam" (kode Meta 131047 / re-engagement) diteruskan di 1005/1006 dan dikenali dari teksnya.

const DEFAULT_BASE_URL = 'https://api.watzap.id/v1';

const CODE_KIND = {
  1001: 'validation',
  1002: 'auth',
  1003: 'config',
  1004: 'config',
  1005: 'provider',
  1006: 'provider',
  1007: 'validation',
  1008: 'rate_limit',
  1009: 'auth',
  3001: 'auth',
};

const MESSAGES = {
  auth: 'Kunci API Watzap ditolak atau paket tidak aktif/kedaluwarsa. Periksa WATZAP_API_KEY dan paket Watzap.',
  config: 'WhatsApp Business API belum tersambung di Watzap (atau kredensial WABA belum lengkap).',
  validation: 'Permintaan ke Watzap tidak valid. Periksa nomor tujuan dan isi pesan.',
  rate_limit: 'Batas Watzap tercapai (30 permintaan per menit). Coba lagi sebentar lagi.',
  window_closed: 'Jendela 24 jam percakapan sudah tertutup. Tunggu pelanggan membalas atau gunakan template.',
  provider: 'Meta/Watzap menolak pesan ini.',
  server: 'Server Watzap bermasalah. Coba lagi nanti.',
  timeout: 'Watzap tidak menjawab tepat waktu. Coba lagi.',
  unreachable: 'Tidak bisa menjangkau Watzap. Periksa koneksi internet dan WATZAP_BASE_URL.',
};

const RETRYABLE = new Set(['rate_limit', 'server', 'timeout', 'unreachable']);

export class WatzapError extends Error {
  constructor(kind, { message, code = null, http = null } = {}) {
    super(message || MESSAGES[kind] || 'Galat Watzap.');
    this.name = 'WatzapError';
    this.kind = kind;
    this.code = code;
    this.http = http;
    this.retryable = RETRYABLE.has(kind);
  }
}

const WINDOW_RE = /131047|re-?engagement|24[\s-]*(hour|jam)|outside.{0,20}window/i;
const WAMID_RE = /^wamid\.[A-Za-z0-9+/=_-]{8,}$/;

/** Cari ID pesan wamid.* di body sukses (field umum dulu, lalu menyusuri objek maksimal 5 tingkat). */
export function findMessageId(json) {
  if (!json || typeof json !== 'object') return null;
  const direct = [
    json.wamid, json.data?.wamid, json.message_id, json.messageId, json.id, json.data?.message_id, json.data?.messageId, json.data?.id,
    json.data?.messages?.[0]?.id, json.messages?.[0]?.id, json.response?.messages?.[0]?.id,
  ];
  for (const v of direct) if (typeof v === 'string' && WAMID_RE.test(v)) return v;
  const seen = new Set();
  const walk = (v, depth) => {
    if (depth > 5 || !v || typeof v !== 'object' || seen.has(v)) return null;
    seen.add(v);
    for (const x of Array.isArray(v) ? v : Object.values(v)) {
      if (typeof x === 'string' && WAMID_RE.test(x)) return x;
      const r = walk(x, depth + 1);
      if (r) return r;
    }
    return null;
  };
  return walk(json, 0);
}

/** Status body -> { ok, code }. "200"/200 = ok; false/angka lain = gagal. */
export function bodyStatus(json) {
  if (!json || typeof json !== 'object') return { ok: false, code: null };
  const s = json.status;
  if (s === true || s === 200 || s === '200') return { ok: true, code: 200 };
  const n = Number(s);
  return { ok: false, code: Number.isInteger(n) && n > 0 ? n : null };
}

/** Body/HTTP gagal -> WatzapError (tanpa teks mentah server, kecuali pengenalan "jendela 24 jam"). */
export function toError(http, json) {
  const { code } = bodyStatus(json);
  const text = json && typeof json === 'object' ? [json.message, json.ack, json.error, JSON.stringify(json.data ?? '')].filter(Boolean).join(' ') : '';
  let kind = code ? CODE_KIND[code] : null;
  if (!kind && json && json.status === false) kind = /rate\s*limit/i.test(text) ? 'rate_limit' : 'auth';
  if ((kind === 'provider' || !kind) && WINDOW_RE.test(text)) kind = 'window_closed';
  if (!kind) {
    if (http === 401 || http === 402 || http === 403) kind = 'auth';
    else if (http === 429) kind = 'rate_limit';
    else if (http >= 500) kind = 'server';
    else kind = 'validation';
  }
  return new WatzapError(kind, { code, http });
}

export function createWatzapApi({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new WatzapError('config', { message: 'WATZAP_API_KEY belum diisi.' });
  if (typeof fetchImpl !== 'function') throw new WatzapError('config', { message: 'Implementasi fetch tidak tersedia.' });
  const base = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const key = apiKey.trim();

  async function post(path, body) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimer(() => { controller.abort(); reject(new WatzapError('timeout')); }, timeoutMs);
    });
    timeout.catch(() => {});
    const work = (async () => {
      const res = await fetchImpl(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ api_key: key, ...body }),
        signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { http: res.status, json };
    })();
    work.catch(() => {});
    try {
      return await Promise.race([work, timeout]);
    } catch (e) {
      if (e instanceof WatzapError) throw e;
      if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) throw new WatzapError('timeout');
      throw new WatzapError('unreachable'); // tanpa teks asli: bisa memuat URL/isi permintaan
    } finally {
      clearTimer(timer);
    }
  }

  async function call(path, body) {
    const res = await post(path, body);
    const st = bodyStatus(res.json);
    if (res.http >= 200 && res.http < 300 && st.ok) return res.json;
    throw toError(res.http, res.json);
  }

  const needPhone = (v) => {
    const d = String(v ?? '').replace(/\D/g, '');
    if (d.length < 8 || d.length > 15) throw new WatzapError('validation', { message: 'Nomor tujuan tidak valid.' });
    return d;
  };
  const needText = (v, nama) => {
    if (typeof v !== 'string' || !v.trim()) throw new WatzapError('validation', { message: `${nama} wajib diisi.` });
    return v;
  };
  const needUrl = (v) => {
    let u;
    try { u = new URL(String(v)); } catch { u = null; }
    if (!u || u.protocol !== 'https:') throw new WatzapError('validation', { message: 'URL media harus https.' });
    return u.href;
  };

  return {
    /** Kirim teks (dalam jendela 24 jam). -> { messageId|null } */
    async sendText(to, text) {
      const json = await call('/waba_send_message', { phone_no: needPhone(to), message: needText(text, 'Isi pesan'), apps_source: '' });
      return { messageId: findMessageId(json) };
    },
    /**
     * Pesan bertombol balasan (hanya dalam jendela 24 jam). buttons: [{ id, title }] 1-3, judul maks 20 byte.
     * Bentuk permintaan mengikuti SDK resmi @watzapid/sdk 0.2.0 (sendButtons -> POST /interactive_messages, action send_buttons).
     */
    async sendButtons(to, body, buttons, footer = '') {
      const list = Array.isArray(buttons) ? buttons : [];
      if (list.length < 1 || list.length > 3) throw new WatzapError('validation', { message: 'Tombol harus 1-3.' });
      for (const b of list) {
        if (!b?.id || !b?.title || Buffer.byteLength(String(b.title), 'utf8') > 20) throw new WatzapError('validation', { message: 'Judul tombol wajib dan maksimal 20 byte.' });
      }
      const json = await call('/interactive_messages', {
        action: 'send_buttons', phone_no: needPhone(to), body: needText(body, 'Isi pesan'),
        buttons: list.map((b) => ({ id: String(b.id), title: String(b.title) })), ...(footer ? { footer: String(footer) } : {}),
      });
      return { messageId: findMessageId(json) };
    },
    /**
     * Pesan daftar pilihan (hanya dalam jendela 24 jam). rows: [{ id, title, description? }] 1-10,
     * judul baris maks 24 karakter, deskripsi maks 72, teks tombol maks 20. Batas mengikuti WhatsApp (Meta).
     * Bentuk permintaan mengikuti SDK resmi @watzapid/sdk 0.2.0 (sendList -> POST /interactive_messages, action send_list).
     * Pilihan customer masuk lewat webhook sebagai teks judul baris (list_reply.title).
     */
    async sendList(to, body, buttonText, rows, { title = '', footer = '' } = {}) {
      const list = Array.isArray(rows) ? rows : [];
      if (list.length < 1 || list.length > 10) throw new WatzapError('validation', { message: 'Pilihan daftar harus 1-10.' });
      for (const r of list) {
        if (!r?.id || !r?.title || [...String(r.title)].length > 24) throw new WatzapError('validation', { message: 'Judul pilihan wajib dan maksimal 24 karakter.' });
        if (r.description && [...String(r.description)].length > 72) throw new WatzapError('validation', { message: 'Keterangan pilihan maksimal 72 karakter.' });
      }
      const label = String(buttonText || '');
      if (!label || [...label].length > 20) throw new WatzapError('validation', { message: 'Teks tombol daftar wajib dan maksimal 20 karakter.' });
      const text = needText(body, 'Isi pesan');
      if (text.length > 1024) throw new WatzapError('validation', { message: 'Isi pesan daftar maksimal 1024 karakter.' });
      const json = await call('/interactive_messages', {
        action: 'send_list', phone_no: needPhone(to), body: text, button_text: label,
        sections: [{ ...(title ? { title: String(title).slice(0, 24) } : {}), rows: list.map((r) => ({ id: String(r.id), title: String(r.title), ...(r.description ? { description: String(r.description) } : {}) })) }],
        ...(footer ? { footer: String(footer) } : {}),
      });
      return { messageId: findMessageId(json) };
    },
    /** Kirim gambar dari URL https publik. -> { messageId|null } */
    async sendImageUrl(to, url, caption = '') {
      const json = await call('/waba_send_image_url', { phone_no: needPhone(to), url: needUrl(url), caption: String(caption || ''), apps_source: '' });
      return { messageId: findMessageId(json) };
    },
    /** Kirim template (di luar jendela 24 jam). parameter: objek nama->nilai. */
    async sendTemplate(to, name, language = 'id', parameter = {}) {
      const json = await call('/waba_send_message_template', {
        phone_no: needPhone(to), template_name: needText(name, 'Nama template'), template_language: String(language || 'id'),
        parameter: [parameter && typeof parameter === 'object' ? parameter : {}], apps_source: '',
      });
      return { messageId: findMessageId(json) };
    },
    /**
     * Status pesan keluar dari log Watzap (POST /messages action:status).
     * -> { status: 'sent'|'delivered'|'read'|'failed'|null }. Pesan belum ada di log (1011) -> status null.
     */
    async messageStatus(wamid) {
      const id = needText(String(wamid ?? ''), 'ID pesan');
      try {
        const json = await call('/messages', { action: 'status', message_id: id });
        const st = String(json?.data?.status ?? '').toLowerCase();
        return { status: st || null };
      } catch (e) {
        if (e instanceof WatzapError && e.code === 1011) return { status: null };
        throw e;
      }
    },
    /** Daftarkan URL webhook untuk WABA. */
    async setWebhook(wabaId, endpointUrl) {
      await call('/set_webhook', { waba_id: needText(String(wabaId ?? ''), 'WABA ID'), endpoint_url: needUrl(endpointUrl) });
      return { ok: true };
    },
    /** Cek kunci; tidak pernah melempar. -> { ok, http, kind? } */
    async health(host = '') {
      try {
        const res = await post('/checking_key', host ? { host } : {});
        if (bodyStatus(res.json).ok) return { ok: true, http: res.http };
        return { ok: false, http: res.http, kind: toError(res.http, res.json).kind };
      } catch (e) {
        return { ok: false, http: null, kind: e?.kind || 'unreachable' };
      }
    },
  };
}
