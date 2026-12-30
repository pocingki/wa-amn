// Kirim pengingat jadwal dari Percakapan Masuk (menu titik tiga): POST /api/reminder/schedule.
// Isi pesan = teks konfirmasi jadwal di Pengaturan > Agen CRM. Dalam 24 jam -> pesan biasa; di luar itu -> template
// konfirmasi jadwal (bila diatur). Terkirim -> tanda "Perlu perhatian" karena konfirmasi gagal ikut dibersihkan.
import * as C from '../conversations.js';
import * as settings from '../settings.js';
import { agentCfg } from '../crm-agent.js';
import { kindText, scheduleTemplateParams } from './v1.js';
import { windowOpen } from '../../public/assets/js/invoice.js';
import { canonPhone } from './invoice.js';

const one = (v, max) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const wa = async (ctx) => (ctx.sendText && ctx.sendTemplate ? ctx : await import('../whatsapp.js'));
const isWindowErr = (e) => e?.code === 'WINDOW_CLOSED' || e?.kind === 'window_closed' || e?.cause?.kind === 'window_closed';

export async function handle(req, res, url, ctx) {
  if (url.pathname !== '/api/reminder/schedule' || req.method !== 'POST') return false;
  const fail = (code, msg, extra = {}) => (ctx.sendJSON(res, code, { error: msg, ...extra }), true);
  const now = ctx.now ? ctx.now() : Date.now();
  const b = await ctx.readBody(req);
  const conv = C.get(canonPhone(b.phone));
  if (!conv) return fail(404, 'Percakapan tidak ditemukan');

  const vars = { nama: one(b.nama, 80), tanggal: one(b.tanggal, 40), jam: one(b.jam, 20), layanan: one(b.layanan, 80) };
  if (!vars.tanggal || !vars.jam) return fail(400, 'Isi tanggal dan jam jadwal.');
  const S = settings.get();
  const A = agentCfg(S);
  const text = kindText('scheduleConfirm', vars, S);
  if (!text) return fail(400, 'Isi pesan konfirmasi jadwal masih kosong (Pengaturan → Agen CRM).');

  const api = await wa(ctx);
  let r, via = '';
  if (windowOpen(conv, now)) {
    try { r = await api.sendText(conv.jid, text); via = 'text'; } catch (e) {
      if (!isWindowErr(e)) return fail(502, e?.message || 'Gagal mengirim pesan.');
    }
  }
  if (!via) {
    if (!A.scheduleTemplateName) {
      return fail(409, 'Customer sudah lebih dari 24 jam tidak chat, jadi pengingat hanya bisa dikirim lewat template. Isi nama template di Pengaturan → Agen CRM → Konfirmasi jadwal, atau hubungi customer dari HP lalu kirim lagi setelah customer membalas.', { code: 'NO_TEMPLATE' });
    }
    try {
      r = await api.sendTemplate(conv.jid, A.scheduleTemplateName, A.scheduleTemplateLanguage || 'id', scheduleTemplateParams(vars, S));
      via = 'template';
    } catch (e) {
      return fail(502, `${e?.message || 'Gagal mengirim template.'} Pastikan template "${A.scheduleTemplateName}" sudah disetujui Meta dan isiannya sesuai.`);
    }
  }

  const message = C.addMessage(conv, 'admin', text, now, {
    type: 'text', sender: ctx.user?.name || 'Admin', status: 'sent', waId: r?.waId, replyKind: 'schedule_reminder',
    ...(via === 'template' ? { template: A.scheduleTemplateName } : {}),
  });
  conv.adminLastAt = now;
  conv.pendingSchedule = null;
  if (/^Konfirmasi jadwal/.test(conv.attentionReason || '')) { conv.needsAttention = false; conv.attentionReason = null; conv.attentionAt = null; }
  C.save();
  ctx.audit('conversation.schedule-reminder', { phone: conv.phone, via });
  ctx.sendJSON(res, 200, { phone: conv.phone, via, message });
  return true;
}
