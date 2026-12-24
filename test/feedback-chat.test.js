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
  for (const t of ['2 orang bisa?', '10', 'ok', 'lokasinya di mana?', '4 - tapi lama?']) assert.equal(parseRating(t), 0, t);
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
  r = feedbackStep(c, { text: 'Admin cepat, mantap', mode: 'bot', now: NOW });
  assert.deepEqual(r.submit, { ref: '12', bookingId: 'bk1', rating: 4, text: 'Admin cepat, mantap' });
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
  assert.equal(c.feedback, null, 'bukan nilai: penilaian ditutup');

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

test('pipeline: pilih nilai, tulis kritik -> balasan bot, tersimpan di lead menunggu dikirim; nilai rendah tidak dialihkan', async () => {
  const t = mk();
  const { conv } = t.d.convs.getOrCreate('6281', '6281@s.whatsapp.net', 'Sinta');
  startFeedback(conv, { ref: '77', bookingId: 'bk9', now: NOW });
  await processIncoming(M('1 - Sangat tidak puas'), t.d);
  assert.match(t.sent.at(-1), /kritik atau saran/);
  await processIncoming(M('Admin lama membalas'), t.d);
  assert.match(t.sent.at(-1), /masukan Kakak sudah kami terima/);
  const f = t.leads[0].feedbacks;
  assert.equal(f.length, 1);
  assert.deepEqual([f[0].ref, f[0].rating, f[0].text, f[0].bookingId, f[0].sentAt], ['77', 1, 'Admin lama membalas', 'bk9', 0]);
  assert.equal(conv.mode, 'bot', 'tidak dialihkan ke admin');
  assert.ok(!conv.needsAttention);
});

test('sinkron: penilaian dikirim ke Acesio; gagal sementara dicoba lagi; ditolak tidak diulang', async () => {
  let clock = NOW;
  const lead = { id: 'L1', phone: '6281', feedbacks: [{ ref: '77', rating: 4, text: 'ok', at: NOW, sentAt: 0, tries: 0 }] };
  const posts = [];
  let answer = { ok: false, permanent: false, error: 'timeout' };
  const sync = createSync({
    leads: () => [lead], submit: async () => {}, statuses: async () => ({}), update: (id, p) => Object.assign(lead, p), flag() {},
    postFeedback: async (b) => (posts.push(b), answer), now: () => clock,
  });
  await sync.tick();
  assert.deepEqual(posts[0], { schedule_id: '77', phone: '6281', rating: 4, text: 'ok', at: new Date(NOW).toISOString(), wa_lead_id: 'L1' });
  assert.equal(lead.feedbacks[0].sentAt, 0);
  assert.equal(lead.feedbacks[0].tries, 1);
  await sync.tick();
  assert.equal(posts.length, 1, 'jeda 5 menit sebelum mencoba lagi');
  clock += 6 * 60_000; answer = { ok: true };
  await sync.tick();
  assert.ok(lead.feedbacks[0].sentAt > 0);
  await sync.tick();
  assert.equal(posts.length, 2, 'yang sudah terkirim tidak dikirim lagi');
  lead.feedbacks.push({ ref: '78', rating: 5, text: '', at: NOW + 1, sentAt: 0, tries: 0 });
  answer = { ok: false, permanent: true, error: 'HTTP 403' };
  await sync.tick();
  assert.equal(lead.feedbacks[1].sentAt, -1);
  await sync.tick();
  assert.equal(posts.length, 3);
});
