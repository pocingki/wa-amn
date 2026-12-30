// Bot Tester mengikuti aturan aslinya: jendela 24 jam untuk konfirmasi jadwal (template / Perlu perhatian),
// Kirim pengingat jadwal hanya untuk jadwal "Acesio" (jadwal simulasi), dan Kirim invoice. Tidak ada WA sungguhan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTester } from '../src/bot-tester.js';
import { DEFAULTS } from '../src/settings.js';
import { AGENT_DEFAULTS } from '../src/crm-agent.js';

const mk = (agent = {}, invoice = {}) => {
  const S = {
    ...structuredClone(DEFAULTS), botEnabled: true, ai: { enabled: false }, brandName: 'Klinik Uji',
    crmAgent: { ...AGENT_DEFAULTS, enabled: true, askBooking: false, ...agent }, invoice: { ...DEFAULTS.invoice, ...invoice },
  };
  return createTester({
    settings: { get: () => S }, ai: { reply: async () => ({ ok: false, reason: 'off' }) }, quota: { refund() {}, release() {} },
    acesioServices: async () => [], acesioSlots: async () => null, qris: () => false,
  });
};
const DAY = '2027-01-05';
const INV = { name: 'Budi Santoso', date: '05/01/2027', number: '10001', amount: 'Rp. 250.000,00', url: 'https://jci.jurnal.id/invoice/abc123xyz9' };

test('konfirmasi jadwal: customer belum chat -> tidak terkirim, ditandai Perlu perhatian', async () => {
  const T = mk(), ph = '6281200000301';
  const r = await T.testerScheduleConfirm(ph, { tanggal: DAY, jam: '10:00' });
  assert.equal(r.via, 'blocked');
  assert.equal(r.reminded, true);
  assert.ok(!r.view.messages.some((m) => m.replyKind === 'schedule_confirm'));
  assert.equal(r.view.needsAttention, true);
  assert.match(r.view.attentionReason, /^Konfirmasi jadwal Selasa, 5 Januari 2027 pukul 10:00 belum terkirim/);
  assert.deepEqual([r.view.pendingSchedule.tanggal, r.view.schedules.length], [DAY, 1]);
});

test('konfirmasi jadwal: lewat 24 jam -> template bila diatur; dalam 24 jam -> pesan biasa', async () => {
  const T = mk({ scheduleTemplateName: 'pengingat_jadwal' }), ph = '6281200000302';
  await T.testerSend(ph, 'halo');
  const a = await T.testerScheduleConfirm(ph, { tanggal: DAY, jam: '10:00' });
  assert.equal(a.via, 'text');
  await T.testerAdvance(ph, 24);
  const b = await T.testerScheduleConfirm(ph, { tanggal: DAY, jam: '13:00', layanan: 'Fisioterapi' });
  assert.equal(b.via, 'template');
  assert.deepEqual(b.template, { name: 'pengingat_jadwal', lang: 'id', params: { 1: '-', 2: 'Fisioterapi', 3: 'Selasa, 5 Januari 2027', 4: '13:00' } });
  assert.equal(b.message.template, 'pengingat_jadwal');
  assert.equal(b.view.needsAttention, false);
});

test('pengingat jadwal: tanpa jadwal Acesio ditolak; dengan jadwal terkirim & tanda dibersihkan', async () => {
  const T = mk(), ph = '6281200000303';
  await assert.rejects(T.testerReminder(ph, 1), (e) => e.code === 'NO_SCHEDULE');
  const r = await T.testerScheduleConfirm(ph, { tanggal: DAY, jam: '10:00' }); // belum chat -> Perlu perhatian
  const id = r.view.schedules[0].id;
  await assert.rejects(T.testerReminder(ph, id), (e) => e.code === 'NO_TEMPLATE', 'lewat 24 jam tanpa template');
  await T.testerSend(ph, 'halo kak');
  const ok = await T.testerReminder(ph, id);
  assert.equal(ok.via, 'text');
  assert.deepEqual([ok.message.by, ok.message.replyKind], ['admin', 'schedule_reminder']);
  assert.match(ok.message.text, /Selasa, 5 Januari 2027 pukul 10:00/);
  assert.deepEqual([ok.view.needsAttention, ok.view.pendingSchedule], [false, null]);
  // Jadwal yang sudah lewat tidak lagi dianggap ada di Acesio
  await T.testerAdvance(ph, 24 * 10);
  await assert.rejects(T.testerReminder(ph, id), (e) => e.code === 'NO_SCHEDULE');
});

test('invoice: dalam 24 jam pesan biasa; lewat 24 jam pakai template; tanpa template ditolak', async () => {
  const T = mk({}, { templateName: 'invoice_jurnal' }), ph = '6281200000304';
  await assert.rejects(T.testerInvoice(ph, { ...INV, url: '' }), (e) => e.code === 'BAD_INVOICE');
  await T.testerSend(ph, 'halo');
  const a = await T.testerInvoice(ph, INV);
  assert.equal(a.via, 'text');
  assert.equal(a.message.invoice.number, '10001');
  await T.testerAdvance(ph, 25);
  const b = await T.testerInvoice(ph, INV);
  assert.equal(b.via, 'template');
  assert.equal(b.template.name, 'invoice_jurnal');
  assert.equal(b.template.params.url_suffix, 'invoice/abc123xyz9');
  const T2 = mk({}, { templateName: '' }), p2 = '6281200000305';
  await assert.rejects(T2.testerInvoice(p2, INV), (e) => e.code === 'NO_TEMPLATE');
});
