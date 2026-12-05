// Status Patient / Inactive dari data kunjungan Acesio (dorong lewat API v1 dan tarik riwayat).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client } from './helpers/server.js';
import { visitPatch, visitStatus } from '../src/patient-visits.js';

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 5, 3);

test('visitPatch: kunjungan baru -> Patient (Hot+Won pun), hotStage dilepas; kunjungan lama -> Inactive / pasien lama kembali', () => {
  const base = { status: 'Hot Leads', hotStage: 'Won', statusHistory: [], visitCount: 0 };
  let r = visitPatch(base, { visits: 1, lastVisitAt: new Date(NOW - 3600e3).toISOString() }, NOW, 90);
  assert.equal(r.newVisit, true);
  assert.equal(r.patch.status, 'Patient');
  assert.equal(r.patch.hotStage, null);
  assert.equal(r.patch.visitCount, 1);
  assert.match(r.patch.statusReason, /Kunjungan tercatat/);

  // data kunjungan sama dikirim ulang: tidak ada perubahan status, bukan kunjungan baru
  const after1 = { ...base, ...r.patch };
  r = visitPatch(after1, { visits: 1, lastVisitAt: new Date(NOW - 3600e3).toISOString() }, NOW, 90);
  assert.equal(r.newVisit, false);
  assert.equal(r.patch.status, undefined);

  // pasien lama (200 hari lalu) yang tidak chat -> Inactive; yang baru chat (Cold) -> Warm
  const old = new Date(NOW - 200 * DAY).toISOString();
  assert.equal(visitPatch({ status: 'Cold Leads', statusHistory: [] }, { visits: 3, lastVisitAt: old }, NOW, 90).patch.status, 'Inactive');
  const chatting = { status: 'Cold Leads', statusHistory: [], lastCustomerMessageAt: NOW - 60e3 };
  assert.equal(visitPatch(chatting, { visits: 3, lastVisitAt: old }, NOW, 90).patch.status, 'Warm Leads');
  // Hot yang booking lagi tidak diturunkan oleh data kunjungan lama
  assert.equal(visitPatch({ status: 'Hot Leads', hotStage: 'Follow Up', statusHistory: [] }, { visits: 3, lastVisitAt: old }, NOW, 90).patch.status, undefined);
  // visits 0 / tanggal rusak: hanya menandai sudah dicek
  assert.deepEqual(Object.keys(visitPatch(base, { visits: 0, lastVisitAt: null }, NOW).patch), ['visitCheckedAt']);
  assert.equal(visitStatus({ visitCount: 2, lastVisitAt: NOW - 91 * DAY }, NOW, 90), 'Inactive');
  assert.equal(visitStatus({ visitCount: 2, lastVisitAt: NOW - 89 * DAY }, NOW, 90), 'Patient');
  assert.equal(visitStatus({ visitCount: 0 }, NOW, 90), null);
});

let srv, admin, token;
before(async () => {
  srv = await startServer({ env: { CONNECT_DRY_RUN: '1', DISABLE_INACTIVE_CHECK: '1' } });
  admin = new Client(srv.base);
  assert.equal((await admin.login()).status, 302);
  await admin.get('/api/me');
  const k = await admin.post('/api/integrations/keys', { name: 'Acesio', app: 'acesio', scopes: ['leads:write', 'events:write'] });
  assert.equal(k.status, 201, k.text);
  token = k.json.token;
});
after(async () => { await srv?.stop(); });

const v1 = (method, p, body, idem) => fetch(srv.base + p, {
  method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(idem ? { 'idempotency-key': idem } : {}) }, body: JSON.stringify(body),
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));

test('[MOCK Acesio] kunjungan di-approve -> kontak + kejadian -> lead menjadi Patient dengan jumlah kunjungan', async () => {
  const phone = '6281299990001';
  const at = new Date().toISOString();
  const c = await v1('PUT', `/api/v1/contacts/${phone}`, { name: 'Uji Pasien', data: { rmNo: 'RM-UJI-1', visits: 1, lastVisitAt: at, lastServices: 'Fisioterapi' } }, 'kunjungan-uji-0001-c');
  assert.ok([200, 201].includes(c.status), JSON.stringify(c.json));
  const e = await v1('POST', '/api/v1/events', { type: 'acesio.visit_recorded', phone, name: 'Uji Pasien', summary: 'Kunjungan dicatat di Acesio: Fisioterapi' }, 'kunjungan-uji-0001-e');
  assert.equal(e.status, 200, JSON.stringify(e.json));
  const list = await admin.get('/api/leads?status=Patient');
  const lead = list.json.leads.find((l) => l.phone === phone);
  assert.ok(lead, 'lead Patient ada');
  assert.equal(lead.visitCount, 1);
  assert.equal(lead.status, 'Patient');
  assert.ok(list.json.statuses.includes('Patient') && list.json.statuses.includes('Inactive'));
});

