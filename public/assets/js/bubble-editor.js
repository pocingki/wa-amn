// Editor bubble template (halaman Pesan & Pengaturan > Agen CRM).
// Bubble 1 = kotak teks template yang sudah ada (data-src); editor ini menambah pilihan (tombol/daftar) untuk bubble 1,
// bubble tambahan (tambah, hapus, urutkan), dan pratinjau seperti WhatsApp. Batas sama dengan src/bubbles.js.
import { esc, icon, chatHTML, INP, BTN_LIGHT } from './lib.js';
import { fromFriendly } from './msg-vars.js';

export const LIMITS = { extra: 5, text: 1000, buttons: 3, buttonTitle: 20, rows: 10, rowTitle: 24, listButton: 20 };
// Pilihan bawaan sistem yang terkunci (tampil di pratinjau, tidak bisa diubah).
const LOCKED = {
  terms: { buttons: ['Saya Setuju', 'Ubah Data'] },
  schedule: {}, // teks biasa: penilaian kini dikirim di akhir percakapan booking, bukan di pesan ini
};
const SAMPLE = { nama: 'Kak Budi', bot: 'Asisten Virtual', admin: 'Admin', klinik: 'Klinik', tanggal: 'Jumat, 25 Desember 2026', jam: '10:00', layanan: 'Terapi', nominal: ' sebesar Rp 50.000', rekening: 'Transfer ke:\nBRI 1234567890' };

const states = new WeakMap(); // root -> Map(key -> state)

const blankChoice = () => ({ type: 'none', button: '', options: [] });
const toChoice = (c) => (c && ['buttons', 'list'].includes(c.type)
  ? { type: c.type, button: String(c.button || ''), options: Array.isArray(c.options) ? c.options.map(String) : [] } : blankChoice());

/** Status awal satu editor dari settings.bubbles[key]. */
export function bubbleState(cfg) {
  return {
    choice: toChoice(cfg?.choice),
    extra: (Array.isArray(cfg?.extra) ? cfg.extra : []).map((x) => ({ text: String(x?.text || ''), choice: toChoice(x?.choice) })),
  };
}

/** Bentuk yang dikirim ke server (pilihan kosong dibuang; validasi akhir di server). */
export function bubblePayload(st) {
  const ch = (c) => (c.type === 'none' ? { type: 'none' }
    : { type: c.type, options: c.options.map((o) => o.trim()).filter(Boolean), ...(c.type === 'list' ? { button: c.button.trim() } : {}) });
  return { choice: ch(st.choice), extra: st.extra.map((x) => ({ text: x.text, choice: ch(x.choice) })) };
}

/** Pesan peringatan untuk satu editor (sama dengan aturan server), [] bila aman. */
export function bubbleProblems(st, label = 'Bubble') {
  const out = [];
  const chk = (c, where) => {
    if (c.type === 'none') return;
    const isList = c.type === 'list', max = isList ? LIMITS.rows : LIMITS.buttons, maxT = isList ? LIMITS.rowTitle : LIMITS.buttonTitle;
    const opts = c.options.map((o) => o.trim()).filter(Boolean);
    if (!opts.length) out.push(`${where}: isi minimal satu pilihan, atau pilih "Tanpa".`);
    if (opts.length > max) out.push(`${where}: maksimal ${max} pilihan.`);
    const long = opts.find((o) => [...o].length > maxT);
    if (long) out.push(`${where}: "${long}" lebih dari ${maxT} karakter.`);
    if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) out.push(`${where}: ada pilihan yang sama.`);
    if (isList && [...c.button.trim()].length > LIMITS.listButton) out.push(`${where}: teks tombol daftar maksimal ${LIMITS.listButton} karakter.`);
  };
  chk(st.choice, `${label} (bubble 1)`);
  st.extra.forEach((x, i) => {
    if (!x.text.trim()) out.push(`${label} (bubble ${i + 2}): teks kosong. Isi atau hapus bubble ini.`);
    chk(x.choice, `${label} (bubble ${i + 2})`);
  });
  return out;
}

