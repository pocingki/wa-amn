// Kirim invoice Jurnal: baca teks Jurnal, pilih teks biasa (24 jam) atau template, chat baru tercatat.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'amnan-inv-'));
const C = await import('../src/conversations.js');
const settings = await import('../src/settings.js');
const { handle, canonPhone } = await import('../src/api/invoice.js');
const inv = await import('../public/assets/js/invoice.js');

const JURNAL = 'Halo Budi Santoso, terima kasih atas kepercayaan yang Anda berikan kepada Klinik Fisioterapi Acesio. Transaksi Anda pada 01/12/2026 telah berhasil. Berikut adalah faktur 10001 sebesar Rp. 250.000,00. Silakan lihat detail faktur di sini https://jci.jurnal.id/abc123xyz9.\n\nTransaksi yang sudah dilakukan tidak dapat dibatalkan (no refund).';
const FIELDS = { name: 'Budi Santoso', date: '01/12/2026', number: '10001', amount: 'Rp. 250.000,00', url: 'https://jci.jurnal.id/abc123xyz9' };

function call(method, p, { body = {}, now = Date.now(), sendText, sendTemplate } = {}) {
  const out = { audits: [] };
  const ctx = {
    sendJSON: (_r, code, b) => ((out.code = code), (out.body = b)),
    readBody: async () => body, user: { name: 'Dewi', role: 'agent' },
    audit: (a, d) => out.audits.push([a, d]), now: () => now,
    sendText: sendText || (async () => ({ waId: 'T1' })), sendTemplate: sendTemplate || (async () => ({ waId: 'P1' })),
  };
  return handle({ method }, {}, new URL('http://x' + p), ctx).then((handled) => ({ handled, ...out }));
}

test('parseJurnalText membaca teks bagikan Jurnal (dua contoh format)', () => {
  assert.deepEqual(inv.parseJurnalText(JURNAL), FIELDS);
  const b = inv.parseJurnalText('Halo Rina Ayu Wulandari, terima kasih ... Transaksi Anda pada 02/12/2026 telah berhasil. Berikut adalah faktur 10002 sebesar Rp. 400.000,00. Silakan lihat detail faktur di sini https://jci.jurnal.id/k7m2p9qa. Transaksi yang sudah dilakukan tidak dapat dibatalkan (no refund).');
  assert.deepEqual(b, { name: 'Rina Ayu Wulandari', date: '02/12/2026', number: '10002', amount: 'Rp. 400.000,00', url: 'https://jci.jurnal.id/k7m2p9qa' });
  assert.deepEqual(inv.parseJurnalText('teks lain'), { name: '', date: '', number: '', amount: '', url: '' });
});

