// Template Watzap, survei setelah kunjungan, pendapatan dari bukti transfer, KPI bulanan. Semua MOCK (tanpa kirim WA nyata).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeTemplate, buildParameter, templateOf, templateNote } from '../src/wa-templates.js';
import { scheduleFor, planSurvey, parseAnswer, isBad, recordAnswer, awaitingAnswer, createSurveyRunner, sanitizeSurvey } from '../src/survey.js';
import { parseAmount, findProofImage, readAmount, captureRevenue, adminRevenue } from '../src/revenue.js';
import { computeKpi, monthRange, sanitizeKpiTargets } from '../src/kpi.js';
import { dueReminders, createRunner } from '../src/crm-followup.js';
import { createWatzapApi } from '../src/wa-watzap-api.js';

const H = 3600_000;
// 2026-12-05 10:00 WIB = 03:00 UTC
const wib = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h - 7, mi);

// ---------------- template ----------------
test('template: validasi nama/variabel, isi parameter dari placeholder, kosong -> "-"', () => {
  assert.throws(() => sanitizeTemplate({ name: 'Pengingat Booking' }, 'x'), /huruf kecil/);
  assert.throws(() => sanitizeTemplate({ name: 'ok', params: { 'Nama': '{nama}' } }, 'x'), /Variabel/);
  assert.throws(() => sanitizeTemplate({ name: 'ok', params: { nama: '' } }, 'x'), /belum diberi nilai/);
  const t = sanitizeTemplate({ name: 'pengingat_booking', language: 'id', params: { nama: '{nama}', waktu: '{tanggal} pukul {jam}', layanan: '{layanan}' } }, 'x');
  assert.deepEqual(buildParameter(t, { nama: 'Budi', tanggal: 'Senin', jam: '10:00', layanan: '' }), { nama: 'Budi', waktu: 'Senin pukul 10:00', layanan: '-' });
  assert.equal(templateOf({ waTemplates: { survey: { name: '' } } }, 'survey'), null);
  assert.match(templateNote(t, { nama: 'Budi' }), /^\[Template pengingat_booking\] nama: Budi/);
});

test('[MOCK Watzap] sendTemplate: body sesuai dokumentasi (template_name, template_language, parameter berupa larik objek)', async () => {
  let body = null;
  const api = createWatzapApi({ apiKey: 'kunci-uji', fetchImpl: async (url, init) => { body = { url, ...JSON.parse(init.body) }; return new Response(JSON.stringify({ status: '200', wamid: 'wamid.ABCDEFGHIJKL' }), { status: 200 }); } });
  const r = await api.sendTemplate('6281200000001', 'pengingat_booking', 'id', { nama: 'Budi' });
  assert.equal(r.messageId, 'wamid.ABCDEFGHIJKL');
  assert.match(body.url, /\/waba_send_message_template$/);
  assert.equal(body.template_name, 'pengingat_booking');
  assert.equal(body.template_language, 'id');
  assert.deepEqual(body.parameter, [{ nama: 'Budi' }]);
  assert.equal(body.phone_no, '6281200000001');
});

