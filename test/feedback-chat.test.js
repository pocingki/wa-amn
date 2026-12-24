// Penilaian lewat chat: nilai 1-5 dari daftar pilihan, lalu kritik/saran, disimpan di lead dan dikirim ke Acesio.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRating, isSkip, feedbackStep, startFeedback, FEEDBACK_TTL_MS } from '../src/feedback-chat.js';
import { processIncoming } from '../src/bot-pipeline.js';
import { AGENT_DEFAULTS } from '../src/crm-agent.js';
import { createSync } from '../src/acesio-sync.js';

const NOW = Date.parse('2026-12-24T10:00:00+07:00');

test('nilai dari pilihan daftar atau angka; kalimat lain bukan nilai', () => {
  for (const [t, n] of [['5 - Sangat puas', 5], ['1 - Sangat tidak puas', 1], ['4', 4], ['nilai 3', 3], ['4 bintang', 4], ['3/5', 3]]) assert.equal(parseRating(t), n, t);
  for (const t of ['2 orang bisa?', '10', 'ok', 'lokasinya di mana?', '4 - tapi lama?', '1. alamatnya di mana kak', '2) saya datang berdua', '3: besok jam 10']) assert.equal(parseRating(t), 0, t);
  for (const [t, n] of [['4 - puas', 4], ['5 sangat puas', 5], ['5!', 5], ['4 dari 5', 4]]) assert.equal(parseRating(t), n, t);
  assert.equal(isSkip('LEWATI'), true);
  assert.equal(isSkip('ga ada kak'), true);
  assert.equal(isSkip('admin kurang ramah'), false);
});

test('alur langkah: nilai -> pertanyaan kritik -> teks / LEWATI / pertanyaan baru; kedaluwarsa 24 jam', () => {
  const c = {};
  startFeedback(c, { ref: '12', bookingId: 'bk1', now: NOW });
  let r = feedbackStep(c, { text: '4 - Puas', mode: 'bot', now: NOW });
  assert.equal(r.consumed, true);
  assert.match(r.replies[0], /kritik atau saran/);
  assert.deepEqual(r.submit, { bookingId: 'bk1', rating: 4, text: '' }, 'nilai langsung disimpan');
  r = feedbackStep(c, { text: 'Admin cepat, mantap', mode: 'bot', now: NOW });
  assert.deepEqual(r.submit, { bookingId: 'bk1', rating: 4, text: 'Admin cepat, mantap', update: true, at: NOW });
  assert.equal(c.feedback, null);

  startFeedback(c, { ref: '12', now: NOW });
  feedbackStep(c, { text: '5', mode: 'bot', now: NOW });
  r = feedbackStep(c, { text: 'lewati', mode: 'bot', now: NOW });
  assert.equal(r.submit.text, '');
  assert.match(r.replies[0], /Terima kasih/);

  startFeedback(c, { ref: '12', now: NOW });
  feedbackStep(c, { text: '5', mode: 'bot', now: NOW });
  r = feedbackStep(c, { text: 'Parkirnya di mana ya?', mode: 'bot', now: NOW });
  assert.equal(r.consumed, false, 'pertanyaan dijawab bot seperti biasa');
  assert.equal(r.submit.rating, 5, 'nilai tetap tersimpan');

  startFeedback(c, { ref: '12', now: NOW });
  r = feedbackStep(c, { text: 'Bisa ganti jam?', mode: 'bot', now: NOW });
  assert.equal(r.consumed, false);
  assert.equal(c.feedback.stage, 'rating', 'bukan nilai: daftar nilai tetap terbuka');

  startFeedback(c, { ref: '12', now: NOW });
  assert.equal(feedbackStep(c, { text: '5', mode: 'bot', now: NOW + FEEDBACK_TTL_MS + 1 }).consumed, false);

  startFeedback(c, { ref: '12', now: NOW });
  r = feedbackStep(c, { text: '2', mode: 'admin', now: NOW });
  assert.deepEqual([r.consumed, r.replies.length, r.submit.rating, c.feedback], [true, 0, 2, null], 'mode admin: dicatat diam-diam');
});

