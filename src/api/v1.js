// API aplikasi pendamping (kontrak v1, docs/INTEGRASI.md): /api/v1/*. Diautentikasi dengan API key
// di server.js (ctx.app); modul ini hanya berjalan bila ctx.app ada, jadi sesi dashboard tidak bisa memakainya.
import { randomUUID } from 'node:crypto';
import * as store from '../store.js';
import * as C from '../conversations.js';
import * as L from '../leads.js';
import * as settings from '../settings.js';
import * as connect from '../connect.js';
import { normPhone } from '../bot-validate.js';
import { emit } from '../events.js';
import * as retention from '../retention.js';
import * as visits from '../patient-visits.js';
import { agentCfg } from '../crm-agent.js';
import { feedbackTexts, textFallback, startFeedback, RATING_ROWS, RATING_BUTTON } from '../feedback-chat.js';
import { partsOf, sendExtraParts, numberedText, rememberChoice } from '../bubbles.js';

// Jenis pesan bawaan yang teksnya diatur di Pengaturan WA-AMN (bukan dikirim aplikasi). Hanya pesan biasa dalam
// jendela 24 jam (gratis); di luar itu ditolak 409 WINDOW_CLOSED, TIDAK memakai template berbayar.
const APP_KINDS = ['scheduleConfirm'];
const WINDOW_MS = 23.5 * 3600_000;
const lastCustomerAt = (conv) => {
  let t = 0;
  for (const m of conv?.messages || []) if (m.by === 'customer' && m.type !== 'reaction' && m.type !== 'system') t = Math.max(t, m.ts || 0);
  return t;
};

const CONTACT = /^\/api\/v1\/contacts\/([^/]+)$/;
const MAX_NOTES = 200;
const MAX_APP_KEYS = 20;
const TYPE_RE = /^[a-z][a-z0-9-]{1,23}\.[a-z][a-z0-9_]{1,40}$/;

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const err = (status, code, error) => ({ status, body: { error, code } });
const okRes = (body, status = 200) => ({ status, body });

const findLead = (phone, conv) => store.findByPhone(phone) || (conv?.lid && store.findByLid?.(conv.lid)) || null;

/** `apps` hanya memuat data milik aplikasi pemanggil (data aplikasi lain tidak boleh terbaca lewat kunci ini). */
function publicContact(lead, appName) {
  const mine = appName && lead.apps && lead.apps[appName] ? { [appName]: lead.apps[appName] } : {};
  return {
    phone: lead.phone, name: lead.name || '', status: lead.status, apps: mine,
    createdAt: lead.createdAt ?? null, lastContactAt: lead.lastCustomerMessageAt ?? lead.lastMessageAt ?? null,
  };
}

function cleanAppData(data) {
  if (!isObj(data)) throw Object.assign(new Error('data harus berupa objek'), { v: true });
  const out = {};
  for (const [k, v] of Object.entries(data).slice(0, MAX_APP_KEYS)) {
    const key = String(k).slice(0, 40);
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) throw Object.assign(new Error(`Nama kunci data tidak valid: ${key}`), { v: true });
    if (typeof v === 'string') out[key] = v.slice(0, 500);
    else if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    else if (typeof v === 'boolean' || v === null) out[key] = v;
    else throw Object.assign(new Error(`Nilai data "${key}" harus string, angka, atau boolean`), { v: true });
  }
  return out;
}

const bad = (m) => err(400, 'VALIDATION', m);

/** DELETE /api/v1/contacts/:phone (scope leads:delete): hak hapus, menghapus lead + percakapan + pesan + media satu pelanggan. */
function deleteContact(ctx, phoneRaw) {
  let phone;
  try { phone = normPhone(decodeURIComponent(phoneRaw)); } catch { phone = null; }
  if (!phone) return bad('Nomor tidak valid (8-15 digit)');
  const r = retention.deleteCustomer(phone);
  ctx.audit('v1.contact.hapus', { phone, app: ctx.app.app, ditemukan: r.found });
  if (!r.found) return err(404, 'NOT_FOUND', 'Kontak tidak ditemukan');
  return okRes({ ok: true, deleted: { leads: r.leads, messages: r.messages, media: r.media } });
}

