import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReply, parseBirth, validate, formMessage, FORBIDDEN, monthLabel } from '../src/crm-form.js';
import { processIncoming } from '../src/bot-pipeline.js';
import { AGENT_DEFAULTS, isAgree, isChange } from '../src/crm-agent.js';

const NOW = 1_700_000_000_000;

test('parseReply: baris berlabel, satu kolom, urut tanpa label', () => {
  const miss = ['name', 'gender', 'birth_date', 'occupation', 'domicile'];
  const r = parseReply('Nama: Budi Santoso\nJenis kelamin (Laki-laki / Perempuan): pria\nTanggal lahir: 5 Maret 1990\nPekerjaan: Guru\nDomisili: Bekasi', miss, NOW);
  assert.deepEqual(r.values, { name: 'Budi Santoso', gender: 'L', birth_date: '05/03/1990', occupation: 'Guru', domicile: 'Bekasi' });
  assert.deepEqual(parseReply('Perempuan', ['gender'], NOW).values, { gender: 'P' });
  assert.deepEqual(parseReply('Ani\nP\n1/2/1995', ['name', 'gender', 'birth_date'], NOW).values, { name: 'Ani', gender: 'P', birth_date: '01/02/1995' });
  const bad = parseReply('Tanggal lahir: 31/02/1990', ['birth_date'], NOW);
  assert.equal(bad.touched, true); assert.match(bad.errors.birth_date, /contoh 31\/12\/1990/);
  assert.equal(parseReply('berapa DP nya?', miss, NOW).touched, false, 'pertanyaan biasa bukan jawaban form');
  assert.deepEqual(parseReply('Nama: Budi', ['gender'], NOW).values, {}, 'hanya kolom yang masih kosong');
});

test('validasi tanggal/nama dan larangan kolom', () => {
  assert.equal(parseBirth('12-03-1990', NOW), '12/03/1990');
  assert.equal(parseBirth('2090-01-01', NOW), null);
  assert.equal(validate('name', 'R2D2', NOW).ok, false);
  for (const f of ['rm_no', 'soap', 'medical_note']) assert.ok(FORBIDDEN.includes(f));
  const t = formMessage(['name', 'gender']);
  assert.ok(!/rm|soap/i.test(t));
  assert.match(monthLabel(Date.UTC(2026, 10, 19, 5)), /^November 2026$/);
});

