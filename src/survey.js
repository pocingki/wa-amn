// Terima kasih + survei setelah kunjungan (satu pesan).
// Alur: kunjungan tercatat di Acesio (approve) -> dijadwalkan visitAt + delayHours (bawaan 12 jam).
//  - Jam tenang quietStartHour..quietEndHour (bawaan 21.00-08.00 WIB): ditunda ke quietEndHour.
//  - Tidak pernah dikirim lebih dari maxHours (bawaan 24 jam) setelah kunjungan: lewat -> dibatalkan.
//  - Dalam 24 jam sejak pesan terakhir customer -> pesan biasa (gratis); di luar itu -> template Watzap "survey".
// Jawaban: kondisi 1-4 (1 jauh lebih baik, 2 lebih baik, 3 sama saja, 4 memburuk) dan kepuasan 1-5 (5 sangat puas).
// Jawaban buruk (kondisi >= badConditionMin atau kepuasan <= badSatisfactionMax) -> ditandai untuk admin.
import { templateOf, buildParameter, templateNote } from './wa-templates.js';

const HOUR = 3600_000;
const WINDOW_MS = 23.5 * HOUR;
export const ANSWER_WINDOW_MS = 72 * HOUR; // jawaban survei diterima sampai 3 hari setelah terkirim

export const SURVEY_DEFAULTS = {
  enabled: false,
  delayHours: 12,
  quietStartHour: 21,
  quietEndHour: 8,
  maxHours: 24,
  message: 'Halo {nama}, terima kasih sudah berkunjung ke {klinik}. Bantu kami dengan 2 jawaban singkat ya:\n'
    + '1) Bagaimana kondisi Anda sekarang? (1 = jauh lebih baik, 2 = lebih baik, 3 = sama saja, 4 = memburuk)\n'
    + '2) Seberapa puas dengan layanan kami? (1 = sangat tidak puas ... 5 = sangat puas)\n'
    + 'Balas dengan dua angka, contoh: 2 5',
  thanksMessage: 'Terima kasih atas jawabannya, {nama}. Masukan Anda sangat berarti bagi kami.',
  badMessage: 'Terima kasih atas jawabannya, {nama}. Mohon maaf atas ketidaknyamanannya, admin kami akan segera menghubungi Anda.',
  badConditionMin: 3,
  badSatisfactionMax: 2,
};

const fail = (msg) => Object.assign(new Error(msg), { code: 'VALIDATION' });
const int = (v, min, max, label) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw fail(`${label} harus bilangan bulat ${min}-${max}.`);
  return n;
};

export function sanitizeSurvey(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw fail('Pengaturan survei tidak valid.');
  const o = {};
  if ('enabled' in x) o.enabled = !!x.enabled;
  if ('delayHours' in x) o.delayHours = int(x.delayHours, 1, 23, 'Jeda survei (jam)');
  if ('quietStartHour' in x) o.quietStartHour = int(x.quietStartHour, 0, 23, 'Awal jam tenang');
  if ('quietEndHour' in x) o.quietEndHour = int(x.quietEndHour, 0, 23, 'Akhir jam tenang');
  if ('maxHours' in x) o.maxHours = int(x.maxHours, 2, 24, 'Batas kirim survei (jam)');
  if ('badConditionMin' in x) o.badConditionMin = int(x.badConditionMin, 1, 4, 'Batas kondisi buruk');
  if ('badSatisfactionMax' in x) o.badSatisfactionMax = int(x.badSatisfactionMax, 1, 5, 'Batas kepuasan buruk');
  for (const k of ['message', 'thanksMessage', 'badMessage']) {
    if (!(k in x)) continue;
    const v = String(x[k] ?? '').trim().slice(0, 1000);
    o[k] = v || SURVEY_DEFAULTS[k];
  }
  return o;
}

export const surveyCfg = (S) => ({ ...SURVEY_DEFAULTS, ...(S?.survey || {}) });

