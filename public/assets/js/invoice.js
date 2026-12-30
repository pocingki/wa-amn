// Kirim invoice Jurnal lewat WhatsApp: baca teks bagikan dari Jurnal, susun pesan, pilih teks biasa atau template.
//
// Teks dari Jurnal (format contoh):
//   "Halo Budi Santoso, terima kasih atas kepercayaan ... Transaksi Anda pada 01/12/2026 telah berhasil.
//    Berikut adalah faktur 10001 sebesar Rp. 250.000,00. Silakan lihat detail faktur di sini https://jci.jurnal.id/abc123xyz9. ..."
//
// Aturan WhatsApp: dalam 24 jam sejak pesan terakhir customer boleh teks bebas; di luar itu (atau nomor yang belum
// pernah chat) wajib template yang disetujui Meta. Template: {{1}} nama, {{2}} tanggal, {{3}} nomor faktur, {{4}} nominal;
// link = akhiran tombol URL dinamis (linkMode 'button') atau {{5}} di isi pesan (linkMode 'body').

export const WINDOW_MS = 24 * 3600e3;
const WINDOW_MARGIN_MS = 30 * 60e3; // anggap tertutup 30 menit lebih awal: jam server & Meta bisa beda sedikit

export const INVOICE_DEFAULTS = {
  templateName: 'invoice_jurnal',
  templateLanguage: 'id',
  linkMode: 'button', // 'button' (tombol URL dinamis) | 'body' (link di {{5}})
  linkPrefix: 'https://jci.jurnal.id/',
  message: 'Halo {nama}, terima kasih atas kepercayaan yang Anda berikan kepada Klinik Fisioterapi Acesio. Transaksi Anda pada {tanggal} telah berhasil. Berikut adalah faktur {faktur} sebesar {nominal}. Silakan lihat detail faktur di sini {link}.\n\nTransaksi yang sudah dilakukan tidak dapat dibatalkan (no refund).',
};
export const LINK_MODES = ['button', 'body'];
export const FIELD_MAX = { name: 80, date: 30, number: 40, amount: 40, url: 300 };

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const trimPunct = (s) => s.replace(/[.,;:)\]]+$/, '');