// ---- alur pipeline ----
const S = {
  botEnabled: true, botName: 'Sari', adminName: 'Dewi', openingMessage: 'Halo', fallbackMessage: '', handoverMessage: 'Dilanjutkan Dewi',
  completionMessage: 'Terima kasih', botDurationMinutes: 0, staleMinutes: 10, fallbackCooldownMinutes: 30, autoTakeoverOnPhoneReply: true,
  slangMap: {}, intents: [], requiredFields: [],
  crmAgent: { ...AGENT_DEFAULTS, enabled: true, askBooking: false, termsText: '1. DP tidak dapat dikembalikan.\n2. Terlambat 15 menit mengurangi durasi.', termsVersion: 3 },
};
function mk(form) {
  const st = new Map(), sent = [], buttons = [], leads = [{ id: 'L1', phone: '6281', name: 'Nama WA', waName: 'Nama WA', status: 'Hot Leads', hotStage: 'Follow Up', data: {} }];
  let n = 0;
  const d = {
    now: () => NOW, sleep: async () => {}, send: async (j, t) => (sent.push(t), { waId: 'o' + sent.length }),
    sendButtons: async (j, t, b) => (sent.push(t), buttons.push(b.map((x) => x.title)), { waId: 'b' + sent.length }),
    settings: { get: () => S }, emit() {}, acesioForm: async () => form,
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
  return { d, sent, buttons, leads, st };
}
let seq = 0;
const M = (text) => ({ waId: 'w' + ++seq, jid: '6281@s.whatsapp.net', phone: '6281', lid: null, name: 'Nama WA', ts: NOW, kind: 'text', text, caption: '', mediaId: null, mediaError: null, fromMe: false, fromPhone: false, source: {} });
const NEW = { ok: true, exists: false, values: {}, missing: ['name', 'gender', 'birth_date', 'occupation', 'domicile'] };

test('lead Hot baru: bot kirim formulir, jawab bertahap, lengkap -> admin, nama form menimpa nama WA', async () => {
  const t = mk(NEW);
  await processIncoming(M('mau booking dong'), t.d);
  const form = t.sent.find((x) => /Nama:/.test(x));
  assert.ok(form, 'formulir terkirim');
  assert.doesNotMatch(form, /Tahu kami dari mana/, 'referensi tidak ditanyakan: Sumber dideteksi otomatis');
  assert.ok(!/RM|SOAP/i.test(form));
  let r = await processIncoming(M('Nama: Budi Santoso\nJenis kelamin: pria\nTanggal lahir: 05/03/1990'), t.d);
  assert.equal(r.conv.mode, 'bot');
  assert.match(t.sent.at(-1), /masih kurang/i);
  assert.match(t.sent.at(-1), /Pekerjaan/);
  r.conv.needsAttention = false; r.conv.attentionReason = null; // sisa dari langkah sebelumnya (tanpa AI di tes)
  r = await processIncoming(M('Pekerjaan: Guru\nDomisili: Bekasi'), t.d);
  // formulir lengkap -> ringkasan + S&K dengan tombol; bot tetap memegang chat (info DP sudah dikirim bersama formulir)
  assert.equal(r.conv.mode, 'bot');
  assert.equal(r.conv.form.stage, 'terms');
  assert.match(t.sent.at(-1), /Ringkasan booking[\s\S]*Nama: Budi Santoso[\s\S]*Syarat & Ketentuan[\s\S]*DP tidak dapat dikembalikan/);
  assert.deepEqual(t.buttons.at(-1), ['Saya Setuju', 'Ubah Data']);
  const dpAt = t.sent.findIndex((x) => /BRI : 112101000674567/.test(x));
  assert.ok(dpAt > t.sent.indexOf(form), 'info DP dikirim bersama (tepat setelah) formulir');
  const lead = t.leads[0];
  assert.equal(lead.name, 'Budi Santoso');
  assert.equal(lead.waName, 'Nama WA', 'nama WA tetap tersimpan');
  assert.equal(lead.data.occupation, 'Guru'); assert.equal(lead.data.gender, 'L');
  assert.equal(lead.data.birth_date, '05/03/1990'); assert.equal(lead.data.month, 'November 2023');
  // pertanyaan lain: dijawab biasa, S&K diingatkan lagi
  await processIncoming(M('jam buka sampai jam berapa ya'), t.d);
  assert.equal(r.conv.form.stage, 'terms');
  assert.match(t.sent.at(-1), /Syarat & Ketentuan/);
  // tekan tombol "Saya Setuju" -> pesan setelah setuju + langsung ke admin; info DP tidak diulang
  const r2 = await processIncoming(M('Saya Setuju'), t.d);
  assert.match(t.sent.at(-1), /persetujuan S&K sudah kami terima/);
  assert.equal(t.sent.filter((x) => /BRI : 112101000674567/.test(x)).length, 1, 'info DP hanya sekali');
  assert.equal(r2.conv.mode, 'admin');
  assert.equal(r2.conv.form.stage, 'done');
  assert.equal(r2.conv.needsAttention, true);
  assert.match(r2.conv.attentionReason, /setuju S&K[\s\S]*Selesaikan percakapan/);
  assert.equal(lead.termsAccepted.version, 3);
  assert.equal(lead.termsAccepted.via, 'tombol');
  assert.equal(lead.termsAccepted.answer, 'Saya Setuju', 'isi balasan customer = bukti');
  assert.ok(lead.termsAccepted.waId, 'id pesan WhatsApp persetujuan tercatat');
  assert.match(lead.termsAccepted.text, /DP tidak dapat dikembalikan/);
  assert.match(lead.termsAccepted.summary, /Budi Santoso/);
  assert.equal(lead.termsAccepted.bookingId, r2.conv.form.bookingId);
  assert.equal(lead.termsHistory.length, 1);
  // bukti bayar sesudahnya: tidak ada balasan otomatis
  const before = t.sent.length;
  await processIncoming({ ...M(''), kind: 'image', caption: '', mediaId: 'x' }, t.d);
  assert.equal(t.sent.length, before, 'tidak ada balasan otomatis "bukti diterima"');
});

test('S&K: Ubah Data -> formulir dikirim ulang; balasan teks SETUJU juga diterima', async () => {
  const t = mk(NEW);
  await processIncoming(M('mau booking'), t.d);
  let r = await processIncoming(M('Nama: Budi Santoso\nJenis kelamin: L\nTanggal lahir: 05/03/1990\nPekerjaan: Guru\nDomisili: Bekasi\nTahu kami dari mana: Instagram'), t.d);
  assert.equal(r.conv.form.stage, 'terms');
  r = await processIncoming(M('Ubah Data'), t.d);
  assert.equal(r.conv.form.stage, 'collecting');
  assert.match(t.sent.at(-1), /kirim ulang data/);
  assert.match(t.sent.at(-1), /Nama:/);
  r = await processIncoming(M('Nama: Budi S\nJenis kelamin: L\nTanggal lahir: 05/03/1990\nPekerjaan: Dosen\nDomisili: Bekasi\nTahu kami dari mana: Instagram'), t.d);
  assert.equal(r.conv.form.stage, 'terms');
  assert.match(t.sent.at(-1), /Nama: Budi S\b/);
  r = await processIncoming(M('setuju'), t.d);
  assert.equal(r.conv.mode, 'admin');
  assert.equal(t.leads[0].termsAccepted.via, 'balasan');
  assert.equal(t.leads[0].data.occupation, 'Dosen');
});

test('S&K: pengenalan jawaban setuju/ubah', () => {
  for (const x of ['Saya Setuju', 'setuju', 'SETUJU', 'ok setuju', 'iya saya setuju', 'Setuju kak', 'setuju dengan S&K']) assert.equal(isAgree(x), true, x);
  for (const x of ['tidak setuju', 'belum setuju', 'setuju tapi mau tanya dulu soal harga ya kak', 'ubah']) assert.equal(isAgree(x), false, x);
  for (const x of ['Ubah Data', 'ubah', 'mau ganti data']) assert.equal(isChange(x), true, x);
});

test('S&K belum diatur: data lengkap -> langsung ke admin dengan peringatan (info DP hanya bersama formulir)', async () => {
  const t = mk(NEW);
  t.d.settings = { get: () => ({ ...S, crmAgent: { ...S.crmAgent, termsText: '' } }) };
  await processIncoming(M('mau booking'), t.d);
  const r = await processIncoming(M('Nama: Budi Santoso\nJenis kelamin: L\nTanggal lahir: 05/03/1990\nPekerjaan: Guru\nDomisili: Bekasi\nTahu kami dari mana: Instagram'), t.d);
  assert.equal(r.conv.mode, 'admin');
  assert.match(r.conv.attentionReason, /S&K belum diatur/);
  assert.equal(t.sent.filter((x) => /BRI/.test(x)).length, 1);
});

test('customer lama: hanya kolom kosong yang ditanya, nama dari Acesio dipakai', async () => {
  const t = mk({ ok: true, exists: true, values: { name: 'Dewi Lama', gender: 'P', occupation: 'Dokter', reference: 'Instagram' }, missing: ['birth_date', 'domicile'] });
  await processIncoming(M('halo'), t.d);
  const form = t.sent.find((x) => /Tanggal lahir/.test(x));
  assert.ok(form && !/Pekerjaan|Nama:|Jenis kelamin/.test(form) && !/dari mana/.test(form));
  const r = await processIncoming(M('Tanggal lahir: 1/2/1985\nDomisili: Depok'), t.d);
  assert.equal(r.conv.form.stage, 'terms');
  assert.equal(t.leads[0].name, 'Dewi Lama');
  assert.equal(t.leads[0].data.month, undefined, 'bulan customer lama tidak diubah');
});

test('pertanyaan di tengah formulir dijawab biasa dan formulir tetap menunggu', async () => {
  const t = mk(NEW);
  await processIncoming(M('halo'), t.d);
  const before = t.sent.length;
  const r = await processIncoming(M('berapa dp nya?'), t.d);
  assert.equal(r.conv.form.stage, 'collecting'); assert.equal(r.conv.mode, 'bot');
  assert.equal(t.sent.slice(before).some((x) => /masih kurang/.test(x)), false);
});

test('agen mati atau lead belum Hot: tidak ada formulir', async () => {
  const off = mk(NEW); off.d.settings = { get: () => ({ ...S, crmAgent: { ...AGENT_DEFAULTS, enabled: false } }) };
  await processIncoming(M('halo'), off.d);
  assert.equal(off.sent.some((x) => /Nama:/.test(x)), false);
  const warm = mk(NEW); warm.leads[0].status = 'Warm Leads';
  await processIncoming(M('halo'), warm.d);
  assert.equal(warm.sent.some((x) => /Nama:/.test(x)), false);
});

test('Acesio tidak terjangkau: formulir lengkap dipakai (bukan galat)', async () => {
  const t = mk({ ok: false, exists: false, values: {}, missing: ['name', 'gender', 'birth_date', 'occupation', 'domicile'] });
  await processIncoming(M('halo'), t.d);
  assert.ok(t.sent.some((x) => /Nama:/.test(x)));
});

test('Pengaturan: patch Agen CRM valid dan menolak jeda tidak masuk akal', async () => {
  const { buildSettingsPatch } = await import('../public/assets/js/pages/pengaturan.js');
  const base = { brandName: 'A', botName: 'B', adminName: 'C', retentionDays: '0', botDurationMinutes: '0', adminAutoReturnMinutes: '0', staleMinutes: '10', fallbackCooldownMinutes: '30', sendRateLimitPerMinute: '20', attentionMinutes: '30' };
  const ok = buildSettingsPatch({ ...base, crmAgentForm: '1', crmEnabled: 'on', crmAskBooking: '', crmAutoSubmit: '', crmTriggers: 'mau terapi\n booking ,\n\nreservasi', crmAgreed: 'Makasih, admin cek DP', crmFormIntro: 'Isi ya', crmTerms: '1. DP hangus bila batal', crmDpMessage: 'Bayar {nominal}', crmSchedule: 'Jadwal [Tanggal] {tanggal}', crmSchedRemind: 'on', crmSchedTpl: 'Pengingat_Jadwal', crmSchedLang: 'id', crmRateQ: 'Nilai?', crmRateC: 'Kritik?', crmRateT: 'Makasih', crmDpAmount: 'Rp 100.000', crmBank: 'BCA 1' }, {});
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.patch.crmAgent, {
    enabled: true, askBooking: false, autoSubmit: false, formIntro: 'Isi ya', termsText: '1. DP hangus bila batal', dpMessage: 'Bayar {nominal}', agreedMessage: 'Makasih, admin cek DP', scheduleMessage: 'Jadwal {tanggal} {tanggal}',
    scheduleRemindAdmin: true, scheduleTemplateName: 'pengingat_jadwal', scheduleTemplateLanguage: 'id',
    ratingQuestion: 'Nilai?', commentQuestion: 'Kritik?', thanksMessage: 'Makasih', dpAmount: 'Rp 100.000', bankAccounts: 'BCA 1', bookingTriggers: ['mau terapi', 'booking', 'reservasi'],
  });
  const bad = buildSettingsPatch({ ...base, crmAgentForm: '1', crmTerms: '' }, {});
  assert.equal(bad.errors.filter((e) => /^crmTerms/.test(e.field)).length, 1);
  assert.equal(buildSettingsPatch({ ...base, crmAgentForm: '1', crmTerms: 'x'.repeat(701) }, {}).errors[0].field, 'crmTerms');
  assert.equal('crmAgent' in buildSettingsPatch(base, {}).patch, false, 'form lain tidak menyentuh agen');
});

