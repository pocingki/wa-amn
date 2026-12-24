// Pendapatan lewat WhatsApp: nominal bukti transfer dibaca AI SETELAH admin mengonfirmasi (tahap Won).
// Alur: admin set Won -> cari gambar bukti transfer terakhir dari customer (maks 14 hari sebelum Won) -> AI (vision)
// membaca nominal -> lead.revenue = { amount, source:'ai', at: wonAt }. Admin bisa mengoreksi -> source:'admin'.
// KPI memakai lead.revenue (tanggal = saat Won). Gagal/AI mati -> nominal kosong + catatan; admin mengisi manual.
import fs from 'node:fs';

const DAY = 86400000;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_AMOUNT = 1e10;

const PROMPT = 'Gambar ini seharusnya bukti transfer/pembayaran bank atau e-wallet. Baca NOMINAL yang ditransfer (jumlah uang yang berhasil dikirim, bukan saldo, bukan biaya admin). '
  + 'Jawab HANYA JSON satu baris tanpa teks lain: {"amount": <angka rupiah tanpa titik/koma, atau null bila bukan bukti transfer atau nominal tidak terbaca>, "berhasil": <true bila transaksi tampak berhasil>}';

/** Ambil nominal dari jawaban AI. -> angka bulat > 0 atau null. */
export function parseAmount(text) {
  const t = String(text ?? '');
  const m = t.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const j = JSON.parse(m[0]);
      if (j && j.berhasil === false) return null;
      const n = typeof j?.amount === 'number' ? j.amount : Number(String(j?.amount ?? '').replace(/[^0-9]/g, ''));
      return Number.isFinite(n) && n > 0 && n < MAX_AMOUNT ? Math.round(n) : null;
    } catch { /* lanjut ke pola teks */ }
  }
  const r = t.match(/rp\.?\s*([0-9][0-9.,]{2,})/i);
  if (!r) return null;
  const n = Number(r[1].replace(/[.,]\d{2}$/, '').replace(/[.,]/g, ''));
  return Number.isFinite(n) && n > 0 && n < MAX_AMOUNT ? n : null;
}

/** Gambar bukti transfer terakhir dari customer sebelum `before` (maks 14 hari). -> { mediaId, ts } atau null. */
export function findProofImage(conv, before = Date.now()) {
  const msgs = Array.isArray(conv?.messages) ? conv.messages : [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.by !== 'customer' || m.type !== 'image' || !m.mediaId) continue;
    if (m.ts > before + 60_000 || before - m.ts > 14 * DAY) continue;
    return { mediaId: m.mediaId, ts: m.ts };
  }
  return null;
}

/**
 * Baca nominal dari gambar. deps: { chat, getSettings, getKey, getMedia }
 * -> { amount|null, note } (tidak melempar).
 */
export async function readAmount(mediaId, { chat, getSettings, getKey, getMedia }) {
  const S = getSettings() || {};
  const ai = S.aiVision || {}; // AI analisis foto: konfigurasi sendiri, bukan pengaturan balasan chat
  if (!ai.enabled) return { amount: null, note: 'AI analisis foto tidak aktif; isi nominal manual.' };
  let key = '';
  try { key = (await getKey()) || ''; } catch { key = ''; }
  if (!key) return { amount: null, note: 'Kunci AI analisis foto belum diisi; isi nominal manual.' };
  const media = getMedia(mediaId);
  if (!media || !/^image\/(jpeg|png|webp|gif)$/.test(media.mime)) return { amount: null, note: 'File bukti transfer tidak ditemukan atau bukan gambar; isi nominal manual.' };
  if (media.size > MAX_IMAGE_BYTES) return { amount: null, note: 'Gambar bukti transfer terlalu besar untuk dibaca AI; isi nominal manual.' };
  let data;
  try { data = fs.readFileSync(media.path).toString('base64'); } catch { return { amount: null, note: 'File bukti transfer tidak bisa dibaca; isi nominal manual.' }; }
  try {
    const res = await chat({
      provider: ai.provider, apiKey: key, baseUrl: ai.baseUrl, model: ai.model, timeoutMs: ai.timeoutMs,
      system: 'Kamu membaca bukti transfer untuk pencatatan internal klinik. Jangan mengarang angka.',
      messages: [{ role: 'user', content: PROMPT, images: [{ mime: media.mime, data }] }],
      maxTokens: 2048, // model yang berpikir dulu menghitung token berpikir sebagai keluaran; jawaban tetap satu angka
    });
    const amount = parseAmount(res?.text);
    return amount ? { amount, note: '' } : { amount: null, note: 'AI tidak menemukan nominal pada gambar; isi nominal manual.' };
  } catch (e) {
    return { amount: null, note: `AI gagal membaca bukti transfer (${e?.kind || 'galat'}); isi nominal manual. Model harus mendukung gambar.` };
  }
}

/**
 * Setelah lead menjadi Won: baca nominal (sekali) dan simpan. Tidak menimpa koreksi admin.
 * deps: { leads: {all, update}, convs: {get}, chat, getSettings, getKey, getMedia, now }
 */
export async function captureRevenue(leadId, deps) {
  const now = deps.now || Date.now;
  const find = () => deps.leads.all().find((l) => l.id === leadId);
  const lead = find();
  if (!lead || lead.hotStage !== 'Won') return null;
  if (lead.revenue && (lead.revenue.source === 'admin' || lead.revenue.amount != null)) return lead.revenue;
  const at = lead.wonAt || now();
  const conv = lead.phone ? deps.convs.get(lead.phone) : null;
  const proof = findProofImage(conv, at);
  if (!proof) {
    const r = { amount: null, at, status: 'none', note: 'Tidak ada gambar bukti transfer di percakapan; isi nominal manual.' };
    deps.leads.update(leadId, { revenue: r });
    return r;
  }
  deps.leads.update(leadId, { revenue: { amount: null, at, status: 'reading', mediaId: proof.mediaId } });
  const out = await readAmount(proof.mediaId, deps);
  const cur = find();
  if (cur?.revenue?.source === 'admin') return cur.revenue; // admin sudah mengisi selama AI membaca
  const r = out.amount
    ? { amount: out.amount, at, source: 'ai', status: 'done', mediaId: proof.mediaId, readAt: now() }
    : { amount: null, at, status: 'failed', mediaId: proof.mediaId, note: out.note };
  deps.leads.update(leadId, { revenue: r });
  return r;
}

/** Koreksi/isian admin. amount null = hapus nominal. -> objek revenue. Lempar Error bila tidak valid. */
export function adminRevenue(lead, amount, by = '', now = Date.now()) {
  if (amount === null) return { amount: null, at: lead.revenue?.at || lead.wonAt || now, status: 'cleared', source: 'admin', by, editedAt: now };
  const n = Number(amount);
  if (!Number.isInteger(n) || n <= 0 || n >= MAX_AMOUNT) throw new Error('Nominal pendapatan harus bilangan bulat rupiah lebih dari 0.');
  return {
    amount: n, at: lead.revenue?.at || lead.wonAt || now, source: 'admin', status: 'done', by, editedAt: now,
    ...(lead.revenue?.source === 'ai' ? { aiAmount: lead.revenue.amount } : lead.revenue?.aiAmount ? { aiAmount: lead.revenue.aiAmount } : {}),
  };
}