test('cleanInvoice: kolom wajib, https, awalan link untuk tombol', () => {
  assert.match(inv.cleanInvoice({ ...FIELDS, number: '' }).error, /nomor faktur/);
  assert.match(inv.cleanInvoice({ ...FIELDS, url: 'http://jci.jurnal.id/x' }).error, /https/);
  assert.match(inv.cleanInvoice({ ...FIELDS, url: 'https://lain.id/x' }).error, /berawalan https:\/\/jci\.jurnal\.id\//);
  assert.equal(inv.cleanInvoice(FIELDS).fields.suffix, 'abc123xyz9');
  assert.equal(inv.cleanInvoice({ ...FIELDS, url: 'https://lain.id/x' }, { ...inv.INVOICE_DEFAULTS, linkMode: 'body' }).error, undefined);
});

test('templateParameter: mode tombol pakai url_suffix, mode teks pakai {{5}}', () => {
  const f = inv.cleanInvoice(FIELDS).fields;
  assert.deepEqual(inv.templateParameter(f), { 1: 'Budi Santoso', 2: '01/12/2026', 3: '10001', 4: 'Rp. 250.000,00', url_suffix: 'abc123xyz9' });
  assert.equal(inv.templateParameter(f, { linkMode: 'body' })['5'], FIELDS.url);
  assert.match(inv.renderInvoice(f), /faktur 10001 sebesar Rp\. 250\.000,00\. Silakan lihat detail faktur di sini https:\/\/jci\.jurnal\.id\/abc123xyz9\./);
  assert.match(inv.renderInvoice(f, { message: 'Halo {nama}' }), /Halo Budi Santoso\nhttps:\/\/jci/); // link selalu ikut
});

test('canonPhone', () => {
  assert.equal(canonPhone('0812-3456-7890'), '6281234567890');
  assert.equal(canonPhone('+62 812 3456 7890'), '6281234567890');
  assert.equal(canonPhone('123'), '');
});

test('nomor baru -> template; chat baru dibuat, mode admin, pembuka tidak dikirim', async () => {
  const sent = [];
  const r = await call('POST', '/api/invoice/send', {
    body: { phone: '081200001111', ...FIELDS },
    sendText: async () => { throw new Error('tidak boleh teks'); },
    sendTemplate: async (...a) => (sent.push(a), { waId: 'P9' }),
  });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal(r.body.via, 'template');
  assert.deepEqual(sent[0].slice(0, 3), ['6281200001111@s.whatsapp.net', 'invoice_jurnal', 'id']);
  assert.equal(sent[0][3].url_suffix, 'abc123xyz9');
  const c = C.get('6281200001111');
  assert.deepEqual([c.name, c.mode, c.openingSent], ['Budi Santoso', 'admin', true]);
  const m = c.messages.at(-1);
  assert.deepEqual([m.by, m.sender, m.template, m.waId, m.invoice.number], ['admin', 'Dewi', 'invoice_jurnal', 'P9', '10001']);
  assert.match(m.text, /https:\/\/jci\.jurnal\.id\/abc123xyz9/);
  assert.deepEqual(r.audits[0], ['conversation.invoice', { phone: '6281200001111', via: 'template', number: '10001' }]);
});

test('customer chat < 24 jam -> teks biasa; > 24 jam -> template; mode tidak diubah', async () => {
  const now = Date.parse('2026-12-30T10:00:00Z');
  const { conv } = C.getOrCreate('6281200002222', '6281200002222@s.whatsapp.net', 'Budi');
  C.addMessage(conv, 'customer', 'halo', now - 3600e3);
  const texts = [];
  const a = await call('POST', '/api/invoice/send', { now, body: { phone: '6281200002222', ...FIELDS }, sendText: async (j, t) => (texts.push(t), { waId: 'T2' }) });
  assert.equal(a.body.via, 'text');
  assert.match(texts[0], /Halo Budi Santoso/);
  assert.equal(conv.mode, 'bot');
  const chk = await call('GET', '/api/invoice/check?phone=6281200002222', { now });
  assert.deepEqual([chk.body.exists, chk.body.windowOpen, chk.body.name], [true, true, 'Budi']);
  const later = now + 25 * 3600e3;
  const b = await call('POST', '/api/invoice/send', { now: later, body: { phone: '6281200002222', ...FIELDS } });
  assert.equal(b.body.via, 'template');
  assert.equal((await call('GET', '/api/invoice/check?phone=6281200002222', { now: later })).body.windowOpen, false);
});

test('teks ditolak karena jendela tertutup -> otomatis pakai template', async () => {
  const now = Date.now();
  const { conv } = C.getOrCreate('6281200003333', '6281200003333@s.whatsapp.net', 'Sari');
  C.addMessage(conv, 'customer', 'halo', now - 60e3);
  const err = Object.assign(new Error('tertutup'), { code: 'WINDOW_CLOSED' });
  const r = await call('POST', '/api/invoice/send', { now, body: { phone: '6281200003333', ...FIELDS }, sendText: async () => { throw err; } });
  assert.equal(r.body.via, 'template');
});

test('galat: nomor salah 400, kolom kurang 400, template kosong 409, kirim gagal 502 tanpa mencatat', async () => {
  assert.equal((await call('POST', '/api/invoice/send', { body: { phone: '12', ...FIELDS } })).code, 400);
  assert.equal((await call('POST', '/api/invoice/send', { body: { phone: '081200004444', ...FIELDS, amount: '' } })).code, 400);
  const bad = await call('POST', '/api/invoice/send', { body: { phone: '081200004444', ...FIELDS }, sendTemplate: async () => { throw new Error('Meta/Watzap menolak pesan ini.'); } });
  assert.equal(bad.code, 502);
  assert.match(bad.body.error, /sudah disetujui Meta/);
  assert.equal(C.get('6281200004444'), undefined);
  await settings.update({ invoice: { ...settings.get().invoice, templateName: '' } }, { by: 'uji' });
  const none = await call('POST', '/api/invoice/send', { body: { phone: '081200004444', ...FIELDS } });
  assert.deepEqual([none.code, none.body.code], [409, 'NO_TEMPLATE']);
  assert.equal((await call('GET', '/api/invoice/check?phone=081200004444')).body.templateReady, false);
});

test('pengaturan invoice: bawaan, validasi, normalisasi', async () => {
  assert.equal(inv.invoiceSettingsProblem({ templateName: 'Invoice Jurnal!' }) !== '', true);
  assert.equal(inv.invoiceSettingsProblem({ linkPrefix: 'http://x' }) !== '', true);
  assert.equal(inv.invoiceSettingsProblem({ templateName: 'invoice_jurnal', templateLanguage: 'id', linkMode: 'body', linkPrefix: '' }), '');
  assert.deepEqual(inv.cleanInvoiceSettings({ linkMode: 'aneh', templateLanguage: '??' }).linkMode, 'button');
  assert.throws(() => settings.update({ invoice: { templateName: 'Salah Nama' } }, { by: 'uji' }), /Nama template/);
  await settings.update({ invoice: { templateName: 'invoice_baru', templateLanguage: 'id', linkMode: 'body', linkPrefix: 'https://jci.jurnal.id/', message: 'Halo {nama} {link}' } }, { by: 'uji' });
  assert.deepEqual(settings.get().invoice, { templateName: 'invoice_baru', templateLanguage: 'id', linkMode: 'body', linkPrefix: 'https://jci.jurnal.id/', message: 'Halo {nama} {link}' });
});
