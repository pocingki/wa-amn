// Bot Tester seperti WhatsApp asli: tombol S&K & daftar "Beri nilai" tersimpan di pesan, bisa diklik;
// penilaian ditanyakan di akhir percakapan booking (setelah Sudah bayar DP), bukan di konfirmasi jadwal.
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
// Formulir booking sampai customer menekan Saya Setuju (syarat "Sudah bayar DP", sama dengan aslinya).
async function agreed(T, ph) {
  await T.testerSend(ph, 'halo');
  await T.testerSend(ph, 'sudah transfer');
  await T.testerSend(ph, FORM + '\nTahu dari: Instagram');
  await T.testerSend(ph, 'Saya Setuju');
}

test('tester: Sudah bayar DP ditolak sebelum customer menyetujui S&K (sama dengan aslinya)', async () => {
  const T = make(), ph = '6281200000100';
  await T.testerSend(ph, 'halo');
  assert.throws(() => T.testerFinishPaid(ph), (e) => e.code === 'NO_BOOKING');
});

test('tester menjalankan form booking + S&K dengan tombol, tanpa menghubungi Acesio', async () => {
  const T = make(), ph = '6281200000101';
  await T.testerSend(ph, 'halo');
  const f = await T.testerSend(ph, 'sudah transfer');
  assert.ok(f.replies.some((m) => /lengkapi data/.test(m.text)), 'formulir terkirim');
  assert.match(f.replies.at(-1).text, /down payment/i, 'info DP menyusul formulir');
  const r = await T.testerSend(ph, FORM + '\nTahu dari: Instagram');
  const terms = r.replies.find((m) => m.replyKind === 'terms');
  assert.ok(terms, 'pesan S&K terkirim');
  assert.deepEqual(terms.buttons, ['Saya Setuju', 'Ubah Data']);
  const ok = await T.testerSend(ph, 'Saya Setuju'); // = menekan tombol (Watzap meneruskan judul tombol)
  assert.match(ok.replies[0].text, /persetujuan S&K sudah kami terima/);
  assert.equal(ok.status.mode, 'admin', 'diserahkan ke admin untuk cek pembayaran');
});

test('penilaian di akhir percakapan: Selesaikan (DP dibayar) -> sepi 30 menit -> daftar Beri nilai -> kritik; konfirmasi jadwal tanpa nilai', async () => {
  const T = make(), ph = '6281200000102';
  await agreed(T, ph);
  T.testerFinishPaid(ph);
  let v = await T.testerAdvance(ph, 0.25); // 15 menit: belum sepi 30 menit
  assert.ok(!v.messages.some((m) => m.replyKind === 'rating_ask'));
  v = await T.testerAdvance(ph, 0.5);
  const ask = v.messages.find((m) => m.replyKind === 'rating_ask');
  assert.ok(ask, 'penilaian terkirim setelah chat sepi');
  assert.match(ask.text, /Beri nilai/);
  assert.equal(ask.list.length, 5); assert.equal(ask.listButton, 'Beri nilai');
  v = await T.testerAdvance(ph, 1);
  assert.equal(v.messages.filter((m) => m.replyKind === 'rating_ask').length, 1, 'sekali per booking');
  const a = await T.testerSend(ph, '2 - Kurang puas');
  assert.match(a.replies[0].text, /kritik atau saran/);
  const b = await T.testerSend(ph, 'adminnya lama balas');
  assert.match(b.replies[0].text, /Terima kasih/);
  const fb = b.lead.feedbacks.at(-1);
  assert.equal(fb.rating, 2);
  assert.equal(fb.text, 'adminnya lama balas');
  assert.equal(b.status.mode, 'bot', 'nilai rendah tidak dialihkan ke admin');
  // Acesio membuat jadwal: konfirmasi tanpa daftar nilai; penilaian tetap tersimpan di WA-AMN
  const s = await T.testerScheduleConfirm(ph, { tanggal: '2026-12-25', jam: '09:30' });
  assert.match(s.message.text, /jadwal terapi Kakak di Klinik Uji sudah dibuat: Jumat, 25 Desember 2026 pukul 09:30 WIB/);
  assert.doesNotMatch(s.message.text, /Beri nilai/);
  assert.equal(s.message.list, undefined);
  assert.equal(s.view.lead.feedbacks.length, 1);
});

test('penilaian akhir: tidak dikirim bila jendela 24 jam lewat atau admin memegang chat', async () => {
  const T = make(), ph = '6281200000103';
  await agreed(T, ph);
  T.testerFinishPaid(ph);
  T.testerMode(ph, 'admin');
  let v = await T.testerAdvance(ph, 1);
  assert.ok(!v.messages.some((m) => m.replyKind === 'rating_ask'), 'admin memegang chat: menunggu');
  T.testerMode(ph, 'bot');
  v = await T.testerAdvance(ph, 24);
  assert.ok(!v.messages.some((m) => m.replyKind === 'rating_ask'));
  assert.ok(v.messages.some((m) => m.by === 'system' && /jendela 24 jam/.test(m.text)));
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
