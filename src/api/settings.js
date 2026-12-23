// /api/settings: baca/ubah pengaturan (versi + If-Match), riwayat, pemulihan.
// Memuat ai.* dan knowledge[] tetapi TIDAK PERNAH kunci API (hanya ai.hasKey boolean; kunci diurus /api/ai/key).
import * as settings from '../settings.js';

const META = new Set(['version', 'updatedAt', 'updatedBy']);
const isObj = (b) => b && typeof b === 'object' && !Array.isArray(b);

// If-Match: 3 / "3" / W/"3" -> 3; kosong -> null (tanpa pemeriksaan)
function ifMatch(req) {
  const h = String(req.headers?.['if-match'] ?? '').trim().replace(/^W\//, '').replace(/^"|"$/g, '');
  return h === '' ? null : Number(h);
}

export async function handle(req, res, url, ctx) {
  const p = url.pathname;
  const m = req.method;

  if (p === '/api/settings' && m === 'GET') {
    const view = settings.publicView(settings.get());
    if (ctx.user?.role !== 'admin') delete view.notify;
    ctx.sendJSON(res, 200, view);
    return true;
  }

  if (p === '/api/settings' && m === 'PUT') {
    if (!ctx.requireRole('admin')) return true;
    const body = await ctx.readBody(req);
    if (!isObj(body)) {
      ctx.sendJSON(res, 400, { error: 'Isi permintaan tidak valid.' });
      return true;
    }
    try {
      const before = settings.get().waProvider;
      const next = settings.update(body, { expectedVersion: ifMatch(req), by: ctx.user?.name });
      // audit: hanya nama kunci, tanpa nilai (token/webhook rahasia, persona/aturan/isi basis pengetahuan)
      const detail = { fields: Object.keys(body).filter((k) => k in settings.DEFAULTS && !META.has(k)), version: next.version };
      if (isObj(body.ai)) detail.aiFields = Object.keys(body.ai).filter((k) => k in settings.DEFAULTS.ai);
      if (Array.isArray(body.knowledge)) detail.knowledgeCount = next.knowledge.length;
      ctx.audit('settings.update', detail);
      const view = settings.publicView(next);
      if (next.waProvider !== before) view.restartRequired = true; // penyedia WA baru dipakai setelah restart
      ctx.sendJSON(res, 200, view);
    } catch (e) {
      if (e.code === 'CONFLICT') ctx.sendJSON(res, 409, { error: 'Pengaturan diubah orang lain, muat ulang.', current: settings.publicView(e.current) });
      else if (e.code === 'VALIDATION') ctx.sendJSON(res, 400, { error: e.message });
      else throw e;
    }
    return true;
  }

  // Uji kirim template Watzap ke SATU nomor (admin). Berbayar per pesan; hanya dari tombol "Kirim uji" di Pengaturan.
  if (p === '/api/settings/template-test' && m === 'POST') {
    if (!ctx.requireRole('admin')) return true;
    const body = await ctx.readBody(req);
    const { templateOf, buildParameter, TEMPLATE_KINDS } = await import('../wa-templates.js');
    const kind = isObj(body) ? String(body.kind || '') : '';
    const phone = isObj(body) ? String(body.phone ?? '').replace(/\D/g, '') : '';
    if (!TEMPLATE_KINDS.includes(kind)) { ctx.sendJSON(res, 400, { error: 'Jenis template tidak dikenal.' }); return true; }
    if (phone.length < 10 || phone.length > 15 || !phone.startsWith('62')) { ctx.sendJSON(res, 400, { error: 'Nomor uji harus format 62xxxxxxxxxx.' }); return true; }
    const S = settings.get();
    const tpl = templateOf(S, kind);
    if (!tpl) { ctx.sendJSON(res, 400, { error: 'Nama template belum diisi dan disimpan.' }); return true; }
    const sample = { nama: 'Uji', tanggal: 'Senin, 1 Januari 2027', jam: '10:00', layanan: 'Fisioterapi', klinik: S.brandName || 'Klinik', admin: S.adminName || 'Admin', link: 'https://contoh.id/f/uji' };
    const parameter = buildParameter(tpl, sample);
    try {
      const send = ctx.sendTemplate || (await import('../whatsapp.js')).sendTemplate;
      const r = await send(`${phone}@s.whatsapp.net`, tpl.name, tpl.language, parameter);
      ctx.audit('settings.template_test', { kind, template: tpl.name, ok: true });
      ctx.sendJSON(res, 200, { ok: true, waId: r?.waId || null, parameter });
    } catch (e) {
      ctx.audit('settings.template_test', { kind, template: tpl.name, ok: false, kode: e?.code || e?.kind || null });
      ctx.sendJSON(res, 502, { error: e?.message || 'Template gagal dikirim.', kind: e?.kind || e?.code || null, parameter });
    }
    return true;
  }

  if (p === '/api/settings/history' && m === 'GET') {
    if (!ctx.requireRole('admin')) return true;
    ctx.sendJSON(res, 200, settings.history());
    return true;
  }

  if (p === '/api/settings/restore' && m === 'POST') {
    if (!ctx.requireRole('admin')) return true;
    const body = await ctx.readBody(req);
    try {
      const before = settings.get().waProvider;
      const next = settings.restore(isObj(body) ? body.version : null, { by: ctx.user?.name });
      ctx.audit('settings.restore', { from: Number(body.version), version: next.version });
      const view = settings.publicView(next);
      if (next.waProvider !== before) view.restartRequired = true;
      ctx.sendJSON(res, 200, view);
    } catch (e) {
      if (e.code === 'NOT_FOUND') ctx.sendJSON(res, 404, { error: e.message });
      else if (e.code === 'VALIDATION') ctx.sendJSON(res, 400, { error: e.message });
      else throw e;
    }
    return true;
  }

  return false;
}
