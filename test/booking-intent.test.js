import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingIntent, BOOKING_TRIGGERS } from '../src/booking-intent.js';
import { shouldStart, AGENT_DEFAULTS } from '../src/crm-agent.js';
import { plan } from '../src/bot-plan.js';
import { DEFAULTS } from '../src/settings.js';

test('bookingIntent: pernyataan mau terapi/booking terdeteksi, termasuk dengan kata sisipan', () => {
  for (const t of ['mau booking', 'saya mau terapi besok kak', 'pengen coba terapi lutut', 'saya ingin melakukan terapi', 'bisa terapi hari minggu?', 'mau reservasi kak', 'Mau Ke Klinik jam 10', 'BOOKING dong']) {
    assert.ok(bookingIntent(t), t);
  }
});
test('bookingIntent: tanya/info, penyangkal, dan kalimat lain tidak memicu', () => {
  for (const t of ['mau tanya terapi untuk saraf kejepit', 'berapa harga terapi?', 'belum mau terapi dulu', 'ga jadi booking', 'minta daftar harga', 'terapi bisa menyembuhkan?', 'halo kak', '']) {
    assert.equal(bookingIntent(t), '', t);
  }
  assert.equal(bookingIntent('mau booking', []), '', 'daftar kosong: tidak ada pemicu');
  assert.equal(bookingIntent('mau pijat refleksi', ['pijat refleksi']), 'pijat refleksi', 'daftar kustom');
  assert.deepEqual(AGENT_DEFAULTS.bookingTriggers, BOOKING_TRIGGERS);
});
test('shouldStart: lead belum Hot pun mulai formulir bila customer menyatakan mau terapi', () => {
  const S = { crmAgent: { enabled: true } }, conv = { mode: 'bot', phoneKnown: true };
  const warm = { status: 'Warm Leads' };
  assert.equal(shouldStart(conv, warm, S, 'saya mau terapi besok'), true);
  assert.equal(shouldStart(conv, null, S, 'mau booking'), true);
  assert.equal(shouldStart(conv, warm, S, 'berapa harganya?'), false);
  assert.equal(shouldStart(conv, { status: 'Hot Leads' }, S, ''), true, 'lead Hot tetap memicu');
  assert.equal(shouldStart(conv, warm, { crmAgent: { enabled: false } }, 'mau booking'), false);
  assert.equal(shouldStart(conv, { status: 'Hot Leads', hotStage: 'Won' }, S, 'mau booking'), false);
  assert.equal(shouldStart({ ...conv, form: {} }, warm, S, 'mau booking'), false);
  assert.equal(shouldStart({ ...conv, mode: 'admin' }, warm, S, 'mau booking'), false);
});
test('bot-plan: pertanyaan referensi dihapus (bawaan) -> sisa pertanyaan lama dibuang, jawaban tidak dicatat, tidak ditanya', () => {
  const S = { ...structuredClone(DEFAULTS), botEnabled: true, crmAgent: { ...DEFAULTS.crmAgent, enabled: true } };
  const conv = { mode: 'bot', openingSent: true, pending: 'referensi', data: {}, messages: [] };
  const p1 = plan(conv, { kind: 'text', text: 'oke saya mau terapi besok', ts: 1e12 }, S, 1e12, { crm: {} });
  assert.equal(conv.pending, null, 'pertanyaan referensi yang menggantung dibuang');
  const p2 = plan(conv, { kind: 'text', text: 'Instagram', ts: 1e12 + 1 }, S, 1e12 + 1, { crm: {} });
  assert.equal(conv.data.referensi, undefined);
  assert.equal([...p1.replies, ...p2.replies].some((r) => r.kind === 'question'), false, 'bot tidak menanyakan referensi');
});

// ---------- Admin memegang chat: tanda + tombol "Kirim formulir booking" ----------
import { createTester } from '../src/bot-tester.js';
import { BOOKING_ATTN } from '../src/bot-pipeline.js';

function tester(agent = {}, over = {}) {
  const S = { ...structuredClone(DEFAULTS), botEnabled: true, adminAutoReturnMinutes: 0, ai: { ...DEFAULTS.ai, enabled: true, model: 'm', burstSeconds: 0 },
    crmAgent: { ...DEFAULTS.crmAgent, enabled: true, askBooking: false, termsText: '1. DP tidak kembali.', ...agent } };
  return createTester({ settings: { get: () => S }, ai: { reply: async () => ({ ok: true, text: '[AI]' }) }, quota: { refund() {}, release() {} },
    acesioServices: async () => [], acesioSlots: async () => null, qris: () => false, ...over });
}
const FORM = 'Nama: Budi Santoso\nJenis kelamin: Laki-laki\nTanggal lahir: 01/02/1990\nPekerjaan: Guru\nDomisili: Bandung\nTahu kami dari mana: Instagram';

test('admin memegang chat + customer mau booking: bot diam, chat diberi tanda', async () => {
  const T = tester(), ph = '6281200000701';
  await T.testerSend(ph, 'halo kak');
  T.testerMode(ph, 'admin');
  const r = await T.testerSend(ph, 'saya mau booking terapi besok');
  assert.equal(r.replies.length, 0);
  assert.equal(r.status.mode, 'admin');
  assert.equal(r.attentionReason, BOOKING_ATTN);
  const q = await T.testerSend('6281200000702', 'halo'); T.testerMode('6281200000702', 'admin');
  const n = await T.testerSend('6281200000702', 'berapa harga terapi?');
  assert.notEqual(n.attentionReason, BOOKING_ATTN, 'pertanyaan biasa tidak diberi tanda booking');
  assert.ok(q);
});

