// API kirim invoice Jurnal (/api/invoice/*): ke chat yang ada maupun ke nomor yang belum pernah chat.
// Dalam 24 jam sejak pesan terakhir customer -> teks biasa (gratis). Di luar itu / nomor baru -> template Watzap.
// Pesan yang terkirim selalu dicatat di riwayat percakapan (chat baru dibuat bila belum ada).
import * as C from '../conversations.js';
import * as leadStore from '../store.js';
import * as settings from '../settings.js';
import { cleanInvoice, renderInvoice, templateParameter, windowOpen, lastCustomerAt } from '../../public/assets/js/invoice.js';

/** Nomor: hanya angka; awalan 00 dibuang; 0 lokal -> 62; "620..." -> "62..."; 8-15 angka, selain itu ''. */
export function canonPhone(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('0')) d = '62' + d.slice(1);
  else if (d.startsWith('620')) d = '62' + d.slice(3);
  return d.length >= 8 && d.length <= 15 ? d : '';
}

const wa = async (ctx) => (ctx.sendText && ctx.sendTemplate ? ctx : await import('../whatsapp.js'));
const isWindowErr = (e) => e?.code === 'WINDOW_CLOSED' || e?.kind === 'window_closed' || e?.cause?.kind === 'window_closed';

export async function handle(req, res, url, ctx) {
  const p = url.pathname, m = req.method;
  if (!p.startsWith('/api/invoice/')) return false;
  const ok = (b) => (ctx.sendJSON(res, 200, b), true);
  const fail = (code, msg, extra = {}) => (ctx.sendJSON(res, code, { error: msg, ...extra }), true);
  const now = ctx.now ? ctx.now() : Date.now();

  // Cek nomor: chat sudah ada? jendela 24 jam terbuka? -> dipakai pratinjau "dikirim sebagai teks / template".
  if (p === '/api/invoice/check' && m === 'GET') {
    const phone = canonPhone(url.searchParams.get('phone'));
    if (!phone) return fail(400, 'Nomor WhatsApp tidak valid (8-15 angka).');
    const conv = C.get(phone);
    const inv = settings.get().invoice || {};
    return ok({
      phone, exists: !!conv, name: conv?.name || '', windowOpen: !!conv && windowOpen(conv, now),
      lastCustomerAt: conv ? lastCustomerAt(conv) || null : null, templateReady: !!inv.templateName,
    });
  }

  if (p === '/api/invoice/send' && m === 'POST') {
    const b = await ctx.readBody(req);
    const phone = canonPhone(b.phone);
    if (!phone) return fail(400, 'Nomor WhatsApp tidak valid (8-15 angka).');
    const inv = settings.get().invoice || {};
    const { fields, error } = cleanInvoice(b, inv);
    if (error) return fail(400, error);

    let conv = C.get(phone);
    const jid = conv?.jid || `${phone}@s.whatsapp.net`;
    const text = renderInvoice(fields, inv);
    const api = await wa(ctx);
    let r, via = '';
    if (conv && windowOpen(conv, now)) {
      try { r = await api.sendText(jid, text); via = 'text'; } catch (e) {
        if (!isWindowErr(e)) return fail(502, e?.message || 'Gagal mengirim pesan.');
      }
    }
    if (!via) {
      if (!inv.templateName) {
        return fail(409, 'Customer belum chat dalam 24 jam terakhir, jadi wajib memakai template. Isi nama template invoice di Pengaturan → Pesan bot.', { code: 'NO_TEMPLATE' });
      }
      try {
        r = await api.sendTemplate(jid, inv.templateName, inv.templateLanguage, templateParameter(fields, inv));
        via = 'template';
      } catch (e) {
        return fail(502, `${e?.message || 'Gagal mengirim template.'} Pastikan template "${inv.templateName}" sudah disetujui Meta dan kolomnya sesuai.`);
      }
    }

    if (!conv) {
      conv = C.getOrCreate(phone, jid, fields.name).conv;
      conv.openingSent = true; // customer membalas invoice -> jangan dikirimi pesan pembuka bot
      conv.mode = 'admin';
      conv.adminLastAt = now;
    }
    const message = C.addMessage(conv, 'admin', text, now, {
      type: 'text', sender: ctx.user?.name || 'Admin', status: 'sent', waId: r?.waId,
      invoice: { number: fields.number, amount: fields.amount, url: fields.url },
      ...(via === 'template' ? { template: inv.templateName } : {}),
    });
    conv.adminLastAt = now;
    const lead = leadStore.findByPhone(conv.phone) || (conv.lid && leadStore.findByLid?.(conv.lid));
    if (lead) leadStore.update(lead.id, { lastReplyAt: now });
    C.save();
    ctx.audit('conversation.invoice', { phone: conv.phone, via, number: fields.number });
    return ok({ phone: conv.phone, via, message });
  }
  return false;
}