// ---- AI menandai niat booking ([BOOKING]) -> formulir, bukan jawaban AI soal jadwal ----
function mkAi(aiText, { status = 'Warm Leads', agent = true } = {}) {
  const t = mk(NEW);
  t.leads[0].status = status;
  const calls = [];
  t.d.settings = { get: () => ({ ...S, ai: { enabled: true }, crmAgent: { ...S.crmAgent, enabled: agent } }) };
  t.d.ai = { reply: async (x) => (calls.push(x), { ok: true, text: aiText.replace(/\[BOOKING\]/g, '').trim() || 'ok', meta: /\[BOOKING\]/.test(aiText) ? { booking: true } : undefined }) };
  return { ...t, calls };
}

test('AI menandai [BOOKING]: formulir + info DP terkirim, jawaban AI soal jadwal tidak dikirim', async () => {
  const t = mkAi('Bisa Kak, besok jam 10 kami siapkan ya.\n[BOOKING]');
  const r = await processIncoming(M('besok jam 10 bisa kak?'), t.d);
  assert.equal(t.calls.length, 1, 'AI dipanggil sekali');
  assert.ok(t.sent.some((x) => /Nama:/.test(x)), 'formulir terkirim');
  assert.ok(t.sent.some((x) => /BRI : 112101000674567/.test(x)), 'info DP terkirim bersama formulir');
  assert.equal(t.sent.some((x) => /jam 10 kami siapkan/.test(x)), false, 'jawaban AI yang mengatur jadwal tidak dikirim');
  assert.equal(r.conv.form.stage, 'collecting');
  assert.equal(r.conv.mode, 'bot');
});

