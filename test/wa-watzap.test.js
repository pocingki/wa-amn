// Uji Watzap (MOCK): klien API, parser webhook (format Meta Cloud API), dan provider. Tanpa jaringan nyata.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'amnan-wz-'));
const { createWatzapApi, WatzapError, findMessageId, bodyStatus } = await import('../src/wa-watzap-api.js');
const webhookMod = await import('../src/wa-watzap-webhook.js');
const { parseWebhook, verifyToken, MEDIA_UNAVAILABLE } = webhookMod;
const { createWatzapProvider, phoneFromJid } = await import('../src/wa-watzap-provider.js');

const KEY = 'KUNCI-RAHASIA-WZ';
const TOKEN = 'TokenWebhookRahasia42';

// fetch palsu: mencatat permintaan, menjawab dari daftar/fungsi.
function fakeFetch(answer) {
  const calls = [];
  const f = async (url, opt) => {
    const body = JSON.parse(opt.body);
    calls.push({ url, method: opt.method, headers: opt.headers, body });
    const a = typeof answer === 'function' ? answer(url, body, calls.length) : answer;
    if (a instanceof Error) throw a;
    return { status: a.http ?? 200, text: async () => (typeof a.json === 'string' ? a.json : JSON.stringify(a.json)) };
  };
  return { f, calls };
}

// ---------------------------------------------------------------- klien API

test('api: kirim teks ke /waba_send_message dengan api_key di body; nomor dinormalisasi; wamid diambil', async () => {
  // contoh respons resmi api-docs.watzap.id (#/post-waba_send_message)
  const { f, calls } = fakeFetch({ json: { status: '200', message: 'Message sent successfully', ack: 'successfully', wamid: 'wamid.HBgNNjI4MTIzNDU2Nzg5MBUCABEYEjNBMDE5QzI4RTk4RjQ1QjZCMQA=', phone_number: '628112345678', message_sent: 'Halo' } });
  const api = createWatzapApi({ apiKey: ` ${KEY} `, fetchImpl: f });
  const r = await api.sendText('+62 811-2345-678', 'Halo');
  assert.equal(r.messageId, 'wamid.HBgNNjI4MTIzNDU2Nzg5MBUCABEYEjNBMDE5QzI4RTk4RjQ1QjZCMQA=');
  assert.equal(calls[0].url, 'https://api.watzap.id/v1/waba_send_message');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { api_key: KEY, phone_no: '628112345678', message: 'Halo', apps_source: '' });
  assert.ok(!JSON.stringify(calls[0].headers).includes(KEY), 'kunci tidak di header');
});

test('api: HTTP 200 dengan status galat di body tetap galat (1008 rate limit, 1007 template)', async () => {
  const api = createWatzapApi({ apiKey: KEY, fetchImpl: fakeFetch({ json: { status: '1008', message: 'Rate limit: 30 requests per minute' } }).f });
  await assert.rejects(() => api.sendText('6281234567', 'x'), (e) => e instanceof WatzapError && e.kind === 'rate_limit' && e.retryable === true);
  const api2 = createWatzapApi({ apiKey: KEY, fetchImpl: fakeFetch({ json: { status: 1007, message: 'Template parameter tidak lengkap' } }).f });
  await assert.rejects(() => api2.sendText('6281234567', 'x'), (e) => e.kind === 'validation' && e.retryable === false);
});

test('api: pemetaan kode -> kind; pesan galat tanpa kunci/nomor/isi', async () => {
  const cases = [
    [401, '1002', 'auth'], [402, '3001', 'auth'], [403, '1003', 'config'], [403, '1004', 'config'], [403, '1009', 'auth'],
    [400, '1001', 'validation'], [500, null, 'server'], [429, null, 'rate_limit'],
  ];
  for (const [http, status, kind] of cases) {
    const api = createWatzapApi({ apiKey: KEY, fetchImpl: fakeFetch({ http, json: status ? { status, message: `galat 6281234567 ${KEY}` } : '' }).f });
    const e = await api.sendText('6281234567', 'PESAN-RAHASIA').catch((x) => x);
    assert.equal(e.kind, kind, `http ${http} status ${status}`);
    for (const bocor of [KEY, '6281234567', 'PESAN-RAHASIA']) assert.ok(!e.message.includes(bocor));
  }
});

