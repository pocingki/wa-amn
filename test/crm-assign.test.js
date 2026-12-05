// Penugasan lead (penanggung jawab) dan filter "Tugas saya".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-assign-'));
process.env.KEYWORDS_FILE = path.join(process.env.DATA_DIR, 'keywords.test.json');
const baseCfg = JSON.parse(fs.readFileSync('config/keywords.json', 'utf8'));
fs.writeFileSync(process.env.KEYWORDS_FILE, JSON.stringify({ ...baseCfg, leadRule: 'all', timezone: 'Asia/Jakarta' }));

const auth = await import('../src/auth.js');
const store = await import('../src/store.js');
const { handle } = await import('../src/api/crm.js');

await auth.addUser('rina', 'Sandi-Rina-12345', 'admin');
await auth.addUser('budi', 'Sandi-Budi-12345', 'agent');
await auth.addUser('sari', 'Sandi-Sari-12345', 'agent');

const ADMIN = { name: 'rina', role: 'admin' };
const BUDI = { name: 'budi', role: 'agent' };
async function call(method, urlPath, { user = ADMIN, body = {} } = {}) {
  const out = { status: 0, json: null, audits: [] };
  const res = { writeHead(c) { out.status = c; return res; }, setHeader() {}, end(t) { try { out.json = JSON.parse(t); } catch { out.json = t; } } };
  const ctx = { sendJSON(r, c, b) { out.status = c; out.json = b; }, readBody: async () => body, user, ip: '127.0.0.1', audit: (a, d) => out.audits.push({ a, d }), requireRole: (r) => user.role === 'admin' || user.role === r };
  await handle({ method, headers: {}, url: urlPath }, res, new URL(urlPath, 'http://x'), ctx);
  return out;
}
const mk = (name) => store.add({ phone: '62813' + Math.floor(1e6 + Math.random() * 8e6), name, platform: 'Instagram', keyword: 'x', status: 'Cold Leads', dataType: 'New', createdAt: Date.now(), lastMessageAt: Date.now() });

test('admin menugaskan lead; tercatat siapa dan kapan; audit memuat penanggung jawab', async () => {
  const l = mk('Ani');
  const r = await call('PATCH', `/api/leads/${l.id}`, { body: { assignee: 'Budi' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.lead.assignee, 'budi'); // dinormalisasi ke nama pengguna asli
  assert.equal(r.json.lead.assignedBy, 'rina');
  assert.ok(r.json.lead.assignedAt);
  assert.equal(r.audits[0].d.penanggungJawab, 'budi');
});

test('agen tidak boleh menugaskan; nama tak dikenal ditolak; null melepas tugas', async () => {
  const l = mk('Beni');
  assert.equal((await call('PATCH', `/api/leads/${l.id}`, { user: BUDI, body: { assignee: 'budi' } })).status, 403);
  assert.equal((await call('PATCH', `/api/leads/${l.id}`, { body: { assignee: 'hantu' } })).status, 400);
  assert.equal((await call('PATCH', `/api/leads/${l.id}`, { body: { assignee: 123 } })).status, 400);
  await call('PATCH', `/api/leads/${l.id}`, { body: { assignee: 'sari' } });
  const off = await call('PATCH', `/api/leads/${l.id}`, { body: { assignee: null } });
  assert.equal(off.status, 200);
  assert.equal(off.json.lead.assignee, null);
});

test('filter: Tugas saya (me), belum ditugaskan (none), per nama; jumlah tugas saya', async () => {
  for (const l of [...store.all()]) store.remove(l.id);
  const a = mk('Citra'); const b = mk('Dodi'); mk('Euis');
  await call('PATCH', `/api/leads/${a.id}`, { body: { assignee: 'budi' } });
  await call('PATCH', `/api/leads/${b.id}`, { body: { assignee: 'sari' } });
  const mine = await call('GET', '/api/leads?assignee=me', { user: BUDI });
  assert.deepEqual(mine.json.leads.map((x) => x.name), ['Citra']);
  assert.equal(mine.json.myTasks, 1);
  assert.deepEqual((await call('GET', '/api/leads?assignee=none')).json.leads.map((x) => x.name), ['Euis']);
  assert.deepEqual((await call('GET', '/api/leads?assignee=sari')).json.leads.map((x) => x.name), ['Dodi']);
  const all = await call('GET', '/api/leads');
  assert.equal(all.json.total, 3, 'agen/admin tetap melihat semua lead (pembatasan per petugas belum diputuskan)');
  assert.deepEqual([...all.json.assignees].sort(), ['budi', 'rina', 'sari']);
});
