// Bubble template: pilihan tombol/daftar + bubble tambahan per template, editor di dashboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanBubbles, partsOf, pickChoice, rememberChoice, sendPart, numberedText, sendExtraParts } from '../src/bubbles.js';
import { createTester } from '../src/bot-tester.js';
import { DEFAULTS } from '../src/settings.js';
import { scheduleExtras } from '../src/api/v1.js';

const ed = await import('../public/assets/js/bubble-editor.js');

const MENU = { type: 'list', button: 'Lihat menu', options: ['Info harga & layanan', 'Booking terapi', 'Tanya admin'] };
const SRC = { type: 'list', button: 'Pilih sumber', options: ['Instagram', 'TikTok', 'Lainnya'] };

test('validasi saat simpan: batas WhatsApp dan bubble kosong ditolak dengan pesan jelas', () => {
  const bad = (b, re) => assert.throws(() => cleanBubbles(b, {}, { strict: true }), re);
  bad({ opening: { choice: { type: 'buttons', options: ['a', 'b', 'c', 'd'] } } }, /tombol maksimal 3/);
  bad({ opening: { choice: { type: 'list', options: Array.from({ length: 11 }, (_, i) => 'p' + i) } } }, /daftar maksimal 10/);
  bad({ opening: { choice: { type: 'buttons', options: ['x'.repeat(21)] } } }, /maksimal 20 karakter/);
  bad({ opening: { choice: { type: 'list', options: ['x'.repeat(25)] } } }, /maksimal 24 karakter/);
  bad({ opening: { choice: { type: 'list', button: 'x'.repeat(21), options: ['a'] } } }, /teks tombol daftar/);
  bad({ opening: { choice: { type: 'list', options: ['Sama', 'sama'] } } }, /pilihan yang sama/);
  bad({ opening: { extra: [{ text: '  ' }] } }, /bubble 2\): teks bubble kosong/);
  bad({ opening: { extra: Array.from({ length: 6 }, () => ({ text: 'a' })) } }, /maksimal 5 bubble/);
  bad({ opening: { choice: { type: 'buttons', options: [] } } }, /minimal satu pilihan/);
});

test('simpan per kunci: kunci lain dipertahankan; pilihan template terkunci dibuang; kosong = dihapus', () => {
  const base = cleanBubbles({ dp: { extra: [{ text: 'Kirim bukti ya' }] } });
  const b = cleanBubbles({ opening: { choice: MENU }, terms: { choice: MENU, extra: [{ text: 'Info tambahan' }] }, fallback: { choice: { type: 'none' }, extra: [] } }, base, { strict: true });
  assert.deepEqual(Object.keys(b).sort(), ['dp', 'opening', 'terms']);
  assert.equal(b.terms.choice.type, 'none', 'S&K memakai tombol sistem');
  assert.equal(b.opening.choice.button, 'Lihat menu');
  assert.deepEqual(cleanBubbles({ opening: { choice: { type: 'list', options: ['a'] } } }).opening.choice.button, 'Lihat pilihan');
});

test('bagian kirim, teks bernomor, pemetaan balasan judul/angka', async () => {
  const S = { bubbles: cleanBubbles({ opening: { choice: MENU, extra: [{ text: 'Halo {nama}' }] } }) };
  const parts = partsOf(S, 'opening', 'Selamat datang', (t) => t.replace('{nama}', 'Budi'));
  assert.equal(parts.length, 2);
  assert.equal(parts[1].text, 'Halo Budi');
  assert.deepEqual(partsOf({}, 'opening', 'X'), [{ text: 'X', choice: null }]);
  assert.match(numberedText('Pilih', MENU), /Balas dengan angka:\n1\. Info harga & layanan\n2\. Booking terapi\n3\. Tanya admin$/);

  const sent = [];
  const send = async (j, t) => { sent.push(t); return { waId: 't' }; };
  let r = await sendPart({ jid: 'j', part: parts[0], send, sendList: async (j, body, btn, rows) => { sent.push([btn, rows.map((x) => x.title)]); return { waId: 'l' }; } });
  assert.deepEqual(r.shown, { list: MENU.options, listButton: 'Lihat menu' });
  r = await sendPart({ jid: 'j', part: parts[0], send, sendList: async () => { throw new Error('ditolak'); } });
  assert.match(r.stored, /Balas dengan angka/);
  assert.deepEqual(r.shown, {});

  const conv = {};
  rememberChoice(conv, MENU, 'opening', 1000);
  rememberChoice(conv, SRC, 'question', 1000);
  assert.deepEqual(pickChoice(conv, 'booking terapi', 2000), { title: 'Booking terapi', key: 'opening' });
  assert.equal(conv.choices, null, 'dipakai sekali');
  rememberChoice(conv, MENU, 'opening', 1000);
  rememberChoice(conv, SRC, 'question', 1000);
  assert.deepEqual(pickChoice(conv, '2', 2000), { title: 'TikTok', key: 'question' }, 'angka = pesan berpilihan terakhir');
  rememberChoice(conv, MENU, 'opening', 0);
  assert.equal(pickChoice(conv, '1', 25 * 3600000), null, 'kedaluwarsa 24 jam');
  rememberChoice(conv, MENU, 'opening', 0);
  assert.equal(pickChoice(conv, '9', 1), null);
});

const S0 = { ...structuredClone(DEFAULTS), botEnabled: true, ai: { enabled: false }, brandName: 'Klinik Uji' };
const tester = (S) => createTester({ settings: { get: () => S }, ai: { reply: async () => ({ ok: false }) }, quota: { refund() {}, release() {} }, acesioServices: async () => [], acesioSlots: async () => null, qris: () => false });