function addNote(lead, app, text) {
  const notes = Array.isArray(lead.notes) ? lead.notes : [];
  if (notes.length >= MAX_NOTES) return;
  store.update(lead.id, { notes: [...notes, { id: randomUUID(), by: `app:${app.name}`, text: String(text).slice(0, 1000), ts: Date.now() }] });
}

// ---------------------------------------------------------------- Handler per endpoint

function putContact(ctx, phoneRaw, b) {
  const phone = normPhone(decodeURIComponent(phoneRaw));
  if (!phone) return bad('Nomor tidak valid (8-15 digit)');
  if (!isObj(b)) return bad('Body harus berupa objek JSON');
  let data = null;
  try { if (b.data !== undefined) data = cleanAppData(b.data); } catch (e) { if (e.v) return bad(e.message); throw e; }
  const name = String(b.name ?? '').trim().slice(0, 100);
  const note = String(b.note ?? '').trim();

  const conv = C.get(phone);
  let lead = findLead(phone, conv);
  let created = false;
  if (lead?.blocked || L.isBlocked({ phone, lid: conv?.lid })) return err(403, 'BLOCKED', 'Kontak ini diblokir');
  if (!lead) {
    const r = L.createFromConversation({ phone, lid: conv?.lid || null, name: name || conv?.name || '', firstMessage: '', customerCount: 0 });
    lead = r.lead;
    created = !r.existed;
    store.update(lead.id, { origin: `app:${ctx.app.app}` });
  }
  const patch = {};
  if (name && !lead.name) patch.name = name;
  if (data) patch.apps = { ...(lead.apps || {}), [ctx.app.app]: { ...((lead.apps || {})[ctx.app.app] || {}), ...data, updatedAt: new Date().toISOString() } };
  if (Object.keys(patch).length) lead = store.update(lead.id, patch);
  // Data kunjungan (Acesio: visits + lastVisitAt) -> status Patient/Inactive; kunjungan baru memicu kait onNewVisit.
  if (data && Number(data.visits) >= 1 && data.lastVisitAt) {
    const r = visits.applyVisits(lead.id, { visits: data.visits, lastVisitAt: data.lastVisitAt, source: ctx.app.app });
    if (r) {
      lead = r.lead;
      if (r.newVisit) visits.notifyNewVisit(lead, { app: ctx.app.app, services: data.lastServices || '' });
    }
  }
  if (note) addNote(lead, ctx.app, note);
  ctx.audit('v1.contact.put', { phone, app: ctx.app.app, baru: created });
  return okRes({ contact: publicContact(store.findByPhone(phone) || lead, ctx.app.app), created }, created ? 201 : 200);
}

