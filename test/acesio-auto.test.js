// Ajukan otomatis saat Won, retry, sinkron keputusan Acesio, edit booking. [MOCK] Acesio palsu (server HTTP lokal).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
const SK_OK = { version: 1, text: 'DP tidak dapat dikembalikan.', summary: '', at: Date.UTC(2026, 0, 1), via: 'tombol' }; // booking ke Acesio wajib S&K

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-auto-'));
process.env.KEYWORDS_FILE = path.join(process.env.DATA_DIR, 'keywords.test.json');
const baseCfg = JSON.parse(fs.readFileSync('config/keywords.json', 'utf8'));
fs.writeFileSync(process.env.KEYWORDS_FILE, JSON.stringify({ ...baseCfg, leadRule: 'all', timezone: 'Asia/Jakarta' }));
for (const k of ['ACESIO_URL', 'ACESIO_BOT_KEY', 'ACESIO_API_KEY', 'BOT_API_KEY']) delete process.env[k];

const link = await import('../src/acesio-link.js');
const store = await import('../src/store.js');
const settings = await import('../src/settings.js');
const { handle, autoSubmitLead } = await import('../src/api/crm.js');
const { createSync } = await import('../src/acesio-sync.js');
const { fetchStatuses, fetchSlots, fetchServices } = await import('../src/acesio-booking.js');

const KEY = 'acb_' + 'a'.repeat(32);
const posted = []; let mode = 'ok'; let decision = { status: 'pending' };
const fake = http.createServer((req, res) => {
  let raw = ''; req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const json = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url.startsWith('/api/bot/incoming-leads/status')) {
      const ids = new URL(req.url, 'http://x').searchParams.get('ids').split(',');
      return json(200, { leads: ids.map((id) => ({ wa_lead_id: id, ...decision })) });
    }
    if (req.url.startsWith('/api/bot/services')) return json(200, { services: [{ id: 1, name: 'Fisioterapi' }] });
    if (req.url.startsWith('/api/bot/slots')) return json(200, { supported: true, step_minutes: 60, slots: [{ time: '10:00', free: 1, available: true }] });
    if (mode === 'fail') return json(500, { error: 'galat uji' });
    posted.push(JSON.parse(raw)); json(201, { id: posted.length });
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
test.after(() => fake.close());
link.setLink({ url: `http://127.0.0.1:${fake.address().port}`, key: KEY });
settings.update({ crmAgent: { termsText: '1. DP hangus bila batal' } }); // Agen CRM hanya bisa aktif dengan S&K

const lead = (o) => store.add({
  termsAccepted: SK_OK, phone: '628133' + Math.floor(Math.random() * 1e6), name: 'Tes', platform: 'Instagram', keyword: 'k', status: 'Hot Leads', hotStage: 'Follow Up', dataType: 'New',
  referensi: 'Instagram', createdAt: Date.now(), lastMessageAt: Date.now(), data: { booking_day: '2099-01-02', booking_time: '10:00', booking_services: 'Fisioterapi' }, ...o,
});
async function call(method, urlPath, body = {}) {
  const out = { status: 0, json: null };
  const ctx = { sendJSON(r, c, b) { out.status = c; out.json = b; }, readBody: async () => body, user: { name: 'Rina', role: 'admin' }, ip: '1', audit() {}, requireRole: () => true };
  await handle({ method, headers: {}, url: urlPath }, {}, new URL(urlPath, 'http://x'), ctx);
  return out;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('Won -> otomatis diajukan beserta data booking; kegagalan -> perlu perhatian + ditandai auto', async () => {
  settings.update({ crmAgent: { enabled: true, autoSubmit: true } });
  const l = lead({});
  const r = await call('PATCH', `/api/leads/${l.id}`, { hotStage: 'Won' });
  assert.equal(r.status, 200);
  await wait(200);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].data.booking_day, '2099-01-02');
  assert.equal(store.all().find((x) => x.id === l.id).acesioStatus, 'sent');

  mode = 'fail';
  const l2 = lead({ hotStage: 'Follow Up' });
  await call('PATCH', `/api/leads/${l2.id}`, { hotStage: 'Won' });
  await wait(200);
  const cur = store.all().find((x) => x.id === l2.id);
  assert.equal(cur.acesioStatus, 'failed'); assert.equal(cur.acesioAuto, true);
  mode = 'ok';
});