test('tombol Kirim formulir booking: formulir + DP -> S&K -> setuju, lalu chat kembali ke admin', async () => {
  const T = tester(), ph = '6281200000703';
  await T.testerSend(ph, 'halo kak');
  T.testerMode(ph, 'admin');
  await T.testerSend(ph, 'mau reservasi kak');
  const v = await T.testerBookingForm(ph);
  assert.equal(v.status.mode, 'bot');
  assert.equal(v.needsAttention, false, 'tanda dihapus setelah tombol ditekan');
  const [sys, form, dp] = v.messages.slice(-3);
  assert.equal(sys.by, 'system'); assert.match(sys.text, /mengirim formulir booking/);
  assert.equal(form.replyKind, 'form_ask'); assert.match(form.text, /Nama:/);
  assert.equal(dp.replyKind, 'dp_info');
  T.testerMode(ph, 'admin');
  await assert.rejects(T.testerBookingForm(ph), /sedang berjalan/);
  T.testerMode(ph, 'bot');
  assert.deepEqual((await T.testerSend(ph, FORM)).replies.map((m) => m.replyKind), ['terms']);
  const done = await T.testerSend(ph, 'Saya Setuju');
  assert.ok(done.replies.some((m) => m.replyKind === 'agreed'));
  assert.equal(done.status.mode, 'admin');
});

test('tombol ditolak bila bot yang memegang, agen mati, atau kirim gagal (mode tidak berubah)', async () => {
  const ph = '6281200000704';
  const T = tester();
  await T.testerSend(ph, 'halo');
  await assert.rejects(T.testerBookingForm(ph), /dipegang admin/);
  const off = tester({ enabled: false });
  await off.testerSend(ph, 'halo'); off.testerMode(ph, 'admin');
  await assert.rejects(off.testerBookingForm(ph), /belum aktif/);
  const bad = tester({}, { acesioForm: async () => { throw new Error('Acesio mati'); } });
  await bad.testerSend(ph, 'halo'); bad.testerMode(ph, 'admin');
  await assert.rejects(bad.testerBookingForm(ph));
  const v = bad.testerView(ph);
  assert.equal(v.status.mode, 'admin', 'gagal: tetap dipegang admin');
});

// ---------- Formulir buatan admin di pengantar ----------
import { templateFields } from '../src/crm-form.js';
const OWN = 'Mohon bantu isi Form Registrasi berikut:\n\nNama Lengkap    :\nTanggal Lahir       :\nJenis Kelamin       :\nKeluhan                :\nNo WhatsApp       : +62\nPekerjaan             :\nDomisili                :\nTanggal Pelayanan :\nWaktu Pelayanan : \nJenis Layanan       : (Fisio/Sport Massage)\n\nUntuk reservasi, kakak wajib membayar down payment (DP) Rp 50.000,- ke rekening\nBRI : 112101000674567\n\nSalam sehat';

test('templateFields: kolom formulir admin dikenali; baris rekening bukan kolom', () => {
  const t = templateFields(OWN);
  assert.deepEqual(t.ids, ['name', 'birth_date', 'gender', 'occupation', 'domicile', 'booking_day', 'booking_time', 'booking_services']);
  assert.deepEqual(t.extras, ['Keluhan', 'No WhatsApp']);
  assert.ok(!t.lines.some((l) => /BRI/.test(l)));
  assert.equal(templateFields('Mohon lengkapi data berikut:'), null, 'pengantar biasa');
});

test('formulir admin: dikirim apa adanya (sekali, tanpa AI, DP tidak diulang) -> S&K -> setuju -> admin', async () => {
  const T = tester({ formIntro: OWN }), ph = '6281200000705';
  await T.testerSend(ph, 'halo');
  const f = await T.testerSend(ph, 'Booking Pemeriksaan');
  assert.deepEqual(f.replies.map((m) => m.replyKind), ['form_ask'], 'hanya formulir: tanpa balasan AI dan tanpa info DP terpisah');
  assert.equal(f.replies[0].text, OWN, 'teks pengantar dikirim apa adanya, tanpa daftar kolom kedua');
  const r = await T.testerSend(ph, 'Nama Lengkap : Budi Santoso\nTanggal Lahir : 01/02/1990\nJenis Kelamin : Laki-laki\nKeluhan : nyeri lutut\nNo WhatsApp : +62 812 3456\nPekerjaan : Guru\nDomisili : Bandung\nTanggal Pelayanan : 29/12/2099\nWaktu Pelayanan : 14.00\nJenis Layanan : Fisio');
  const terms = r.replies.find((m) => m.replyKind === 'terms');
  assert.ok(terms); assert.deepEqual(terms.buttons, ['Saya Setuju', 'Ubah Data']);
  assert.match(terms.text, /Keluhan: nyeri lutut/);
  const ok = await T.testerSend(ph, 'Saya Setuju');
  assert.deepEqual(ok.replies.map((m) => m.replyKind), ['agreed']);
  assert.equal(ok.status.mode, 'admin');
  assert.equal(T.testerView(ph).data.Keluhan, 'nyeri lutut');
});
