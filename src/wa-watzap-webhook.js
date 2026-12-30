// Webhook Watzap WABA: verifikasi token URL, parse, lalu ubah jadi envelope/status yang dipakai pipeline.
// Modul murni: tanpa jaringan, tanpa log. Nomor/isi pesan/token tidak pernah masuk ke alasan skip atau error.
//
// FORMAT TERVERIFIKASI (direkam dari kiriman asli Watzap, 5 Des 2026; User-Agent "WatzapWebhook/1.0"):
//  { source:"official", event:"incoming_chat", event_type:"message", timestamp, licenses_key, account_id,
//    number_key, waba_id, phone_number_id, official_number,
//    data:{ phone, message_type, message_text, has_media,
//           media_info:{ id, mime_type, sha256, cdn_url } | null,   <- cdn_url = salinan media https publik dari Watzap
//           message_raw:<pesan Meta>, root_value:<objek "value" webhook Meta: messaging_product, metadata, contacts[], messages[]>,
//           received_at } }
//  - licenses_key/account_id berisi API key Watzap pemilik akun -> dipakai sebagai bukti pengirim tambahan (di provider).
//  - Pesan yang tidak bisa dibaca Meta datang sebagai type "unsupported" + errors[{code:131060}].
//  - URL media Meta (lookaside.fbsbx.com) butuh token Meta; yang diunduh adalah media_info.cdn_url.
// BELUM TERVERIFIKASI: bentuk event status (sent/delivered/read/failed) dan pesan teks biasa. Diasumsikan ikut
//  membawa root_value berformat Meta (statuses[] / messages[].text.body), sama dengan yang terekam.
//  Format webhook Meta langsung ({ entry:[{ changes:[{ value }] }] }) tetap diterima sebagai cadangan.
// Pengirim dibuktikan dengan token rahasia di PATH URL (/webhooks/watzap/<WATZAP_WEBHOOK_TOKEN>), waktu-konstan.

import crypto from 'node:crypto';

const REF_RE = /\[(?:kode:\s*)?([A-Za-z0-9_-]{2,20})\]/i; // kode referensi iklan, sama dengan jalur Convia
const MEDIA_LABEL = { image: '[Gambar]', video: '[Video]', audio: '[Pesan suara]', sticker: '[Stiker]', document: '[Dokumen]' };
const MEDIA_TYPES = new Set(Object.keys(MEDIA_LABEL));
const STATUS = new Set(['sent', 'delivered', 'read', 'failed']);
export const MEDIA_UNAVAILABLE = 'Media belum bisa diunduh lewat Watzap; buka di WatZap Chat.';
export const MESSAGE_UNAVAILABLE = '[Pesan tidak bisa dibaca WhatsApp. Minta pelanggan mengirim ulang]';

const str = (v) => (v == null ? '' : String(v));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Bandingkan token URL dengan token rahasia (waktu-konstan). Token kosong/pendek selalu ditolak. */
export function verifyToken(given, secret) {
  try {
    if (typeof secret !== 'string' || secret.length < 16 || typeof given !== 'string' || !given) return false;
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(secret).digest();
    return crypto.timingSafeEqual(a, b) && given.length === secret.length;
  } catch {
    return false;
  }
}

// Cari objek berbentuk webhook Meta di body (langsung atau dalam pembungkus umum).
function unwrapMeta(json) {
  const cands = Array.isArray(json) ? json : [json, json?.data, json?.payload, json?.body];
  const out = [];
  for (const c of cands) {
    if (isObj(c) && Array.isArray(c.entry)) out.push(c);
    else if (typeof c === 'string') { try { const p = JSON.parse(c); if (isObj(p) && Array.isArray(p.entry)) out.push(p); } catch { /* bukan JSON */ } }
  }
  return out;
}

