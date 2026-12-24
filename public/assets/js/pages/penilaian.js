// Penilaian: nilai 1-5 + kritik & saran dari customer (ditanyakan bot di akhir percakapan booking).
// Penilaian hanya ada di WA-AMN (tidak dikirim ke Acesio). Data: GET /api/leads/feedbacks.
import { esc, api, INP, BTN_LIGHT, fmtDate, debounce, fmtNum } from '../lib.js';

let root = null, state = { rating: '', q: '', page: 1 }, seq = 0;
const LABEL = { 5: 'Sangat puas', 4: 'Puas', 3: 'Cukup', 2: 'Kurang puas', 1: 'Tidak puas' };
const TONE = { 5: 'bg-green-100 text-green-800', 4: 'bg-green-50 text-green-800', 3: 'bg-gray-100 text-gray-800', 2: 'bg-amber-100 text-amber-900', 1: 'bg-red-100 text-red-800' };
export const stars = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

export async function mount(el) {
  root = el;
  state = { rating: '', q: '', page: 1 };
  root.innerHTML = `
  <section class="space-y-4" aria-labelledby="pn-title">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 id="pn-title" class="text-2xl font-bold text-brand-800">Penilaian</h1>
        <p class="text-sm text-gray-600">Nilai dan kritik & saran customer setelah booking (ditanyakan bot 30 menit setelah chat sepi, sesudah "Selesaikan percakapan: Sudah bayar DP").</p>
      </div>
    </div>
    <div id="pn-sum" class="grid gap-3 sm:grid-cols-3" aria-live="polite"></div>
    <div class="card flex flex-wrap items-end gap-3">
      <label class="block text-sm"><span class="block font-medium mb-1">Nilai</span>
        <select id="pn-rating" class="${INP} w-auto">
          <option value="">Semua nilai</option><option value="low">Rendah (1-2)</option>
          ${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${n} - ${LABEL[n]}</option>`).join('')}
        </select></label>
      <label class="block text-sm grow min-w-[12rem]"><span class="block font-medium mb-1">Cari</span>
        <input id="pn-q" type="search" class="${INP}" placeholder="Nama, nomor, atau isi kritik" maxlength="100"></label>
    </div>
    <div id="pn-list" class="space-y-2" aria-live="polite"><p class="text-sm text-gray-600" role="status">Memuat…</p></div>
    <nav id="pn-pager" class="flex flex-wrap gap-2" aria-label="Halaman penilaian"></nav>
  </section>`;
  root.querySelector('#pn-rating').onchange = (e) => { state.rating = e.target.value; state.page = 1; load(); };
  root.querySelector('#pn-q').oninput = debounce((e) => { state.q = e.target.value.trim(); state.page = 1; load(); }, 250);
  await load();
}
export function unmount() { root = null; seq++; }

async function load() {
  const id = ++seq;
  const qs = new URLSearchParams({ page: String(state.page) });
  if (state.rating) qs.set('rating', state.rating);
  if (state.q) qs.set('q', state.q);
  let d;
  try { d = await api('/api/leads/feedbacks?' + qs); } catch (e) {
    if (id === seq && root) root.querySelector('#pn-list').innerHTML = `<p class="text-sm text-red-700" role="alert">Penilaian belum bisa dimuat: ${esc(e.message)}</p>`;
    return;
  }
  if (id !== seq || !root) return;
  root.querySelector('#pn-sum').innerHTML = summaryHTML(d);
  root.querySelector('#pn-list').innerHTML = d.items.length ? d.items.map(itemHTML).join('')
    : `<div class="card text-sm text-gray-600">${d.count_all ? 'Tidak ada penilaian yang cocok dengan filter.' : 'Belum ada penilaian. Penilaian muncul setelah customer menjawab pertanyaan nilai dari bot.'}</div>`;
  const pager = root.querySelector('#pn-pager');
  pager.innerHTML = d.pages > 1 ? Array.from({ length: d.pages }, (_, i) => i + 1)
    .map((n) => `<button type="button" data-p="${n}" class="${BTN_LIGHT}${n === d.page ? ' font-bold' : ''}" ${n === d.page ? 'aria-current="page"' : ''}>${n}</button>`).join('') : '';
  pager.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { state.page = Number(b.dataset.p); load(); }; });
}

export function summaryHTML(d) {
  const max = Math.max(1, ...Object.values(d.counts));
  return `
  <div class="card"><p class="text-sm text-gray-600">Rata-rata nilai</p>
    <p class="text-3xl font-bold text-brand-800">${d.average == null ? '–' : String(d.average).replace('.', ',')}<span class="text-base font-medium text-gray-500"> / 5</span></p>
    <p class="text-amber-500" aria-hidden="true">${d.average == null ? '' : stars(Math.round(d.average))}</p></div>
  <div class="card"><p class="text-sm text-gray-600">Jumlah penilaian</p>
    <p class="text-3xl font-bold text-brand-800">${fmtNum(d.count_all)}</p>
    <p class="text-sm text-gray-600">${fmtNum(d.with_text)} dengan kritik & saran</p></div>
  <div class="card space-y-1" aria-label="Sebaran nilai">${[5, 4, 3, 2, 1].map((n) => `
    <div class="flex items-center gap-2 text-sm"><span class="w-4 text-right">${n}</span>
      <span class="grow h-2 rounded bg-gray-100 overflow-hidden"><span class="block h-2 bg-amber-400" style="width:${Math.round((d.counts[n] / max) * 100)}%"></span></span>
      <span class="w-8 text-right tabular-nums">${fmtNum(d.counts[n])}</span></div>`).join('')}</div>`;
}

export function itemHTML(x) {
  const who = x.name || (x.phone ? '+' + x.phone : 'Customer');
  return `
  <article class="card space-y-1">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <b>${esc(who)}</b>
        <span class="text-xs px-2 py-0.5 rounded-full ${TONE[x.rating]}">${x.rating} - ${LABEL[x.rating]}</span>
        <span class="text-amber-500" aria-label="${x.rating} dari 5 bintang">${stars(x.rating)}</span>
      </div>
      <span class="text-xs text-gray-500">${x.at ? esc(fmtDate(x.at)) : ''}</span>
    </div>
    ${x.text ? `<p class="text-sm whitespace-pre-line">${esc(x.text)}</p>` : '<p class="text-sm text-gray-500">Tanpa kritik & saran</p>'}
    ${x.phone ? `<a href="#/percakapan?phone=${encodeURIComponent(x.phone)}" class="text-xs font-medium text-brand-700 underline hover:text-brand-900">Buka percakapan</a>` : ''}
  </article>`;
}