test('AI tanpa [BOOKING]: jawaban AI dikirim biasa, tidak ada formulir, AI tidak dipanggil dua kali', async () => {
  const t = mkAi('Klinik buka setiap hari pukul 08.00-20.00 Kak.');
  const r = await processIncoming(M('klinik buka jam berapa?'), t.d);
  assert.equal(t.calls.length, 1);
  assert.ok(t.sent.some((x) => /08.00-20.00/.test(x)));
  assert.equal(t.sent.some((x) => /Nama:/.test(x)), false);
  assert.equal(r.conv.form, undefined);
});

test('Agen CRM mati: [BOOKING] diabaikan, jawaban AI dikirim', async () => {
  const t = mkAi('Silakan Kak, formulir akan kami kirim.\n[BOOKING]', { agent: false });
  await processIncoming(M('saya tertarik kak'), t.d);
  assert.ok(t.sent.some((x) => /formulir akan kami kirim/.test(x)));
  assert.equal(t.sent.some((x) => /Nama:/.test(x)), false);
});

test('Bot dimatikan (Balasan otomatis nonaktif): lead Hot dan [BOOKING] tidak memicu formulir; chat tetap tercatat, tidak ada kiriman', async () => {
  const hot = mk(NEW); hot.d.settings = { get: () => ({ ...S, botEnabled: false }) };
  const r = await processIncoming(M('mau booking kak'), hot.d);
  assert.deepEqual(hot.sent, [], 'tidak ada pesan apa pun yang dikirim');
  assert.equal(r.conv.form, undefined, 'formulir tidak dimulai');
  assert.ok(r.conv.messages.some((m) => m.by === 'customer' && m.text === 'mau booking kak'), 'pesan customer tetap tercatat');
  const ai = mkAi('Siap kak\n[BOOKING]'); const base = ai.d.settings.get();
  ai.d.settings = { get: () => ({ ...base, botEnabled: false }) };
  await processIncoming(M('besok bisa kak?'), ai.d);
  assert.deepEqual(ai.sent, []);
  assert.equal(ai.calls.length, 0, 'AI tidak dipanggil saat bot nonaktif');
});