/** Struktur kunci tanpa nilai (untuk log diagnosis format yang belum dikenal; aman: tidak memuat isi). */
export function shapeOf(v, depth = 0) {
  if (depth > 4) return '…';
  if (Array.isArray(v)) return v.length ? [shapeOf(v[0], depth + 1)] : [];
  if (isObj(v)) return Object.fromEntries(Object.keys(v).slice(0, 30).map((k) => [k, shapeOf(v[k], depth + 1)]));
  return typeof v;
}

const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };

const digitsPhone = (v) => {
  const d = str(v).replace(/\D/g, '');
  return d.length >= 8 && d.length <= 15 ? d : null;
};

function parseTime(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
}

// Isi satu pesan Meta -> { kind, text, caption, mediaUrl, mime, fileName, sourceText } | null (lewati)
function contentOf(m) {
  const type = str(m.type).toLowerCase();
  if (type === 'text') {
    const body = str(m.text?.body);
    return body.trim() ? { kind: 'text', text: body, caption: '', sourceText: body } : null;
  }
  if (type === 'button') { const t = str(m.button?.text || m.button?.payload); return t.trim() ? { kind: 'text', text: t, caption: '', sourceText: t } : null; }
  if (type === 'interactive') {
    const i = m.interactive || {};
    const t = str(i.button_reply?.title || i.list_reply?.title || i.nfm_reply?.body || '');
    return t.trim() ? { kind: 'text', text: t, caption: '', sourceText: t } : null;
  }
  if (MEDIA_TYPES.has(type)) {
    const o = isObj(m[type]) ? m[type] : {};
    const caption = str(o.caption);
    const url = str(o.url || o.link || o.media_url).trim();
    return {
      kind: type, text: MEDIA_LABEL[type] + (caption ? ' ' + caption : ''), caption, sourceText: caption,
      mediaUrl: /^https:\/\//i.test(url) ? url : null, mime: str(o.mime_type), fileName: str(o.filename),
    };
  }
  if (type === 'location') return { kind: 'location', text: '[Lokasi]', caption: '', sourceText: '' };
  if (type === 'contacts') return { kind: 'contact', text: '[Kontak]', caption: '', sourceText: '' };
  if (type === 'reaction') return { kind: 'reaction', text: str(m.reaction?.emoji), caption: '', sourceText: '' };
  if (type === 'unsupported' && Array.isArray(m.errors) && m.errors.length) {
    // mis. 131060 "This message is unavailable": pelanggan mengirim sesuatu, tapi isinya tidak sampai dari Meta.
    return { kind: 'document', text: MESSAGE_UNAVAILABLE, caption: '', sourceText: '', noMedia: true };
  }
  if (type === 'system' || type === 'unsupported' || type === 'ephemeral') return null;
  return { kind: 'document', text: '[Pesan tidak didukung]', caption: '', sourceText: '', noMedia: true };
}

function envelopeOf(m, { fromMe, phone, name, now, media = null }) {
  const id = str(m.id).trim();
  if (!id || !phone) return null;
  const c = contentOf(m);
  if (!c) return null;
  // Watzap menyalin media ke CDN publik (media_info.cdn_url); URL Meta di pesan butuh token Meta, jadi diganti.
  if (MEDIA_TYPES.has(c.kind) && media && media.messageId === id) {
    if (media.url) c.mediaUrl = media.url;
    if (media.mime) c.mime = media.mime;
  } else if (MEDIA_TYPES.has(c.kind) && c.mediaUrl && /(^|\.)fbsbx\.com$|(^|\.)facebook\.com$/i.test(hostOf(c.mediaUrl))) {
    c.mediaUrl = null;
  }
  if (fromMe && c.kind === 'reaction') return null;
  const ref = REF_RE.exec(c.sourceText || '');
  const r = isObj(m.referral) ? m.referral : {};
  return {
    waId: `watzap:${id}`,
    jid: `${phone}@s.whatsapp.net`,
    phone,
    lid: null,
    name: fromMe ? '' : str(name).trim(),
    ts: parseTime(m.timestamp) ?? now(),
    kind: c.kind,
    text: c.text,
    caption: c.caption,
    mediaId: null,
    mediaError: MEDIA_TYPES.has(c.kind) && !c.mediaUrl && !c.noMedia ? MEDIA_UNAVAILABLE : null,
    mediaUrl: c.mediaUrl || null,
    mime: c.mime || '',
    fileName: c.fileName || '',
    fromMe,
    fromPhone: fromMe,
    source: {
      platform: r.source_type ? (/ad/i.test(str(r.source_type)) ? 'Meta Ads' : str(r.source_type)) : '',
      adId: str(r.source_id), ctwaClid: str(r.ctwa_clid), sourceUrl: str(r.source_url),
      referralCode: ref ? ref[1].toUpperCase() : '',
    },
    provider: 'watzap',
  };
}

