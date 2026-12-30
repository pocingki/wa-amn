// Bot Tester: memakai processIncoming yang SAMA dengan jalur nyata, tetapi dengan deps in-memory
// (tanpa CRM asli, tanpa WhatsApp). Tiap nomor uji punya percakapan, lead virtual, dan jam simulasi sendiri.
// ASUMSI 6: AI di tester memakai jalur yang sama dan MEMAKAI kuota bulanan; simulate.aiFail memaksa galat AI
// tanpa memanggil AI dan tanpa kuota.
import { randomBytes } from 'node:crypto';
import * as convStore from './conversations.js';
import * as settingsStore from './settings.js';
import { classify, markTransactionDone } from './leads.js';
import { processIncoming, makeRealAi, startBookingForm } from './bot-pipeline.js';
import { setMode, remainingMs, adminReturnMs } from './bot-plan.js';
import { kindText, deliver, scheduleExtras, scheduleTemplateParams, scheduleMissedReason } from './api/v1.js';
import { windowOpen, cleanInvoice, renderInvoice, templateParameter } from '../public/assets/js/invoice.js';
import { sendExtraParts, numberedText, rememberChoice } from './bubbles.js';
import { agentCfg, bookingState } from './crm-agent.js';
import { scheduleFeedback, feedbackDue, sendFeedbackAsk } from './feedback-ask.js';
import * as brandMod from './brand.js';

// Formulir Acesio di tester: nomor uji dianggap customer baru (semua data diri ditanyakan); Acesio tidak dihubungi.
const NEW_CUSTOMER_FORM = { ok: false, exists: false, values: {}, missing: ['name', 'gender', 'birth_date', 'occupation', 'domicile'] };

const LABEL = {
  image: '[Gambar]', audio: '[Pesan suara]', video: '[Video]', sticker: '[Stiker]',
  document: '[Dokumen]', location: '[Lokasi]', contact: '[Kontak]',
};

