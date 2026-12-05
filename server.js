// Server dashboard amnan-live: HTTP, login/sesi, header keamanan, file statis, API (src/routes.js)
// dan siklus hidup proses (shutdown rapi, penanganan galat tak tertangkap).
import { recordModeOn, recordWebhook } from './src/wa-watzap-recorder.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Semua path relatif ke akar aplikasi (lokasi file ini), bukan ke folder tempat perintah dijalankan.
// Override: APP_DIR (akar) dan DATA_DIR (data; relatif dihitung dari akar).
const ROOT = path.resolve(process.env.APP_DIR || path.dirname(fileURLToPath(import.meta.url)));

// Muat .env sederhana (tanpa dependensi tambahan). Bawaan: <akar aplikasi>/.env. ENV_FILE memungkinkan
// satu salinan kode melayani banyak client: tiap client punya file .env dan DATA_DIR sendiri (docs/MULTI-CLIENT.md).
try {
  const envFile = process.env.ENV_FILE ? path.resolve(process.env.ENV_FILE) : path.join(ROOT, '.env');
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
} catch {
  /* .env tidak ada: pakai environment apa adanya */
}

process.env.TZ ||= 'Asia/Jakarta'; // setelah .env dimuat, supaya TZ per client di .env berlaku
process.env.DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
// Modul lain memakai path relatif (config/keywords.json, dll.); pastikan selalu dihitung dari akar.
process.chdir(ROOT);

const auth = await import('./src/auth.js');
const { HttpError } = auth;
const { initRoutes, route } = await import('./src/routes.js');
const brand = await import('./src/brand.js');
const connect = await import('./src/connect.js');

const PORT = Number(process.env.PORT) || 8080;
// Bawaan hanya loopback. 0.0.0.0 hanya bila disetel (kontainer; port host tetap diikat proxy).
const BIND_HOST = String(process.env.BIND_HOST ?? '127.0.0.1').trim() || '127.0.0.1';
const PUBLIC_DIR = path.join(ROOT, 'public');

let VERSION = 'unknown';
try {
  VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || VERSION;
} catch {
  /* abaikan */
}

// ---------------------------------------------------------------- Pengguna awal

try {
  if (await auth.seedFromEnv()) console.log(`[auth] admin awal "${auth.normName(process.env.DASHBOARD_USER || 'admin')}" dibuat dari .env`);
} catch (err) {
  console.error('\n' + err.message + '\n');
  process.exit(1);
}

if (!auth.hasUsers() && process.env.ALLOW_NO_AUTH !== '1') {
  console.error(
    '\nBelum ada pengguna dashboard.\n' +
      'Dashboard ini berisi nomor WhatsApp pelanggan dan QR login, jadi jangan dibuka ke internet tanpa password.\n' +
      'Isi DASHBOARD_PASSWORD di .env, atau buat pengguna: node scripts/users.js add <nama> --role admin\n' +
      '(ALLOW_NO_AUTH=1 hanya untuk uji lokal.)\n'
  );
  process.exit(1);
}
if (auth.openMode()) console.warn('[auth] PERINGATAN: ALLOW_NO_AUTH=1 dan belum ada pengguna, dashboard terbuka tanpa login.');
// Pemeriksaan konfigurasi production (hanya peringatan; tidak menghentikan server).
if (process.env.NODE_ENV === 'production') {
  if (!String(process.env.DATA_KEY || '').trim()) console.warn('[config] PERINGATAN: DATA_KEY kosong. Data pelanggan & kunci integrasi tersimpan tanpa enkripsi. Lihat docs/BACKUP-RESTORE.md.');
  if (!String(process.env.BACKUP_COPY_DIR || '').trim()) console.warn('[config] PERINGATAN: BACKUP_COPY_DIR kosong. Cadangan hanya ada di disk yang sama dengan database.');
  if (process.env.TRUST_PROXY === undefined || process.env.TRUST_PROXY === '0') console.warn('[config] Catatan: TRUST_PROXY=0. Bila diakses lewat reverse proxy/tunnel, set TRUST_PROXY=1.');
}

// ---------------------------------------------------------------- WhatsApp (opsional)

let waMod = null;
if (process.env.DISABLE_WA !== '1') {
  try {
    waMod = await import('./src/whatsapp.js');
  } catch (err) {
    console.error('[wa] modul WhatsApp gagal dimuat, dashboard tetap jalan tanpa bot:', err);
  }
}