/**
 * Body mentah -> { ok:true, messages:[envelope], statuses:[{waId,status}], skipped:n, accountKey:string|null }
 *              | { ok:false, reason, shape? }  (shape = struktur kunci tanpa nilai, untuk diagnosis)
 */
export function parseWebhook(rawBody, { now = Date.now } = {}) {
  const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : typeof rawBody === 'string' ? rawBody : null;
  if (text === null || !text.trim()) return { ok: false, reason: 'empty_body' };
  let json;
  try { json = JSON.parse(text); } catch { return { ok: false, reason: 'invalid_json' }; }
  // Kumpulkan objek "value" Meta beserta info media Watzap: format Watzap dulu, lalu webhook Meta langsung.
  const values = [];
  let accountKey = null;
  if (isObj(json) && isObj(json.data) && isObj(json.data.root_value)) {
    const d = json.data;
    const mi = isObj(d.media_info) ? d.media_info : null;
    const cdn = str(mi?.cdn_url).trim();
    values.push({
      value: d.root_value,
      media: mi ? { messageId: str(d.message_raw?.id).trim(), url: /^https:\/\//i.test(cdn) ? cdn : null, mime: str(mi.mime_type) } : null,
    });
    const k = str(json.account_id || json.licenses_key).trim();
    if (k) accountKey = k;
  } else {
    for (const meta of unwrapMeta(json)) {
      for (const entry of meta.entry) {
        for (const ch of Array.isArray(entry?.changes) ? entry.changes : []) values.push({ value: isObj(ch?.value) ? ch.value : {}, media: null });
      }
    }
  }
  if (!values.length) return { ok: false, reason: 'unknown_format', shape: shapeOf(json) };

  const messages = [];
  const statuses = [];
  let skipped = 0;
  for (const { value: v, media } of values) {
    const names = new Map();
    for (const ct of Array.isArray(v.contacts) ? v.contacts : []) {
      const p = digitsPhone(ct?.wa_id);
      if (p) names.set(p, str(ct?.profile?.name));
    }
    for (const m of Array.isArray(v.messages) ? v.messages : []) {
      if (!isObj(m)) { skipped++; continue; }
      const phone = digitsPhone(m.from);
      const env = envelopeOf(m, { fromMe: false, phone, name: names.get(phone) || '', now, media });
      if (env) messages.push(env); else skipped++;
    }
    for (const m of Array.isArray(v.message_echoes) ? v.message_echoes : []) {
      if (!isObj(m)) { skipped++; continue; }
      const env = envelopeOf(m, { fromMe: true, phone: digitsPhone(m.to), name: '', now, media });
      if (env) messages.push(env); else skipped++;
    }
    for (const st of Array.isArray(v.statuses) ? v.statuses : []) {
      const id = str(st?.id).trim();
      const stt = str(st?.status).toLowerCase();
      if (id && STATUS.has(stt)) statuses.push({ waId: `watzap:${id}`, status: stt });
      else skipped++;
    }
  }
  // Nama kunci saja (tanpa nilai) untuk diagnosis: mis. apakah Watzap meneruskan gema balasan dari aplikasi WA Business.
  const fields = [...new Set(values.flatMap(({ value: v }) => Object.keys(v || {})))].sort();
  const top = isObj(json?.data) ? Object.keys(json.data).sort() : [];
  return { ok: true, messages, statuses, skipped, accountKey, fields, top };
}
