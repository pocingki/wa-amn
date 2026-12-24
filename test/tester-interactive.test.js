// Bot Tester seperti WhatsApp asli: tombol S&K & daftar "Beri nilai" tersimpan di pesan, bisa diklik,
// dan simulasi konfirmasi jadwal dari Acesio memulai alur penilaian.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTester } from '../src/bot-tester.js';
import { DEFAULTS } from '../src/settings.js';
import { AGENT_DEFAULTS } from '../src/crm-agent.js';

const lib = await import('../public/assets/js/lib.js');

const S = {
  ...structuredClone(DEFAULTS), botEnabled: true, ai: { enabled: false }, brandName: 'Klinik Uji',
  crmAgent: { ...AGENT_DEFAULTS, enabled: true, askBooking: false, termsText: '1. DP tidak dapat dikembalikan.' },
};
const make = () => createTester({
  settings: { get: () => S }, ai: { reply: async () => ({ ok: false, reason: 'off' }) }, quota: { refund() {}, release() {} },
  acesioServices: async () => [], acesioSlots: async () => null, qris: () => false,
});
const FORM = 'Nama: Budi Santoso\nJenis kelamin: Laki-laki\nTanggal lahir: 01/01/1990\nPekerjaan: Karyawan\nDomisili: Jakarta';

test('tester menjalankan form booking + S&K dengan tombol, tanpa menghubungi Acesio', async () => {
  const T = make(), ph = '6281200000101';
  await T.testerSend(ph, 'halo');
  const f = await T.testerSend(ph, 'sudah transfer');
  assert.match(f.replies.at(-1).text, /lengkapi data/);
  const r = await T.testerSend(ph, FORM + '\nTahu dari: Instagram');
  const terms = r.replies.find((m) => m.replyKind === 'terms');
  assert.ok(terms, 'pesan S&K terkirim');
  assert.deepEqual(terms.buttons, ['Saya Setuju', 'Ubah Data']);
  const ok = await T.testerSend(ph, 'Saya Setuju'); // = menekan tombol (Watzap meneruskan judul tombol)
  assert.match(ok.replies[0].text, /down payment/i);
});

test('simulasi konfirmasi jadwal: pesan + daftar Beri nilai, lalu nilai & kritik tersimpan di lead', async () => {
  const T = make(), ph = '6281200000102';
  await T.testerSend(ph, 'halo');
  const s = await T.testerScheduleConfirm(ph, { tanggal: '2026-12-25', jam: '09:30' });
  assert.match(s.message.text, /jadwal terapi Kakak di Klinik Uji sudah dibuat: Jumat, 25 Desember 2026 pukul 09:30 WIB/);
  assert.match(s.message.text, /Beri nilai/);
  assert.equal(s.message.list.length, 5);
  assert.equal(s.message.listButton, 'Beri nilai');
  assert.equal(s.message.replyKind, 'schedule_confirm');
  assert.ok(s.view.messages.some((m) => m.id === s.message.id));
  const a = await T.testerSend(ph, '2 - Kurang puas');
  assert.match(a.replies[0].text, /kritik atau saran/);
  const b = await T.testerSend(ph, 'adminnya lama balas');
  assert.match(b.replies[0].text, /Terima kasih/);
  const fb = b.lead.feedbacks.at(-1);
  assert.equal(fb.rating, 2);
  assert.equal(fb.text, 'adminnya lama balas');
  assert.equal(b.status.mode, 'bot', 'nilai rendah tidak dialihkan ke admin');
});

test('gelembung: tombol & daftar tampil; hanya bisa diklik bila tap', () => {
  const m = { id: 'a', by: 'bot', ts: Date.now(), text: 'Pilih', buttons: ['Saya Setuju', 'Ubah <Data>'] };
  const ro = lib.bubble(m, {});
  assert.match(ro, /class="b-btn" disabled data-reply="Saya Setuju"/);
  assert.match(ro, /Ubah &lt;Data&gt;/);
  assert.doesNotMatch(lib.bubble(m, { tap: true }), /disabled/);
  const l = lib.bubble({ id: 'b', by: 'bot', ts: Date.now(), text: 'Nilai?', list: ['5 - Sangat puas', '1 - Sangat tidak puas'], listButton: 'Beri nilai' }, { tap: true });
  assert.match(l, /<details class="b-listbox"><summary class="b-btn">.*Beri nilai<\/summary>/s);
  assert.match(l, /data-reply="1 - Sangat tidak puas"/);
  assert.equal(lib.bubble({ id: 'c', by: 'bot', ts: 1, text: 'x' }).includes('b-btn'), false);
});

test('format teks WhatsApp: tebal, miring, coret; tidak mengubah tanda bintang biasa', () => {
  assert.equal(lib.waFormat('Tekan *Saya Setuju* atau _ubah_ ~lama~'), 'Tekan <strong>Saya Setuju</strong> atau <em>ubah</em> <s>lama</s>');
  assert.equal(lib.waFormat('2*3*4 dan a_b_c'), '2*3*4 dan a_b_c');
  assert.equal(lib.waFormat('balas *LEWATI*.'), 'balas <strong>LEWATI</strong>.');
  assert.equal(lib.waFormat('&lt;b&gt;'), '&lt;b&gt;');
});
