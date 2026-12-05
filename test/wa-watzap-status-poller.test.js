import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStatusPoller } from '../src/wa-watzap-status-poller.js';
import { createWatzapApi, WatzapError } from '../src/wa-watzap-api.js';

const MIN = 60_000;
function rig(responses, opts = {}) {
  let t = 0;
  const calls = [];
  const updates = [];
  const p = createStatusPoller({
    checkStatus: async (id) => { calls.push(id); const r = responses[id]; const v = Array.isArray(r) ? r.shift() : r; if (v instanceof Error) throw v; return { status: v ?? null }; },
    onStatus: (u) => updates.push(u),
    now: () => t, tickMs: 0, ...opts,
  });
  return { p, calls, updates, at: (ms) => { t = ms; } };
}

test('poller: belum jatuh tempo tidak dicek; delivered -> update lalu berhenti', async () => {
  const r = rig({ 'wamid.A': 'delivered' });
  r.p.track('wamid.A');
  r.at(30_000); await r.p.tick();
  assert.equal(r.calls.length, 0);
  r.at(MIN); await r.p.tick();
  assert.deepEqual(r.updates, [{ waId: 'watzap:wamid.A', status: 'delivered' }]);
  assert.equal(r.p.size(), 0);
});

test('poller: failed -> update failed (memicu perhatian di pipeline) lalu berhenti', async () => {
  const r = rig({ 'wamid.F': 'failed' });
  r.p.track('wamid.F');
  r.at(MIN); await r.p.tick();
  assert.deepEqual(r.updates, [{ waId: 'watzap:wamid.F', status: 'failed' }]);
  assert.equal(r.p.size(), 0);
});

test('poller: tetap sent -> dicek ulang sesuai jadwal lalu menyerah tanpa update', async () => {
  const r = rig({ 'wamid.S': ['sent', 'sent', 'sent', 'sent'] });
  r.p.track('wamid.S');
  for (const m of [1, 3, 10, 30]) { r.at(m * MIN); await r.p.tick(); }
  assert.equal(r.calls.length, 4);
  assert.deepEqual(r.updates, []);
  assert.equal(r.p.size(), 0);
});

test('poller: maksimal perTick per putaran; rate limit menjeda; galat lain dicoba di jadwal berikutnya', async () => {
  const rl = new WatzapError('rate_limit');
  const r = rig({ a: 'delivered', b: 'delivered', c: [rl, 'delivered'], d: [new WatzapError('server'), 'read'] }, { perTick: 2 });
  ['a', 'b', 'c', 'd'].forEach((x) => r.p.track(x));
  r.at(MIN); await r.p.tick();
  assert.deepEqual(r.calls, ['a', 'b']);
  await r.p.tick(); // c kena rate limit -> jeda
  assert.deepEqual(r.calls, ['a', 'b', 'c']);
  await r.p.tick(); // masih dijeda
  assert.equal(r.calls.length, 3);
  r.at(2 * MIN + 1); await r.p.tick(); // jeda selesai: c (delivered), d (server error -> jadwal berikut)
  assert.deepEqual(r.calls, ['a', 'b', 'c', 'c', 'd']);
  r.at(3 * MIN); await r.p.tick();
  assert.deepEqual(r.updates.map((u) => u.status), ['delivered', 'delivered', 'delivered', 'read']);
  assert.equal(r.p.size(), 0);
});

test('poller: antrean dibatasi; id ganda diabaikan', () => {
  const r = rig({}, { maxQueue: 2 });
  r.p.track('x'); r.p.track('x'); r.p.track('y'); r.p.track('z');
  assert.equal(r.p.size(), 2);
});

test('api.messageStatus: POST /messages action:status; 1011 -> null', async () => {
  const bodies = [];
  const mk = (json) => async (url, init) => { bodies.push({ url, body: JSON.parse(init.body) }); return { status: 200, text: async () => JSON.stringify(json) }; };
  const ok = createWatzapApi({ apiKey: 'KUNCIPALSU123456', fetchImpl: mk({ status: '200', ack: 'success', data: { wamid: 'wamid.Q', status: 'delivered', status_history: [] } }) });
  assert.deepEqual(await ok.messageStatus('wamid.Q'), { status: 'delivered' });
  assert.match(bodies[0].url, /\/messages$/);
  assert.deepEqual(bodies[0].body, { api_key: 'KUNCIPALSU123456', action: 'status', message_id: 'wamid.Q' });
  const nf = createWatzapApi({ apiKey: 'KUNCIPALSU123456', fetchImpl: mk({ status: '1011', message: 'Not found' }) });
  assert.deepEqual(await nf.messageStatus('wamid.Q'), { status: null });
});

test('persist: antrean disimpan lalu dilanjutkan oleh poller baru (simulasi restart)', async () => {
  let saved = [];
  const persist = { load: () => saved, save: (rows) => { saved = rows; } };
  let t = 1_000_000;
  const mk = (onStatus) => createStatusPoller({ checkStatus: async () => ({ status: 'delivered' }), onStatus, now: () => t, persist, tickMs: 0, scheduleMs: [1000, 5000] });
  const a = mk(() => {});
  a.track('wamid.A'); a.track('wamid.B');
  a.stop(); // menyimpan
  assert.equal(saved.length, 2);
  const got = [];
  const b = mk((u) => got.push(u)); // "server restart"
  assert.equal(b.size(), 2);
  t += 1500;
  await b.tick();
  assert.deepEqual(got.map((u) => u.waId).sort(), ['watzap:wamid.A', 'watzap:wamid.B']);
  assert.equal(saved.length, 0, 'status final -> antrean tersimpan kosong');
});

test('persist: data rusak/usang diabaikan tanpa melempar', () => {
  const persist = { load: () => [{ id: '' }, { id: 'x', sentAt: 'abc' }, { id: 'y', sentAt: 1, attempt: 9 }, { id: 'z', sentAt: 5, attempt: 0 }], save() {} };
  const p = createStatusPoller({ checkStatus: async () => ({}), onStatus() {}, persist, tickMs: 0 });
  assert.equal(p.size(), 1);
  const bad = createStatusPoller({ checkStatus: async () => ({}), onStatus() {}, persist: { load() { throw new Error('rusak'); } }, tickMs: 0 });
  assert.equal(bad.size(), 0);
});
