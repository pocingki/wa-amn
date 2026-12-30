// Agen CRM: saat lead Hot, bot memegang kendali dan meminta customer mengisi formulir data (kolom dari Acesio).
// Alur: formulir lengkap -> ringkasan booking + S&K dengan tombol [Saya Setuju] [Ubah Data]
//       -> customer setuju -> pesan DP dikirim dan chat langsung dialihkan ke admin.
// Admin menutup sesi dengan "Selesaikan percakapan" (sudah bayar DP -> Calon Customer, diajukan ke Acesio; atau tidak jadi).
// Fungsi step() murni terhadap conv; satu-satunya I/O (ambil formulir Acesio) diinjeksi lewat d.acesioForm.
import { randomUUID } from 'node:crypto';
import { FORM_IDS, BOOKING_IDS, parseReply, formMessage, remainingMessage, monthLabel, withHints, templateFields } from './crm-form.js';
import { applyReplyEffect, fill } from './bot-plan.js';
import { FEEDBACK_DEFAULTS } from './feedback-chat.js';

export const TERMS_MAX = 700; // teks S&K + ringkasan + petunjuk harus muat di satu pesan bertombol (batas WhatsApp 1024)
export const TERMS_BUTTONS = [{ id: 'sk_setuju', title: 'Saya Setuju' }, { id: 'sk_ubah', title: 'Ubah Data' }];
const DEFAULT_DP = 'Untuk reservasi jadwal pelayanan, kakak diwajibkan membayarkan down payment (DP) Rp 50.000,- ke rekening\nBRI : 112101000674567\nAn PT. ACESIO TERAPI INDONESIA\n\nJadwal dikonfirmasi setelah bukti pembayaran DP dikirimkan';
export const SCHEDULE_DEFAULT = 'Halo Kak {nama}, jadwal terapi Kakak di {klinik} sudah dibuat: {tanggal} pukul {jam} WIB.\nMohon datang 10 menit lebih awal agar durasi terapi tidak berkurang.';
// Bawaan sebelum penilaian lewat chat (masih memuat link Kritik & Saran): dimigrasikan ke bawaan baru saat dimuat.
export const OLD_SCHEDULE_DEFAULT = 'Halo Kak {nama}, jadwal terapi Kakak di {klinik} sudah dibuat: {tanggal} pukul {jam} WIB.\nMohon datang 10 menit lebih awal agar durasi terapi tidak berkurang.\n\nKami juga ingin mendengar kritik & saran Kakak tentang pelayanan kami: {link}\n\nTerima kasih.';

export { BOOKING_TRIGGERS, TRIGGERS_MAX, bookingIntent } from './booking-intent.js';
import { BOOKING_TRIGGERS, bookingIntent } from './booking-intent.js';

export const AGREED_DEFAULT = 'Terima kasih Kak {nama}, data dan persetujuan S&K sudah kami terima. Silakan kirim bukti transfer DP bila sudah membayar. Admin kami akan mengecek pembayaran dan mengonfirmasi jadwal Kakak.';
// Info DP sudah tertulis di pengantar formulir? Maka tidak dikirim ulang sebagai pesan terpisah.
export const introHasDp = (intro) => /\bdp\b|down ?payment|uang muka/i.test(String(intro || ''));

