// Template WhatsApp resmi (Watzap WABA) untuk pesan di luar jendela 24 jam: pengingat H-1, form pernyataan, kritik & saran.
// Template dibuat & disetujui Meta di dashboard Watzap (WABA Official -> Templates, kategori Utility).
// Di WA-AMN hanya disimpan: nama template, bahasa, dan pemetaan variabel bernama -> nilai (boleh memakai placeholder
// {nama} {tanggal} {jam} {layanan} {klinik} {admin}).
// Endpoint: POST https://api.watzap.id/v1/waba_send_message_template, body
//   { api_key, phone_no, template_name, template_language, parameter: [{ <variabel>: <nilai> }] }
// ASUMSI: autentikasi template sama dengan endpoint teks (api_key) — endpoint teks sudah terbukti nyata; template belum diuji nyata.

// consentForm / feedbackForm: link Form Pernyataan dan Kritik & Saran yang dikirim Acesio lewat /api/v1/messages (placeholder {link}).
export const TEMPLATE_KINDS = ['reminderH1', 'consentForm', 'feedbackForm'];
export const TEMPLATE_LABELS = { reminderH1: 'pengingat H-1', consentForm: 'form pernyataan', feedbackForm: 'kritik & saran' };
export const TEMPLATE_DEFAULTS = {
  reminderH1: { name: '', language: 'id', params: {} },
  consentForm: { name: '', language: 'id', params: {} },
  feedbackForm: { name: '', language: 'id', params: {} },
};
const NAME_RE = /^[a-z0-9_]{1,512}$/; // aturan nama template Meta
const VAR_RE = /^[a-z0-9_]{1,60}$/; // aturan variabel bernama Watzap/Meta
const LANG_RE = /^[a-z]{2,3}(_[A-Z]{2})?$/;

const fail = (msg) => Object.assign(new Error(msg), { code: 'VALIDATION' });

/** Validasi satu konfigurasi template. Nama kosong = template tidak dipakai. */
export function sanitizeTemplate(x, label) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw fail(`Template ${label} tidak valid.`);
  const name = String(x.name ?? '').trim();
  if (name && !NAME_RE.test(name)) throw fail(`Nama template ${label} hanya boleh huruf kecil, angka, dan garis bawah (sama persis dengan di Watzap).`);
  const language = String(x.language ?? 'id').trim() || 'id';
  if (!LANG_RE.test(language)) throw fail(`Kode bahasa template ${label} tidak valid (contoh: id, en, en_US).`);
  const params = {};
  const src = x.params && typeof x.params === 'object' && !Array.isArray(x.params) ? x.params : {};
  const keys = Object.keys(src);
  if (keys.length > 10) throw fail(`Template ${label}: maksimal 10 variabel.`);
  for (const k of keys) {
    const key = String(k).trim();
    if (!VAR_RE.test(key)) throw fail(`Variabel "${key}" pada template ${label} hanya boleh huruf kecil, angka, dan garis bawah.`);
    const v = String(src[k] ?? '').trim().slice(0, 200);
    if (!v) throw fail(`Variabel "${key}" pada template ${label} belum diberi nilai.`);
    params[key] = v;
  }
  return { name, language, params };
}

export function sanitizeTemplates(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw fail('Pengaturan template tidak valid.');
  const out = {};
  for (const k of TEMPLATE_KINDS) if (k in p) out[k] = sanitizeTemplate(p[k], TEMPLATE_LABELS[k]);
  return out;
}

export const templateOf = (S, kind) => {
  const t = S?.waTemplates?.[kind];
  return t && t.name ? { ...TEMPLATE_DEFAULTS[kind], ...t } : null;
};

/** Isi nilai variabel dengan placeholder. vars: { nama, tanggal, jam, layanan, klinik, admin, link }. Nilai kosong -> '-'. */
export function buildParameter(tpl, vars = {}) {
  const out = {};
  for (const [k, v] of Object.entries(tpl.params || {})) {
    const filled = String(v).replace(/\{(\w+)\}/g, (whole, name) => (name.toLowerCase() in vars ? String(vars[name.toLowerCase()] ?? '') : whole)).trim();
    out[k] = filled || '-'; // Meta menolak parameter kosong
  }
  return out;
}

/** Teks catatan di riwayat percakapan untuk pesan template (isi template asli ada di Watzap). */
export const templateNote = (tpl, parameter) => `[Template ${tpl.name}] ${Object.entries(parameter).map(([k, v]) => `${k}: ${v}`).join(', ')}`.slice(0, 1000);