function choiceHTML(c, path, dis) {
  const isList = c.type === 'list', maxT = isList ? LIMITS.rowTitle : LIMITS.buttonTitle, max = isList ? LIMITS.rows : LIMITS.buttons;
  const radio = (v, l) => `<label class="inline-flex items-center gap-1"><input type="radio" name="bc-${esc(path)}" value="${v}" data-ctype="${esc(path)}" ${c.type === v ? 'checked' : ''} ${dis}> ${l}</label>`;
  return `<div class="bub-choice">
    <div class="flex flex-wrap items-center gap-3 text-xs text-gray-700"><span class="font-medium">Pilihan:</span>${radio('none', 'Tanpa')}${radio('buttons', 'Tombol (maks. 3)')}${radio('list', 'Daftar (maks. 10)')}</div>
    ${c.type === 'none' ? '' : `<div class="space-y-2 mt-2">
      ${isList ? `<div class="flex items-center gap-2"><label class="text-xs text-gray-600 shrink-0" for="bb-${esc(path)}">Teks tombol daftar</label><input id="bb-${esc(path)}" class="${INP} !py-1" maxlength="${LIMITS.listButton}" placeholder="Lihat pilihan" value="${esc(c.button)}" data-cbutton="${esc(path)}" ${dis}></div>` : ''}
      ${c.options.map((o, i) => `<div class="flex items-center gap-2"><span class="text-xs text-gray-500 w-5 text-right">${i + 1}.</span><input class="${INP} !py-1" maxlength="${maxT}" value="${esc(o)}" placeholder="Judul pilihan" aria-label="Pilihan ${i + 1}" data-copt="${esc(path)}" data-i="${i}" ${dis}><button type="button" class="bub-icon" data-cdel="${esc(path)}" data-i="${i}" aria-label="Hapus pilihan ${i + 1}" ${dis}>${icon('x', 'icon-xs')}</button></div>`).join('')}
      ${c.options.length < max && !dis ? `<button type="button" class="text-xs font-medium text-brand-800 hover:underline" data-cadd="${esc(path)}">+ Tambah pilihan</button>` : ''}
      <p class="text-[11px] text-gray-500">Judul maksimal ${maxT} karakter. Pilihan yang ditekan customer dibaca bot seperti pesan yang diketik.</p>
    </div>`}
  </div>`;
}

function editorHTML(key, st, { locked, dis, label }) {
  const n = st.extra.length;
  return `<div class="bub-ed space-y-3">
    ${locked ? `<p class="text-xs text-gray-600">${icon('lock', 'icon-xs')} ${LOCKED[key]?.buttons ? `Pilihan pesan ini dikunci sistem (tombol ${LOCKED[key].buttons.join(' / ')}).` : 'Pesan ini dikirim tanpa tombol/daftar pilihan. Bubble tambahan tetap bisa ditambahkan.'}</p>` : choiceHTML(st.choice, `${key}:0`, dis)}
    ${st.extra.map((x, i) => `<div class="bub-x">
      <div class="flex items-center justify-between gap-2 mb-1"><span class="text-xs font-semibold text-gray-700">Bubble ${i + 2}</span>
        ${dis ? '' : `<span class="flex gap-1">
          <button type="button" class="bub-icon" data-bup="${esc(key)}" data-i="${i}" aria-label="Naikkan bubble ${i + 2}" ${i === 0 ? 'disabled' : ''}>${icon('up', 'icon-xs')}</button>
          <button type="button" class="bub-icon" data-bdown="${esc(key)}" data-i="${i}" aria-label="Turunkan bubble ${i + 2}" ${i === n - 1 ? 'disabled' : ''}>${icon('down', 'icon-xs')}</button>
          <button type="button" class="bub-icon text-red-700" data-bdel="${esc(key)}" data-i="${i}" aria-label="Hapus bubble ${i + 2}">${icon('trash', 'icon-xs')}</button></span>`}</div>
      <textarea class="${INP}" rows="2" maxlength="${LIMITS.text}" aria-label="${esc(label)}: teks bubble ${i + 2}" data-btext="${esc(key)}" data-i="${i}" ${dis}>${esc(x.text)}</textarea>
      ${choiceHTML(x.choice, `${key}:${i + 1}`, dis)}
    </div>`).join('')}
    ${dis || n >= LIMITS.extra ? '' : `<button type="button" class="${BTN_LIGHT} !py-1 !text-xs" data-badd="${esc(key)}">+ Tambah bubble</button>`}
    <div class="bub-warn text-xs text-amber-800" role="status" aria-live="polite"></div>
    <details class="bub-prev-box"${n || st.choice.type !== 'none' ? ' open' : ''}><summary class="text-xs font-medium text-gray-700 cursor-pointer">Pratinjau di WhatsApp</summary>
      <div class="wa-body bub-prev" aria-label="Pratinjau ${esc(label)}"></div></details>
  </div>`;
}

const sample = (t) => String(fromFriendly(t || '')).replace(/\{(\w+)\}/g, (m, k) => SAMPLE[k.toLowerCase()] ?? m);
const shownOf = (c) => (c.type === 'buttons' ? { buttons: c.options.filter((o) => o.trim()) }
  : c.type === 'list' ? { list: c.options.filter((o) => o.trim()), listButton: c.button.trim() || 'Lihat pilihan' } : {});

function paintPreview(root, el, key) {
  const st = states.get(root).get(key);
  const src = el.dataset.src ? root.querySelector(`[name="${el.dataset.src}"]`) : null;
  const t0 = Date.now();
  const msgs = [{ id: key + '0', by: 'bot', ts: t0, text: sample(src?.value) || '(teks bubble 1 kosong)', ...(LOCKED[key] || shownOf(st.choice)) },
    ...st.extra.map((x, i) => ({ id: key + (i + 1), by: 'bot', ts: t0, text: sample(x.text) || '(kosong)', ...shownOf(x.choice) }))];
  const box = el.querySelector('.bub-prev');
  if (box) box.innerHTML = chatHTML(msgs, () => ({ own: false }));
  const w = el.querySelector('.bub-warn');
  if (w) w.textContent = bubbleProblems(st, el.dataset.label || 'Bubble').join(' ');
}