export const AGENT_DEFAULTS = {
  enabled: false,
  bookingTriggers: BOOKING_TRIGGERS, // customer menyatakan mau terapi/booking -> formulir dimulai (selain lead Hot)
  askBooking: true, // tanyakan layanan, tanggal, dan jam booking di formulir
  autoSubmit: true, // saat DP ditandai lunas (Won), data otomatis diajukan ke Acesio
  formIntro: 'Agar booking Anda bisa kami proses, mohon lengkapi data berikut. Salin lalu isi di sebelah titik dua:',
  // S&K wajib (tanpa saklar), disetujui setiap booking. Versi naik otomatis setiap teks diubah.
  termsText: '',
  termsVersion: 0,
  termsUpdatedAt: 0,
  // Dikirim tepat setelah customer setuju S&K; chat lalu dialihkan ke admin.
  dpAmount: '', // nominal DP, mis. "Rp 100.000" (kosong = tidak disebut)
  bankAccounts: '', // satu rekening per baris, mis. "BCA 1234567890 a.n. Klinik"
  dpMessage: DEFAULT_DP,
  // Dikirim setelah customer setuju S&K; chat lalu dialihkan ke admin untuk mengecek pembayaran DP.
  agreedMessage: AGREED_DEFAULT,
  // Dikirim saat admin Acesio membuat jadwal untuk Calon Customer (hanya dalam 24 jam sejak pesan terakhir customer).
  scheduleMessage: SCHEDULE_DEFAULT,
  // Konfirmasi tidak bisa dikirim karena customer > 24 jam tidak chat: tandai chat "Perlu perhatian" untuk admin,
  // dan (bila nama template diisi) coba kirim lewat template Watzap: {{1}} nama, {{2}} layanan, {{3}} tanggal, {{4}} jam.
  scheduleRemindAdmin: true,
  scheduleTemplateName: '',
  scheduleTemplateLanguage: 'id',
  // Penilaian lewat chat (di akhir percakapan booking, 30 menit setelah chat sepi): satu nilai 1-5, lalu kritik/saran.
  ratingQuestion: FEEDBACK_DEFAULTS.ratingQuestion,
  commentQuestion: FEEDBACK_DEFAULTS.commentQuestion,
  thanksMessage: FEEDBACK_DEFAULTS.thanksMessage,
};

export const agentCfg = (S) => ({ ...AGENT_DEFAULTS, ...(S?.crmAgent || {}) });
/** Teks info DP. {nominal} dan {rekening} diisi dari pengaturan; baris kosong akibat kolom kosong dirapikan. */
export function dpText(A, conv, S) {
  const rek = String(A.bankAccounts || '').trim();
  const t = String(A.dpMessage || '')
    .replace(/\{nominal\}/gi, A.dpAmount ? ` sebesar ${A.dpAmount}` : '')
    .replace(/\{rekening\}/gi, rek ? `Transfer ke:\n${rek}` : '');
  return fill(t, conv, S).replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
}

const closed = (lead) => !!(lead && (lead.hotStage === 'Won' || lead.hotStage === 'Lost'));

/** Perlu memulai formulir? Lead Hot, atau customer menyatakan mau terapi/booking; bot memegang kendali dan nomornya diketahui. */
export function shouldStart(conv, lead, S, text = '') {
  if (!canStart(conv, lead, S)) return false;
  return !!((lead && lead.status === 'Hot Leads') || bookingIntent(text, agentCfg(S).bookingTriggers));
}

/** Formulir boleh dimulai sekarang (tanpa melihat isi pesan)? Dipakai juga saat AI menandai niat booking ([BOOKING]). */
export function canStart(conv, lead, S) {
  return !!(agentCfg(S).enabled && !closed(lead) && !conv.form && conv.mode === 'bot' && conv.phoneKnown);
}

export async function begin(d, conv, lead, now) {
  const f = await d.acesioForm(conv.phone);
  const missing = [...f.missing];
  // Referensi tidak ditanyakan: asal customer = Sumber yang dideteksi otomatis.
  const A = agentCfg(d.settings?.get?.());
  // Formulir buatan admin di pengantar: dikirim apa adanya; yang ditanyakan = kolom di template itu saja.
  const tpl = templateFields(A.formIntro);
  let services = [];
  if (A.askBooking || tpl?.ids.some((id) => BOOKING_IDS.includes(id))) {
    if (!tpl) for (const id of BOOKING_IDS) if (!conv.data?.[id]) missing.push(id);
    try { services = (await d.acesioServices?.()) || []; } catch { services = []; }
  }
  const want = tpl ? tpl.ids.filter((id) => FORM_IDS.includes(id) && (BOOKING_IDS.includes(id) || missing.includes(id) || id === 'name' && !f.values.name))
    : missing.filter((id) => FORM_IDS.includes(id));
  conv.form = {
    services: services.slice(0, 40), template: tpl ? { extras: tpl.extras, lines: tpl.lines } : null, extra: {},
    stage: 'collecting', existing: f.exists, acesioOk: f.ok, missing: want,
    values: {}, known: f.values, asks: 0, startedAt: now, askedAt: null, completedAt: null,
    bookingId: randomUUID(), termsAsks: 0,
  };
  conv.form.asked = [...conv.form.missing]; // untuk "Ubah Data": kolom yang ditanyakan ulang
  return conv.form;
}