test('api: galat Meta di luar 24 jam dikenali sebagai window_closed', async () => {
  const api = createWatzapApi({ apiKey: KEY, fetchImpl: fakeFetch({ http: 403, json: { status: '1006', message: '(#131047) Re-engagement message' } }).f });
  await assert.rejects(() => api.sendText('6281234567', 'x'), (e) => e.kind === 'window_closed' && !e.retryable);
});

test('api: jaringan putus -> unreachable; lambat -> timeout; validasi lokal tanpa fetch', async () => {
  const api = createWatzapApi({ apiKey: KEY, fetchImpl: fakeFetch(new Error(`ECONNRESET https://api.watzap.id?k=${KEY}`)).f });
  const e = await api.sendText('6281234567', 'x').catch((x) => x);
  assert.equal(e.kind, 'unreachable');
  assert.ok(!e.message.includes(KEY));
  const slow = createWatzapApi({ apiKey: KEY, timeoutMs: 5, fetchImpl: () => new Promise(() => {}) });
  await assert.rejects(() => slow.sendText('6281234567', 'x'), (x) => x.kind === 'timeout');
  const { f, calls } = fakeFetch({ json: { status: '200' } });
  const v = createWatzapApi({ apiKey: KEY, fetchImpl: f });
  await assert.rejects(() => v.sendText('123', 'x'), (x) => x.kind === 'validation');
  await assert.rejects(() => v.sendText('6281234567', '  '), (x) => x.kind === 'validation');
  await assert.rejects(() => v.sendImageUrl('6281234567', 'http://tidak-aman.test/a.jpg'), (x) => x.kind === 'validation');
  assert.equal(calls.length, 0);
  assert.throws(() => createWatzapApi({ apiKey: ' ' }), (x) => x.kind === 'config');
});

test('api: gambar, template, set_webhook, health; sukses tanpa wamid -> messageId null', async () => {
  const { f, calls } = fakeFetch({ json: { status: '200' } });
  const api = createWatzapApi({ apiKey: KEY, baseUrl: 'https://x.test/v1/', fetchImpl: f });
  assert.deepEqual(await api.sendImageUrl('6281234567', 'https://cdn.test/q.png', 'QRIS'), { messageId: null });
  await api.sendTemplate('6281234567', 'pengingat', 'id', { nama: 'Budi' });
  await api.setWebhook('WABA1', 'https://klinik.test/webhooks/watzap/tok');
  assert.deepEqual(await api.health('klinik.test'), { ok: true, http: 200 });
  assert.deepEqual(calls.map((c) => c.url.replace('https://x.test/v1', '')), ['/waba_send_image_url', '/waba_send_message_template', '/set_webhook', '/checking_key']);
  assert.deepEqual(calls[1].body.parameter, [{ nama: 'Budi' }]);
  assert.equal(calls[2].body.endpoint_url, 'https://klinik.test/webhooks/watzap/tok');
  const bad = createWatzapApi({ apiKey: KEY, fetchImpl: fakeFetch({ json: { status: false, message: 'Invalid Key' } }).f });
  assert.deepEqual(await bad.health(), { ok: false, http: 200, kind: 'auth' });
});

test('findMessageId & bodyStatus', () => {
  assert.equal(findMessageId({ status: '200', data: { x: { y: ['wamid.ABCDEFGH123'] } } }), 'wamid.ABCDEFGH123');
  assert.equal(findMessageId({ message_id: 'bukan-wamid' }), null);
  assert.equal(findMessageId(null), null);
  assert.deepEqual(bodyStatus({ status: '200' }), { ok: true, code: 200 });
  assert.deepEqual(bodyStatus({ status: false }), { ok: false, code: null });
  assert.deepEqual(bodyStatus({ status: '1002' }), { ok: false, code: 1002 });
});