// Jam lokal (WIB) dari timestamp.
const TZ_OFFSET = 7 * HOUR;
const localHour = (ms) => new Date(ms + TZ_OFFSET).getUTCHours();
const inQuiet = (ms, start, end) => {
  if (start === end) return false;
  const h = localHour(ms);
  return start > end ? h >= start || h < end : h >= start && h < end;
};
/** Waktu berikutnya tepat pukul `hour`:00 WIB setelah ms. */
function nextLocalHour(ms, hour) {
  const d = new Date(ms + TZ_OFFSET);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour) - TZ_OFFSET;
  if (t <= ms) t += 24 * HOUR;
  return t;
}

/** Jadwal kirim survei. -> { dueAt, deadline } ; dueAt null bila tidak mungkin dikirim sebelum batas. */
export function scheduleFor(visitAt, S) {
  const c = surveyCfg(S);
  const deadline = visitAt + c.maxHours * HOUR;
  let due = visitAt + c.delayHours * HOUR;
  if (inQuiet(due, c.quietStartHour, c.quietEndHour)) due = nextLocalHour(due, c.quietEndHour);
  return { dueAt: due <= deadline ? due : null, deadline };
}

/** Rencana survei untuk kunjungan baru. Murni. */
export function planSurvey(lead, visitAt, S, now = Date.now()) {
  const { dueAt, deadline } = scheduleFor(visitAt, S);
  const base = { visitAt, deadline, createdAt: now };
  if (!dueAt) return { ...base, status: 'cancelled', reason: 'Jadwal jatuh di luar batas 24 jam setelah kunjungan' };
  if (now > deadline) return { ...base, status: 'cancelled', reason: 'Kunjungan tercatat lebih dari 24 jam yang lalu' };
  return { ...base, status: 'scheduled', dueAt };
}

/**
 * Baca jawaban survei. -> { condition, satisfaction } atau null.
 * Diterima: "2 5", "2,5", "2/5", "25", "kondisi 2 kepuasan 5", "puas 5 kondisi 2".
 */
export function parseAnswer(text) {
  const t = String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t || t.length > 120) return null;
  const lab = (re) => { const m = t.match(re); return m ? Number(m[1]) : null; };
  let condition = lab(/kondisi\D{0,12}([1-9])/);
  let satisfaction = lab(/(?:kepuasan|puas)\D{0,12}([1-9])/);
  if (condition == null || satisfaction == null) {
    let nums = (t.match(/\b\d{1,2}\b/g) || []).map(Number);
    if (nums.length === 1 && nums[0] >= 11) nums = [Math.floor(nums[0] / 10), nums[0] % 10]; // "25"
    if (/[a-z]{4,}/.test(t.replace(/kondisi|kepuasan|puas|nomor|no|jawab(an)?|saya|kak|min|ya|oke|ok/g, ''))) return null; // kalimat biasa, bukan jawaban
    if (nums.length !== 2) return null;
    if (condition == null) condition = nums[0];
    if (satisfaction == null) satisfaction = nums[1];
  }
  if (!(condition >= 1 && condition <= 4) || !(satisfaction >= 1 && satisfaction <= 5)) return null;
  return { condition, satisfaction };
}

export const isBad = (a, S) => {
  const c = surveyCfg(S);
  return a.condition >= c.badConditionMin || a.satisfaction <= c.badSatisfactionMax;
};

/** Survei yang menunggu jawaban dari lead ini? */
export const awaitingAnswer = (lead, now = Date.now()) =>
  !!(lead?.survey && lead.survey.status === 'sent' && lead.survey.sentAt && now - lead.survey.sentAt <= ANSWER_WINDOW_MS);

/** Catat jawaban. -> { patch, bad } */
export function recordAnswer(lead, answer, raw, S, now = Date.now()) {
  const bad = isBad(answer, S);
  const s = { ...lead.survey, status: 'answered', answeredAt: now, condition: answer.condition, satisfaction: answer.satisfaction, raw: String(raw).slice(0, 200), bad };
  const hist = [...(Array.isArray(lead.surveyHistory) ? lead.surveyHistory : []), { visitAt: s.visitAt, answeredAt: now, condition: s.condition, satisfaction: s.satisfaction, bad }].slice(-20);
  return { patch: { survey: s, surveyHistory: hist }, bad };
}