test('pengingat H-1: dalam 24 jam pesan biasa; di luar 24 jam pakai template bila diatur, tanpa template ditandai perlu perhatian', async () => {
  const now = wib(2026, 12, 5, 9, 30);
  const S0 = { crmAgent: { enabled: true, remindersEnabled: true, reminderH1Time: '09:00' }, brandName: 'Klinik Uji' };
  const lead = { phone: '6281', name: 'Budi', hotStage: 'Won', data: { booking_day: '2026-12-06', booking_time: '10:00', booking_services: 'Fisioterapi' } };
  const mkConv = (lastTs) => ({ phone: '6281', jid: '6281@s.whatsapp.net', messages: [{ by: 'customer', ts: lastTs }] });
  const inside = dueReminders({ convs: [mkConv(now - H)], findLead: () => lead, S: S0, now });
  assert.equal(inside[0].template, null);
  assert.equal(inside[0].blocked, null);
  const noTpl = dueReminders({ convs: [mkConv(now - 48 * H)], findLead: () => lead, S: S0, now });
  assert.equal(noTpl[0].blocked, 'convia_window');
  const S1 = { ...S0, waTemplates: { reminderH1: { name: 'pengingat_booking', language: 'id', params: { nama: '{nama}', jam: '{jam}', layanan: '{layanan}' } } } };
  const c = mkConv(now - 48 * H);
  const withTpl = dueReminders({ convs: [c], findLead: () => lead, S: S1, now });
  assert.equal(withTpl[0].blocked, null);
  assert.deepEqual(withTpl[0].template.parameter, { nama: 'Budi', jam: '10:00', layanan: 'Fisioterapi' });

  const sentTpl = [], sentText = [];
  const convs = { _all: () => [c], addMessage: (cv, by, text, ts) => { const m = { by, text, ts }; cv.messages.push(m); return m; }, save() {} };
  const r = createRunner({ convs, findLead: () => lead, getSettings: () => S1, now: () => now, send: async (...a) => (sentText.push(a), { waId: 't' }), sendTemplate: async (...a) => (sentTpl.push(a), { waId: 'watzap:wamid.X' }) });
  await r.tick();
  assert.equal(sentText.length, 0);
  assert.deepEqual(sentTpl[0].slice(1), ['pengingat_booking', 'id', { nama: 'Budi', jam: '10:00', layanan: 'Fisioterapi' }]);
  assert.match(c.messages.at(-1).text, /^\[Template pengingat_booking\]/);
  await r.tick();
  assert.equal(sentTpl.length, 1, 'tidak dikirim dua kali');
});

// ---------------- survei ----------------
test('jadwal survei: +12 jam; jam tenang 21-08 ditunda ke 08.00; tidak lewat 24 jam', () => {
  const S = { survey: {} };
  assert.equal(scheduleFor(wib(2026, 12, 5, 8), S).dueAt, wib(2026, 12, 5, 20)); // 08.00 -> 20.00
  assert.equal(scheduleFor(wib(2026, 12, 5, 10), S).dueAt, wib(2026, 12, 6, 8)); // 22.00 jam tenang -> 08.00
  assert.equal(scheduleFor(wib(2026, 12, 5, 22), S).dueAt, wib(2026, 12, 6, 10));
  const tight = { survey: { delayHours: 12, maxHours: 12 } };
  assert.equal(scheduleFor(wib(2026, 12, 5, 10), tight).dueAt, null, 'ditunda melewati batas -> batal');
  assert.equal(planSurvey({}, wib(2026, 12, 5, 10), tight, wib(2026, 12, 5, 11)).status, 'cancelled');
  assert.equal(planSurvey({}, wib(2026, 12, 3, 10), S, wib(2026, 12, 5, 11)).status, 'cancelled', 'kunjungan > 24 jam lalu');
  assert.throws(() => sanitizeSurvey({ delayHours: 30 }), /1-23/);
});

test('jawaban survei: berbagai format; kalimat biasa bukan jawaban; batas buruk', () => {
  for (const [t, c, s] of [['2 5', 2, 5], ['2,5', 2, 5], ['2/5', 2, 5], ['25', 2, 5], ['kondisi 1 kepuasan 4', 1, 4], ['puas 5 kondisi 3', 3, 5], ['1. 2  2. 4', null, null]]) {
    const a = parseAnswer(t);
    if (c == null) continue;
    assert.deepEqual(a, { condition: c, satisfaction: s }, t);
  }
  assert.equal(parseAnswer('jam 10 besok bisa 2 orang?'), null);
  assert.equal(parseAnswer('5 5'), null, 'kondisi maks 4');
  assert.equal(parseAnswer('halo'), null);
  const S = { survey: {} };
  assert.equal(isBad({ condition: 3, satisfaction: 5 }, S), true);
  assert.equal(isBad({ condition: 2, satisfaction: 2 }, S), true);
  assert.equal(isBad({ condition: 2, satisfaction: 4 }, S), false);
  const lead = { survey: { status: 'sent', sentAt: 1000, visitAt: 500 }, surveyHistory: [] };
  assert.equal(awaitingAnswer(lead, 2000), true);
  assert.equal(awaitingAnswer(lead, 1000 + 73 * H), false);
  const { patch, bad } = recordAnswer(lead, { condition: 4, satisfaction: 1 }, '4 1', S, 3000);
  assert.equal(bad, true);
  assert.equal(patch.survey.status, 'answered');
  assert.equal(patch.surveyHistory.length, 1);
});