/**
 * Pesan pertama formulir: template admin apa adanya (atau pengantar + daftar kolom bawaan),
 * lalu info DP bila belum tertulis di pengantar. DP dikirim bersama formulir; setelah S&K tidak diulang.
 */
function firstAsk(A, conv, f, S, qris) {
  const text = f.template ? String(A.formIntro || '').trim() : withHints(hintsOf(f), () => formMessage(f.missing, A.formIntro));
  const out = [{ ...ask(conv, text), tpl: 'formIntro', image: qris && introHasDp(A.formIntro) ? 'qris' : null }];
  if (!introHasDp(A.formIntro)) out.push(dpReply(A, conv, S, qris));
  return out;
}
const dpReply = (A, conv, S, qris) => ({
  text: dpText(A, conv, S), kind: 'dp_info', image: qris ? 'qris' : null, tpl: 'dp', fill: (t) => dpText({ ...A, dpMessage: t }, conv, S),
  commit: (c) => { if (c.form) c.form.dpSentAt = Date.now(); },
});

const hintsOf = (f) => (f?.services?.length && f.services.length <= 12 ? { booking_services: ` (pilih: ${f.services.join(', ')})` } : {});

/** Cek slot (async, I/O) sebelum step(): kembalikan { day, info } bila tanggal+jam sudah diketahui, selain itu null. */
export async function checkSlots(d, { conv, msg, now }) {
  const f = conv.form;
  if (!f || f.stage !== 'collecting' || !f.missing.some((id) => BOOKING_IDS.includes(id))) return null;
  const r = parseReply(String(msg?.text || msg?.caption || ''), f.missing, now, { services: f.services });
  const day = r.values.booking_day || f.values.booking_day;
  const time = r.values.booking_time || f.values.booking_time;
  if (!day || !time || !d.acesioSlots) return null;
  let info = null;
  try { info = await d.acesioSlots(day); } catch { info = null; }
  return { day, time, info };
}

const ask = (conv, text) => ({
  text, kind: 'form_ask',
  commit: (c) => { c.form.askedAt = Date.now(); c.form.asks = (c.form.asks || 0) + 1; },
});

/**
 * Satu langkah formulir untuk pesan customer.
 * Mengembalikan { consumed, replies, patch?, referensi? }.
 *  consumed = pesan ini dijawab agen (balasan rencana biasa dibuang).
 */
