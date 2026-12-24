// Bubble template: setiap teks template = bubble 1 (teks lama di pengaturan) + pilihan (tombol/daftar) +
// bubble tambahan. Disimpan di settings.bubbles[kunci] = { choice, extra: [{ text, choice }] }.
// Pilihan yang ditekan customer tiba sebagai teks judulnya dan diproses seperti pesan ketikan biasa.
// Tombol/daftar gagal atau tidak didukung -> teks bernomor; balasan angka dipetakan ke judul pilihan.

/** Template yang bisa diberi bubble. choice:false = pilihan bubble 1 dikunci (tombol/daftar bawaan sistem). */
export const BUBBLE_KEYS = {
  opening: { label: 'Pesan pembuka', choice: true },
  question: { label: 'Pertanyaan referensi', choice: true },
  completion: { label: 'Pesan setelah data terkumpul', choice: true },
  handover: { label: 'Pesan serah-terima ke admin', choice: true },
  fallback: { label: 'Respons default', choice: true },
  formIntro: { label: 'Pengantar formulir', choice: true },
  terms: { label: 'Teks S&K', choice: false },
  dp: { label: 'Pesan info DP', choice: true },
  schedule: { label: 'Pesan konfirmasi jadwal', choice: false },
  comment: { label: 'Pertanyaan kritik & saran', choice: true },
  thanks: { label: 'Ucapan terima kasih', choice: true },
};

// Batas WhatsApp (Meta) untuk pesan interaktif + batas wajar dashboard.
export const BUBBLE_LIMITS = { extra: 5, text: 1000, buttons: 3, buttonTitle: 20, rows: 10, rowTitle: 24, listButton: 20, body: 1024 };
export const CHOICE_TTL_MS = 24 * 3600000;
const NONE = Object.freeze({ type: 'none' });

const err = (msg) => Object.assign(new Error(msg), { code: 'VALIDATION' });
const s = (v) => String(v ?? '').replace(/\r\n/g, '\n').trim();
const obj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Pilihan bersih. strict: lempar galat berbahasa Indonesia (simpan); tidak strict: potong/buang diam-diam (muat). */
export function cleanChoice(c, { strict = false, where = '' } = {}) {
  if (!obj(c) || !['buttons', 'list'].includes(c.type)) return { ...NONE };
  const L = BUBBLE_LIMITS, isList = c.type === 'list';
  const max = isList ? L.rows : L.buttons, maxT = isList ? L.rowTitle : L.buttonTitle;
  const raw = (Array.isArray(c.options) ? c.options : []).map(s).filter(Boolean);
  if (strict) {
    if (!raw.length) throw err(`${where}: isi minimal satu pilihan, atau pilih "Tanpa".`);
    if (raw.length > max) throw err(`${where}: ${isList ? 'daftar' : 'tombol'} maksimal ${max} pilihan.`);
    const long = raw.find((t) => [...t].length > maxT);
    if (long) throw err(`${where}: pilihan "${long}" terlalu panjang (maksimal ${maxT} karakter).`);
    if (new Set(raw.map((t) => t.toLowerCase())).size !== raw.length) throw err(`${where}: ada pilihan yang sama.`);
  }
  const seen = new Set();
  const options = raw.map((t) => [...t].slice(0, maxT).join('')).filter((t) => !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, max);
  if (!options.length) return { ...NONE };
  if (!isList) return { type: 'buttons', options };
  let button = s(c.button);
  if (strict && [...button].length > L.listButton) throw err(`${where}: teks tombol daftar maksimal ${L.listButton} karakter.`);
  button = [...button].slice(0, L.listButton).join('') || 'Lihat pilihan';
  return { type: 'list', button, options };
}

/** Satu template: { choice, extra }. Pilihan bubble 1 template terkunci selalu 'none'. */
export function cleanBubble(v, key, { strict = false } = {}) {
  const meta = BUBBLE_KEYS[key];
  const b = obj(v) ? v : {};
  const choice = meta.choice ? cleanChoice(b.choice, { strict, where: `${meta.label} (bubble 1)` }) : { ...NONE };
  const list = Array.isArray(b.extra) ? b.extra : [];
  if (strict && list.length > BUBBLE_LIMITS.extra) throw err(`${meta.label}: maksimal ${BUBBLE_LIMITS.extra} bubble tambahan.`);
  const extra = [];
  list.slice(0, BUBBLE_LIMITS.extra).forEach((x, i) => {
    const where = `${meta.label} (bubble ${i + 2})`;
    const text = s(obj(x) ? x.text : '');
    if (!text) { if (strict) throw err(`${where}: teks bubble kosong. Isi teksnya atau hapus bubble itu.`); return; }
    if (strict && text.length > BUBBLE_LIMITS.text) throw err(`${where}: maksimal ${BUBBLE_LIMITS.text} karakter.`);
    extra.push({ text: text.slice(0, BUBBLE_LIMITS.text), choice: cleanChoice(obj(x) ? x.choice : null, { strict, where }) });
  });
  return { choice, extra };
}

/** Semua bubble. patch: hanya kunci yang dikirim yang diganti (halaman Pesan & Pengaturan menyimpan kuncinya sendiri). */
export function cleanBubbles(raw, base = {}, { strict = false } = {}) {
  if (strict && !obj(raw)) throw err('Bubble harus berupa objek.');
  const out = {};
  for (const key of Object.keys(BUBBLE_KEYS)) {
    if (obj(raw) && key in raw) {
      const b = cleanBubble(raw[key], key, { strict });
      if (b.choice.type !== 'none' || b.extra.length) out[key] = b;
    } else if (obj(base?.[key])) out[key] = cleanBubble(base[key], key);
  }
  return out;
}