test('[MOCK] runner survei: dalam 24 jam pesan biasa; di luar 24 jam template; tanpa template batal; jam tenang ditahan; lewat batas batal', async () => {
  const leads = [];
  const store = { all: () => leads, update: (id, p) => Object.assign(leads.find((l) => l.id === id), p) };
  const conv = (phone, lastTs) => ({ phone, jid: phone + '@s.whatsapp.net', name: '', messages: [{ by: 'customer', ts: lastTs }] });
  const now0 = wib(2026, 12, 5, 20);
  const convMap = new Map([['6281', conv('6281', now0 - H)], ['6282', conv('6282', now0 - 72 * H)], ['6283', conv('6283', now0 - 72 * H)]]);
  const convs = { get: (p) => convMap.get(p), addMessage: (c, by, text, ts) => { const m = { by, text, ts }; c.messages.push(m); return m; }, save() {} };
  const visit = wib(2026, 12, 5, 8);
  const sv = { status: 'scheduled', visitAt: visit, dueAt: visit + 12 * H, deadline: visit + 24 * H };
  leads.push({ id: 'a', phone: '6281', name: 'Ani', survey: { ...sv } }, { id: 'b', phone: '6282', name: 'Beni', survey: { ...sv } }, { id: 'c', phone: '6283', name: 'Cici', survey: { ...sv } });
  const texts = [], tpls = [];
  let S = { brandName: 'Klinik Uji', survey: { enabled: true }, waTemplates: { survey: { name: 'survei_kunjungan', language: 'id', params: { nama: '{nama}' } } } };
  let now = now0;
  const r = createSurveyRunner({ leads: store, convs, getSettings: () => S, now: () => now, sendText: async (j, t) => (texts.push([j, t]), { waId: 'x' }), sendTemplate: async (...a) => (tpls.push(a), { waId: 'y' }) });
  // c: tanpa template (diatur setelah a,b) -> diuji terpisah
  await r.tick();
  assert.equal(leads[0].survey.status, 'sent'); assert.equal(leads[0].survey.via, 'text');
  assert.match(texts[0][1], /Ani/); assert.match(texts[0][1], /Klinik Uji/);
  assert.equal(leads[1].survey.via, 'template');
  assert.deepEqual(tpls[0].slice(1), ['survei_kunjungan', 'id', { nama: 'Beni' }]);
  assert.equal(leads[2].survey.via, 'template');

  // tanpa template di luar 24 jam -> batal
  leads.push({ id: 'd', phone: '6283', name: 'Dodi', survey: { ...sv } });
  S = { ...S, waTemplates: { survey: { name: '' } } };
  await r.tick();
  assert.equal(leads[3].survey.status, 'cancelled');
  assert.match(leads[3].survey.reason, /template survei belum diatur/);

  // jam tenang: ditahan; lewat batas: batal
  leads.push({ id: 'e', phone: '6281', name: 'Eka', survey: { ...sv } });
  now = wib(2026, 12, 5, 23);
  await r.tick();
  assert.equal(leads[4].survey.status, 'scheduled');
  now = visit + 25 * H;
  await r.tick();
  assert.equal(leads[4].survey.status, 'cancelled');
});