export function step({ conv, msg, S, now, slots = null, qris = false }) {
  const A = agentCfg(S);
  const f = conv.form;
  if (f && f.stage === 'terms' && conv.mode === 'bot') return termsStep({ conv, msg, S, A, f, now, qris });
  if (!f || f.stage !== 'collecting' || conv.mode !== 'bot') return { consumed: false, replies: [] };
  const text = String(msg?.text || msg?.caption || '');
  // missing kosong = lengkap tetapi balasan penutup belum terkirim (gagal kirim): selesaikan sekarang.
  const r = f.askedAt && f.missing.length ? parseReply(text, f.missing, now, { services: f.services, extras: f.template?.extras }) : { values: {}, errors: {}, touched: false, extra: {} };
  Object.assign(f.extra || (f.extra = {}), r.extra || {});
  if (!r.touched && f.missing.length) {
    // Belum dijawab sebagai formulir: kirim formulir bila belum pernah terkirim; selain itu serahkan ke balasan biasa (mis. tanya DP).
    if (!f.askedAt) return { consumed: false, replies: firstAsk(A, conv, f, S, qris), append: true, started: true };
    return { consumed: false, replies: [] };
  }
  Object.assign(f.values, r.values);
  // Cek slot: tanggal+jam yang diminta harus tersedia di jadwal Acesio.
  if (f.values.booking_day && f.values.booking_time && slots && slots.day === f.values.booking_day && slots.time === f.values.booking_time) {
    if (!slots.info) f.slotUnchecked = true; // Acesio tidak terjangkau: diterima, admin memeriksa manual
    else {
      f.slotUnchecked = false;
      const free = slots.info.slots.filter((x) => x.available).map((x) => x.time);
      if (!free.includes(slots.time)) {
        const alt = free.slice(0, 6).join(', ');
        r.errors.booking_time = free.length
          ? `Jam ${slots.time} pada ${slots.day.split('-').reverse().join('/')} sudah penuh. Jam yang masih tersedia: ${alt}`
          : `Tanggal ${slots.day.split('-').reverse().join('/')} sudah penuh. Silakan pilih tanggal lain`;
        delete f.values.booking_time;
        if (!free.length) delete f.values.booking_day;
      }
    }
  }
  f.missing = FORM_IDS.filter((id) => (f.missing.includes(id) || id in r.errors) && !(id in f.values));
  const out = { consumed: true, replies: [] };
  if (r.values.referensi) out.referensi = r.values.referensi;
  if (f.missing.length) {
    out.replies.push(ask(conv, withHints(hintsOf(f), () => remainingMessage(f.missing, r.errors))));
    return out;
  }
  // Lengkap: nama dari formulir hanya menimpa nama kontak WA untuk customer BARU.
  const v = f.values;
  const patch = {};
  const data = {};
  for (const id of ['gender', 'birth_date', 'occupation', 'domicile', ...BOOKING_IDS]) if (v[id]) data[id] = v[id];
  if (!f.existing) {
    if (v.name) patch.name = v.name;
    data.month = monthLabel(now);
  } else if (f.known?.name) patch.name = f.known.name;
  out.patch = patch;
  out.data = data;
  const c0 = { ...conv, name: (!f.existing && v.name) || f.known?.name || conv.name };
  const done = (c) => {
    c.form.completedAt = now;
    if (!f.existing && v.name) c.name = v.name;
    c.data = { ...(c.data || {}), ...data, ...(f.extra || {}), ...(v.referensi ? { referensi: v.referensi } : {}) };
  };
  if (!String(A.termsText || '').trim()) {
    // S&K belum diatur: customer tidak ditahan dan tidak bisa melewati S&K diam-diam -> langsung ke admin.
    out.replies.push({
      text: fill(S?.handoverMessage || 'Terima kasih, data Anda sudah lengkap. Admin kami akan segera melanjutkan.', c0, S), kind: 'handover',
      commit: (c) => { done(c); c.form.stage = 'done'; c.form.dpState = 'admin'; applyReplyEffect(c, 'handover', undefined, now); },
    });
    out.attention = 'S&K belum diatur di Pengaturan > Agen CRM. Data booking lengkap: berikan S&K dan info DP secara manual';
    return out;
  }
  // Formulir dilewati (data sudah lengkap) atau info DP belum pernah terkirim: kirim info DP sebelum S&K.
  if (!f.dpSentAt && !(f.askedAt && introHasDp(A.formIntro))) out.replies.push(dpReply(A, c0, S, qris));
  const tr = termsReply(A, c0, f, S);
  out.replies.push({ ...tr, commit: (c) => { done(c); c.form.stage = 'terms'; tr.commit(c); } });
  if (f.slotUnchecked) out.attention = 'Formulir lengkap. Slot booking belum diverifikasi ke Acesio, cek jadwalnya';
  return out;
}

// ---------- S&K ----------
function longDay(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ''))) return String(ymd || '');
  const t = Date.parse(`${ymd}T12:00:00+07:00`);
  return Number.isNaN(t) ? ymd : new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' }).format(new Date(t));
}

/** Ringkasan booking untuk pesan S&K (dan disimpan bersama persetujuan). */
export function bookingSummary(conv, f) {
  const v = { ...(f?.known || {}), ...(conv?.data || {}), ...(f?.values || {}) };
  const rows = [['Nama', v.name || conv?.name || '']];
  if (v.booking_services) rows.push(['Layanan', v.booking_services]);
  if (v.booking_day) rows.push(['Tanggal', longDay(v.booking_day)]);
  if (v.booking_time) rows.push(['Jam', `${v.booking_time} WIB`]);
  for (const [k, x] of Object.entries(f?.extra || {})) if (!/whats ?app|no\.? ?(hp|wa|telp)/i.test(k)) rows.push([k, x]);
  return rows.filter(([, x]) => String(x).trim()).map(([k, x]) => `${k}: ${x}`).join('\n');
}

/** Pesan S&K: ringkasan + teks S&K + petunjuk (tombol, atau balas SETUJU bila tombol tidak tampil). */
export function termsText(A, conv, f) {
  const sum = bookingSummary(conv, f);
  const body = String(A.termsText || '').trim().slice(0, TERMS_MAX);
  return [sum ? `*Ringkasan booking*\n${sum}` : '', `*Syarat & Ketentuan*\n${body}`,
    'Tekan *Saya Setuju* bila menyetujui S&K di atas (atau balas SETUJU). Tekan *Ubah Data* bila ada data yang salah.']
    .filter(Boolean).join('\n\n');
}