export const bubbleOf = (S, key) => (BUBBLE_KEYS[key] && obj(S?.bubbles?.[key]) ? S.bubbles[key] : null);

/** Teks pengganti bila tombol/daftar tidak bisa dikirim: daftar bernomor, balasan angka dipetakan ke pilihan. */
export function numberedText(text, choice) {
  if (!choice || choice.type === 'none' || !choice.options?.length) return text;
  return `${text}\n\nBalas dengan angka:\n${choice.options.map((t, i) => `${i + 1}. ${t}`).join('\n')}`;
}

/**
 * Bagian yang dikirim untuk satu balasan: bubble 1 (teks balasan + pilihan) lalu bubble tambahan (diisi fillFn).
 * Template tanpa pengaturan bubble -> satu bagian tanpa pilihan (perilaku lama).
 */
export function partsOf(S, key, text, fillFn = (t) => t) {
  const b = bubbleOf(S, key);
  const first = { text, choice: b?.choice?.type && b.choice.type !== 'none' ? b.choice : null };
  if (!b) return [first];
  return [first, ...b.extra.map((x) => ({ text: fillFn(x.text), choice: x.choice?.type !== 'none' ? x.choice : null })).filter((x) => x.text)];
}

/**
 * Kirim satu bagian. Tombol/daftar dicoba lewat penyedia (Watzap); gagal/tidak didukung -> teks bernomor.
 * -> { waId, stored, shown: { buttons } | { list, listButton } | {} }
 */
export async function sendPart({ jid, part, send, sendButtons, sendList }) {
  const c = part.choice;
  if (c?.type === 'buttons' && typeof sendButtons === 'function' && part.text.length <= BUBBLE_LIMITS.body) {
    try {
      const r = await sendButtons(jid, part.text, c.options.map((title, i) => ({ id: `pilih_${i + 1}`, title })));
      return { waId: r?.waId, stored: part.text, shown: { buttons: [...c.options] } };
    } catch { /* teks bernomor di bawah */ }
  }
  if (c?.type === 'list' && typeof sendList === 'function' && part.text.length <= BUBBLE_LIMITS.body) {
    try {
      const r = await sendList(jid, part.text, c.button, c.options.map((title, i) => ({ id: `pilih_${i + 1}`, title })));
      return { waId: r?.waId, stored: part.text, shown: { list: [...c.options], listButton: c.button } };
    } catch { /* teks bernomor di bawah */ }
  }
  const text = numberedText(part.text, c);
  const r = await send(jid, text);
  return { waId: r?.waId, stored: text, shown: {} };
}

/**
 * Kirim bubble tambahan berurutan (di luar pipeline balasan bot, mis. konfirmasi jadwal dari Acesio).
 * store(hasil|null, part) dipanggil per bubble (null = gagal; berhenti). -> jumlah bubble yang terkirim.
 */
export async function sendExtraParts({ parts, jid, send, sendButtons, sendList, sleep, gapMs = 0, store }) {
  let n = 0;
  for (const part of parts) {
    if (gapMs && sleep) await sleep(gapMs);
    let x = null;
    try { x = await sendPart({ jid, part, send, sendButtons, sendList }); } catch { x = null; }
    store(x, part);
    if (!x) break;
    n++;
  }
  return n;
}

/**
 * Catat pilihan yang dikirim ke customer (untuk balasan judul / angka). key = template asal pilihan.
 * Beberapa pesan berpilihan dalam satu giliran bot ditampung semua; pickChoice mengosongkannya tiap pesan customer.
 */
export function rememberChoice(conv, choice, key, now) {
  if (!choice?.options?.length) return;
  const keep = Array.isArray(conv.choices?.groups) && now - (conv.choices.at || 0) < CHOICE_TTL_MS ? conv.choices.groups : [];
  conv.choices = { groups: [...keep, { key: key || '', options: [...choice.options] }].slice(-5), at: now };
}

/**
 * Balasan tepat setelah pesan berpilihan: judul pilihan (tombol/daftar ditekan) dari pesan mana pun di giliran itu,
 * atau angka "2" (teks bernomor) untuk pesan berpilihan terakhir -> { title, key }. Selain itu null.
 * Pilihan berlaku untuk satu balasan saja.
 */
export function pickChoice(conv, text, now) {
  const c = conv.choices;
  if (!c) return null;
  conv.choices = null;
  const groups = Array.isArray(c.groups) ? c.groups : [];
  if (!groups.length || now - (c.at || 0) > CHOICE_TTL_MS) return null;
  const t = String(text ?? '').trim();
  const m = /^(\d{1,2})\s*[.)]?$/.exec(t);
  if (m) {
    const g = groups[groups.length - 1], n = Number(m[1]);
    return n >= 1 && n <= g.options.length ? { title: g.options[n - 1], key: g.key } : null;
  }
  for (let i = groups.length - 1; i >= 0; i--) {
    const title = groups[i].options.find((o) => o.toLowerCase() === t.toLowerCase());
    if (title) return { title, key: groups[i].key };
  }
  return null;
}
