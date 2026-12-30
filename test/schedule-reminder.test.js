// Kirim pengingat jadwal dari Percakapan Masuk: teks biasa dalam 24 jam, template di luar itu, tanda perhatian dibersihkan.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'amnan-rem-'));
const C = await import('../src/conversations.js');
const settings = await import('../src/settings.js');
const { handle } = await import('../src/api/reminder.js');
const { scheduleText } = await import('../public/assets/js/pages/percakapan.js').catch(() => ({}));

function call(body, { now = Date.now(), sendText, sendTemplate } = {}) {
  const out = { audits: [] };
  const ctx = {
    sendJSON: (_r, code, b) => ((out.code = code), (out.body = b)),
    readBody: async () => body, user: { name: 'Dewi', role: 'agent' }, audit: (a, d) => out.audits.push([a, d]), now: () => now,
    sendText: sendText || (async () => ({ waId: 'T1' })), sendTemplate: sendTemplate || (async () => ({ waId: 'P1' })),
  };
  return handle({ method: 'POST' }, {}, new URL('http://x/api/reminder/schedule'), ctx).then((handled) => ({ handled, ...out }));
}
const seed = (phone, lastAgoMs) => {
  C.remove(phone);
  const { conv } = C.getOrCreate(phone, phone + '@s.whatsapp.net', 'Tono');
  if (lastAgoMs != null) C.addMessage(conv, 'customer', 'halo', Date.now() - lastAgoMs);
  Object.assign(conv, {
    needsAttention: true, attentionReason: 'Konfirmasi jadwal Kamis, 24 Desember 2026 pukul 09:00 belum terkirim: customer sudah lebih dari 24 jam tidak chat. Hubungi customer.',
    pendingSchedule: { nama: 'Tono', tanggal: '2026-12-24', jam: '09:00', layanan: 'Fisioterapi', at: 1 },
  });
  return conv;
};
const B = (phone) => ({ phone, nama: 'Tono', tanggal: '2026-12-24', jam: '09:00', layanan: 'Fisioterapi' });

test('jalur lain -> false; 404; tanggal/jam wajib', async () => {
  assert.equal(await handle({ method: 'GET' }, {}, new URL('http://x/api/reminder/schedule'), {}), false);
  assert.equal((await call(B('6281299990000'))).code, 404);
  seed('6281299990001', 60e3);
  assert.equal((await call({ ...B('6281299990001'), jam: '' })).code, 400);
});

test('dalam 24 jam: pesan biasa dari teks Agen CRM; perhatian & data tertunda dibersihkan', async () => {
  const c = seed('6281299990002', 60e3);
  const sent = [];
  const r = await call(B('6281299990002'), { sendText: async (j, t) => (sent.push([j, t]), { waId: 'T9' }) });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.via, 'text');
  assert.match(sent[0][1], /^Halo Kak Tono, jadwal terapi Kakak di .* sudah dibuat: Kamis, 24 Desember 2026 pukul 09:00 WIB\./);
  assert.deepEqual([c.needsAttention, c.pendingSchedule], [false, null]);
  assert.deepEqual([c.messages.at(-1).by, c.messages.at(-1).sender, c.messages.at(-1).replyKind], ['admin', 'Dewi', 'schedule_reminder']);
});

test('lewat 24 jam: tanpa template 409 (tanda tetap); dengan template terkirim', async () => {
  const c = seed('6281299990003', 30 * 3600e3);
  const none = await call(B('6281299990003'), { sendText: async () => { throw new Error('tidak boleh'); } });
  assert.deepEqual([none.code, none.body.code], [409, 'NO_TEMPLATE']);
  assert.equal(c.needsAttention, true);
  settings.update({ crmAgent: { scheduleTemplateName: 'pengingat_jadwal' } }, { by: 'uji' });
  const tpl = [];
  const r = await call(B('6281299990003'), { sendTemplate: async (...a) => (tpl.push(a), { waId: 'P2' }) });
  assert.equal(r.body.via, 'template');
  assert.deepEqual(tpl[0].slice(1), ['pengingat_jadwal', 'id', { 1: 'Tono', 2: 'Fisioterapi', 3: 'Kamis, 24 Desember 2026', 4: '09:00' }]);
  assert.equal(c.needsAttention, false);
  assert.equal(c.messages.at(-1).template, 'pengingat_jadwal');
});

test('template gagal -> 502, tidak dicatat; tanda perhatian lain tidak disentuh', async () => {
  const c = seed('6281299990004', null);
  const n = c.messages.length;
  const bad = await call(B('6281299990004'), { sendTemplate: async () => { throw new Error('Meta/Watzap menolak pesan ini.'); } });
  assert.equal(bad.code, 502);
  assert.match(bad.body.error, /sudah disetujui Meta/);
  assert.equal(c.messages.length, n);
  c.attentionReason = 'Customer minta bicara dengan admin';
  await call(B('6281299990004'));
  assert.equal(c.needsAttention, true, 'alasan lain tetap ditandai');
});

test('scheduleText (pratinjau di web) sama dengan teks server', async () => {
  if (!scheduleText) return; // modul halaman butuh DOM saat diimpor
  const { kindText } = await import('../src/api/v1.js');
  const S = { brandName: 'Acesio', crmAgent: { scheduleMessage: 'Halo Kak {nama}, {layanan} {tanggal} pukul {jam} di {klinik}.' } };
  const v = { nama: 'Tono', tanggal: '2026-12-24', jam: '09:00', layanan: 'Fisioterapi' };
  assert.equal(scheduleText(S.crmAgent.scheduleMessage, v, 'Acesio'), kindText('scheduleConfirm', v, S));
});