export function createTester(over = {}) {
  const settings = over.settings || settingsStore;
  const classifyFn = over.classify || classify;
  const markDone = over.markTransactionDone || markTransactionDone;
  const newConv = over.newConv || convStore.newConv;
  // AI + kuota: bawaan = modul nyata (dimuat malas, hanya bila AI aktif); tes menyuntikkan tiruan lewat over.ai/over.quota.
  const real = over.ai ? null : makeRealAi({ getSettings: () => settings.get() });
  const aiImpl = over.ai || real.ai;
  const quotaImpl = over.quota || real?.quota;
  const testers = new Map(); // nomor -> {convs, lead, offset, sendFail}
  let seq = 0, schSeq = 0;
  // Hari ini (WIB) menurut jam simulasi nomor uji.
  const today = (t) => new Date(tnow(t) + 7 * 3600000).toISOString().slice(0, 10);
  // Jadwal "di Acesio" milik nomor uji = jadwal yang dibuat lewat Simulasikan jadwal dibuat (hari ini atau setelahnya).
  const upcoming = (t) => (t?.schedules || []).filter((s) => s.day >= today(t));
  const err = (code, message) => Object.assign(new Error(message), { code });

  const tnow = (t) => Date.now() + t.offset;
  const status = (t, S) => {
    const c = t.convs.get(t.phone);
    return {
      mode: c?.mode || 'bot', remainingMs: c ? remainingMs(c, S, tnow(t)) : null, botEnabled: S.botEnabled,
      adminReturnMs: c ? adminReturnMs(c, S, tnow(t)) : null,
    };
  };

  function T(phone) {
    if (testers.has(phone)) return testers.get(phone);
    const store = new Map();
    const t = { phone, lead: null, offset: 0, sendFail: false, aiFail: false, schedules: [], tpl: [] };
    t.convs = {
      get: (k) => store.get(k),
      getOrCreate(k, jid, name) {
        if (store.has(k)) return { conv: store.get(k), created: false };
        store.set(k, newConv(k, jid, name || '', tnow(t)));
        return { conv: store.get(k), created: true };
      },
      remove: (k) => void store.delete(k),
      save() {},
      addMessage(conv, by, text, ts = Date.now()) {
        const m = { id: randomBytes(4).toString('hex'), by, text, ts };
        conv.messages.push(m);
        conv.lastMessageAt = Math.max(conv.lastMessageAt || 0, ts);
        return m;
      },
      list: () => [...store.values()].map((c) => ({ phone: c.phone })),
      totalUnread: () => [...store.values()].reduce((n, c) => n + (c.unread || 0), 0),
    };
    t.convs.getOrCreate(phone, 'tester:' + phone, '');
    const simSend = async () => {
      if (t.sendFail) throw Object.assign(new Error('Simulasi gagal kirim'), { code: 'SEND_FAILED', retryable: false });
      return { waId: 'sim' + ++seq };
    };
    t.deps = {
      send: simSend,
      // Tombol & daftar pilihan disimulasikan seperti Watzap: pesan tersimpan dengan tombolnya, tampil di gelembung chat.
      sendButtons: simSend,
      sendList: simSend,
      qris: over.qris || (() => !!brandMod.readAsset('qris')),
      sendQris: simSend,
      // Template Watzap disimulasikan: dicatat (nama, bahasa, isian) supaya terlihat di tester, tidak dikirim.
      sendTemplate: async (jid, name, lang, params) => (t.tpl.push({ name, lang, params }), simSend()),
      acesioForm: over.acesioForm || (async () => structuredClone(NEW_CUSTOMER_FORM)),
      // Layanan & slot dibaca (hanya baca) dari Acesio bila terhubung; gagal -> tanpa daftar/tanpa cek slot.
      acesioServices: over.acesioServices || (async () => (await import('./acesio-booking.js')).fetchServices()),
      acesioSlots: over.acesioSlots || (async (day) => (await import('./acesio-booking.js')).fetchSlots(day)),
      now: () => tnow(t),
      sleep: () => Promise.resolve(),
      convs: t.convs,
      ingest: (payload) => {
        const r = classifyFn(t.lead, payload);
        if (r.lead) t.lead = r.lead;
        return r;
      },
      leads: {
        findByPhone: () => t.lead,
        findByLid: () => null,
        update: (id, p) => Object.assign(t.lead, p),
        remove: () => {},
      },
      settings,
      emit: () => {},
      ai: { reply: async (args) => (t.aiFail ? { ok: false, reason: 'error', detail: 'simulasi' } : aiImpl.reply(args)) },
      quota: quotaImpl,
    };
    if (over.plan) t.deps.plan = over.plan;
    testers.set(phone, t);
    return t;
  }

  const envelope = (t, o) => ({
    waId: 'tw' + ++seq, jid: 'tester:' + t.phone, phone: t.phone, lid: null, name: '', ts: tnow(t),
    kind: 'text', text: '', caption: '', mediaId: null, mediaError: null, fromMe: false, fromPhone: false,
    source: { platform: '', adId: null, ctwaClid: null, sourceUrl: null, referralCode: null }, ...o,
  });

  async function run(t, msg) {
    const S = settings.get();
    t.sendFail = !!msg._sendFail;
    t.aiFail = !!msg._aiFail;
    delete msg._sendFail;
    delete msg._aiFail;
    const r = await processIncoming(msg, t.deps);
    const conv = t.convs.get(t.phone);
    return {
      message: r?.message || null, replies: r?.replies || [], lead: t.lead, changes: r?.changes || [],
      data: conv.data, status: status(t, S), now: tnow(t), needsAttention: !!conv.needsAttention,
      attentionReason: conv.attentionReason || '',
    };
  }

  return {
    testerView(phone) {
      const S = settings.get(), t = testers.get(phone);
      const c = t?.convs.get(phone);
      return {
        phone, messages: c ? c.messages : [], status: t ? status(t, S) : { mode: 'bot', remainingMs: null, botEnabled: S.botEnabled },
        lead: t?.lead || null, data: c ? c.data : {}, now: t ? tnow(t) : Date.now(), offset: t?.offset || 0,
        needsAttention: !!c?.needsAttention, attentionReason: c?.attentionReason || '', numbers: [...testers.keys()],
        windowOpen: !!c && windowOpen(c, t ? tnow(t) : Date.now()), schedules: upcoming(t), pendingSchedule: c?.pendingSchedule || null,
        templates: { schedule: agentCfg(S).scheduleTemplateName || '', invoice: S.invoice?.templateName || '' },
        leads: [...testers].filter(([, x]) => x.lead).map(([ph, x]) => ({ ...x.lead, phone: ph, data: x.convs.get(ph).data })),
      };
    },
    async testerSend(phone, text, { kind = 'text', simulate = {} } = {}) {
      const t = T(phone), S = settings.get();
      let ts = tnow(t);
      if (simulate.stale) ts -= ((S.staleMinutes ?? 10) + 1) * 60000;
      const media = kind !== 'text';
      const cap = media ? String(text || '').trim() : '';
      return run(t, envelope(t, {
        ts, kind, caption: cap, text: media ? ((LABEL[kind] || '[Media]') + (cap ? ' ' + cap : '')) : text, _sendFail: !!simulate.sendFail, _aiFail: !!simulate.aiFail,
      }));
    },
    testerReset: (phone) => (phone ? testers.delete(phone) : testers.clear()),
    testerMode(phone, mode) {
      const t = T(phone);
      setMode(t.convs.get(phone), mode, tnow(t));
      return status(t, settings.get());
    },
    async testerAdvance(phone, hours) {
      const t = T(phone);
      t.offset += hours * 3600000;
      // Penjaga penilaian akhir percakapan (di server asli berjalan tiap menit).
      const S = settings.get(), conv = t.convs.get(phone);
      if (S.botEnabled && agentCfg(S).enabled) {
        const due = feedbackDue(conv, tnow(t));
        if (due === 'send') await sendFeedbackAsk(conv, S, { send: t.deps.send, sendList: t.deps.sendList, addMessage: t.convs.addMessage, now: () => tnow(t) }).catch(() => {});
        else if (due === 'expired') { conv.feedbackPending = null; t.convs.addMessage(conv, 'system', 'Penilaian tidak dikirim: jendela 24 jam WhatsApp sudah lewat.', tnow(t)); }
      }
      return this.testerView(phone);
    },
    /** Setara tombol "Transaksi selesai" di CRM: menutup siklus transaksi terbuka milik lead virtual nomor ini. */
    testerTransactionDone(phone) {
      const t = testers.get(phone);
      const open = (t?.lead?.transactionCycles || []).some((c) => c && !c.doneAt);
      if (!open) throw Object.assign(new Error('Tidak ada transaksi terbuka untuk ditandai selesai'), { code: 'NO_OPEN' });
      Object.assign(t.lead, markDone(t.lead, tnow(t)));
      return this.testerView(phone);
    },
    /** Setara tombol "Kirim formulir booking" di halaman Percakapan (chat sedang dipegang admin). */
    async testerBookingForm(phone) {
      const t = T(phone), c = t.convs.get(phone);
      if (c.mode !== 'admin') throw Object.assign(new Error('Tombol ini untuk chat yang sedang dipegang admin'), { code: 'NOT_ADMIN' });
      await startBookingForm(c, t.deps, { by: 'Admin (uji)' });
      return this.testerView(phone);
    },
    /** Setara "Selesaikan percakapan" -> Sudah bayar DP: chat kembali ke bot, penilaian dikirim setelah chat sepi 30 menit. */
    testerFinishPaid(phone) {
      const t = T(phone), conv = t.convs.get(phone);
      // Sama dengan aslinya: Sudah bayar DP hanya untuk booking yang sudah disetujui S&K.
      if (bookingState(conv) !== 'agreed') throw Object.assign(new Error('Belum ada booking yang disetujui S&K. Jalankan formulir booking sampai customer menekan Saya Setuju dulu.'), { code: 'NO_BOOKING' });
      const bookingId = conv.form.bookingId;
      t.convs.addMessage(conv, 'system', 'Admin (uji) menyelesaikan percakapan: DP sudah dibayar. Penilaian dikirim ke customer setelah chat sepi 30 menit (majukan waktu +1 jam untuk melihatnya).', tnow(t));
      Object.assign(conv, { form: null, mode: 'bot', botStartedAt: tnow(t), needsAttention: false, attentionReason: null, attentionAt: null });
      if (t.lead) Object.assign(t.lead, { hotStage: 'Won', bookingId });
      scheduleFeedback(conv, { bookingId, now: tnow(t) });
      return this.testerView(phone);
    },
    /** Setara Acesio membuat jadwal: pesan konfirmasi jadwal (tanpa penilaian). */
    async testerScheduleConfirm(phone, { tanggal, jam = '10:00', layanan = '' } = {}) {
      const t = T(phone), S = settings.get(), conv = t.convs.get(phone);
      const day = tanggal || new Date(tnow(t) + 86400000 + 7 * 3600000).toISOString().slice(0, 10);
      const nama = conv.form?.values?.name || t.lead?.name || '';
      const vars = { nama, tanggal: day, jam, layanan };
      t.schedules.push({ id: ++schSeq, day, start_time: jam, end_time: '', customer: nama, services: layanan });
      const text = kindText('scheduleConfirm', vars, S);
      // Sama dengan aslinya: customer > 24 jam tidak chat -> template (bila diatur) atau chat ditandai Perlu perhatian.
      if (!windowOpen(conv, tnow(t))) {
        const A = agentCfg(S);
        if (A.scheduleTemplateName) {
          const r = await t.deps.sendTemplate(conv.jid, A.scheduleTemplateName, A.scheduleTemplateLanguage || 'id', scheduleTemplateParams(vars, S));
          conv.pendingSchedule = null;
          const m = t.convs.addMessage(conv, 'bot', text, tnow(t));
          Object.assign(m, { type: 'text', status: 'sent', waId: r.waId, replyKind: 'schedule_confirm', template: A.scheduleTemplateName, sender: 'app:acesio' });
          return { via: 'template', template: t.tpl.at(-1), message: m, extra: [], view: this.testerView(phone) };
        }
        if (A.scheduleRemindAdmin !== false) {
          const reason = scheduleMissedReason(vars);
          t.convs.addMessage(conv, 'system', reason, tnow(t));
          Object.assign(conv, { needsAttention: true, attentionReason: reason, attentionAt: tnow(t), pendingSchedule: { ...vars, at: tnow(t) } });
        } else t.convs.addMessage(conv, 'system', 'Konfirmasi jadwal tidak terkirim: customer sudah lebih dari 24 jam tidak chat (pengingat admin dimatikan di Pengaturan, jadi chat tidak ditandai).', tnow(t));
        return { via: 'blocked', reminded: A.scheduleRemindAdmin !== false, view: this.testerView(phone) };
      }
      const r = await deliver({ jid: conv.jid, text, send: t.deps.send });
      conv.pendingSchedule = null;
      const m = t.convs.addMessage(conv, 'bot', r.stored, tnow(t));
      Object.assign(m, { type: 'text', status: 'sent', waId: r.waId, replyKind: 'schedule_confirm', sender: 'app:acesio' });
      const extra = [];
      await sendExtraParts({
        jid: conv.jid, parts: scheduleExtras({ nama, tanggal: day, jam, layanan }, S), send: t.deps.send, sendButtons: t.deps.sendButtons, sendList: t.deps.sendList,
        store: (x, part) => {
          const em = t.convs.addMessage(conv, 'bot', x ? x.stored : numberedText(part.text, part.choice), tnow(t));
          Object.assign(em, { type: 'text', status: x ? 'sent' : 'failed', waId: x?.waId, replyKind: 'schedule_confirm_extra' }, x?.shown || {});
          if (x && part.choice) rememberChoice(conv, part.choice, 'schedule', tnow(t));
          extra.push(em);
        },
      });
      return { via: 'text', message: m, extra, view: this.testerView(phone) };
    },
    /** Setara menu titik tiga -> Kirim pengingat jadwal: hanya untuk jadwal yang ada di "Acesio" (jadwal simulasi). */
    async testerReminder(phone, scheduleId) {
      const t = T(phone), S = settings.get(), A = agentCfg(S), conv = t.convs.get(phone);
      const sch = upcoming(t).find((s) => s.id === Number(scheduleId));
      if (!sch) throw err('NO_SCHEDULE', 'Belum ada jadwal di Acesio untuk nomor ini. Pengingat hanya bisa dikirim untuk jadwal yang sudah dibuat/diterima di Acesio: simulasikan jadwal dibuat dulu.');
      const vars = { nama: sch.customer || '', tanggal: sch.day, jam: sch.start_time, layanan: sch.services };
      const text = kindText('scheduleConfirm', vars, S);
      let r, via = 'text';
      if (windowOpen(conv, tnow(t))) r = await t.deps.send(conv.jid, text);
      else {
        if (!A.scheduleTemplateName) throw err('NO_TEMPLATE', 'Customer sudah lebih dari 24 jam tidak chat, jadi pengingat hanya bisa dikirim lewat template. Isi nama template di Pengaturan → Agen CRM → Konfirmasi jadwal.');
        r = await t.deps.sendTemplate(conv.jid, A.scheduleTemplateName, A.scheduleTemplateLanguage || 'id', scheduleTemplateParams(vars, S));
        via = 'template';
      }
      const m = t.convs.addMessage(conv, 'admin', text, tnow(t));
      Object.assign(m, { type: 'text', status: 'sent', waId: r.waId, sender: 'Admin (uji)', replyKind: 'schedule_reminder', scheduleId: sch.id, ...(via === 'template' ? { template: A.scheduleTemplateName } : {}) });
      conv.pendingSchedule = null;
      if (/^Konfirmasi jadwal/.test(conv.attentionReason || '')) Object.assign(conv, { needsAttention: false, attentionReason: null, attentionAt: null });
      return { via, template: via === 'template' ? t.tpl.at(-1) : null, message: m, view: this.testerView(phone) };
    },
    /** Setara tombol Kirim invoice di Percakapan Masuk, ke nomor uji ini. */
    async testerInvoice(phone, body = {}) {
      const t = T(phone), S = settings.get(), inv = S.invoice || {}, conv = t.convs.get(phone);
      const { fields, error } = cleanInvoice(body, inv);
      if (error) throw err('BAD_INVOICE', error);
      const text = renderInvoice(fields, inv);
      let r, via = 'text';
      if (windowOpen(conv, tnow(t))) r = await t.deps.send(conv.jid, text);
      else {
        if (!inv.templateName) throw err('NO_TEMPLATE', 'Customer belum chat dalam 24 jam terakhir, jadi wajib memakai template. Isi nama template invoice di Pengaturan → Pesan bot.');
        r = await t.deps.sendTemplate(conv.jid, inv.templateName, inv.templateLanguage, templateParameter(fields, inv));
        via = 'template';
      }
      const m = t.convs.addMessage(conv, 'admin', text, tnow(t));
      Object.assign(m, { type: 'text', status: 'sent', waId: r.waId, sender: 'Admin (uji)', invoice: { number: fields.number, amount: fields.amount, url: fields.url }, ...(via === 'template' ? { template: inv.templateName } : {}) });
      return { via, template: via === 'template' ? t.tpl.at(-1) : null, message: m, view: this.testerView(phone) };
    },
    async testerPhoneReply(phone, text) {
      const t = T(phone);
      return run(t, envelope(t, { text, fromMe: true, fromPhone: true }));
    },
  };
}

const def = createTester();
export const { testerView, testerSend, testerReset, testerMode, testerAdvance, testerPhoneReply, testerTransactionDone } = def;
export const testerScheduleConfirm = (...a) => def.testerScheduleConfirm(...a);
export const testerBookingForm = (...a) => def.testerBookingForm(...a);
export const testerReminder = (...a) => def.testerReminder(...a);
export const testerInvoice = (...a) => def.testerInvoice(...a);
export const testerFinishPaid = (...a) => def.testerFinishPaid(...a);