test('admin bisa memilih status Patient/Inactive manual; inactiveDays tersimpan di pengaturan', async () => {
  const lead = (await admin.get('/api/leads?status=Patient')).json.leads[0];
  const r = await admin.patch(`/api/leads/${lead.id}`, { status: 'Inactive' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.lead.status, 'Inactive');
  const s = await admin.put('/api/settings', { inactiveDays: 60 });
  assert.equal(s.status, 200, s.text);
  assert.equal((await admin.get('/api/settings')).json.inactiveDays, 60);
});

test('API: keluhan manual + filter + catatan; Won -> wonAt; koreksi pendapatan; KPI; survei dijadwalkan dari kunjungan; uji template tanpa WA = 502', async () => {
  const phone = '6281299990002';
  await v1('PUT', `/api/v1/contacts/${phone}`, { name: 'Uji Keluhan' });
  let lead = (await admin.get('/api/leads?q=6281299990002')).json.leads[0];
  let r = await admin.patch(`/api/leads/${lead.id}`, { complaint: { category: 'Nyeri lutut', story: 'sakit naik tangga', duration: '2 minggu' } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.lead.complaint.by, 'admin');
  const f = (await admin.get('/api/leads?complaint=nyeri%20lutut')).json;
  assert.ok(f.leads.some((l) => l.id === lead.id));
  assert.ok(f.complaintCategories.includes('Nyeri lutut'));
  assert.ok((await admin.get('/api/leads?complaint=none')).json.leads.every((l) => l.id !== lead.id));
  assert.equal((await admin.patch(`/api/leads/${lead.id}`, { complaint: 'teks' })).status, 400);

  r = await admin.patch(`/api/leads/${lead.id}`, { status: 'Hot Leads' });
  r = await admin.patch(`/api/leads/${lead.id}`, { hotStage: 'Won' });
  assert.equal(r.status, 200, r.text);
  assert.ok(r.json.lead.wonAt > 0);
  r = await admin.patch(`/api/leads/${lead.id}`, { revenueAmount: 275000 });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.lead.revenue.amount, r.json.lead.revenue.source], [275000, 'admin']);
  assert.equal((await admin.patch(`/api/leads/${lead.id}`, { revenueAmount: -1 })).status, 400);
  await admin.put('/api/settings', { kpiTargets: { bookings: 1, revenue: 1000000 } });
  const k = (await admin.get('/api/leads/kpi')).json;
  const by = Object.fromEntries(k.items.map((i) => [i.key, i]));
  assert.equal(by.bookings.state, 'achieved');
  assert.equal(by.revenue.value, 275000);
  assert.equal(by.revenue.state, 'below');
  assert.equal((await admin.get('/api/leads/kpi?month=2026-13')).status, 400);
  const csv = await admin.get('/api/leads/export.csv');
  assert.ok(csv.text.includes('"Nyeri lutut"') && csv.text.includes('275000'));

  // survei aktif -> kunjungan baru dijadwalkan
  await admin.put('/api/settings', { survey: { enabled: true } });
  await v1('PUT', `/api/v1/contacts/${phone}`, { data: { visits: 1, lastVisitAt: new Date().toISOString() } });
  lead = (await admin.get('/api/leads?q=6281299990002')).json.leads[0];
  assert.equal(lead.status, 'Patient');
  assert.equal(lead.survey.status, 'scheduled');
  assert.ok(lead.survey.dueAt > Date.now());
  assert.ok(lead.firstVisitAt > 0);

  // uji template: validasi, lalu tanpa koneksi WA -> 502 (tidak ada pesan terkirim)
  assert.equal((await admin.post('/api/settings/template-test', { kind: 'survey', phone: '6281299990002' })).status, 400, 'nama template belum diisi');
  const s = await admin.put('/api/settings', { waTemplates: { survey: { name: 'survei_kunjungan', language: 'id', params: { nama: '{nama}' } } } });
  assert.equal(s.status, 200, s.text);
  assert.equal((await admin.post('/api/settings/template-test', { kind: 'survey', phone: '0812' })).status, 400);
  const t = await admin.post('/api/settings/template-test', { kind: 'survey', phone: '6281299990002' });
  assert.equal(t.status, 502, t.text);
  assert.deepEqual(t.json.parameter, { nama: 'Uji' });
  assert.equal((await admin.put('/api/settings', { waTemplates: { survey: { name: 'Bad Name' } } })).status, 400);
});
