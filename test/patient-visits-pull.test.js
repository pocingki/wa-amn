// Tarik riwayat kunjungan dari Acesio (palsu, lokal) -> Patient/Inactive; Inactive berkala. [MOCK]
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-pull-'));
for (const k of ['ACESIO_URL', 'ACESIO_BOT_KEY', 'ACESIO_API_KEY', 'BOT_API_KEY']) delete process.env[k];
const link = await import('../src/acesio-link.js');
const store = await import('../src/store.js');
const { fetchVisitHistory } = await import('../src/acesio-booking.js');
const PV = await import('../src/patient-visits.js');

const DAY = 86400000;
let down = false;
const recent = new Date(Date.now() - 2 * DAY);
const fake = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (c, o) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (down) return json(500, {});
  if (u.pathname === '/api/bot/customers') {
    if (u.searchParams.get('phone') === '6281300000001') return json(200, { customers: [{ id: 1 }, { id: 2 }] }); // satu nomor, dua customer (Acesio lama, tanpa visits)
    // Acesio sekarang: visits = jumlah SESI (2 sesi di hari yang sama = 2), last_visit ISO
    if (u.searchParams.get('phone') === '6281300000003') return json(200, { customers: [{ id: 3, visits: 2, last_visit: recent.toISOString() }, { id: 4, visits: 1, last_visit: new Date(Date.now() - 10 * DAY).toISOString() }] });
    return json(200, { customers: [] });
  }
  if (u.pathname === '/api/bot/customers/1/history') {
    // dua layanan di hari yang sama = 1 kunjungan; satu hari lain
    return json(200, { history: [{ created_at: recent.toISOString() }, { created_at: new Date(recent.getTime() + 60e3).toISOString() }, { created_at: new Date(Date.now() - 40 * DAY).toISOString() }] });
  }
  if (u.pathname === '/api/bot/customers/2/history') return json(200, { history: [{ created_at: new Date(Date.now() - 10 * DAY).toISOString() }] });
  json(404, {});
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
test.after(() => fake.close());
link.setLink({ url: `http://127.0.0.1:${fake.address().port}`, key: 'acb_' + 'v'.repeat(32) });

test('fetchVisitHistory: gabung beberapa customer, hitung per hari, ambil kunjungan terakhir; tidak ditemukan; Acesio mati -> null', async () => {
  const h = await fetchVisitHistory('6281300000001');
  assert.equal(h.found, true);
  assert.equal(h.visits, 3);
  assert.ok(Math.abs(h.lastVisitAt - (recent.getTime() + 60e3)) < 1000);
  assert.deepEqual(await fetchVisitHistory('6281399999999'), { found: false, visits: 0, lastVisitAt: null });
  // hitungan Acesio dipakai apa adanya (sesi), dijumlah antar customer; tanpa memanggil riwayat
  const a = await fetchVisitHistory('6281300000003');
  assert.deepEqual([a.found, a.visits, a.lastVisitAt], [true, 3, recent.getTime()]);
  down = true;
  assert.equal(await fetchVisitHistory('6281300000001'), null);
  down = false;
});

test('checkFromAcesio: lead chat -> Patient; dicek sekali per 24 jam; Acesio mati tidak menandai sudah dicek', async () => {
  const l = store.add({ phone: '6281300000001', name: 'Pasien', status: 'Cold Leads', statusHistory: [], createdAt: Date.now(), lastMessageAt: Date.now(), lastCustomerMessageAt: Date.now() });
  const fh = (p) => fetchVisitHistory(p);
  const r = await PV.checkFromAcesio(l.id, { fetchHistory: fh });
  assert.equal(r.lead.status, 'Patient');
  assert.equal(r.lead.visitCount, 3);
  assert.equal(await PV.checkFromAcesio(l.id, { fetchHistory: fh }), null, 'tidak ditarik ulang dalam 24 jam');

  const b = store.add({ phone: '6281300000002', name: 'Bukan pasien', status: 'Cold Leads', statusHistory: [], createdAt: Date.now() });
  down = true;
  assert.equal(await PV.checkFromAcesio(b.id, { fetchHistory: fh }), null);
  assert.equal(store.all().find((x) => x.id === b.id).visitCheckedAt, undefined, 'gagal -> dicoba lagi nanti');
  down = false;
  await PV.checkFromAcesio(b.id, { fetchHistory: fh });
  const b2 = store.all().find((x) => x.id === b.id);
  assert.equal(b2.status, 'Cold Leads');
  assert.ok(b2.visitCheckedAt);
});

