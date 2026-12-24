// Pengajuan ke Acesio dengan pilihan kolom oleh admin. [MOCK] Acesio palsu (server HTTP lokal) — BUKAN bukti integrasi nyata.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
const SK_OK = { version: 1, text: 'DP tidak dapat dikembalikan.', summary: '', at: Date.UTC(2026, 0, 1), via: 'tombol' }; // booking ke Acesio wajib S&K

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-select-'));
process.env.KEYWORDS_FILE = path.join(process.env.DATA_DIR, 'keywords.test.json');
const baseCfg = JSON.parse(fs.readFileSync('config/keywords.json', 'utf8'));
fs.writeFileSync(process.env.KEYWORDS_FILE, JSON.stringify({ ...baseCfg, leadRule: 'all', timezone: 'Asia/Jakarta' }));
for (const k of ['ACESIO_URL', 'ACESIO_BOT_KEY', 'ACESIO_API_KEY', 'BOT_API_KEY']) delete process.env[k];

const link = await import('../src/acesio-link.js');
const store = await import('../src/store.js');
const { handle, pickAcesioPayload } = await import('../src/api/crm.js');

const seen = [];
const fake = http.createServer((req, res) => {
  let raw = ''; req.on('data', (d) => { raw += d; });
  req.on('end', () => { seen.push(raw ? JSON.parse(raw) : {}); res.writeHead(201, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: seen.length })); });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
test.after(() => fake.close());
link.setLink({ url: `http://127.0.0.1:${fake.address().port}`, key: 'acb_' + 's'.repeat(32) });

async function call(method, urlPath, body = {}) {
  const out = { status: 0, json: null, audits: [] };
  const ctx = { sendJSON(r, c, b) { out.status = c; out.json = b; }, readBody: async () => body, user: { name: 'Rina', role: 'admin' }, ip: '127.0.0.1', audit: (a, d) => out.audits.push({ a, d }), requireRole: () => true };
  await handle({ method, headers: {}, url: urlPath }, {}, new URL(urlPath, 'http://x'), ctx);
  return out;
}
const lead = (o = {}) => store.add({
  termsAccepted: SK_OK, phone: '62812' + Math.floor(1e6 + Math.random() * 8e6), name: 'Sinta Uji', platform: 'Instagram', keyword: 'harga', status: 'Hot Leads', hotStage: 'Won', dataType: 'New',
  referensi: 'Instagram', createdAt: Date.now(), lastMessageAt: Date.now(), followUpNote: 'minta jadwal sore', firstMessage: 'halo kak',
  data: { gender: 'Perempuan', birth_date: '01/02/1990', occupation: 'Guru', domicile: 'Bandung' }, ...o,
});

test('pickAcesioPayload: bawaan semua kolom terisi; pilihan hanya kolom yang dipilih; kolom asing/kosong ditolak', () => {
  const l = { data: { a: '1', b: '', c: '3' }, followUpNote: 'x', firstMessage: '' };
  assert.deepEqual(pickAcesioPayload(l).fields, ['a', 'c']);
  assert.deepEqual(pickAcesioPayload(l, { fields: ['c'] }).data, { c: '3' });
  assert.deepEqual(pickAcesioPayload(l, { fields: [] }).data, {});
  assert.equal(pickAcesioPayload(l, { includeNote: false }).note, '');
  assert.match(pickAcesioPayload(l, { fields: ['b'] }).error, /kosong/);
  assert.match(pickAcesioPayload(l, { fields: ['zzz'] }).error, /tidak ada/);
  assert.match(pickAcesioPayload(l, { fields: 'a' }).error, /tidak valid/);
  assert.match(pickAcesioPayload(l, { includeNote: 'ya' }).error, /tidak valid/);
});

test('ajukan manual dengan pilihan: hanya kolom terpilih dan tanpa catatan yang sampai ke Acesio; tercatat di lead dan audit', async () => {
  seen.length = 0;
  const l = lead();
  const r = await call('POST', `/api/leads/${l.id}/send-to-acesio`, { fields: ['domicile', 'occupation'], includeNote: false });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(seen.length, 1);
  const sent = seen[0];
  assert.deepEqual(Object.keys(sent.data).filter((k) => !k.startsWith('terms_')).sort(), ['domicile', 'occupation'], 'bukti S&K selalu ikut');
  assert.equal(sent.note, '');
  assert.equal(sent.name, 'Sinta Uji'); // identitas wajib tetap terkirim
  assert.equal(sent.platform, 'Instagram');
  assert.ok(sent.phone);
  assert.equal(sent.data.birth_date, undefined, 'tanggal lahir tidak dipilih -> tidak dikirim');
  const saved = store.all().find((x) => x.id === l.id);
  assert.deepEqual(saved.acesioSentFields, ['domicile', 'occupation']);
  assert.equal(saved.acesioSelection, 'dipilih');
  assert.equal(saved.acesioSentNote, false);
  const au = r.audits.find((x) => x.a === 'lead.send_to_acesio');
  assert.deepEqual(au.d.kolom, ['domicile', 'occupation']);
});

test('ajukan manual tanpa pilihan (body kosong) tetap mengirim semua kolom terisi (perilaku lama)', async () => {
  seen.length = 0;
  const l = lead();
  const r = await call('POST', `/api/leads/${l.id}/send-to-acesio`, {});
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(seen[0].data).filter((k) => !k.startsWith('terms_')).sort(), ['birth_date', 'domicile', 'gender', 'occupation']);
  assert.match(seen[0].note, /minta jadwal sore/);
  assert.equal(store.all().find((x) => x.id === l.id).acesioSelection, 'semua');
});

test('pilihan tidak valid ditolak 400 tanpa menghubungi Acesio dan tanpa mengubah status lead', async () => {
  seen.length = 0;
  const l = lead();
  const r = await call('POST', `/api/leads/${l.id}/send-to-acesio`, { fields: ['rm_no'] });
  assert.equal(r.status, 400);
  assert.equal(seen.length, 0);
  assert.equal(store.all().find((x) => x.id === l.id).acesioStatus ?? null, null);
});

test('booking tanpa persetujuan S&K tidak bisa diajukan ke Acesio (TERMS_REQUIRED)', async () => {
  const l = lead({ termsAccepted: null });
  const r = await call('POST', `/api/leads/${l.id}/send-to-acesio`, {});
  assert.equal(r.status, 400);
  assert.equal(r.json.code, 'TERMS_REQUIRED');
  assert.match(r.json.error, /belum menyetujui S&K/);
});