// ---------------- pendapatan ----------------
test('pendapatan: baca nominal dari jawaban AI; gambar bukti terbaru; koreksi admin', () => {
  assert.equal(parseAmount('{"amount": 250000, "berhasil": true}'), 250000);
  assert.equal(parseAmount('Hasil: {"amount": "Rp 1.250.000", "berhasil": true}'), 1250000);
  assert.equal(parseAmount('{"amount": null, "berhasil": false}'), null);
  assert.equal(parseAmount('{"amount": 50000, "berhasil": false}'), null);
  assert.equal(parseAmount('Nominal Rp 300.000,00'), 300000);
  assert.equal(parseAmount('tidak terbaca'), null);
  const conv = { messages: [{ by: 'customer', type: 'image', mediaId: 'a', ts: 100 }, { by: 'customer', type: 'text', ts: 200 }, { by: 'customer', type: 'image', mediaId: 'b', ts: 300 }] };
  assert.deepEqual(findProofImage(conv, 400), { mediaId: 'b', ts: 300 });
  assert.equal(findProofImage(conv, 300 + 15 * 86400000), null);
  const r = adminRevenue({ wonAt: 5, revenue: { amount: 100, source: 'ai', at: 5 } }, 120, 'admin', 9);
  assert.deepEqual([r.amount, r.source, r.at, r.aiAmount], [120, 'admin', 5, 100]);
  assert.throws(() => adminRevenue({}, -5), /lebih dari 0/);
  assert.equal(adminRevenue({ wonAt: 5 }, null).amount, null);
});

test('[MOCK AI] captureRevenue: gambar dikirim ke AI sebagai gambar; nominal tersimpan; AI mati -> catatan isi manual', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-'));
  const img = path.join(dir, 'bukti');
  fs.writeFileSync(img, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
  const leads = [{ id: 'L', phone: '6281', hotStage: 'Won', wonAt: 1000 }];
  const store = { all: () => leads, update: (id, p) => Object.assign(leads.find((l) => l.id === id), p) };
  const convs = { get: () => ({ messages: [{ by: 'customer', type: 'image', mediaId: 'm1', ts: 900 }] }) };
  let sentReq = null;
  const deps = {
    leads: store, convs, now: () => 2000,
    // AI chat mati, AI foto aktif: pembacaan nominal hanya bergantung pada aiVision
    getSettings: () => ({ ai: { enabled: false }, aiVision: { enabled: true, provider: 'gemini', model: 'model-foto' } }),
    getKey: async () => 'kunci',
    getMedia: (id) => (id === 'm1' ? { path: img, mime: 'image/jpeg', size: 7 } : null),
    chat: async (req) => { sentReq = req; return { text: '{"amount": 350000, "berhasil": true}' }; },
  };
  const r = await captureRevenue('L', deps);
  assert.equal(r.amount, 350000);
  assert.equal(r.source, 'ai');
  assert.equal(r.at, 1000, 'tanggal pendapatan = saat Won');
  assert.equal(sentReq.messages[0].images[0].mime, 'image/jpeg');
  assert.deepEqual([sentReq.provider, sentReq.model], ['gemini', 'model-foto']);
  assert.equal(sentReq.messages[0].images[0].data, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64'));
  // koreksi admin tidak ditimpa pembacaan ulang
  leads[0].revenue = { amount: 360000, source: 'admin', at: 1000 };
  assert.equal((await captureRevenue('L', deps)).amount, 360000);
  // AI mati
  leads[0].revenue = undefined;
  const off = await readAmount('m1', { ...deps, getSettings: () => ({ ai: { enabled: true, provider: 'openai', model: 'chat' }, aiVision: { enabled: false } }) });
  assert.equal(off.amount, null);
  assert.match(off.note, /AI analisis foto tidak aktif/);
  const nokey = await readAmount('m1', { ...deps, getKey: async () => '' });
  assert.match(nokey.note, /Kunci AI analisis foto belum diisi/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('[MOCK] penyedia AI: gambar dibentuk sesuai format Anthropic, OpenAI, Gemini', async () => {
  const { chat } = await import('../src/ai-providers.js');
  const bodies = {};
  const reply = { anthropic: { content: [{ type: 'text', text: 'ok' }] }, openai: { choices: [{ message: { content: 'ok' } }] }, gemini: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] } };
  for (const provider of ['anthropic', 'openai', 'gemini']) {
    await chat({
      provider, apiKey: provider === 'anthropic' ? 'sk-ant-uji-123456789' : provider === 'openai' ? 'sk-uji-123456789' : 'AIza-uji-123456789', model: 'm',
      messages: [{ role: 'user', content: 'baca', images: [{ mime: 'image/png', data: 'QUJD' }] }],
      fetchImpl: async (url, init) => { bodies[provider] = JSON.parse(init.body); return new Response(JSON.stringify(reply[provider]), { status: 200 }); },
    });
  }
  assert.deepEqual(bodies.anthropic.messages[0].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } });
  assert.deepEqual(bodies.openai.messages[0].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } });
  assert.deepEqual(bodies.gemini.contents[0].parts[0], { inline_data: { mime_type: 'image/png', data: 'QUJD' } });
});