test('refreshInactive: Patient tanpa kunjungan > 90 hari -> Inactive; manual tidak disentuh', () => {
  const a = store.add({ phone: '6281300000010', status: 'Patient', visitCount: 2, lastVisitAt: Date.now() - 100 * DAY, statusHistory: [] });
  const m = store.add({ phone: '6281300000011', status: 'Patient', statusManual: true, visitCount: 2, lastVisitAt: Date.now() - 100 * DAY, statusHistory: [] });
  const f = store.add({ phone: '6281300000012', status: 'Patient', visitCount: 1, lastVisitAt: Date.now() - 5 * DAY, statusHistory: [] });
  assert.equal(PV.refreshInactive(Date.now(), 90), 1);
  const get = (x) => store.all().find((y) => y.id === x.id);
  assert.equal(get(a).status, 'Inactive');
  assert.equal(get(a).statusHistory.at(-1).status, 'Inactive');
  assert.equal(get(m).status, 'Patient');
  assert.equal(get(f).status, 'Patient');
});

test('kait kunjungan baru dipanggil; galat kait tidak menjatuhkan proses', () => {
  const seen = [];
  const off1 = PV.onNewVisit(() => { throw new Error('rusak'); });
  const off2 = PV.onNewVisit((lead, info) => seen.push([lead.id, info.app]));
  PV.notifyNewVisit({ id: 'x' }, { app: 'acesio' });
  off1(); off2();
  assert.deepEqual(seen, [['x', 'acesio']]);
});

test('migrasi Existing -> Patient: backup dulu, sekali jalan, status manual tidak disentuh, backup gagal = batal', () => {
  const meta = new Map();
  const calls = [];
  const db = { getMeta: (k) => meta.get(k) ?? null, setMeta: (k, v) => meta.set(k, v), backupNow: () => { calls.push(store.all().filter((l) => l.status === 'Patient').length); return 'C:/x/backups/amnan-uji.db'; } };
  const e1 = store.add({ phone: '6281300000020', status: 'Hot Leads', hotStage: 'Won', dataType: 'Existing', statusHistory: [] });
  const e2 = store.add({ phone: '6281300000021', status: 'Cold Leads', dataType: 'Existing', statusManual: true, statusHistory: [] });
  const n1 = store.add({ phone: '6281300000022', status: 'Warm Leads', dataType: 'New', statusHistory: [] });
  const before = calls.length;
  const patientsBefore = store.all().filter((l) => l.status === 'Patient').length;

  // backup gagal -> lempar, tidak ada perubahan, tidak ditandai
  const bad = { ...db, backupNow: () => null };
  assert.throws(() => PV.migrateExistingToPatient({ db: bad }), /Backup gagal/);
  assert.equal(store.all().find((l) => l.id === e1.id).status, 'Hot Leads');
  assert.equal(meta.size, 0);

  const r = PV.migrateExistingToPatient({ db });
  assert.equal(r.ran, true);
  assert.equal(r.changed, 1);
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1), patientsBefore, 'backup dibuat SEBELUM ada lead yang diubah');
  const get = (x) => store.all().find((y) => y.id === x.id);
  assert.equal(get(e1).status, 'Patient');
  assert.equal(get(e1).hotStage, null);
  assert.match(get(e1).statusReason, /Existing/);
  assert.equal(get(e2).status, 'Cold Leads');
  assert.equal(get(n1).status, 'Warm Leads');
  assert.equal(JSON.parse(meta.get(PV.MIGRATION_KEY)).backup, 'amnan-uji.db');
  assert.deepEqual(PV.migrateExistingToPatient({ db }), { ran: false, changed: 0 }, 'tidak berjalan dua kali');
});