/** Ambil nama, tanggal, nomor faktur, nominal, dan link dari teks bagikan Jurnal. Kolom yang tidak ketemu = ''. */
export function parseJurnalText(text) {
  const t = String(text ?? '').replace(/\r/g, '');
  const one = t.replace(/\s+/g, ' ');
  const pick = (re) => { const m = one.match(re); return m ? m[1].trim() : ''; };
  const url = trimPunct(pick(/(https?:\/\/[^\s<>"']+)/i));
  return {
    name: clean(pick(/\b(?:halo|hai|hi|dear|yth\.?)\s+(?:kak\s+|bapak\s+|ibu\s+)?([^,.!\n]{1,80}?)\s*[,.!]/i), FIELD_MAX.name),
    date: clean(pick(/\bpada\s+(?:tanggal\s+)?(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}\s+[A-Za-z]+\s+\d{4})/i), FIELD_MAX.date),
    number: clean(trimPunct(pick(/\bfaktur\s+(?:no\.?\s*|nomor\s+)?#?\s*([A-Za-z0-9][A-Za-z0-9/._-]*)/i)), FIELD_MAX.number),
    amount: clean(trimPunct(pick(/\bsebesar\s+((?:rp\.?|idr)\s*[\d.,]+)/i)), FIELD_MAX.amount),
    url: url.slice(0, FIELD_MAX.url),
  };
}

/** Bersihkan kolom invoice dari form; error berisi pesan untuk admin. */
export function cleanInvoice(b = {}, settings = INVOICE_DEFAULTS) {
  const f = {
    name: clean(b.name, FIELD_MAX.name), date: clean(b.date, FIELD_MAX.date), number: clean(b.number, FIELD_MAX.number),
    amount: clean(b.amount, FIELD_MAX.amount), url: String(b.url ?? '').trim().slice(0, FIELD_MAX.url),
  };
  const missing = [['name', 'nama customer'], ['date', 'tanggal transaksi'], ['number', 'nomor faktur'], ['amount', 'nominal'], ['url', 'link faktur']]
    .filter(([k]) => !f[k]).map(([, l]) => l);
  if (missing.length) return { error: `Lengkapi ${missing.join(', ')}.` };
  let u;
  try { u = new URL(f.url); } catch { u = null; }
  if (!u || u.protocol !== 'https:') return { error: 'Link faktur harus diawali https://' };
  f.url = u.href;
  const s = { ...INVOICE_DEFAULTS, ...settings };
  if (s.linkMode === 'button') {
    const prefix = String(s.linkPrefix || '');
    if (!prefix || !f.url.startsWith(prefix) || f.url.length === prefix.length) {
      return { error: `Link faktur harus berawalan ${prefix || '(awalan link belum diatur)'} agar bisa dipakai tombol template.` };
    }
    f.suffix = f.url.slice(prefix.length);
  }
  return { fields: f };
}

/** Isi pesan teks biasa (dalam 24 jam) dan teks yang dicatat di riwayat. */
export function renderInvoice(fields, settings = INVOICE_DEFAULTS) {
  const tpl = String(settings?.message || INVOICE_DEFAULTS.message);
  const map = { nama: fields.name, tanggal: fields.date, faktur: fields.number, nominal: fields.amount, link: fields.url };
  let out = tpl.replace(/\{(nama|tanggal|faktur|nominal|link)\}/g, (_, k) => map[k]);
  if (!tpl.includes('{link}')) out += `\n${fields.url}`; // link wajib ada walau admin menghapus {link}
  return out.trim();
}

/** Parameter template untuk Watzap (parameter[0]): kunci "1".."4"(/"5") + url_suffix untuk tombol dinamis. */
export function templateParameter(fields, settings = INVOICE_DEFAULTS) {
  const p = { 1: fields.name, 2: fields.date, 3: fields.number, 4: fields.amount };
  if ((settings?.linkMode || INVOICE_DEFAULTS.linkMode) === 'button') p.url_suffix = fields.suffix;
  else p[5] = fields.url;
  return Object.fromEntries(Object.entries(p).map(([k, v]) => [String(k), String(v)]));
}

/** Waktu pesan customer terakhir (0 bila belum pernah). */
export function lastCustomerAt(conv) {
  const msgs = conv?.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].by === 'customer') return msgs[i].ts || 0;
  return 0;
}

/** Jendela 24 jam masih terbuka? (dengan margin aman) */
export const windowOpen = (conv, now = Date.now()) => {
  const t = lastCustomerAt(conv);
  return t > 0 && now - t < WINDOW_MS - WINDOW_MARGIN_MS;
};

/** Pengaturan invoice dari settings (selalu lengkap & valid). */
export function cleanInvoiceSettings(v, base = INVOICE_DEFAULTS) {
  const x = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const b = { ...INVOICE_DEFAULTS, ...(base || {}) };
  const name = 'templateName' in x ? String(x.templateName ?? '').trim().toLowerCase() : b.templateName;
  const lang = 'templateLanguage' in x ? String(x.templateLanguage ?? '').trim() : b.templateLanguage;
  const mode = 'linkMode' in x ? String(x.linkMode ?? '').trim() : b.linkMode;
  const prefix = 'linkPrefix' in x ? String(x.linkPrefix ?? '').trim() : b.linkPrefix;
  const msg = 'message' in x ? String(x.message ?? '').replace(/\r/g, '').trim().slice(0, 1500) : b.message;
  return {
    templateName: /^[a-z0-9_]{1,512}$/.test(name) ? name : '',
    templateLanguage: /^[a-z]{2,3}(_[A-Z]{2})?$/.test(lang) ? lang : INVOICE_DEFAULTS.templateLanguage,
    linkMode: LINK_MODES.includes(mode) ? mode : INVOICE_DEFAULTS.linkMode,
    linkPrefix: /^https:\/\/[^\s]+$/.test(prefix) ? prefix.slice(0, 200) : '',
    message: msg || INVOICE_DEFAULTS.message,
  };
}

/** Validasi ketat untuk simpan dari dashboard: kembalikan pesan galat atau ''. */
export function invoiceSettingsProblem(v) {
  const x = v && typeof v === 'object' ? v : {};
  if ('templateName' in x && String(x.templateName ?? '').trim() && !/^[a-z0-9_]{1,512}$/.test(String(x.templateName).trim().toLowerCase())) {
    return 'Nama template hanya boleh huruf kecil, angka, dan garis bawah (contoh: invoice_jurnal).';
  }
  if ('templateLanguage' in x && !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(String(x.templateLanguage ?? '').trim())) return 'Kode bahasa template tidak valid (contoh: id atau en_US).';
  if ('linkMode' in x && !LINK_MODES.includes(String(x.linkMode ?? '').trim())) return 'Cara link tidak valid.';
  if ('linkPrefix' in x && String(x.linkPrefix ?? '').trim() && !/^https:\/\/[^\s]+$/.test(String(x.linkPrefix).trim())) return 'Awalan link harus diawali https://';
  return '';
}