// Webhook hanya aktif untuk provider yang dipilih (selain itu 404). Mode yang belum lengkap tetap
// mendaftarkan rute dan menjawab 503 dari handler, supaya kegagalan konfigurasi terlihat jelas.
const conviaWebhookOn = waMod?.mode === 'convia' && typeof waMod.handleWebhook === 'function';
const watzapWebhookOn = waMod?.mode === 'watzap' && typeof waMod.handleWebhook === 'function';
const WATZAP_WEBHOOK_RE = /^\/webhooks\/watzap\/([^/]{1,200})$/;
// Mode rekam sementara (WATZAP_WEBHOOK_RECORD=1): simpan payload asli ke data/watzap-rekaman/, tanpa diproses bot.
const watzapRecordOn = recordModeOn();
const watzapRecordSecret = String(process.env.WATZAP_WEBHOOK_TOKEN ?? '').trim();
// Token webhook ada di path: jangan pernah tercetak di log.
const redactUrl = (u) => String(u).replace(/(\/webhooks\/watzap\/)[^/?#]*/, '$1[token]');

await initRoutes();

const envFile = process.env.ENV_FILE ? path.resolve(process.env.ENV_FILE) : path.join(ROOT, '.env');
const { lockdownSensitive } = await import('./src/lockdown.js');
await lockdownSensitive({ dataDir: process.env.DATA_DIR, envFile });

// ---------------------------------------------------------------- Helper HTTP

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

// Kebijakan K3
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

function setSecurityHeaders(req, res) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (auth.isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

// Webhook: body mentah (Buffer, byte asli) karena tanda tangan HMAC dihitung atas byte persis yang dikirim.
const WEBHOOK_BODY_LIMIT = 1024 * 1024;
const WEBHOOK_DRAIN_MAX = 8 * 1024 * 1024; // sisa body yang masih dibuang agar klien sempat membaca 413

function readRawBuffer(req, limit) {
  return new Promise((resolve, reject) => {
    const tooBig = () => new HttpError(413, 'Data terlalu besar (maks 1 MB)');
    if (Number(req.headers['content-length']) > limit) {
      req.resume();
      return reject(tooBig());
    }
    let size = 0;
    let over = false;
    let chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        over = true;
        chunks = [];
      } else if (!over) chunks.push(c);
      if (size > WEBHOOK_DRAIN_MAX) reject(tooBig());
    });
    req.on('end', () => (over ? reject(tooBig()) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
    req.on('close', () => reject(new Error('koneksi ditutup sebelum body selesai')));
  });
}

// Header diberikan dengan pencarian tanpa membedakan huruf besar/kecil (Node memberi kunci huruf kecil;
// penerima boleh menulis 'X-Convia-Signature').
const caseInsensitiveHeaders = (h) =>
  new Proxy(h, {
    get: (t, k) => (typeof k === 'string' ? t[k.toLowerCase()] : t[k]),
    has: (t, k) => (typeof k === 'string' ? k.toLowerCase() in t : k in t),
  });

// POST /webhooks/convia: tanpa sesi/CSRF/rate-limit login (dilindungi tanda tangan HMAC di provider).
// Body dan header TIDAK dicatat ke log. URL HTTPS publik disediakan reverse proxy/tunnel; BIND_HOST tidak diubah.
async function handleConviaWebhook(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJSON(res, 405, { error: 'Metode tidak diizinkan' });
  }
  const raw = await readRawBuffer(req, WEBHOOK_BODY_LIMIT); // 413 ditangani sendError
  let out;
  try {
    out = await waMod.handleWebhook(raw, caseInsensitiveHeaders(req.headers));
  } catch (err) {
    console.error(`[convia] webhook gagal diproses (${err?.name || 'Error'})`); // sengaja tanpa pesan galat/body/header
    return sendJSON(res, 500, { error: 'Gagal memproses webhook' });
  }
  const status = Number(out?.status);
  if (!Number.isInteger(status) || status < 100 || status > 599) return sendJSON(res, 500, { error: 'Gagal memproses webhook' });
  return sendJSON(res, status, out?.body ?? {});
}

// POST /webhooks/watzap/<token>: tanpa sesi/CSRF; dilindungi token rahasia di path (Watzap tidak menandatangani body).
async function handleWatzapWebhook(req, res, token) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJSON(res, 405, { error: 'Metode tidak diizinkan' });
  }
  const raw = await readRawBuffer(req, WEBHOOK_BODY_LIMIT);
  if (watzapRecordOn) {
    try {
      const r = recordWebhook({ rawBody: raw, headers: req.headers, token, secret: watzapRecordSecret, dir: path.join(process.env.DATA_DIR, 'watzap-rekaman') });
      if (r.body?.recorded) console.log('[watzap] mode rekam: 1 kiriman webhook disimpan di data/watzap-rekaman/');
      return sendJSON(res, r.status, r.body);
    } catch (err) {
      console.error(`[watzap] mode rekam gagal menyimpan (${err?.code || err?.name || 'Error'})`);
      return sendJSON(res, 500, { error: 'Gagal menyimpan rekaman' });
    }
  }
  let out;
  try {
    out = await waMod.handleWebhook(raw, token);
  } catch (err) {
    console.error(`[watzap] webhook gagal diproses (${err?.name || 'Error'})`); // tanpa body/header/token
    return sendJSON(res, 500, { error: 'Gagal memproses webhook' });
  }
  const status = Number(out?.status);
  if (!Number.isInteger(status) || status < 100 || status > 599) return sendJSON(res, 500, { error: 'Gagal memproses webhook' });
  return sendJSON(res, status, out?.body ?? {});
}