async function sendMessage(ctx, b) {
  if (!isObj(b)) return bad('Body harus berupa objek JSON');
  const phone = normPhone(b.phone);
  if (!phone) return bad('Nomor tidak valid (8-15 digit)');
  // kind (opsional): pesan bawaan WA-AMN. scheduleConfirm = konfirmasi jadwal + penilaian lewat chat; teks dari
  // Pengaturan > Agen CRM, diisi dari vars ({nama} {tanggal} {jam} {layanan}). vars.ref = id jadwal di Acesio:
  // bila ada, pertanyaan nilai ikut dengan daftar pilihan "Beri nilai" (1-5) dan bot menunggu jawabannya.
  // Tanpa kind: `text` apa adanya.
  const kind = b.kind == null || b.kind === '' ? null : String(b.kind);
  if (kind && !APP_KINDS.includes(kind)) return bad(`kind harus salah satu dari: ${APP_KINDS.join(', ')}`);
  const vars = {};
  if (isObj(b.vars)) for (const [k, v] of Object.entries(b.vars).slice(0, 12)) if (/^[a-z]{1,20}$/.test(k)) vars[k] = String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300);
  const S0 = settings.get();
  const text = kind ? kindText(kind, vars, S0) : String(b.text ?? '').trim();
  if (!text) return bad('Pesan kosong');
  if (text.length > 4000) return bad('Pesan terlalu panjang (maks 4000 karakter)');

  let conv = C.get(phone);
  const lead = findLead(phone, conv);
  if (lead?.blocked || L.isBlocked({ phone, lid: conv?.lid })) return err(403, 'BLOCKED', 'Kontak ini diblokir');
  if (!connect.takeMessageQuota(ctx.app.id)) return err(429, 'RATE_LIMIT', 'Batas pesan harian untuk kunci ini sudah tercapai');

  const jid = conv?.jid || `${phone}@s.whatsapp.net`;
  const dry = process.env.CONNECT_DRY_RUN === '1';
  const last = lastCustomerAt(conv);
  if (kind && (!last || Date.now() - last > WINDOW_MS)) {
    connect.refundMessageQuota(ctx.app.id);
    return { status: 409, body: { error: 'Customer belum chat dalam 24 jam terakhir: pesan gratis tidak bisa dikirim. Hubungi customer secara manual.', code: 'WINDOW_CLOSED', last_customer_at: last ? new Date(last).toISOString() : null } };
  }
  // Penilaian: satu pesan daftar (konfirmasi + pertanyaan) bila muat 1024 karakter, selain itu teks lalu daftar.
  const rate = kind === 'scheduleConfirm' && /^[A-Za-z0-9_-]{1,40}$/.test(vars.ref || '') ? feedbackTexts(agentCfg(S0)).ratingQuestion : '';
  let via = 'text';
  let stored = rate ? `${text}\n\n${rate}` : text;
  let waId;
  if (dry) waId = `dry-${randomUUID().slice(0, 8)}`;
  else {
    try {
      const wa = ctx.sendText ? null : await import('../whatsapp.js');
      ({ waId, via, stored } = await deliver({ jid, text, rate, send: ctx.sendText || wa.sendText, sendList: ctx.sendText ? ctx.sendList : wa.sendList }));
    } catch (e) {
      if (e?.code === 'WINDOW_CLOSED') {
        connect.refundMessageQuota(ctx.app.id);
        return err(409, 'WINDOW_CLOSED', 'Jendela 24 jam WhatsApp sudah tertutup. Hubungi customer secara manual.');
      }
      const unavailable = e?.code === 'WA_NOT_CONNECTED' || e?.code === 'RATE_LIMIT_TIMEOUT';
      connect.refundMessageQuota(ctx.app.id);
      ctx.audit('v1.message.gagal', { phone, kode: e?.code || 'ERR' });
      return err(unavailable ? 503 : 502, unavailable ? 'WA_UNAVAILABLE' : 'SEND_FAILED', unavailable ? e.message : 'Gagal mengirim pesan WhatsApp');
    }
  }
  if (b.sensitive === true) {
    // Pesan sensitif (mis. kode OTP): terkirim, tetapi TIDAK disimpan di percakapan dan tidak membuat percakapan baru.
    ctx.audit('v1.message.kirim', { phone, app: ctx.app.app, sensitif: true, dryRun: dry || undefined });
    return okRes({ ok: true, waId: waId || null, conversation: null, dryRun: dry, stored: false, via });
  }
  if (!conv) conv = C.getOrCreate(phone, jid, String(b.name ?? '').trim().slice(0, 100)).conv;
  const m = C.addMessage(conv, 'bot', stored, Date.now());
  Object.assign(m, { type: 'text', status: 'sent', waId, replyKind: rate ? 'schedule_confirm' : 'app', sender: `app:${ctx.app.name}` }, via === 'list' ? { list: RATING_ROWS.map((r) => r.title), listButton: RATING_BUTTON } : {});
  if (rate) { conv.choices = null; startFeedback(conv, { ref: vars.ref, bookingId: lead?.bookingId, now: Date.now() }); }
  if (kind === 'scheduleConfirm') {
    // Bubble tambahan dari Pengaturan (setelah pesan konfirmasi). Gagal kirim tidak menggagalkan respons ini.
    const wa = dry || ctx.sendText ? null : await import('../whatsapp.js');
    const io = dry ? { send: async () => ({ waId: `dry-${randomUUID().slice(0, 8)}` }) }
      : ctx.sendText ? { send: ctx.sendText, sendButtons: ctx.sendButtons, sendList: ctx.sendList } : { send: wa.sendText, sendButtons: wa.sendButtons, sendList: wa.sendList };
    await sendExtraParts({ ...io, jid, parts: scheduleExtras(vars, S0), store: (x, part) => storeExtra(conv, x, part) });
  }
  C.save(conv);
  emit('message:new', { phone, by: 'bot', type: 'text' });
  ctx.audit('v1.message.kirim', { phone, app: ctx.app.app, via, dryRun: dry || undefined });
  return okRes({ ok: true, waId: waId || null, conversation: phone, dryRun: dry, via });
}