function termsReply(A, conv, f, S) {
  return {
    text: termsText(A, conv, f), kind: 'terms', buttons: TERMS_BUTTONS, tpl: 'terms',
    commit: (c) => { c.form.termsAsks = (c.form.termsAsks || 0) + 1; c.form.termsSentAt = Date.now(); c.form.termsSummary = bookingSummary(c, c.form); },
  };
}

const answer = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const NEG = /\b(tidak|tdk|gak|ga|nggak|ngga|enggak|belum|blm|bukan)\b/;
/** "Saya Setuju" (tombol) atau ketikan setara: setuju / saya setuju / ok setuju / setuju semua. */
export function isAgree(text) {
  const t = answer(text);
  return t.length <= 40 && !NEG.test(t) && /^(ya |iya |ok |oke |baik )?(saya )?setuju( semua| s k| sk| dengan s k| syarat( dan| &)? ketentuan(nya)?)?( kak| ya| min)?$/.test(t);
}
export function isChange(text) {
  const t = answer(text);
  return t.length <= 40 && /^(saya )?(mau |ingin )?(ubah|ganti|edit|ralat|koreksi)( data( saya)?)?( kak| ya| min)?$/.test(t);
}

function termsStep({ conv, msg, S, A, f, now, qris }) {
  const text = String(msg?.text || msg?.caption || '');
  if (isAgree(text)) {
    const rec = {
      version: A.termsVersion || 1, text: String(A.termsText || '').trim(), summary: f.termsSummary || bookingSummary(conv, f),
      at: now, via: answer(text) === 'saya setuju' ? 'tombol' : 'balasan', bookingId: f.bookingId || null,
      // Bukti untuk Surat Persetujuan S&K di Acesio: isi balasan customer dan id pesan WhatsApp-nya.
      answer: text.trim().slice(0, 60), waId: String(msg?.waId || '').slice(0, 120),
    };
    return {
      consumed: true, terms: rec,
      replies: [{
        text: fill(A.agreedMessage || AGREED_DEFAULT, conv, S), kind: 'agreed',
        commit: (c) => { c.form.stage = 'done'; c.form.dpState = 'admin'; c.form.terms = rec; applyReplyEffect(c, 'handover', undefined, now); },
      }],
      attention: 'Customer sudah setuju S&K. Cek pembayaran DP (bukti transfer), lalu klik "Selesaikan percakapan"',
    };
  }
  if (isChange(text)) {
    const ids = (f.asked && f.asked.length ? f.asked : FORM_IDS).filter((id) => FORM_IDS.includes(id));
    return {
      consumed: true,
      replies: [{
        text: f.template?.lines?.length ? `Baik, silakan kirim ulang data Anda dengan yang benar. Salin lalu isi di sebelah titik dua:\n\n${f.template.lines.join('\n')}`
          : withHints(hintsOf(f), () => formMessage(ids, 'Baik, silakan kirim ulang data Anda dengan yang benar. Salin lalu isi di sebelah titik dua:')), kind: 'form_ask',
        commit: (c) => { Object.assign(c.form, { stage: 'collecting', missing: [...ids], values: {}, extra: {}, askedAt: Date.now(), termsAsks: 0, slotUnchecked: false }); },
      }],
    };
  }
  // Pesan lain (mis. pertanyaan): dijawab seperti biasa, lalu S&K diingatkan lagi (maksimal 3 kali per booking).
  return { consumed: false, replies: (f.termsAsks || 0) < 3 ? [termsReply(A, conv, f, S)] : [], append: true };
}

/**
 * Keadaan booking di percakapan (menentukan pilihan "Selesaikan percakapan"):
 *  'agreed' = customer sudah setuju S&K untuk booking ini (tinggal cek DP) -> Sudah bayar DP / Tidak jadi
 *  'progress' = formulir booking sedang berjalan / belum setuju S&K -> Tidak jadi / Selesai
 *  'none' = tidak ada booking (chat biasa) -> hanya Selesai (kembali ke bot, tanpa mengubah lead)
 */
export function bookingState(conv) {
  const f = conv?.form;
  if (!f) return 'none';
  if (f.stage === 'done' && f.bookingId && f.terms && f.terms.bookingId === f.bookingId) return 'agreed';
  return 'progress';
}