test('pipeline: pembuka berdaftar + bubble tambahan; pilihan menu bukan jawaban referensi; Lainnya ditanya ulang', async () => {
  const S = { ...S0, bubbles: cleanBubbles({ opening: { choice: MENU, extra: [{ text: 'Promo Desember!', choice: { type: 'buttons', options: ['Lihat promo'] } }] }, question: { choice: SRC } }) };
  const T = tester(S), ph = '6281200000301';
  let r = await T.testerSend(ph, 'halo');
  assert.deepEqual(r.replies.map((m) => m.replyKind), ['opening', 'opening_extra', 'question']);
  assert.deepEqual(r.replies[0].list, MENU.options);
  assert.equal(r.replies[0].listButton, 'Lihat menu');
  assert.deepEqual(r.replies[1].buttons, ['Lihat promo']);
  assert.deepEqual(r.replies[2].list, SRC.options);

  r = await T.testerSend(ph, 'Booking terapi');
  assert.equal(r.data.referensi, undefined, 'pilihan menu tidak dicatat sebagai referensi');
  r = await T.testerSend(ph, 'Lainnya');
  assert.equal(r.data.referensi, undefined);
  assert.match(r.replies[0].text, /disebutkan dari mana/);
  r = await T.testerSend(ph, 'brosur apotek');
  assert.equal(r.data.referensi, 'brosur apotek');

  const T2 = tester(S), p2 = '6281200000302';
  await T2.testerSend(p2, 'halo');
  r = await T2.testerSend(p2, '1'); // angka = pilihan daftar terakhir (sumber referensi)
  assert.equal(r.data.referensi, 'Instagram');

  const T3 = tester(S), p3 = '6281200000303';
  await T3.testerSend(p3, 'halo');
  r = await T3.testerSend(p3, 'Tanya admin');
  assert.equal(r.status.mode, 'admin');
});

test('pipeline: tanpa pengaturan bubble perilaku lama tetap; bubble tambahan DP memakai {nominal}', async () => {
  const T = tester(S0), ph = '6281200000304';
  const r = await T.testerSend(ph, 'halo');
  assert.deepEqual(r.replies.map((m) => m.replyKind), ['opening', 'question']);
  assert.equal(r.replies[0].list, undefined);
  const S = { ...S0, crmAgent: { ...S0.crmAgent, dpAmount: 'Rp 50.000' }, bubbles: cleanBubbles({ dp: { extra: [{ text: 'Nominal{nominal}, kirim bukti ya {nama}' }] } }) };
  const parts = partsOf(S, 'dp', 'DP', (t) => t.replace('{nominal}', ' sebesar Rp 50.000'));
  assert.equal(parts[1].text, 'Nominal sebesar Rp 50.000, kirim bukti ya {nama}');
});

test('konfirmasi jadwal: bubble tambahan diisi variabel jadwal dan dikirim setelah daftar nilai', async () => {
  const S = { ...S0, bubbles: cleanBubbles({ schedule: { extra: [{ text: 'Sampai jumpa {tanggal} jam {jam}, {nama}!', choice: { type: 'buttons', options: ['Lihat lokasi'] } }] } }) };
  const parts = scheduleExtras({ nama: 'Budi', tanggal: '2026-12-25', jam: '10:00' }, S);
  assert.equal(parts[0].text, 'Sampai jumpa Jumat, 25 Desember 2026 jam 10:00, Budi!');
  const T = tester(S), ph = '6281200000305';
  await T.testerSend(ph, 'halo');
  const s = await T.testerScheduleConfirm(ph, { tanggal: '2026-12-25', jam: '10:00' });
  assert.equal(s.extra.length, 1);
  assert.deepEqual(s.extra[0].buttons, ['Lihat lokasi']);
  const r = await T.testerSend(ph, '5 - Sangat puas'); // nilai tetap diterima
  assert.match(r.replies[0].text, /kritik atau saran/);

  const got = [];
  const n = await sendExtraParts({ jid: 'j', parts: [{ text: 'a', choice: null }, { text: 'b', choice: null }], send: async (j, t) => { if (t === 'b') throw new Error('x'); return { waId: t }; }, store: (x, p) => got.push([p.text, !!x]) });
  assert.equal(n, 1);
  assert.deepEqual(got, [['a', true], ['b', false]]);
});

test('editor dashboard: status <-> payload dan peringatan sama dengan aturan server', () => {
  const st = ed.bubbleState({ choice: MENU, extra: [{ text: 'Halo', choice: { type: 'none' } }] });
  assert.deepEqual(ed.bubblePayload(st), { choice: { type: 'list', options: MENU.options, button: 'Lihat menu' }, extra: [{ text: 'Halo', choice: { type: 'none' } }] });
  st.choice.options.push('', 'x'.repeat(25));
  st.extra.push({ text: ' ', choice: { type: 'buttons', button: '', options: ['a', 'b', 'c', 'd'] } });
  const p = ed.bubbleProblems(st, 'Pesan pembuka').join(' | ');
  assert.match(p, /bubble 1\): "x{25}" lebih dari 24 karakter/);
  assert.match(p, /bubble 3\): teks kosong/);
  assert.match(p, /bubble 3\): maksimal 3 pilihan/);
  assert.deepEqual(ed.bubbleProblems(ed.bubbleState(null)), []);
  // Payload editor diterima server apa adanya.
  const ok = ed.bubbleState({ choice: MENU, extra: [{ text: 'Halo', choice: { type: 'buttons', options: ['Ya'] } }] });
  assert.doesNotThrow(() => cleanBubbles({ opening: ed.bubblePayload(ok) }, {}, { strict: true }));
});