test('autoSubmit mati atau data belum lengkap: tidak mengirim', async () => {
  posted.length = 0;
  settings.update({ crmAgent: { enabled: true, autoSubmit: false } });
  const l = lead({ hotStage: 'Won' });
  assert.equal(await autoSubmitLead(l.id), null);
  settings.update({ crmAgent: { enabled: true, autoSubmit: true } });
  const bad = lead({ hotStage: 'Won', referensi: '' });
  const r = await autoSubmitLead(bad.id);
  assert.equal(r.status, 400); assert.equal(posted.length, 0);
});

test('edit booking oleh admin: valid disimpan, lampau/format salah ditolak', async () => {
  const l = lead({});
  let r = await call('PATCH', `/api/leads/${l.id}`, { booking: { day: '2099-03-04', time: '14.30', services: 'Fisioterapi, Pijat' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.lead.data.booking_day, '2099-03-04'); assert.equal(r.json.lead.data.booking_time, '14:30');
  r = await call('PATCH', `/api/leads/${l.id}`, { booking: { day: '2000-01-01' } });
  assert.equal(r.status, 400);
  r = await call('PATCH', `/api/leads/${l.id}`, { booking: { time: '99:99' } });
  assert.equal(r.status, 400);
});

test('sinkron: ditolak -> lead + perhatian; diterima -> jadwal tersimpan; ajukan ulang hanya yang auto & gagal', async () => {
  const flags = [];
  const a = lead({ hotStage: 'Won', acesioStatus: 'sent' });
  const b = lead({ hotStage: 'Won', acesioStatus: 'sent' });
  const dead = lead({ hotStage: 'Won', acesioStatus: 'failed', acesioAuto: true, acesioLastAttemptAt: 0 });
  const legacy = lead({ hotStage: 'Won', acesioStatus: 'failed' }); // bukan auto: tidak boleh dikirim ulang diam-diam
  const submitted = [];
  const sync = createSync({
    leads: () => store.all(), submit: async (id) => submitted.push(id), update: (id, p) => store.update(id, p), flag: (l, why) => flags.push([l.id, why]),
    statuses: async (ids) => Object.fromEntries(ids.map((id) => [id, id === a.id ? { status: 'rejected', rejection_reason: 'Jadwal penuh' } : id === b.id ? { status: 'accepted', schedule: { day: '2099-01-02', start_time: '10:00', worker: 'Sari' } } : { status: 'pending' }])),
  });
  await sync.tick();
  assert.ok(submitted.includes(dead.id));
  const A = store.all().find((x) => x.id === a.id), B = store.all().find((x) => x.id === b.id);
  assert.equal(A.acesioDecision, 'rejected'); assert.equal(A.acesioRejectReason, 'Jadwal penuh');
  assert.match(flags[0][1], /ditolak Acesio: Jadwal penuh/);
  assert.equal(B.acesioDecision, 'accepted'); assert.equal(B.acesioSchedule.worker, 'Sari');
  assert.ok(!submitted.includes(legacy.id));
});

test('SOP jadwal setelah DP: 1 jam tanpa jadwal -> perhatian sekali; diterima tanpa jadwal tetap dipantau; Acesio mati -> tidak ada peringatan', async () => {
  const { SCHEDULE_LATE_MS } = await import('../src/acesio-sync.js');
  let t = Date.now();
  const flags = [];
  const late = lead({ hotStage: 'Won', acesioStatus: 'sent', dpPaidAt: t - SCHEDULE_LATE_MS - 1000, bookingId: 'bk-late' });
  const fresh = lead({ hotStage: 'Won', acesioStatus: 'sent', dpPaidAt: t - 5 * 60_000, bookingId: 'bk-fresh' });
  const noSched = lead({ hotStage: 'Won', acesioStatus: 'sent', dpPaidAt: t - 10 * 60_000, bookingId: 'bk-ns' });
  const mine = new Set([late.id, fresh.id, noSched.id]);
  let state = { [late.id]: { status: 'pending' }, [fresh.id]: { status: 'pending' }, [noSched.id]: { status: 'accepted', schedule: null } };
  let down = false;
  const sync = createSync({
    leads: () => store.all().filter((l) => mine.has(l.id)), submit: async () => {}, update: (id, p) => store.update(id, p), flag: (l, why) => flags.push([l.id, why]),
    statuses: async (ids) => (down ? null : Object.fromEntries(ids.map((id) => [id, state[id]]))), now: () => t,
  });
  await sync.tick();
  assert.deepEqual(flags.map((f) => f[0]), [late.id]);
  assert.match(flags[0][1], /jadwal belum dibuat di Acesio/);
  await sync.tick();
  assert.equal(flags.length, 1, 'sekali per booking');
  const get = (id) => store.all().find((x) => x.id === id);
  assert.equal(get(noSched.id).acesioDecision, 'accepted'); assert.equal(get(noSched.id).acesioSchedule ?? null, null);
  // jadwal dibuat belakangan untuk pengajuan yang diterima tanpa jadwal -> tetap tertangkap
  state = { ...state, [noSched.id]: { status: 'accepted', schedule: { day: '2099-01-03', start_time: '09:00', worker: 'Ani' } } };
  await sync.tick();
  assert.equal(get(noSched.id).acesioSchedule.worker, 'Ani');
  // Acesio tidak terjangkau: lead yang lewat 1 jam tidak diberi peringatan palsu
  down = true; t += SCHEDULE_LATE_MS;
  await sync.tick();
  assert.equal(flags.length, 1);
  down = false; state = { ...state, [fresh.id]: { status: 'accepted', schedule: { day: '2099-01-04', start_time: '10:00', worker: 'Sari' } } };
  await sync.tick();
  assert.equal(flags.length, 1, 'sudah dijadwalkan: tidak ada peringatan');
});

test('klien Acesio: layanan, slot, status lewat HTTP', async () => {
  assert.deepEqual(await fetchServices(), ['Fisioterapi']);
  assert.equal((await fetchSlots('2099-01-02')).slots[0].available, true);
  assert.equal(await fetchSlots('bukan-tanggal'), null);
  const s = await fetchStatuses(['x1']);
  assert.equal(s.x1.status, 'pending');
});

test('Selesaikan percakapan: sudah bayar DP -> Calon Customer + diajukan (S&K, DP, booking ID); booking berikutnya diajukan lagi; tidak jadi wajib keterangan', async () => {
  const C = await import('../src/conversations.js');
  const botApi = await import('../src/api/bot.js');
  settings.update({ crmAgent: { enabled: true, autoSubmit: true } });
  const finish = async (phone, body) => {
    const out = { status: 0, json: null };
    const ctx = { sendJSON(r, c, b) { out.status = c; out.json = b; }, readBody: async () => body, user: { name: 'Rina', role: 'admin' }, audit() {}, requireRole: () => true, revenueDeps: { chat: async () => ({ ok: false }), getKey: () => '', getMedia: () => null } };
    await botApi.handle({ method: 'POST', headers: {} }, {}, new URL(`/api/conversations/${phone}/finish`, 'http://x'), ctx);
    return out;
  };
  posted.length = 0;
  const terms = { version: 2, text: '1. DP hangus', summary: 'Nama: Tes', at: Date.now() - 60_000, via: 'tombol', bookingId: 'bk-1' };
  const l = lead({ hotStage: 'Follow Up', termsAccepted: terms });
  const c = C.getOrCreate(l.phone, l.phone + '@s.whatsapp.net', 'Tes').conv;
  C.addMessage(c, 'customer', 'Saya Setuju', Date.now() - 60_000);
  c.mode = 'admin'; c.form = { stage: 'done', dpState: 'admin', bookingId: 'bk-1', terms }; c.needsAttention = true;
  assert.equal((await finish(l.phone, { outcome: 'x' })).status, 400);
  let r = await finish(l.phone, { outcome: 'paid' });
  assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.acesio, 'sent');
  let cur = store.all().find((x) => x.id === l.id);
  assert.equal(cur.hotStage, 'Won');
  assert.equal(cur.bookingOutcome.outcome, 'paid');
  assert.equal(cur.bookingId, 'bk-1');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].data.booking_id, 'bk-1');
  assert.equal(posted[0].data.terms_version, 2);
  assert.equal(posted[0].data.terms_text, '1. DP hangus');
  assert.ok(posted[0].data.dp_paid_at && posted[0].data.last_customer_at);
  assert.equal(c.mode, 'bot'); assert.equal(c.form, null); assert.equal(c.needsAttention, false);
  // booking berikutnya (ID baru): boleh diajukan lagi walau booking sebelumnya sudah terkirim
  // chat biasa setelah booking selesai (tanpa formulir): Sudah bayar DP / Tidak jadi ditolak, hanya Selesai
  c.mode = 'admin';
  r = await finish(l.phone, { outcome: 'paid' });
  assert.equal(r.status, 409); assert.equal(r.json.code, 'NO_BOOKING');
  assert.equal((await finish(l.phone, { outcome: 'cancelled', reason: 'Batal booking', note: 'cukup panjang' })).status, 409);
  const before = { ...store.all().find((x) => x.id === l.id) };
  r = await finish(l.phone, { outcome: 'done' });
  assert.equal(r.status, 200);
  cur = store.all().find((x) => x.id === l.id);
  assert.equal(cur.hotStage, before.hotStage); assert.equal(cur.bookingId, before.bookingId, 'lead tidak berubah');
  assert.equal(c.mode, 'bot'); assert.equal(posted.length, 1, 'tidak diajukan ke Acesio');
  // booking baru yang belum setuju S&K: Sudah bayar DP ditolak
  c.mode = 'admin'; c.form = { stage: 'terms', bookingId: 'bk-2' };
  r = await finish(l.phone, { outcome: 'paid' });
  assert.equal(r.status, 409);
  assert.equal(posted.length, 1, 'S&K booking lama tidak dipakai untuk booking baru');
  const terms2 = { ...terms, bookingId: 'bk-2', at: Date.now() };
  store.update(l.id, { termsAccepted: terms2 });
  c.mode = 'admin'; c.form = { stage: 'done', dpState: 'admin', bookingId: 'bk-2', terms: terms2 };
  r = await finish(l.phone, { outcome: 'paid' });
  assert.equal(r.json.acesio, 'sent');
  assert.equal(posted.length, 2); assert.equal(posted[1].data.booking_id, 'bk-2');
  // tidak jadi: alasan + keterangan wajib, tahap Lost, catatan tersimpan, tidak diajukan
  const l2 = lead({ hotStage: 'Follow Up' });
  const c2 = C.getOrCreate(l2.phone, l2.phone + '@s.whatsapp.net', 'Tes2').conv;
  c2.mode = 'admin'; c2.form = { stage: 'collecting', bookingId: 'bk-9' };
  assert.equal((await finish(l2.phone, { outcome: 'cancelled', reason: 'Batal booking', note: '' })).status, 400);
  assert.equal((await finish(l2.phone, { outcome: 'cancelled', reason: 'Apa saja', note: 'cukup panjang' })).status, 400);
  r = await finish(l2.phone, { outcome: 'cancelled', reason: 'Jadwal tidak cocok', note: 'Minta jadwal bulan depan' });
  assert.equal(r.status, 200);
  cur = store.all().find((x) => x.id === l2.id);
  assert.equal(cur.hotStage, 'Lost');
  assert.match(cur.notes.at(-1).text, /Tidak jadi: Jadwal tidak cocok\] Minta jadwal bulan depan/);
  assert.equal(c2.mode, 'bot');
  assert.equal(posted.length, 2, 'tidak jadi: tidak diajukan');
});

