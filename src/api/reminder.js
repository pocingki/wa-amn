// Kirim pengingat jadwal dari Percakapan Masuk (menu titik tiga).
//   GET  /api/reminder/schedules?phone=  -> jadwal mendatang customer di Acesio (untuk dipilih admin)
//   POST /api/reminder/schedule {phone, scheduleId}
// Hanya untuk jadwal yang SUDAH ADA di Acesio (status baru, hari ini atau setelahnya): data jadwal selalu diambil ulang
// dari Acesio, admin tidak mengetik tanggal/jam. Isi pesan = teks konfirmasi jadwal di Pengaturan > Agen CRM.
// Dalam 24 jam -> pesan biasa; di luar itu -> template konfirmasi jadwal (bila diatur).
import * as C from '../conversations.js';
import * as settings from '../settings.js';
import { agentCfg } from '../crm-agent.js';
import { fetchUpcomingSchedules } from '../acesio-booking.js';
import { kindText, scheduleTemplateParams } from './v1.js';
import { windowOpen } from '../../public/assets/js/invoice.js';
import { canonPhone } from './invoice.js';

const wa = async (ctx) => (ctx.sendText && ctx.sendTemplate ? ctx : await import('../whatsapp.js'));
const isWindowErr = (e) => e?.code === 'WINDOW_CLOSED' || e?.kind === 'window_closed' || e?.cause?.kind === 'window_closed';
const NOT_LINKED = 'Acesio belum disambungkan (Pengaturan → Integrasi), jadi jadwal tidak bisa dicek.';
const UNREACHABLE = 'Acesio tidak bisa dihubungi. Coba lagi sebentar lagi.';

export async function handle(req, res, url, ctx) {
  const p = url.pathname, m = req.method;
  if (p !== '/api/reminder/schedules' && p !== '/api/reminder/schedule') return false;
  const fail = (code, msg, extra = {}) => (ctx.sendJSON(res, code, { error: msg, ...extra }), true);
  const ok = (b) => (ctx.sendJSON(res, 200, b), true);
  const upcoming = ctx.fetchUpcomingSchedules || fetchUpcomingSchedules;
  const now = ctx.now ? ctx.now() : Date.now();

  if (p === '/api/reminder/schedules' && m === 'GET') {
    const conv = C.get(canonPhone(url.searchParams.get('phone')));
    if (!conv) return fail(404, 'Percakapan tidak ditemukan');
    const r = await upcoming(conv.phone);
    if (!r.configured) return fail(409, NOT_LINKED, { code: 'ACESIO_NOT_LINKED' });
    if (!r.schedules) return fail(503, UNREACHABLE, { code: 'ACESIO_UNREACHABLE' });
    const A = agentCfg(settings.get());
    return ok({ schedules: r.schedules, windowOpen: windowOpen(conv, now), templateName: A.scheduleTemplateName || '' });
  }
  if (p !== '/api/reminder/schedule' || m !== 'POST') return false;

  const b = await ctx.readBody(req);
  const conv = C.get(canonPhone(b.phone));
  if (!conv) return fail(404, 'Percakapan tidak ditemukan');
  const id = Number(b.scheduleId);
  if (!Number.isInteger(id) || id <= 0) return fail(400, 'Pilih jadwal dari Acesio.');
  const r = await upcoming(conv.phone);
  if (!r.configured) return fail(409, NOT_LINKED, { code: 'ACESIO_NOT_LINKED' });
  if (!r.schedules) return fail(503, UNREACHABLE, { code: 'ACESIO_UNREACHABLE' });
  const sch = r.schedules.find((s) => s.id === id);
  if (!sch) {
    return fail(409, 'Jadwal ini tidak ada di Acesio: belum dibuat/diterima, sudah lewat, atau dibatalkan. Pengingat hanya bisa dikirim untuk jadwal yang sudah ada di Acesio.', { code: 'NO_SCHEDULE' });
  }

  const vars = { nama: sch.customer || conv.name || '', tanggal: sch.day, jam: sch.start_time, layanan: sch.services };
  const S = settings.get();
  const A = agentCfg(S);
  const text = kindText('scheduleConfirm', vars, S);
  if (!text) return fail(400, 'Isi pesan konfirmasi jadwal masih kosong (Pengaturan → Agen CRM).');

  const api = await wa(ctx);
  let sent, via = '';
  if (windowOpen(conv, now)) {
    try { sent = await api.sendText(conv.jid, text); via = 'text'; } catch (e) {
      if (!isWindowErr(e)) return fail(502, e?.message || 'Gagal mengirim pesan.');
    }
  }
  if (!via) {
    if (!A.scheduleTemplateName) {
      return fail(409, 'Customer sudah lebih dari 24 jam tidak chat, jadi pengingat hanya bisa dikirim lewat template. Isi nama template di Pengaturan → Agen CRM → Konfirmasi jadwal, atau hubungi customer dari HP lalu kirim lagi setelah customer membalas.', { code: 'NO_TEMPLATE' });
    }
    try {
      sent = await api.sendTemplate(conv.jid, A.scheduleTemplateName, A.scheduleTemplateLanguage || 'id', scheduleTemplateParams(vars, S));
      via = 'template';
    } catch (e) {
      return fail(502, `${e?.message || 'Gagal mengirim template.'} Pastikan template "${A.scheduleTemplateName}" sudah disetujui Meta dan isiannya sesuai.`);
    }
  }

  const message = C.addMessage(conv, 'admin', text, now, {
    type: 'text', sender: ctx.user?.name || 'Admin', status: 'sent', waId: sent?.waId, replyKind: 'schedule_reminder', scheduleId: sch.id,
    ...(via === 'template' ? { template: A.scheduleTemplateName } : {}),
  });
  conv.adminLastAt = now;
  conv.pendingSchedule = null;
  if (/^Konfirmasi jadwal/.test(conv.attentionReason || '')) { conv.needsAttention = false; conv.attentionReason = null; conv.attentionAt = null; }
  C.save();
  ctx.audit('conversation.schedule-reminder', { phone: conv.phone, via, scheduleId: sch.id });
  return ok({ phone: conv.phone, via, message });
}
