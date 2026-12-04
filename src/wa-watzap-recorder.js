// Mode rekam webhook Watzap (sementara, untuk mengetahui format payload asli).
// Aktif bila WATZAP_WEBHOOK_RECORD=1. Setiap POST /webhooks/watzap/<token> yang tokennya benar disimpan
// apa adanya ke data/watzap-rekaman/ (hanya di mesin ini), lalu dijawab 200 TANPA diproses bot.
// Header rahasia (cookie, authorization) disamarkan; token di path tidak ikut disimpan.
// File berisi nomor & isi chat: hapus folder rekaman setelah parser selesai disesuaikan.
import fs from 'node:fs';
import path from 'node:path';
import { verifyToken } from './wa-watzap-webhook.js';

export const RECORD_DIR_DEFAULT = path.join('data', 'watzap-rekaman');
export const RECORD_MAX_FILES = 200;
const SECRET_HEADERS = new Set(['cookie', 'authorization', 'proxy-authorization', 'x-api-key']);

export function recordModeOn(env = process.env) {
  return String(env.WATZAP_WEBHOOK_RECORD ?? '').trim() === '1';
}

/**
 * Simpan satu kiriman webhook. -> { status, body } untuk dijawab ke Watzap.
 * @param {{ rawBody: Buffer|string, headers: object, token: string, secret: string, dir?: string, now?: () => number }} p
 */
export function recordWebhook({ rawBody, headers = {}, token, secret, dir = RECORD_DIR_DEFAULT, now = Date.now, fsImpl = fs }) {
  if (!verifyToken(token, secret)) return { status: 401, body: { ok: false, error: 'invalid_token' } };
  fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const count = fsImpl.readdirSync(dir).filter((f) => f.endsWith('.json')).length;
  if (count >= RECORD_MAX_FILES) return { status: 200, body: { ok: true, recorded: false, reason: 'record_limit' } };

  const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  const safeHeaders = {};
  for (const [k, v] of Object.entries(headers)) safeHeaders[k] = SECRET_HEADERS.has(k.toLowerCase()) ? '[disamarkan]' : v;

  const t = now();
  const name = `${new Date(t).toISOString().replace(/[:.]/g, '-')}-${String(count + 1).padStart(3, '0')}.json`;
  const entry = { receivedAt: new Date(t).toISOString(), headers: safeHeaders, json, raw: json ? undefined : text };
  fsImpl.writeFileSync(path.join(dir, name), JSON.stringify(entry, null, 2), { mode: 0o600 });
  return { status: 200, body: { ok: true, recorded: true } };
}