test('Selesaikan percakapan: pilihan mengikuti keadaan booking (dialog dan server sama)', async () => {
  const { bookingState } = await import('../src/api/crm.js');
  const { bookingStateOf, outcomesFor } = await import('../public/assets/js/pages/percakapan.js');
  const T = { version: 1, text: 'x', at: 1, bookingId: 'b1' };
  const cases = [
    [{}, 'none', ['done']],
    [{ form: { stage: 'collecting', bookingId: 'b1' } }, 'progress', ['cancelled', 'done']],
    [{ form: { stage: 'done', bookingId: 'b1' } }, 'progress', ['cancelled', 'done']], // S&K belum diatur / belum setuju
    [{ form: { stage: 'done', bookingId: 'b2', terms: T } }, 'progress', ['cancelled', 'done']], // S&K booking lain
    [{ form: { stage: 'done', bookingId: 'b1', terms: T } }, 'agreed', ['paid', 'cancelled']],
  ];
  for (const [c, st, opts] of cases) {
    assert.equal(bookingState(c), st, JSON.stringify(c));
    assert.equal(bookingStateOf(c), st);
    assert.deepEqual(outcomesFor(st), opts);
  }
});

test('daftar layanan: Acesio mati -> salinan terakhir dipakai; alamat lain / tidak dikonfigurasi -> tidak', async () => {
  const { servicesCacheFile } = await import('../src/acesio-booking.js');
  const good = link.getLink();
  assert.deepEqual(await fetchServices(), ['Fisioterapi']);
  assert.ok(fs.existsSync(servicesCacheFile()), 'salinan tersimpan');
  const fetchDown = async () => { throw new Error('ECONNREFUSED'); };
  assert.deepEqual(await fetchServices({ fetchImpl: fetchDown }), ['Fisioterapi'], 'Acesio mati: pakai salinan');
  link.setLink({ url: 'http://127.0.0.1:1', key: KEY });
  assert.equal(await fetchServices({ fetchImpl: fetchDown }), null, 'salinan dari alamat Acesio lain tidak dipakai');
  link.clearKey();
  assert.equal(await fetchServices({ fetchImpl: fetchDown }), null, 'Acesio tidak dikonfigurasi');
  link.setLink(good);
});