// ---- pipeline ----
const S = {
  botEnabled: true, botName: 'Sari', adminName: 'Dewi', openingMessage: 'Halo', fallbackMessage: '', handoverMessage: 'Dilanjutkan Dewi',
  completionMessage: 'Terima kasih', botDurationMinutes: 0, staleMinutes: 10, fallbackCooldownMinutes: 30, autoTakeoverOnPhoneReply: true,
  slangMap: {}, intents: [], requiredFields: [], crmAgent: { ...AGENT_DEFAULTS, enabled: true },
};
function mk() {
  const st = new Map(), sent = [], leads = [{ id: 'L1', phone: '6281', name: 'Sinta', status: 'Hot Leads', hotStage: 'Won', data: {} }];
  let n = 0;
  const d = {
    now: () => NOW, sleep: async () => {}, send: async (j, t) => (sent.push(t), { waId: 'o' + sent.length }),
    settings: { get: () => S }, emit() {}, acesioForm: async () => null,
    ingest: () => ({ created: false, ignored: false, lead: null, changes: [] }),
    leads: { findByPhone: (p) => leads.find((l) => l.phone === p), findByLid: () => null, update: (id, patch) => Object.assign(leads.find((l) => l.id === id), patch), remove() {} },
    convs: {
      newConv: (key, jid, name) => ({ phone: key, jid, name: name || '', mode: 'bot', createdAt: NOW, botStartedAt: NOW, lastMessageAt: NOW, unread: 0, openingSent: true, pending: null, skipped: [], retries: {}, data: {}, messages: [] }),
      getOrCreate(k, j, nm) { if (st.has(k)) return { conv: st.get(k), created: false }; st.set(k, d.convs.newConv(k, j, nm)); return { conv: st.get(k), created: true }; },
      get: (k) => st.get(k), remove() {}, save() {},
      addMessage(c, by, text, ts = NOW) { const m = { id: 'm' + ++n, by, text, ts }; c.messages.push(m); return m; },
      list: () => [], totalUnread: () => 0,
    },
  };
  return { d, sent, leads, st };
}
let seq = 0;
const M = (text) => ({ waId: 'w' + ++seq, jid: '6281@s.whatsapp.net', phone: '6281', lid: null, name: 'Sinta', ts: NOW, kind: 'text', text, caption: '', mediaId: null, mediaError: null, fromMe: false, fromPhone: false, source: {} });

test('pipeline: pilih nilai, tulis kritik -> balasan bot, tersimpan di lead; nilai rendah tidak dialihkan', async () => {
  const t = mk();
  const { conv } = t.d.convs.getOrCreate('6281', '6281@s.whatsapp.net', 'Sinta');
  startFeedback(conv, { ref: '77', bookingId: 'bk9', now: NOW });
  await processIncoming(M('1 - Sangat tidak puas'), t.d);
  assert.match(t.sent.at(-1), /kritik atau saran/);
  await processIncoming(M('Admin lama membalas'), t.d);
  assert.match(t.sent.at(-1), /masukan Kakak sudah kami terima/);
  const f = t.leads[0].feedbacks;
  assert.equal(f.length, 1);
  assert.deepEqual([f[0].rating, f[0].text, f[0].bookingId], [1, 'Admin lama membalas', 'bk9']);
  assert.deepEqual(Object.keys(f[0]).sort(), ['at', 'bookingId', 'rating', 'text'], 'tanpa status kirim ke Acesio');
  assert.equal(conv.mode, 'bot', 'tidak dialihkan ke admin');
  assert.ok(!conv.needsAttention);
});

test('sinkron Acesio tidak mengirim penilaian (penilaian hanya di WA-AMN)', async () => {
  const lead = { id: 'L1', phone: '6281', feedbacks: [{ rating: 4, text: 'ok', at: NOW }] };
  const calls = [];
  const sync = createSync({ leads: () => [lead], submit: async () => calls.push('submit'), statuses: async () => (calls.push('statuses'), {}), update: (id, p) => calls.push(p), flag() {} });
  await sync.tick();
  assert.deepEqual(calls, [], 'tidak ada panggilan untuk penilaian');
  const booking = await import('../src/acesio-booking.js');
  assert.equal(booking.postFeedback, undefined);
});

// ---------- Perbaikan hasil audit ----------
import { applyFeedback } from '../src/feedback-chat.js';
import { listFeedbacks } from '../src/api/crm.js';
import { kindText } from '../src/api/v1.js';
import { resendMessage } from '../src/bot-pipeline.js';

test('audit 1: nilai tersimpan walau kritik tidak dijawab; kritik melengkapi catatan yang sama', () => {
  const c = {};
  startFeedback(c, { now: NOW });
  const a = feedbackStep(c, { text: '5', mode: 'bot', now: NOW });
  let list = applyFeedback([], a.submit, NOW);
  assert.equal(list.length, 1); assert.equal(list[0].rating, 5); assert.equal(list[0].text, '');
  const b = feedbackStep(c, { text: 'parkir sempit', mode: 'bot', now: NOW + 60_000 });
  list = applyFeedback(list, b.submit, NOW + 60_000);
  assert.equal(list.length, 1, 'tidak ganda'); assert.equal(list[0].text, 'parkir sempit'); assert.equal(list[0].at, NOW);
});

test('audit 2: bot mati atau pesan basi -> nilai dicatat tanpa balasan bot', async () => {
  const c = {};
  startFeedback(c, { ref: '12', now: NOW });
  const r = feedbackStep(c, { text: '4', mode: 'admin', now: NOW });
  assert.deepEqual([r.consumed, r.replies.length, r.submit.rating], [true, 0, 4]);
});