// ---------------- KPI ----------------
test('KPI: nilai, target, status tercapai/belum/tanpa target/belum ada data; bulan WIB', () => {
  const r = monthRange('2026-12');
  assert.equal(r.from, wib(2026, 12, 1, 0));
  const inM = wib(2026, 12, 10, 10), outM = wib(2026, 11, 20, 10);
  const leads = [
    { id: 1, firstVisitAt: inM, visitLog: [inM], visitCount: 1, complaint: { category: 'A', createdAt: inM }, wonAt: inM, revenue: { amount: 300000, at: inM } },
    { id: 2, visitLog: [outM, inM], visitCount: 2, firstVisitAt: outM, wonAt: inM, revenue: { amount: 200000, at: inM } },
    { id: 3, complaint: { category: 'B', createdAt: outM }, wonAt: outM },
    { id: 4, blocked: true, wonAt: inM },
  ];
  const convs = [{ messages: [{ by: 'customer', ts: inM }] }, { messages: [{ by: 'customer', ts: inM }, { by: 'customer', ts: inM + 1 }] }, { messages: [{ by: 'customer', ts: outM }] }, { messages: [{ by: 'bot', ts: inM }] }];
  const k = computeKpi({ leads, convs, month: '2026-12', targets: { chats: 2, newPatients: 3, bookings: 2, revenue: 400000, bookingConversion: 50 } });
  const v = Object.fromEntries(k.items.map((i) => [i.key, i]));
  assert.equal(v.chats.value, 2); assert.equal(v.chats.state, 'achieved');
  assert.equal(v.newPatients.value, 1); assert.equal(v.newPatients.state, 'below');
  assert.equal(v.consultations.value, 1); assert.equal(v.consultations.state, 'notarget');
  assert.equal(v.bookings.value, 2);
  assert.equal(v.bookingConversion.value, 100);
  assert.equal(v.attended.value, 2);
  assert.equal(v.repeatRate.value, 50);
  assert.equal(v.revenue.value, 500000); assert.equal(v.revenue.state, 'achieved');
  assert.equal(v.packages.state, 'nodata');
  const empty = computeKpi({ leads: [], convs: [], month: '2026-12', targets: { revenue: 1 } });
  assert.equal(empty.items.find((i) => i.key === 'revenue').state, 'nodata');
  assert.equal(empty.items.find((i) => i.key === 'bookingConversion').value, null);
  assert.throws(() => sanitizeKpiTargets({ repeatRate: 150 }), /0-100/);
});