// ---------------------------------------------------------------- webhook

const meta = (value, field = 'messages') => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: 'WABA1', changes: [{ field, value }] }] });

test('webhook: token waktu-konstan; kosong/pendek/salah ditolak', () => {
  assert.equal(verifyToken(TOKEN, TOKEN), true);
  assert.equal(verifyToken(TOKEN + 'x', TOKEN), false);
  assert.equal(verifyToken('', TOKEN), false);
  assert.equal(verifyToken('pendek', 'pendek'), false); // secret < 16 selalu ditolak
  assert.equal(verifyToken(undefined, TOKEN), false);
});

test('webhook: pesan teks Meta -> envelope (nama profil, ts detik, kode referensi, sumber iklan)', () => {
  const r = parseWebhook(Buffer.from(meta({
    contacts: [{ profile: { name: 'Budi' }, wa_id: '6281234567' }],
    messages: [{ from: '6281234567', id: 'wamid.IN1', timestamp: '1700000000', type: 'text', text: { body: 'mau booking [kode: ab12]' },
      referral: { source_type: 'ad', source_id: 'AD9', source_url: 'https://fb.me/x', ctwa_clid: 'C1' } }],
  })));
  assert.equal(r.ok, true);
  const [e] = r.messages;
  assert.equal(e.waId, 'watzap:wamid.IN1');
  assert.equal(e.jid, '6281234567@s.whatsapp.net');
  assert.equal(e.phone, '6281234567');
  assert.equal(e.name, 'Budi');
  assert.equal(e.ts, 1700000000000);
  assert.equal(e.kind, 'text');
  assert.equal(e.fromMe, false);
  assert.equal(e.source.referralCode, 'AB12');
  assert.deepEqual([e.source.platform, e.source.adId, e.source.ctwaClid], ['Meta Ads', 'AD9', 'C1']);
});

test('webhook: media tanpa URL -> label + mediaError; media dengan URL https -> mediaUrl; tombol/list -> teks', () => {
  const r = parseWebhook(meta({ messages: [
    { from: '6281234567', id: 'wamid.M1', timestamp: '1', type: 'image', image: { id: 'MID', mime_type: 'image/jpeg', caption: 'bukti' } },
    { from: '6281234567', id: 'wamid.M2', timestamp: '2', type: 'document', document: { url: 'https://cdn.test/a.pdf', filename: 'a.pdf' } },
    { from: '6281234567', id: 'wamid.M3', timestamp: '3', type: 'interactive', interactive: { button_reply: { title: 'Ya' } } },
    { from: '6281234567', id: 'wamid.M4', timestamp: '4', type: 'location', location: {} },
    { from: '6281234567', id: 'wamid.M5', timestamp: '5', type: 'whatever' },
  ] }));
  const [img, doc, btn, loc, unk] = r.messages;
  assert.deepEqual([img.kind, img.text, img.caption, img.mediaUrl, img.mediaError], ['image', '[Gambar] bukti', 'bukti', null, MEDIA_UNAVAILABLE]);
  assert.deepEqual([doc.mediaUrl, doc.mediaError, doc.fileName], ['https://cdn.test/a.pdf', null, 'a.pdf']);
  assert.deepEqual([btn.kind, btn.text], ['text', 'Ya']);
  assert.equal(loc.text, '[Lokasi]');
  assert.equal(unk.text, '[Pesan tidak didukung]');
});