test('audit 3 & 4: balasan lain tidak menutup daftar nilai; permintaan di tahap kritik tidak dianggap kritik', () => {
  const c = {};
  startFeedback(c, { ref: '12', now: NOW });
  assert.equal(feedbackStep(c, { text: 'Oke kak, terima kasih', mode: 'bot', now: NOW }).consumed, false);
  assert.equal(feedbackStep(c, { text: '4 - Puas', mode: 'bot', now: NOW + 60_000 }).consumed, true, 'daftar ditekan belakangan tetap tercatat');
  for (const t of ['kak mau ganti jam jadi jam 3 bisa', 'alamatnya di mana kak', 'mau booking lagi minggu depan', 'jam berapa buka besok']) {
    const x = {}; startFeedback(x, { ref: '1', now: NOW }); feedbackStep(x, { text: '5', mode: 'bot', now: NOW });
    const r = feedbackStep(x, { text: t, mode: 'bot', now: NOW });
    assert.equal(r.consumed, false, t); assert.equal(r.submit.text, '', t);
  }
  for (const t of ['pelayanannya ramah, tapi parkir sempit', 'tolong ditingkatkan lagi kebersihannya']) {
    const x = {}; startFeedback(x, { ref: '1', now: NOW }); feedbackStep(x, { text: '5', mode: 'bot', now: NOW });
    assert.equal(feedbackStep(x, { text: t, mode: 'bot', now: NOW }).submit.text, t, t);
  }
});

test('konfirmasi jadwal: tanpa link lama dan tanpa penilaian', () => {
  const S = { brandName: 'Klinik', crmAgent: { ...AGENT_DEFAULTS, scheduleMessage: 'Jadwal {tanggal}.\nKritik: {link}' } };
  assert.equal(kindText('scheduleConfirm', { tanggal: '2026-12-25', link: 'https://x.test/f' }, S), 'Jadwal Jumat, 25 Desember 2026.');
});

test('menu Penilaian: gabungan semua lead, terbaru dulu, rata-rata, sebaran, filter nilai rendah & cari', () => {
  const leads = [
    { id: 'A', name: 'Sinta', phone: '6281', feedbacks: [{ rating: 5, text: '', at: NOW }, { rating: 2, text: 'Admin lama balas', at: NOW + 2 }] },
    { id: 'B', name: '', waName: 'Budi WA', phone: '6282', feedbacks: [{ rating: 4, text: 'Ramah', at: NOW + 1 }, { rating: 9, at: NOW }] },
    { id: 'C', name: 'Tanpa nilai', phone: '6283' },
  ];
  const all = listFeedbacks(leads);
  assert.equal(all.total, 3, 'nilai di luar 1-5 dibuang');
  assert.deepEqual(all.items.map((x) => x.rating), [2, 4, 5]);
  assert.equal(all.items[1].name, 'Budi WA');
  assert.equal(all.average, 3.67);
  assert.deepEqual(all.counts, { 1: 0, 2: 1, 3: 0, 4: 1, 5: 1 });
  assert.equal(all.with_text, 2);
  assert.deepEqual(listFeedbacks(leads, { rating: 'low' }).items.map((x) => x.leadId), ['A']);
  assert.equal(listFeedbacks(leads, { rating: '4' }).items[0].text, 'Ramah');
  assert.equal(listFeedbacks(leads, { q: 'lama' }).total, 1);
  assert.equal(listFeedbacks(leads, { q: '6282' }).total, 1);
  assert.equal(listFeedbacks([]).average, null);
});

test('audit 8: kirim ulang pesan "Beri nilai" memakai daftar nilai 1-5, atau teks + petunjuk angka', async () => {
  const mk = (sendList) => {
    const conv = { phone: '6281', jid: 'j', messages: [{ id: 'm1', by: 'bot', status: 'failed', text: 'Bagaimana pelayanan kami? Tekan *Beri nilai*', list: ['5 - Sangat puas'], listButton: 'Beri nilai', replyKind: 'rating_ask' }] };
    const out = [];
    const d = { send: async (j, x) => (out.push(['text', x]), { waId: 't' }), sendList, now: () => NOW, sleep: async () => {}, convs: { save() {} } };
    return { conv, out, d };
  };
  const a = mk(async (j, body, btn, rows) => ({ waId: 'L' + rows.length + btn }));
  const m = await resendMessage(a.conv, 'm1', a.d.send, a.d);
  assert.equal(m.waId, 'L5Beri nilai'); assert.equal(m.status, 'sent'); assert.ok(m.list);
  const b = mk(async () => { throw new Error('tidak didukung'); });
  const m2 = await resendMessage(b.conv, 'm1', b.d.send, b.d);
  assert.match(b.out[0][1], /Balas angka \*1\* sampai \*5\*/); assert.equal(m2.list, undefined); assert.equal(m2.text, b.out[0][1]);
});