const lastCustomerAt = (conv) => {
  let t = 0;
  for (const m of conv?.messages || []) if (m.by === 'customer' && m.type !== 'reaction' && m.type !== 'system') t = Math.max(t, m.ts || 0);
  return t;
};
const fillVars = (t, v) => String(t || '').replace(/\{(\w+)\}/g, (w, k) => (k.toLowerCase() in v ? v[k.toLowerCase()] : w));

/**
 * Runner survei: tiap menit kirim survei yang jatuh tempo.
 * deps: { leads: {all, update}, convs: {get(phone), addMessage, save}, getSettings, sendText(jid,text), sendTemplate(jid,name,lang,param), emit, now, log }
 */
export function createSurveyRunner({ leads, convs, getSettings, sendText, sendTemplate, emit = () => {}, now = Date.now, log = () => {} }) {
  let timer = null;
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const S = getSettings();
      const c = surveyCfg(S);
      const t = now();
      for (const lead of leads.all()) {
        const s = lead.survey;
        if (!s || s.status !== 'scheduled' || lead.blocked) continue;
        if (t > s.deadline) { leads.update(lead.id, { survey: { ...s, status: 'cancelled', reason: 'Lewat 24 jam setelah kunjungan sebelum terkirim' } }); continue; }
        if (t < s.dueAt) continue;
        if (inQuiet(t, c.quietStartHour, c.quietEndHour)) continue; // mis. server mati lalu menyala di jam tenang
        if (!c.enabled) { leads.update(lead.id, { survey: { ...s, status: 'cancelled', reason: 'Survei dinonaktifkan di Pengaturan' } }); continue; }
        if (!lead.phone) { leads.update(lead.id, { survey: { ...s, status: 'cancelled', reason: 'Nomor WhatsApp belum diketahui' } }); continue; }
        const conv = convs.get(lead.phone);
        const jid = conv?.jid || `${lead.phone}@s.whatsapp.net`;
        const vars = { nama: lead.name || conv?.name || 'Kak', klinik: S.brandName || '', admin: S.adminName || '', tanggal: '', jam: '', layanan: '' };
        const inWindow = conv && t - lastCustomerAt(conv) <= WINDOW_MS;
        const tpl = templateOf(S, 'survey');
        let text, via, waId;
        try {
          if (inWindow) {
            text = fillVars(c.message, vars);
            ({ waId } = await sendText(jid, text));
            via = 'text';
          } else if (tpl && typeof sendTemplate === 'function') {
            const param = buildParameter(tpl, vars);
            ({ waId } = await sendTemplate(jid, tpl.name, tpl.language, param));
            text = templateNote(tpl, param);
            via = 'template';
          } else {
            leads.update(lead.id, { survey: { ...s, status: 'cancelled', reason: 'Di luar 24 jam dan template survei belum diatur' } });
            continue;
          }
        } catch (e) {
          log('kirim survei gagal:', e?.code || e?.kind || e?.name || 'galat'); // dicoba lagi tick berikutnya sampai batas 24 jam
          continue;
        }
        leads.update(lead.id, { survey: { ...s, status: 'sent', sentAt: t, via } });
        if (conv) {
          const m = convs.addMessage(conv, 'bot', text, t);
          Object.assign(m, { type: 'text', status: 'sent', waId, replyKind: 'survey' });
          convs.save(conv);
          emit('message:new', { phone: conv.phone, by: 'bot', type: 'text' });
        }
      }
    } finally {
      busy = false;
    }
  }
  return {
    tick,
    start(ms = 60_000) { if (!timer) { timer = setInterval(() => tick().catch(() => {}), ms); timer.unref?.(); } },
    stop() { clearInterval(timer); timer = null; },
  };
}