function paint(root, el) {
  const key = el.dataset.bkey;
  el.innerHTML = editorHTML(key, states.get(root).get(key), { locked: !!LOCKED[key], dis: el.dataset.dis || '', label: el.dataset.label || '' });
  paintPreview(root, el, key);
}

/**
 * Pasang semua editor [data-bkey] di dalam root. bubbles = settings.bubbles. dis = 'disabled' bila hanya-lihat.
 * Elemen: <div data-bkey="opening" data-src="openingMessage" data-label="Pesan pembuka"></div>
 */
export function mountBubbleEditors(root, bubbles = {}, { dis = '' } = {}) {
  const map = new Map();
  states.set(root, map);
  for (const el of root.querySelectorAll('[data-bkey]')) {
    map.set(el.dataset.bkey, bubbleState(bubbles?.[el.dataset.bkey]));
    if (dis) el.dataset.dis = dis;
    paint(root, el);
  }
  if (root.dataset.bubBound) return;
  root.dataset.bubBound = '1';
  const at = (path) => {
    const [key, idx] = String(path).split(':');
    const st = states.get(root)?.get(key);
    return st ? { key, st, c: Number(idx) === 0 ? st.choice : st.extra[Number(idx) - 1]?.choice } : null;
  };
  const elOf = (key) => root.querySelector(`[data-bkey="${CSS.escape(key)}"]`);
  root.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-badd],button[data-bdel],button[data-bup],button[data-bdown],button[data-cadd],button[data-cdel]');
    if (!b || b.disabled) return;
    const d = b.dataset, i = Number(d.i);
    let key;
    if (d.badd || d.bdel || d.bup || d.bdown) {
      key = d.badd || d.bdel || d.bup || d.bdown;
      const st = states.get(root).get(key), x = st.extra;
      if (d.badd && x.length < LIMITS.extra) x.push({ text: '', choice: blankChoice() });
      else if (d.bdel) x.splice(i, 1);
      else if (d.bup && i > 0) [x[i - 1], x[i]] = [x[i], x[i - 1]];
      else if (d.bdown && i < x.length - 1) [x[i + 1], x[i]] = [x[i], x[i + 1]];
    } else {
      const r = at(d.cadd || d.cdel);
      if (!r?.c) return;
      key = r.key;
      if (d.cadd) r.c.options.push('');
      else r.c.options.splice(i, 1);
    }
    e.preventDefault();
    const el = elOf(key);
    paint(root, el);
    if (d.badd) el.querySelectorAll('[data-btext]')[states.get(root).get(key).extra.length - 1]?.focus();
    if (d.cadd) [...el.querySelectorAll(`[data-copt="${CSS.escape(d.cadd)}"]`)].pop()?.focus();
  });
  root.addEventListener('change', (e) => {
    const p = e.target.dataset?.ctype;
    if (!p) return;
    const r = at(p);
    if (!r?.c) return;
    r.c.type = e.target.value;
    if (r.c.type !== 'none' && !r.c.options.length) r.c.options.push('');
    const max = r.c.type === 'list' ? LIMITS.rows : LIMITS.buttons;
    if (r.c.options.length > max) r.c.options = r.c.options.slice(0, max);
    paint(root, elOf(r.key));
  });
  root.addEventListener('input', (e) => {
    const d = e.target.dataset || {};
    let key = null;
    if (d.btext) { key = d.btext; states.get(root).get(key).extra[Number(d.i)].text = e.target.value; }
    else if (d.copt) { const r = at(d.copt); if (r?.c) { r.c.options[Number(d.i)] = e.target.value; key = r.key; } }
    else if (d.cbutton) { const r = at(d.cbutton); if (r?.c) { r.c.button = e.target.value; key = r.key; } }
    else if (e.target.name) {
      // Teks bubble 1 (kotak teks template) berubah: perbarui pratinjau editor yang memakainya.
      for (const el of root.querySelectorAll(`[data-bkey][data-src="${CSS.escape(e.target.name)}"]`)) paintPreview(root, el, el.dataset.bkey);
      return;
    }
    if (key) { const el = elOf(key); paintPreview(root, el, key); }
  });
}

/** Isi semua editor di root -> { kunci: { choice, extra } } untuk patch pengaturan. */
export function readBubbleEditors(root) {
  const map = states.get(root);
  return map ? Object.fromEntries([...map].map(([k, st]) => [k, bubblePayload(st)])) : {};
}

/** Semua peringatan editor di root (dipakai sebelum menyimpan). */
export function bubbleEditorProblems(root) {
  const map = states.get(root);
  if (!map) return [];
  return [...map].flatMap(([k, st]) => bubbleProblems(st, root.querySelector(`[data-bkey="${CSS.escape(k)}"]`)?.dataset.label || k));
}