/**
 * Kirim pesan; bila ada pertanyaan nilai (rate), sertakan daftar pilihan "Beri nilai" 1-5.
 * Satu pesan daftar bila muat 1024 karakter, selain itu teks lalu daftar. Daftar gagal -> teks + "balas angka 1-5".
 * Gagal mengirim pesan utama dilempar ke pemanggil. -> { waId, via: 'text'|'list', stored }
 */
export async function deliver({ jid, text, rate = '', send, sendList = null }) {
  if (!rate) { const r = await send(jid, text); return { waId: r?.waId, via: 'text', stored: text }; }
  const list = async (body) => {
    if (typeof sendList !== 'function') return null;
    try { return (await sendList(jid, body, RATING_BUTTON, RATING_ROWS)) || {}; } catch { return null; }
  };
  const combined = `${text}\n\n${rate}`;
  const fallback = `${text}\n\n${textFallback(rate)}`;
  if (combined.length <= 1024) {
    const r = await list(combined);
    if (r) return { waId: r.waId, via: 'list', stored: combined };
    const t = await send(jid, fallback);
    return { waId: t?.waId, via: 'text', stored: fallback };
  }
  const t = await send(jid, text);
  const r = await list(rate);
  if (!r) await send(jid, textFallback(rate)).catch(() => {});
  return { waId: t?.waId, via: r ? 'list' : 'text', stored: r ? combined : fallback };
}

const LONG_DAY = (ymd) => {
  const t = Date.parse(`${ymd}T12:00:00+07:00`);
  return Number.isNaN(t) ? ymd : new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' }).format(new Date(t));
};
/** Teks pesan bawaan dari Pengaturan. Tanggal YYYY-MM-DD ditulis lengkap. Baris berisi {link} (teks lama) dibuang. */
export function kindText(kind, vars, S) {
  if (kind !== 'scheduleConfirm') return '';
  return scheduleFill(agentCfg(S).scheduleMessage, vars, S);
}

/** Bubble tambahan konfirmasi jadwal (variabel sama dengan pesan konfirmasi). */
export const scheduleExtras = (vars, S) => partsOf(S, 'schedule', '', (t) => scheduleFill(t, vars, S)).slice(1);

/** Simpan satu bubble tambahan di percakapan (x null = gagal kirim). */
export function storeExtra(conv, x, part) {
  const m = C.addMessage(conv, 'bot', x ? x.stored : numberedText(part.text, part.choice), Date.now());
  Object.assign(m, { type: 'text', status: x ? 'sent' : 'failed', waId: x?.waId, replyKind: 'schedule_confirm_extra' }, x?.shown || {});
  if (x && part.choice) rememberChoice(conv, part.choice, 'schedule', Date.now());
  return m;
}

function scheduleFill(tpl, vars, S) {
  const v = { klinik: S?.brandName || '', ...vars };
  if (/^\d{4}-\d{2}-\d{2}$/.test(v.tanggal || '')) v.tanggal = LONG_DAY(v.tanggal);
  const t = String(tpl || '').split('\n').filter((l) => !/\{link\}/i.test(l)).join('\n');
  return t.replace(/\{(nama|tanggal|jam|layanan|klinik)\}/gi, (_, k) => v[k.toLowerCase()] || '').replace(/[ \t]{2,}/g, ' ').replace(/ ([,.])/g, '$1').replace(/\n{3,}/g, '\n\n').trim();
}

