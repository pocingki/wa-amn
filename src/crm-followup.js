// Pesan otomatis agen CRM setelah formulir lengkap: pengingat booking H-1 dan hari H untuk customer yang DP-nya
// lunas (tahap Won), sesuai tanggal/jam booking di data lead. Follow up DP otomatis sudah dihapus: setelah customer
// setuju S&K, chat dipegang admin sepenuhnya.
// API resmi (Watzap/Convia): pesan bebas hanya boleh dalam 24 jam sejak pesan terakhir customer. Di luar itu:
//  - pengingat H-1 dikirim lewat template Watzap bila template "reminderH1" diatur di Pengaturan (berbayar per pesan);
//  - selain itu TIDAK dikirim; percakapan ditandai "perlu perhatian" agar admin menindaklanjuti.
import { agentCfg } from './crm-agent.js';
import { fill } from './bot-plan.js';
import { templateOf, buildParameter, templateNote } from './wa-templates.js';

const WINDOW_MS = 23.5 * 3600_000; // sisakan margin 30 menit dari batas 24 jam
const DAY_MS = 86_400_000;

const lastCustomerAt = (conv) => {
  let t = 0;
  for (const m of conv.messages || []) if (m.by === 'customer' && m.type !== 'reaction' && m.type !== 'system') t = Math.max(t, m.ts || 0);
  return t;
};
// Semua koneksi yang tersisa adalah API resmi, jadi batas 24 jam selalu berlaku.
const outsideWindow = (conv, S, now) => now - lastCustomerAt(conv) > WINDOW_MS;

const dayStart = (ymd) => Date.parse(`${ymd}T00:00:00+07:00`);
const hm = (s) => { const [h, m] = String(s).split(':').map(Number); return (h * 60 + m) * 60_000; };
const longDay = (ymd) => new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' }).format(new Date(dayStart(ymd) + 12 * 3600_000));

/** Pengingat booking H-1 dan hari H: [{ conv, kind:'h1'|'h0', text, blocked, day }]. Murni. */
export function dueReminders({ convs, findLead, S, now }) {
  const A = agentCfg(S);
  const out = [];
  if (!A.enabled || !A.remindersEnabled) return out;
  for (const conv of convs) {
    const lead = findLead(conv);
    if (!lead || lead.hotStage !== 'Won' || lead.blocked || lead.acesioDecision === 'rejected') continue;
    const day = String(lead.data?.booking_day || ''), time = String(lead.data?.booking_time || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time) || Number.isNaN(dayStart(day))) continue;
    const r = conv.reminders && conv.reminders.day === day ? conv.reminders : {}; // tanggal booking diubah -> pengingat dihitung ulang
    const d0 = dayStart(day), start = d0 + hm(time);
    const kinds = [];
    if (!r.h1 && now >= d0 - DAY_MS + hm(A.reminderH1Time) && now < d0) kinds.push('h1');
    if (!r.h0 && now >= d0 + hm(A.reminderH0Time) && now < start) kinds.push('h0');
    for (const kind of kinds) {
      const tpl = kind === 'h1' ? A.reminderH1Message : A.reminderH0Message;
      const layanan = String(lead.data?.booking_services || '').trim() || 'layanan';
      const text = fill(tpl, conv, S)
        .replace(/\{tanggal\}/gi, longDay(day)).replace(/\{jam\}/gi, time)
        .replace(/\{layanan\}/gi, layanan);
      const outside = outsideWindow(conv, S, now);
      const wt = kind === 'h1' && outside ? templateOf(S, 'reminderH1') : null;
      const template = wt ? { name: wt.name, language: wt.language, parameter: buildParameter(wt, { nama: lead.name || conv.name || 'Kak', tanggal: longDay(day), jam: time, layanan, klinik: S.brandName || '', admin: S.adminName || '' }), tpl: wt } : null;
      out.push({ conv, kind, text, day, template, blocked: outside && !template ? 'convia_window' : null });
    }
  }
  return out;
}

export function createRunner({ convs, findLead, getSettings, send, sendTemplate, now = Date.now, emit = () => {}, log = () => {} }) {
  let timer = null;
  const mark = (it, t) => {
    const c = it.conv;
    { c.reminders = { ...(c.reminders && c.reminders.day === it.day ? c.reminders : { day: it.day }), [it.kind]: t }; }
  };
  async function tick() {
    const S = getSettings();
    const all = typeof convs.peekAll === 'function' ? convs.peekAll() : convs._all(); // baca saja; yang diubah disimpan lewat save(c)
    const items = [...dueReminders({ convs: all, findLead, S, now: now() })];
    for (const it of items) {
      const c = it.conv;
      const label = it.kind === 'h1' ? 'Pengingat booking H-1' : 'Pengingat booking hari H';
      if (it.blocked) {
        // Tandai sekali saja; tahap ini dilewati supaya tidak diulang tiap menit.
        mark(it, now());
        c.needsAttention = true;
        c.attentionReason = `${label} tidak dikirim: lewat 24 jam (batas WhatsApp resmi). Hubungi customer secara manual.`;
        c.attentionAt = now();
        emit('conversation:attention', { phone: c.phone, reason: c.attentionReason });
        convs.save(c);
        continue;
      }
      try {
        let waId, shown = it.text;
        if (it.template) {
          if (typeof sendTemplate !== 'function') throw Object.assign(new Error('sendTemplate tidak tersedia'), { name: 'NoTemplate' });
          ({ waId } = await sendTemplate(c.jid, it.template.name, it.template.language, it.template.parameter));
          shown = templateNote(it.template.tpl, it.template.parameter);
        } else ({ waId } = await send(c.jid, it.text));
        const m = convs.addMessage(c, 'bot', shown, now());
        Object.assign(m, { type: 'text', status: 'sent', waId, replyKind: 'reminder', ...(it.template ? { template: it.template.name } : {}) });
        mark(it, now());
        convs.save(c);
        emit('message:new', { phone: c.phone, by: 'bot', type: 'text' });
      } catch (e) {
        log(`${label} gagal:`, e?.name || 'galat'); // dicoba lagi pada tick berikutnya
      }
    }
  }
  return {
    tick,
    start(ms = 60_000) { if (!timer) { timer = setInterval(() => tick().catch(() => {}), ms); timer.unref?.(); } },
    stop() { clearInterval(timer); timer = null; },
  };
}
