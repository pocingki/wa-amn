// API status & logout WhatsApp. Semua koneksi adalah API resmi (Watzap/Convia): tidak ada QR atau sesi perangkat.
import { wa as defaultWa, logout as defaultLogout, mode as defaultMode } from '../whatsapp.js';
import * as C from '../conversations.js';

// Pabrik supaya mudah diuji dengan dependensi palsu. mode: string atau fungsi.
export function makeHandle({ wa, logout, unread, mode = 'watzap' }) {
  const modeOf = () => (typeof mode === 'function' ? mode() : mode);
  return async function handle(req, res, url, ctx) {
    const p = url.pathname;
    if (req.method === 'GET' && p === '/api/wa/status') {
      const off = process.env.DISABLE_WA === '1';
      ctx.sendJSON(res, 200, {
        status: off ? 'disabled' : wa.status,
        mode: modeOf(),
        qr: null, // dipertahankan untuk kompatibilitas kontrak API (dulu QR Baileys); selalu null
        number: off ? null : (wa.number ?? null),
        error: off ? null : (wa.error ?? null),
        unread: unread(),
        since: off ? null : (wa.since ?? null),
        reconnectAttempts: off ? 0 : (wa.reconnectAttempts ?? 0),
      });
      return true;
    }
    if (req.method === 'POST' && p === '/api/wa/logout') {
      if (!ctx.requireRole('admin')) return true;
      try {
        const r = await logout();
        ctx.audit('wa.logout');
        const message = typeof r?.message === 'string' && r.message ? r.message : 'Mode API resmi tidak memakai sesi QR; tidak ada yang diputus.';
        ctx.sendJSON(res, 200, { ok: true, mode: modeOf(), loggedOut: false, message });
      } catch {
        ctx.sendJSON(res, 500, { error: 'Gagal logout WhatsApp' });
      }
      return true;
    }
    return false;
  };
}

export const handle = makeHandle({ wa: defaultWa, logout: defaultLogout, unread: () => C.totalUnread(), mode: defaultMode });
