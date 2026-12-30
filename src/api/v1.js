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
import { partsOf, sendExtraParts, numberedText, rememberChoice } from '../bubbles.js';

// Jenis pesan bawaan yang teksnya diatur di Pengaturan WA-AMN (bukan dikirim aplikasi). Pesan biasa dalam jendela
// 24 jam (gratis). Di luar itu: template Watzap bila diatur (Agen CRM), selain itu 409 WINDOW_CLOSED dan chat ditandai
// "Perlu perhatian" supaya admin menghubungi customer (bila pengingat admin aktif).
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
    // Kontak dibuat oleh aplikasi (mis. Acesio), bukan chat WA: catat asalnya dengan jelas dan jangan tandai
    // seolah customer mengirim pesan (tidak "perlu dibalas", tidak ada pesan masuk).
    // Kunci 'booking' (Booking Live) adalah sambungan Acesio: tampilkan sebagai Acesio supaya tidak membingungkan.
    const appLabel = ctx.app.app === 'booking' ? 'Acesio' : (ctx.app.name || ctx.app.app);
    const why = `Dibuat otomatis oleh aplikasi ${appLabel}, bukan dari chat WhatsApp`;
    const hist = Array.isArray(lead.statusHistory) ? lead.statusHistory.map((h, i) => (i === 0 ? { ...h, reason: why } : h)) : [];
    lead = store.update(lead.id, {
      origin: `app:${ctx.app.app}`, originName: String(appLabel).slice(0, 60),
      dataReason: why, statusReason: why, statusHistory: hist,
      messageCount: 0, lastCustomerMessageAt: null, lastMessageAt: null,
    });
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
  // kind (opsional): pesan bawaan WA-AMN. scheduleConfirm = konfirmasi jadwal; teks dari Pengaturan > Agen CRM,
  // diisi dari vars ({nama} {tanggal} {jam} {layanan}). Tanpa kind: `text` apa adanya.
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
  const closedCtx = { phone, jid, conv, text, vars, S: S0, name: String(b.name ?? '').trim().slice(0, 100), last, dry };
  if (kind && (!last || Date.now() - last > WINDOW_MS)) return scheduleWindowClosed(ctx, closedCtx);
  let via = 'text';
  let stored = text;
  let waId;
  if (dry) waId = `dry-${randomUUID().slice(0, 8)}`;
  else {
    try {
      const wa = ctx.sendText ? null : await import('../whatsapp.js');
      ({ waId, via, stored } = await deliver({ jid, text, send: ctx.sendText || wa.sendText }));
    } catch (e) {
      if (e?.code === 'WINDOW_CLOSED' && kind) return scheduleWindowClosed(ctx, closedCtx);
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
  Object.assign(m, { type: 'text', status: 'sent', waId, replyKind: kind === 'scheduleConfirm' ? 'schedule_confirm' : 'app', sender: `app:${ctx.app.name}` });
  if (kind === 'scheduleConfirm') {
    conv.pendingSchedule = null;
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

/** Variabel template konfirmasi jadwal: {{1}} nama, {{2}} layanan, {{3}} tanggal, {{4}} jam (Meta menolak nilai kosong). */
export function scheduleTemplateParams(vars, S) {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(vars.tanggal || '') ? LONG_DAY(vars.tanggal) : vars.tanggal;
  const v = [vars.nama, vars.layanan || 'terapi', t, vars.jam].map((x) => String(x ?? '').trim() || '-');
  return Object.fromEntries(v.map((x, i) => [String(i + 1), x]));
}

/** Alasan tanda "Perlu perhatian" saat konfirmasi jadwal tidak terkirim karena lewat 24 jam (dipakai juga Bot Tester). */
export function scheduleMissedReason(vars) {
  const when = [vars.tanggal && (/^\d{4}-\d{2}-\d{2}$/.test(vars.tanggal) ? LONG_DAY(vars.tanggal) : vars.tanggal), vars.jam && `pukul ${vars.jam}`].filter(Boolean).join(' ');
  return `Konfirmasi jadwal${when ? ' ' + when : ''} belum terkirim: customer sudah lebih dari 24 jam tidak chat. Hubungi customer.`;
}

/**
 * Konfirmasi jadwal tidak bisa dikirim sebagai pesan biasa (customer > 24 jam tidak chat).
 * 1) Template Watzap bila namanya diisi di Agen CRM -> terkirim (200, via 'template').
 * 2) Selain itu / template gagal -> 409 WINDOW_CLOSED; bila pengingat admin aktif, chat ditandai "Perlu perhatian".
 */
async function scheduleWindowClosed(ctx, { phone, jid, conv, text, vars, S, name, last, dry }) {
  const A = agentCfg(S);
  if (A.scheduleTemplateName) {
    try {
      let waId;
      if (dry) waId = `dry-${randomUUID().slice(0, 8)}`;
      else {
        const send = ctx.sendTemplate || (await import('../whatsapp.js')).sendTemplate;
        waId = (await send(jid, A.scheduleTemplateName, A.scheduleTemplateLanguage || 'id', scheduleTemplateParams(vars, S)))?.waId;
      }
      if (!conv) conv = C.getOrCreate(phone, jid, name).conv;
      conv.pendingSchedule = null;
      const m = C.addMessage(conv, 'bot', text, Date.now());
      Object.assign(m, { type: 'text', status: 'sent', waId, replyKind: 'schedule_confirm', template: A.scheduleTemplateName, sender: `app:${ctx.app.name}` });
      C.save(conv);
      emit('message:new', { phone, by: 'bot', type: 'text' });
      ctx.audit('v1.message.kirim', { phone, app: ctx.app.app, via: 'template', dryRun: dry || undefined });
      return okRes({ ok: true, waId: waId || null, conversation: phone, dryRun: dry, via: 'template' });
    } catch (e) {
      ctx.audit('v1.message.template_gagal', { phone, kode: e?.code || e?.kind || 'ERR' });
    }
  }
  connect.refundMessageQuota(ctx.app.id);
  let reminded = false;
  if (A.scheduleRemindAdmin !== false) {
    if (!conv) conv = C.getOrCreate(phone, jid, name).conv;
    const reason = scheduleMissedReason(vars);
    C.addMessage(conv, 'system', reason, Date.now());
    conv.needsAttention = true; conv.attentionReason = reason; conv.attentionAt = Date.now();
    // Data jadwal disimpan untuk tombol "Kirim pengingat jadwal" (menu titik tiga) di Percakapan Masuk.
    conv.pendingSchedule = { nama: vars.nama || '', tanggal: vars.tanggal || '', jam: vars.jam || '', layanan: vars.layanan || '', at: Date.now() };
    C.save(conv);
    emit('conversation:attention', { phone, reason });
    reminded = true;
  }
  return {
    status: 409,
    body: {
      error: reminded ? 'Customer belum chat dalam 24 jam terakhir: konfirmasi tidak terkirim. Chat sudah ditandai "Perlu perhatian" di WA-AMN.' : 'Customer belum chat dalam 24 jam terakhir: pesan gratis tidak bisa dikirim. Hubungi customer secara manual.',
      code: 'WINDOW_CLOSED', last_customer_at: last ? new Date(last).toISOString() : null, admin_reminded: reminded,
    },
  };
}

/**
 * Kirim satu pesan teks. Penilaian tidak lagi ikut di pesan aplikasi (ditanyakan di akhir percakapan booking).
 * Gagal mengirim dilempar ke pemanggil. -> { waId, via: 'text', stored }
 */
export async function deliver({ jid, text, send }) {
  const r = await send(jid, text);
  return { waId: r?.waId, via: 'text', stored: text };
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