function postEvent(ctx, b) {
  if (!isObj(b)) return bad('Body harus berupa objek JSON');
  const type = String(b.type ?? '');
  if (!TYPE_RE.test(type)) return bad('type harus berbentuk "<app>.<aksi>", mis. booking.created');
  if (type.split('.')[0] !== ctx.app.app) return err(403, 'FORBIDDEN_SCOPE', `Kunci ini hanya boleh mengirim kejadian berawalan "${ctx.app.app}."`);
  const summary = String(b.summary ?? '').trim().slice(0, 500);
  if (!summary) return bad('summary wajib diisi');
  const phone = b.phone ? normPhone(b.phone) : null;
  if (b.phone && !phone) return bad('Nomor tidak valid (8-15 digit)');
  let recorded = false;
  if (phone) {
    const conv = C.get(phone);
    if (conv) {
      const m = C.addMessage(conv, 'system', summary, Date.now());
      Object.assign(m, { sender: `app:${ctx.app.name}`, eventType: type });
      C.save(conv);
      recorded = true;
    }
    const lead = findLead(phone, conv);
    if (lead) {
      addNote(lead, ctx.app, `[${type}] ${summary}`);
      recorded = true;
    }
  }
  emit('app:event', { app: ctx.app.app, type, phone });
  ctx.audit('v1.event', { type, phone, recorded });
  return okRes({ ok: true, recorded });
}

export async function handle(req, res, url, ctx) {
  const p = url.pathname;
  if (!p.startsWith('/api/v1/') || !ctx.app) return false;
  const m = req.method;
  const send = (r) => (ctx.sendJSON(res, r.status, r.body), true);
  const need = (scope) => {
    if (ctx.app.scopes.includes(scope)) return true;
    send(err(403, 'FORBIDDEN_SCOPE', `Kunci ini tidak punya scope ${scope}`));
    return false;
  };

  if (p === '/api/v1/ping' && m === 'GET') {
    let wa = 'unavailable';
    if (process.env.DISABLE_WA === '1') wa = 'disabled';
    else { try { wa = (await import('../whatsapp.js')).wa.status; } catch { /* modul WA tidak termuat */ } }
    const S = settings.get();
    return send(okRes({
      ok: true, contract: connect.CONTRACT, client: process.env.CLIENT_ID || '', brand: S.brandName,
      app: { id: ctx.app.id, name: ctx.app.name, scopes: ctx.app.scopes }, wa: { status: wa },
      dryRun: process.env.CONNECT_DRY_RUN === '1', time: new Date().toISOString(),
    }));
  }

  const cm = p.match(CONTACT);
  if (cm && m === 'GET') {
    if (!need('leads:read')) return true;
    const phone = normPhone(decodeURIComponent(cm[1]));
    if (!phone) return send(bad('Nomor tidak valid (8-15 digit)'));
    const lead = findLead(phone, C.get(phone));
    return send(lead ? okRes({ contact: publicContact(lead, ctx.app.app) }) : err(404, 'NOT_FOUND', 'Kontak tidak ditemukan'));
  }

  if (cm && m === 'DELETE') {
    if (!need('leads:delete')) return true;
    return send(deleteContact(ctx, cm[1]));
  }

  const writes = (cm && m === 'PUT') ? 'leads:write' : (p === '/api/v1/messages' && m === 'POST') ? 'messages:send' : (p === '/api/v1/events' && m === 'POST') ? 'events:write' : null;
  if (!writes) return false;
  if (!need(writes)) return true;

  let body;
  try {
    body = await ctx.readBody(req);
  } catch (e) {
    return send(err(e.status || 400, 'VALIDATION', e.message));
  }
  let idemKey;
  try { idemKey = connect.idemKeyFrom(req, body); } catch (e) { return send(err(400, 'VALIDATION', e.message)); }
  if (m === 'POST' && (p === '/api/v1/messages' || p === '/api/v1/events') && !idemKey) {
    return send(err(400, 'VALIDATION', 'Idempotency-Key wajib untuk permintaan ini (8-120 karakter)'));
  }

  const run = async () => {
    if (cm) return putContact(ctx, cm[1], body);
    if (p === '/api/v1/messages') return await sendMessage(ctx, body);
    return postEvent(ctx, body);
  };
  const r = await connect.withIdempotency(ctx.app.id, idemKey, run, {
    endpoint: `${m} ${cm ? '/api/v1/contacts/:phone' : p}`,
    fingerprint: connect.requestFingerprint(m, p, body),
  });
  if (r.replay) res.setHeader('Idempotent-Replay', 'true');
  return send(r);
}