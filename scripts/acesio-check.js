#!/usr/bin/env node
// Uji sambungan NYATA ke Acesio memakai alamat + kunci yang tersimpan (Pengaturan -> Acesio, atau ACESIO_* di .env).
// HANYA MEMBACA: tidak membuat lead, tidak mengubah data di Acesio maupun WA-AMN. Kunci tidak pernah ditampilkan.
// Pakai:  npm run acesio:check            (instance utama)
//         ENV_FILE=clients/x/.env npm run acesio:check
import './_env.js';
import path from 'node:path';

process.env.DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
const { getLink } = await import('../src/acesio-link.js');

const { url, key } = getLink();
const TIMEOUT = 8000;
const rows = [];
const host = (() => { try { return new URL(url).host; } catch { return url; } })();

async function probe(name, pathQs, { withKey = key, expect = (s) => s >= 200 && s < 300 } = {}) {
  const t0 = Date.now();
  let status = 0;
  let note = '';
  try {
    const r = await fetch(`${url}${pathQs}`, { headers: withKey ? { 'X-API-Key': withKey } : {}, signal: AbortSignal.timeout(TIMEOUT) });
    status = r.status;
    const body = await r.json().catch(() => null);
    if (body && typeof body === 'object') note = `kunci JSON: ${Object.keys(body).slice(0, 6).join(', ') || '-'}`;
  } catch (e) {
    note = e?.name === 'TimeoutError' ? `timeout ${TIMEOUT} ms` : `tidak terjangkau (${e?.cause?.code || e?.name || 'galat'})`;
  }
  const ok = expect(status);
  rows.push({ uji: name, hasil: ok ? 'LULUS' : 'GAGAL', http: status || '-', ms: Date.now() - t0, catatan: note });
  return ok;
}

console.log(`Acesio: ${host} | kunci: ${key ? 'ada (disembunyikan)' : 'TIDAK ADA'}`);
if (!key) {
  console.error('Kunci Acesio belum diisi. Isi di dashboard: Pengaturan -> Integrasi Acesio, atau ACESIO_BOT_KEY di .env.');
  process.exit(2);
}

const today = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.TZ || 'Asia/Jakarta' }).format(new Date());
await probe('Kunci diterima (daftar layanan)', '/api/bot/services');
await probe('Kunci salah ditolak (harus 401/403)', '/api/bot/services', { withKey: 'kunci-salah-untuk-uji', expect: (s) => s === 401 || s === 403 });
await probe('Slot jadwal hari ini', `/api/bot/slots?date=${today}`);
await probe('Formulir customer (nomor uji fiktif)', '/api/bot/customer-form?phone=6280000000001');
await probe('Status pengajuan (id uji fiktif)', '/api/bot/incoming-leads/status?ids=uji-sambungan-wa-amn');

console.table(rows);
const failed = rows.filter((r) => r.hasil !== 'LULUS').length;
console.log(failed ? `${failed} pemeriksaan GAGAL. Lihat docs/INTEGRASI.md bagian "Uji integrasi Acesio nyata".` : 'Semua pemeriksaan baca LULUS. Lanjutkan uji pengajuan lead sesuai docs/INTEGRASI.md.');
process.exitCode = failed ? 1 : 0;