function sendJSON(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const sendText = (res, code, text, headers = {}) => res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', ...headers }).end(text);
const isWrite = (m) => !['GET', 'HEAD', 'OPTIONS'].includes(m);
const fmtWait = (s) => (s >= 120 ? `${Math.ceil(s / 60)} menit` : `${s} detik`);

/** Galat tak terduga: log lengkap di server dengan ID kejadian; klien hanya menerima pesan generik + ID. */
function sendError(req, res, err) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (err instanceof HttpError) {
    if (err.status === 413) res.setHeader('Connection', 'close');
    return sendJSON(res, err.status, { error: err.message });
  }
  if (err instanceof URIError) return sendJSON(res, 400, { error: 'Permintaan tidak valid' });
  const id = crypto.randomBytes(4).toString('hex');
  console.error(`[http] GALAT id=${id} ${req.method} ${redactUrl(req.url).slice(0, 200)}`, err);
  sendJSON(res, 500, { error: 'Terjadi kesalahan di server. Sebutkan ID kejadian ini saat melapor.', id });
}

function serveStatic(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) return sendJSON(res, 405, { error: 'Metode tidak diizinkan' });
  let rel = decodeURIComponent(pathname); // URIError (mis. %E0) ditangkap sendError -> 400
  if (rel.includes('\0')) throw new HttpError(400, 'Permintaan tidak valid');
  if (rel === '/') rel = '/index.html';
  if (rel.split('/').some((seg) => seg.startsWith('.'))) return sendText(res, 404, 'Tidak ditemukan');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendText(res, 403, 'Forbidden');
  fs.readFile(file, (err, buf) => {
    if (err) return sendText(res, 404, 'Tidak ditemukan');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

// Aset yang boleh dibuka sebelum login (halaman login + favicon)
const PUBLIC_ASSETS = new Set(['/favicon.svg', '/favicon.ico', '/assets/css/login.css', '/assets/js/login.js']);
const isPublicAsset = (p) => PUBLIC_ASSETS.has(p) || p.startsWith('/assets/img/');

function makeCtx(req, res, a, ip, url) {
  const { user } = a;
  const audit = (action, detail) => auth.audit({ user: user.name, role: user.role, ip, action, detail });
  return {
    sendJSON,
    readBody: (r = req, limit) => auth.readBody(r, limit ?? auth.bodyLimitFor(url.pathname)),
    user: { name: user.name, role: user.role },
    ip,
    audit,
    csrfToken: a.csrf ?? null,
    requireRole(role) {
      if (auth.hasRole(user, role)) return true;
      audit('akses.ditolak', { method: req.method, path: url.pathname, butuh: role });
      sendJSON(res, 403, { error: `Akses ditolak: perlu peran ${role}` });
      return false;
    },
  };
}

// ---------------------------------------------------------------- Alur request

async function handleLogin(req, res, ip) {
  if (auth.openMode()) return void res.writeHead(302, { Location: '/' }).end();
  const form = new URLSearchParams(await auth.readRaw(req, 16 * 1024));
  const username = String(form.get('username') || '').slice(0, 200);
  const r = await auth.login(ip, username, String(form.get('password') || ''), 'form');

  if (r.status === 429) return sendText(res, 429, `Terlalu banyak percobaan. Coba lagi dalam ${fmtWait(r.retryAfter)}.`, { 'Retry-After': String(r.retryAfter) });
  if (!r.ok) return void res.writeHead(302, { Location: '/login?error=1' }).end();

  const { token, csrf } = auth.createSession(r.user, ip);
  autoAudit(r.user, ip, 'login');
  res.writeHead(302, { 'Set-Cookie': auth.sessionCookies(req, token, csrf), Location: '/' }).end();
}

function autoAudit(user, ip, action, detail) {
  auth.audit({ user: user.name, role: user.role, ip, action, detail });
}

async function handleLogout(req, res, ip) {
  const token = auth.parseCookies(req).session;
  const s = token && auth.getSession(token);
  if (s) {
    const csrf = auth.csrfFor(token);
    if (!auth.csrfOk(req, { csrf })) {
      autoAudit({ name: s.user }, ip, 'csrf.gagal', { path: '/logout' });
      return sendJSON(res, 403, { error: 'CSRF' });
    }
    auth.destroySession(token);
    const u = auth.getUser(s.user);
    autoAudit({ name: s.user, role: u?.role }, ip, 'logout');
  }
  res.writeHead(302, { 'Set-Cookie': auth.clearCookies(), Location: '/login' }).end();
}

function health(req, res) {
  const status = process.env.DISABLE_WA === '1' ? 'disabled' : (waMod?.wa?.status ?? 'unavailable');
  sendJSON(res, 200, { status: 'ok', uptime: Math.round(process.uptime()), version: VERSION, wa: { status } });
}

/** API aplikasi pendamping (kontrak v1): autentikasi API key, tanpa cookie dan tanpa CSRF. */
async function handleV1(req, res, url, ip) {
  const a = connect.authenticateKey(req, ip);
  if (!a.ok) {
    if (a.status === 429) {
      res.setHeader('Retry-After', String(a.retryAfter));
      return sendJSON(res, 429, { error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${fmtWait(a.retryAfter)}.`, code: 'RATE_LIMIT' });
    }
    res.setHeader('WWW-Authenticate', 'Bearer realm="amnan-connect"');
    return sendJSON(res, 401, { error: 'API key tidak valid', code: 'UNAUTHORIZED' });
  }
  const user = { name: `app:${a.app.name}`, role: 'app' };
  const ctx = {
    sendJSON,
    readBody: (r = req, limit) => auth.readBody(r, limit ?? auth.BODY_LIMIT),
    user, ip, app: a.app, csrfToken: null,
    audit: (action, detail) => auth.audit({ user: user.name, role: user.role, ip, action, detail }),
    requireRole() {
      sendJSON(res, 403, { error: 'Kunci aplikasi tidak punya akses ke endpoint ini', code: 'FORBIDDEN_SCOPE' });
      return false;
    },
  };
  const handled = await route(req, res, url, ctx);
  if (!handled && !res.headersSent) sendJSON(res, 404, { error: 'endpoint tidak ditemukan', code: 'NOT_FOUND' });
}

async function handle(req, res) {
  setSecurityHeaders(req, res);
  if (!String(req.url).startsWith('/')) throw new HttpError(400, 'Permintaan tidak valid');
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    throw new HttpError(400, 'Permintaan tidak valid');
  }
  const p = url.pathname;
  const ip = auth.clientIp(req);

  if (p === '/healthz' && ['GET', 'HEAD'].includes(req.method)) return health(req, res);
  // Identitas brand yang tampil di halaman login juga (warna, nama, logo, favicon): publik, hanya GET/HEAD
  if (['GET', 'HEAD'].includes(req.method) && brand.servePublic(req, res, p)) return;

  if (p === '/login') {
    if (req.method === 'POST') return await handleLogin(req, res, ip);
    return serveStatic(req, res, '/login.html');
  }
  if (p === '/logout' && req.method === 'POST') return await handleLogout(req, res, ip);
  if (req.method === 'GET' && isPublicAsset(p)) return serveStatic(req, res, p);

  if (p === '/webhooks/convia') {
    if (!conviaWebhookOn) return sendJSON(res, 404, { error: 'endpoint tidak ditemukan' });
    return await handleConviaWebhook(req, res);
  }
  const wz = WATZAP_WEBHOOK_RE.exec(p);
  if (wz || p === '/webhooks/watzap') {
    if (!(watzapWebhookOn || watzapRecordOn) || !wz) return sendJSON(res, 404, { error: 'endpoint tidak ditemukan' });
    let token;
    try { token = decodeURIComponent(wz[1]); } catch { return sendJSON(res, 404, { error: 'endpoint tidak ditemukan' }); }
    return await handleWatzapWebhook(req, res, token);
  }

  if (p.startsWith('/api/v1/')) return await handleV1(req, res, url, ip);

  const a = await auth.authenticate(req, ip);
  if (!a.ok) {
    if (a.status === 429) {
      res.setHeader('Retry-After', String(a.retryAfter));
      return sendJSON(res, 429, { error: `Terlalu banyak percobaan gagal. Coba lagi dalam ${fmtWait(a.retryAfter)}.` });
    }
    if (p.startsWith('/api/')) return sendJSON(res, 401, { error: 'perlu login' });
    return void res.writeHead(302, { Location: '/login' }).end();
  }

  // K2: permintaan yang memakai cookie sesi wajib membawa X-CSRF-Token (Basic Auth tidak perlu)
  if (a.via === 'session' && isWrite(req.method) && !auth.csrfOk(req, a)) {
    autoAudit(a.user, ip, 'csrf.gagal', { method: req.method, path: p });
    return sendJSON(res, 403, { error: 'CSRF' });
  }

  if (p.startsWith('/api/')) {
    const handled = await route(req, res, url, makeCtx(req, res, a, ip, url));
    if (!handled && !res.headersSent) sendJSON(res, 404, { error: 'endpoint tidak ditemukan' });
    return;
  }
  return serveStatic(req, res, p);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => sendError(req, res, err));
});
server.requestTimeout = 120_000;
server.headersTimeout = 30_000;

// ---------------------------------------------------------------- Siklus hidup proses

let stopping = false;

async function shutdown(reason, code = 0) {
  if (stopping) return;
  stopping = true;
  console.log(`[server] berhenti (${reason})...`);
  const force = setTimeout(() => {
    console.error('[server] batas waktu shutdown habis, keluar paksa');
    process.exit(code || 1);
  }, 10_000);
  force.unref();

  const closed = new Promise((resolve) => server.close(resolve));
  server.closeIdleConnections?.();
  setTimeout(() => server.closeAllConnections?.(), 2000).unref(); // SSE dan koneksi yang masih menggantung
  await Promise.race([closed, new Promise((r) => setTimeout(r, 3000))]);

  try {
    connect.stop();
    connect.flush();
  } catch (err) {
    console.error('[server] gagal menutup Connect:', err.message);
  }
  try {
    await waMod?.stop?.();
  } catch (err) {
    console.error('[server] gagal menghentikan WhatsApp:', err);
  }
  for (const [file, fn] of [['./src/store.js', 'flush'], ['./src/conversations.js', 'flush'], ['./src/db.js', 'closeAll']]) {
    try {
      const mod = await import(file);
      if (typeof mod[fn] === 'function') await mod[fn]();
    } catch (err) {
      console.error(`[server] gagal ${fn} ${file}:`, err.message);
    }
  }
  process.exit(code);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  console.error('[server] uncaughtException:', err);
  shutdown('uncaughtException', 1);
});
process.on('unhandledRejection', (err) => {
  console.error('[server] unhandledRejection:', err);
  shutdown('unhandledRejection', 1);
});

setInterval(() => auth.cleanupSessions(), 10 * 60_000).unref();

// Patient tanpa kunjungan lebih dari N hari (Pengaturan: inactiveDays, bawaan 90) -> Inactive. Dicek tiap jam.
// Survei setelah kunjungan: kunjungan baru dari Acesio -> jadwalkan (visit + 12 jam, jam tenang, batas 24 jam).
try {
  const [pv, sv, st, setm] = await Promise.all([import('./src/patient-visits.js'), import('./src/survey.js'), import('./src/store.js'), import('./src/settings.js')]);
  pv.onNewVisit((lead) => {
    const S = setm.get();
    if (!sv.surveyCfg(S).enabled || !lead?.lastVisitAt) return;
    st.update(lead.id, { survey: sv.planSurvey(lead, lead.lastVisitAt, S) });
  });
} catch (e) { console.error('[survei] kait kunjungan tidak aktif:', e?.message || e); }

// Migrasi sekali jalan: Data Leads "Existing" -> status Patient (backup database dibuat dulu).
try {
  const [pv, dbm] = await Promise.all([import('./src/patient-visits.js'), import('./src/db.js')]);
  const m = pv.migrateExistingToPatient({ db: dbm });
  if (m.ran && m.changed) console.log(`[crm] migrasi: ${m.changed} lead Existing -> Patient (backup dibuat lebih dulu)`);
} catch (e) { console.error('[crm] migrasi Existing -> Patient dilewati:', e?.message || e); }

if (process.env.DISABLE_INACTIVE_CHECK !== '1') {
  const runInactive = async () => {
    try { const n = (await import('./src/patient-visits.js')).refreshInactive(); if (n) console.log(`[crm] ${n} lead menjadi Inactive`); }
    catch (e) { console.error('[crm] cek Inactive gagal:', e?.message || e); }
  };
  setTimeout(runInactive, 15_000).unref();
  setInterval(runInactive, 3600_000).unref();
}

// Follow up DP otomatis (agen CRM). Mati bila agen CRM tidak diaktifkan di Pengaturan.
let followUps = null;
async function startFollowUps() {
  if (process.env.DISABLE_WA === '1' || !waMod?.sendText) return;
  try {
    const [{ createRunner }, convs, leads, settings, events] = await Promise.all([
      import('./src/crm-followup.js'), import('./src/conversations.js'), import('./src/store.js'),
      import('./src/settings.js'), import('./src/events.js'),
    ]);
    followUps = createRunner({
      convs, getSettings: settings.get, send: (jid, text) => waMod.sendText(jid, text), emit: events.emit,
      sendTemplate: (jid, name, lang, param) => waMod.sendTemplate(jid, name, lang, param),
      findLead: (c) => (c.phone && leads.findByPhone(c.phone)) || (c.lid && leads.findByLid?.(c.lid)) || null,
      log: (...a) => console.warn('[follow-up]', ...a),
    });
    followUps.start();
  } catch (e) { console.error('[follow-up] tidak aktif:', e?.name || 'galat'); }
}

// Pengirim survei (butuh WhatsApp). Tiap menit.
async function startSurveys() {
  if (process.env.DISABLE_WA === '1' || !waMod?.sendText) return;
  try {
    const [{ createSurveyRunner }, convs, leads, settings, events] = await Promise.all([
      import('./src/survey.js'), import('./src/conversations.js'), import('./src/store.js'), import('./src/settings.js'), import('./src/events.js'),
    ]);
    createSurveyRunner({
      leads, convs, getSettings: settings.get, emit: events.emit,
      sendText: (jid, text) => waMod.sendText(jid, text),
      sendTemplate: (jid, name, lang, param) => waMod.sendTemplate(jid, name, lang, param),
      log: (...a) => console.warn('[survei]', ...a),
    }).start();
  } catch (e) { console.error('[survei] tidak aktif:', e?.name || 'galat'); }
}

// Ajukan ulang otomatis + sinkron keputusan Acesio (terima/tolak). Tidak bergantung pada koneksi WhatsApp.
async function startAcesioSync() {
  if (process.env.NODE_ENV === 'test') return;
  try {
    const [{ createSync }, crmApi, acesioBooking] = await Promise.all([import('./src/acesio-sync.js'), import('./src/api/crm.js'), import('./src/acesio-booking.js')]);
    createSync({ ...crmApi.syncDeps(), statuses: (ids) => acesioBooking.fetchStatuses(ids), log: (...a) => console.warn('[acesio-sync]', ...a) }).start();
  } catch (e) { console.error('[acesio-sync] tidak aktif:', e?.name || 'galat'); }
}

server.listen(PORT, BIND_HOST, () => {
  if (watzapRecordOn) console.warn('[watzap] MODE REKAM AKTIF: webhook Watzap hanya disimpan ke data/watzap-rekaman/ dan TIDAK dibalas bot. Matikan WATZAP_WEBHOOK_RECORD setelah selesai.');
  const shown = BIND_HOST === '0.0.0.0' || BIND_HOST === '::' ? '127.0.0.1' : BIND_HOST;
  console.log(`Dashboard jalan di http://${shown}:${PORT}${process.env.CLIENT_ID ? ` (client: ${process.env.CLIENT_ID})` : ''} (mendengarkan ${BIND_HOST})`);
  waMod?.start?.().catch(console.error);
  connect.start();
  startFollowUps();
  startSurveys();
  startAcesioSync();
});