test('Antrean: setuju S&K -> muncul "menunggu cek DP" dengan data booking; DP masuk, ajukan -> Won + diajukan; referensi bisa diisi di antrean', async () => {
  const C = await import('../src/conversations.js');
  settings.update({ crmAgent: { enabled: true, autoSubmit: true } });
  posted.length = 0;
  const terms = { version: 2, text: '1. DP hangus', summary: 'Nama: Salsa', at: Date.now() - 60_000, via: 'tombol', bookingId: 'bk-dp' };
  const l = lead({ name: 'Salsa', referensi: '', hotStage: 'Follow Up', termsAccepted: terms });
  const c = C.getOrCreate(l.phone, l.phone + '@s.whatsapp.net', 'Salsa').conv;
  c.mode = 'admin'; c.form = { stage: 'done', bookingId: 'bk-dp', terms, values: {} }; C.save(c);

  let q = (await call('GET', '/api/leads/acesio/queue')).json;
  let it = q.items.find((x) => x.id === l.id);
  assert.ok(it, 'muncul di antrean');
  assert.equal(it.stage, 'dp');
  assert.equal(it.booking.day, '2099-01-02');
  assert.equal(it.booking.services, 'Fisioterapi');
  assert.deepEqual(it.missingKeys, ['referensi']);
  assert.ok(q.counts.awaitingDp >= 1);
  assert.equal(q.items.filter((x) => x.stage === 'dp').every((x) => q.items.indexOf(x) < q.items.findIndex((y) => y.stage === 'won') || q.items.findIndex((y) => y.stage === 'won') < 0), true, 'menunggu DP di atas');

  // tanpa referensi ditolak; Ajukan semua tidak menyentuh yang belum dikonfirmasi DP
  assert.equal((await call('POST', `/api/leads/${l.id}/confirm-dp`, {})).status, 400);
  await call('POST', '/api/leads/acesio/submit-all', {});
  assert.equal(posted.some((p) => p.wa_lead_id === l.id), false, 'ajukan semua tidak mengirim yang belum konfirmasi DP');

  const r = await call('POST', `/api/leads/${l.id}/confirm-dp`, { referensi: 'Instagram' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.acesio, 'sent');
  const cur = store.all().find((x) => x.id === l.id);
  assert.equal(cur.hotStage, 'Won');
  assert.equal(cur.referensi, 'Instagram');
  assert.equal(cur.bookingOutcome.outcome, 'paid');
  const sent = posted.find((p) => p.wa_lead_id === l.id);
  assert.ok(sent, 'diajukan ke Acesio');
  assert.equal(sent.platform, 'Instagram');
  assert.equal(sent.data.booking_id, 'bk-dp');
  assert.equal(c.form, null); assert.equal(c.mode, 'bot');
  q = (await call('GET', '/api/leads/acesio/queue')).json;
  assert.equal(q.items.some((x) => x.id === l.id), false, 'hilang dari antrean setelah terkirim');
  // sudah dikonfirmasi: tidak bisa dikonfirmasi dua kali
  assert.equal((await call('POST', `/api/leads/${l.id}/confirm-dp`, {})).status, 409);
});