test('webhook: status Meta -> {waId,status}; echo aplikasi bisnis -> fromMe; data rusak dilewati', () => {
  const r = parseWebhook(JSON.stringify({ data: JSON.parse(meta({
    statuses: [{ id: 'wamid.OUT1', status: 'delivered', recipient_id: '6281234567' }, { id: 'wamid.OUT2', status: 'aneh' }, { status: 'read' }],
    message_echoes: [{ from: '62800000', to: '6281234567', id: 'wamid.E1', timestamp: '9', type: 'text', text: { body: 'dibalas dari HP' } }],
    messages: [{ id: 'tanpa-from', type: 'text', text: { body: 'x' } }, 'bukan-objek', { from: '6281234567', id: 'wamid.T', type: 'text', text: { body: '   ' } }],
  }, 'smb_message_echoes')) }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.statuses, [{ waId: 'watzap:wamid.OUT1', status: 'delivered' }]);
  assert.equal(r.messages.length, 1);
  assert.deepEqual([r.messages[0].fromMe, r.messages[0].phone, r.messages[0].name], [true, '6281234567', '']);
  assert.equal(r.skipped, 5);
});

test('webhook: body kosong/rusak/format lain -> ok:false; format lain membawa struktur TANPA nilai', () => {
  assert.equal(parseWebhook('').reason, 'empty_body');
  assert.equal(parseWebhook('{rusak').reason, 'invalid_json');
  const u = parseWebhook(JSON.stringify({ event: 'pesan', nomor: '6281234567', isi: 'RAHASIA' }));
  assert.equal(u.reason, 'unknown_format');
  assert.deepEqual(u.shape, { event: 'string', nomor: 'string', isi: 'string' });
  assert.ok(!JSON.stringify(u.shape).includes('RAHASIA'));
});

// ---------------------------------------------------------------- provider

function setup(over = {}) {
  const log = { incoming: [], status: [], seen: new Set(), emits: [], logs: [] };
  const api = {
    sent: [],
    sendText: async (to, text) => {
      if (over.sendError) throw over.sendError;
      api.sent.push([to, text]);
      return { messageId: 'wamid.OUT' + api.sent.length };
    },
    health: async () => ({ ok: !over.unhealthy, http: 200, kind: over.unhealthy ? 'auth' : undefined }),
  };
  if (over.messageStatus) api.messageStatus = over.messageStatus;
  const p = createWatzapProvider({
    apiKey: KEY, webhookToken: TOKEN, host: over.host || '', number: '62 800',
    deps: {
      api,
      convs: { seenMessage: (id) => log.seen.has(id), markSeen: (id) => log.seen.add(id) },
      handleIncoming: async (env) => { log.incoming.push(env); if (over.throwBot) throw new Error('bot rusak'); },
      onStatusUpdate: async (u) => { log.status.push(u); },
      saveMedia: async () => ({ mediaId: 'M1' }),
      getSettings: () => ({ sendRateLimitPerMinute: 120 }),
      emit: (t, x) => log.emits.push([t, x]),
      log: (...a) => log.logs.push(a.join(' ')),
      sleep: async () => {}, now: () => 1000, retryDelaysMs: [], pollIntervalMs: 0, statusPollTickMs: over.statusPollTickMs ?? 0, statusPollScheduleMs: [0],
    },
  });
  return { p, api, log };
}

test('provider: start tanpa host -> connected; nomor dari env; logout tidak melempar', async () => {
  const { p } = setup();
  await p.start();
  assert.equal(p.wa.status, 'connected');
  assert.equal(p.wa.number, '62800');
  assert.match((await p.logout()).message, /tidak memakai QR/);
  const h = setup({ host: 'klinik.test', unhealthy: true });
  await h.p.start();
  assert.equal(h.p.wa.status, 'disconnected');
});

test('provider: sendText -> waId watzap:<wamid>; galat kunci menurunkan status; window_closed diterjemahkan', async () => {
  const { p, api } = setup();
  await p.start();
  assert.deepEqual(await p.sendText('6281234567@s.whatsapp.net', 'Halo'), { waId: 'watzap:wamid.OUT1' });
  assert.deepEqual(api.sent, [['6281234567', 'Halo']]);

  const auth = setup({ sendError: new WatzapError('auth') });
  await auth.p.start();
  await assert.rejects(() => auth.p.sendText('6281234567@s.whatsapp.net', 'x'));
  assert.equal(auth.p.wa.status, 'disconnected');
  assert.match(auth.p.wa.error, /Kunci API Watzap/);

  const win = setup({ sendError: new WatzapError('window_closed') });
  await win.p.start();
  await assert.rejects(() => win.p.sendText('6281234567@s.whatsapp.net', 'x'), (e) => e.code === 'WINDOW_CLOSED' && e.retryable === false);
  assert.throws(() => phoneFromJid('abc@s.whatsapp.net'), (e) => e.code === 'INVALID_JID');
});

test('provider webhook: token salah 401; pesan diproses sekali (dedupe); status diteruskan; format lain dicatat tanpa isi', async () => {
  const { p, log } = setup();
  assert.equal((await p.handleWebhook(Buffer.from('{}'), 'salah-token-1234567')).status, 401);
  const body = Buffer.from(meta({
    messages: [{ from: '6281234567', id: 'wamid.IN1', timestamp: '5', type: 'text', text: { body: 'halo' } }],
    statuses: [{ id: 'wamid.OUT1', status: 'read' }],
  }));
  let r = await p.handleWebhook(body, TOKEN);
  assert.deepEqual(r, { status: 200, body: { ok: true, messages: 1, statuses: 1 } });
  assert.equal(log.incoming.length, 1);
  assert.equal(log.incoming[0].provider, 'watzap');
  assert.deepEqual(log.status, [{ waId: 'watzap:wamid.OUT1', status: 'read' }]);
  assert.ok(log.seen.has('watzap:wamid.IN1'));
  r = await p.handleWebhook(body, TOKEN); // kiriman ulang
  assert.equal(log.incoming.length, 1);

  r = await p.handleWebhook(Buffer.from(JSON.stringify({ kejadian: 'x', isi: 'PESAN-RAHASIA' })), TOKEN);
  assert.equal(r.status, 200);
  assert.equal(r.body.skipped, 'unknown_format');
  assert.ok(log.logs.some((l) => l.includes('kejadian')));
  assert.ok(!log.logs.join('\n').includes('PESAN-RAHASIA'));
});

test('provider webhook: proses gagal -> 500 (minta kirim ulang), tidak ditandai seen', async () => {
  const { p, log } = setup({ throwBot: true });
  const r = await p.handleWebhook(Buffer.from(meta({ messages: [{ from: '6281234567', id: 'wamid.X', type: 'text', text: { body: 'halo' } }] })), TOKEN);
  assert.equal(r.status, 500);
  assert.equal(log.seen.has('watzap:wamid.X'), false);
  assert.ok(log.emits.some(([t]) => t === 'wa:process_failed'));
});

// ---- Format asli Watzap (struktur dari rekaman kiriman nyata 5 Des 2026; nomor/nama/ID/kunci diganti palsu) ----
const KEY_PALSU = 'KUNCIPALSU123456';
const watzapBody = ({ msg, mediaInfo = null, key = KEY_PALSU }) => JSON.stringify({
  source: 'official', event: 'incoming_chat', event_type: 'message', timestamp: '2026-12-05T01:46:56+07:00',
  licenses_key: key, licenses_id: '1', account_id: key, number_key: '700000000000001', waba_id: '700000000000002',
  phone_number_id: '700000000000001', official_number: '628110000000',
  data: {
    waba_id: '700000000000002', phone_number_id: '700000000000001', phone: msg.from,
    message_type: msg.type, message_text: '[x]', message_payload: null, media_info: mediaInfo, has_media: !!mediaInfo,
    message_raw: msg,
    root_value: {
      messaging_product: 'whatsapp', metadata: { display_phone_number: '628110000000', phone_number_id: '700000000000001' },
      contacts: [{ profile: { name: 'Budi' }, wa_id: msg.from, user_id: 'ID.1' }],
      messages: [msg],
    },
    received_at: '2026-12-05T01:46:46+07:00',
  },
});

test('webhook asli Watzap: gambar -> media dari cdn_url (bukan URL Meta), nama profil, accountKey', () => {
  const msg = { from: '628950000001', id: 'wamid.GAMBAR0001', timestamp: '1796410006', type: 'image',
    image: { mime_type: 'image/jpeg', sha256: 'x', id: '111', url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=111' } };
  const r = parseWebhook(watzapBody({ msg, mediaInfo: { id: '111', mime_type: 'image/jpeg', sha256: 'x', cdn_url: 'https://digivospaces.b-cdn.net/WatZap/IncomingMedia/2026-12/waba_1.jpeg' } }));
  assert.equal(r.ok, true);
  assert.equal(r.accountKey, KEY_PALSU);
  assert.equal(r.messages.length, 1);
  const e = r.messages[0];
  assert.equal(e.waId, 'watzap:wamid.GAMBAR0001');
  assert.equal(e.phone, '628950000001');
  assert.equal(e.name, 'Budi');
  assert.equal(e.kind, 'image');
  assert.equal(e.mediaUrl, 'https://digivospaces.b-cdn.net/WatZap/IncomingMedia/2026-12/waba_1.jpeg');
  assert.equal(e.mime, 'image/jpeg');
  assert.equal(e.mediaError, null);
  assert.equal(e.ts, 1796410006000);
});

test('webhook asli Watzap: pesan tidak tersedia (131060) -> tampil sebagai pemberitahuan, tidak hilang', () => {
  const { MESSAGE_UNAVAILABLE } = webhookMod;
  const msg = { from: '628950000001', id: 'wamid.HILANG0001', timestamp: '1796409957', type: 'unsupported',
    errors: [{ code: 131060, title: 'This message is unavailable.' }], unsupported: { type: 'unknown' } };
  const r = parseWebhook(watzapBody({ msg }));
  assert.equal(r.messages.length, 1);
  assert.equal(r.messages[0].text, MESSAGE_UNAVAILABLE);
  assert.notEqual(r.messages[0].kind, 'text'); // bot tidak menjawab teks pemberitahuan ini
  assert.equal(r.messages[0].mediaError, null);
});

test('webhook asli Watzap: media tanpa cdn_url -> URL Meta (butuh token) tidak dipakai', () => {
  const msg = { from: '628950000001', id: 'wamid.GAMBAR0002', timestamp: '1', type: 'image',
    image: { mime_type: 'image/jpeg', id: '222', url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=222' } };
  const e = parseWebhook(watzapBody({ msg })).messages[0];
  assert.equal(e.mediaUrl, null);
  assert.equal(e.mediaError, MEDIA_UNAVAILABLE);
});

test('provider webhook asli: akun pengirim harus sama dengan WATZAP_API_KEY', async () => {
  const msg = { from: '628950000001', id: 'wamid.AKUN0001', timestamp: '1', type: 'text', text: { body: 'halo' } };
  const { p, log } = setup();
  const lain = await p.handleWebhook(Buffer.from(watzapBody({ msg, key: 'KUNCILAINXXXXXXX' })), TOKEN);
  assert.equal(lain.status, 401);
  assert.equal(log.incoming.length, 0);
  const cocok = await p.handleWebhook(Buffer.from(watzapBody({ msg, key: KEY })), TOKEN);
  assert.equal(cocok.status, 200);
  assert.equal(log.incoming.length, 1);
});

test('provider: pesan terkirim dicek statusnya; failed diteruskan ke onStatusUpdate', async () => {
  const asked = [];
  const { p, log } = setup({ statusPollTickMs: 999_999, messageStatus: async (id) => { asked.push(id); return { status: 'failed' }; } });
  await p.start();
  await p.sendText('6281234567@s.whatsapp.net', 'halo');
  const poller = p._statusPoller();
  assert.equal(poller.size(), 1);
  await poller.tick();
  assert.deepEqual(asked, ['wamid.OUT1']);
  assert.deepEqual(log.status, [{ waId: 'watzap:wamid.OUT1', status: 'failed' }]);
  assert.equal(poller.size(), 0);
  await p.stop();
});
