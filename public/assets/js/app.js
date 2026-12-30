// Router halaman + status WhatsApp + notifikasi + menu akun di header.
import './platform.js';
import {
  $, api, esc, icon, getMe, ROLE_LABEL, csrfToken, onEvent, notify, debounce, toast, popMenu, waStatusView,
  loadSettings, getSettings, setBaseTitle, setUnreadTotal, getActiveChat, unlockAudio, soundOn, setSound,
  notificationState, requestNotifications, rememberPage, savedPage, isAdminRole, modal, field, send, setCsrfToken, INP,
} from './lib.js';

const ROUTES = {
  '/percakapan': './pages/percakapan.js',
  '/crm': './pages/crm.js',
  '/penilaian': './pages/penilaian.js',
  '/bot-tester': './pages/tester.js',
  '/pengaturan': './pages/pengaturan.js',
};
const TITLES = { '/percakapan': 'Percakapan Masuk', '/crm': 'CRM', '/penilaian': 'Penilaian', '/bot-tester': 'Bot Tester', '/pengaturan': 'Pengaturan' };
let current = null;
let navId = 0;
let brand = 'Amnan';
let pageTitle = '';

const updateTitle = () => setBaseTitle(`${pageTitle ? pageTitle + ' - ' : ''}${brand} - Lead Tracker Gateway`);

// ---------- router ----------
/** Menu khusus admin: default tersembunyi; dibuka hanya untuk admin, dihapus dari DOM untuk peran lain. Penegakan sebenarnya di server. */
let roleReady = null;
function applyRole() {
  roleReady ||= getMe().then((m) => {
    const admin = isAdminRole(m);
    document.querySelectorAll('[data-admin-only]').forEach((a) => { if (admin) a.hidden = false; else a.remove(); });
    return admin;
  }).catch(() => {
    document.querySelectorAll('[data-admin-only]').forEach((a) => a.remove()); // peran tidak diketahui: jangan tampilkan
    return false;
  });
  return roleReady;
}

async function go() {
  const raw = location.hash.slice(1).split('?')[0];
  if (raw === '' || raw === '/') {
    location.replace(savedPage() || '#/crm'); // hashchange memuat halaman yang sama dengan sebelum refresh
    return;
  }
  if (raw === '/pesan') { // menu lama: Pesan kini tab "Pesan bot" di Pengaturan (tautan/bookmark lama tetap jalan)
    try { sessionStorage.setItem('amn-pengaturan-tab', 'pesan'); } catch { /* abaikan */ }
    location.replace('#/pengaturan');
    return;
  }
  if (raw === '/integrasi') { // menu lama: Integrasi kini tab di Pengaturan
    if (!(await applyRole())) { // bukan admin: kembali ke CRM, bukan sekadar halaman kosong
      toast('Integrasi khusus Admin.', true);
      location.replace('#/crm');
      return;
    }
    try { sessionStorage.setItem('amn-pengaturan-tab', 'integrasi'); } catch { /* abaikan */ }
    location.replace('#/pengaturan');
    return;
  }
  let path = ROUTES[raw] ? raw : null;
  const id = ++navId;
  document.querySelectorAll('.nav-link').forEach((a) => {
    const on = a.dataset.r === path;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  current?.unmount?.();
  current = null;
  const view = $('#view');
  view.innerHTML = '';

  if (!path) { // rute tidak dikenal: 404 yang jelas
    pageTitle = 'Halaman tidak ditemukan';
    updateTitle();
    view.innerHTML = `<div class="card max-w-xl mx-auto text-center space-y-3 py-10">
      <h1 class="text-2xl font-bold text-brand-800">Halaman tidak ditemukan</h1>
      <p class="text-sm text-gray-600">Alamat <code class="bg-gray-100 px-1 rounded">${esc(location.hash)}</code> tidak ada atau sudah dipindahkan.</p>
      <p class="flex flex-wrap justify-center gap-2 pt-2">${Object.keys(ROUTES).map((r) => `<a href="#${r}" class="px-4 py-2 text-sm font-medium rounded-lg border border-gray-300 hover:bg-gray-50">${esc(TITLES[r])}</a>`).join('')}</p></div>`;
    announce('Halaman tidak ditemukan');
    return;
  }

  pageTitle = TITLES[path];
  rememberPage('#' + path);
  updateTitle();
  view.setAttribute('aria-busy', 'true');
  view.innerHTML = '<p class="text-sm text-gray-600" role="status">Memuat…</p>';
  try {
    const mod = await import(ROUTES[path]);
    if (id !== navId) return;
    current = mod;
    view.innerHTML = '';
    await mod.mount(view);
    if (id !== navId) return;
    view.removeAttribute('aria-busy');
    announce(`Halaman ${pageTitle}`);
    view.focus({ preventScroll: true });
  } catch (err) {
    console.error(err);
    if (id !== navId) return;
    view.removeAttribute('aria-busy');
    view.innerHTML = `<div class="card text-sm space-y-3" role="alert"><p class="text-red-700">Gagal memuat halaman: ${esc(err.message)}</p>
      <button type="button" id="retry-page" class="px-4 py-2 text-sm font-medium rounded-lg border border-gray-300 hover:bg-gray-50">Coba lagi</button></div>`;
    $('#retry-page').onclick = go;
  }
}
const announce = (t) => { $('#route-announcer').textContent = ''; setTimeout(() => ($('#route-announcer').textContent = t), 50); };

// ---------- status WhatsApp (terlihat juga di HP: ikon + teks ringkas) ----------
let prevWa = null;

function applyWa(status) {
  const b = waStatusView(status);
  const el = $('#wa-badge');
  el.className = `wa-badge ${b.cls}`;
  el.setAttribute('aria-label', `Status WhatsApp: ${b.long}`);
  $('#wa-icon').innerHTML = icon(b.icon, 'icon-sm');
  $('#wa-long').textContent = b.long;
  $('#wa-short').textContent = b.short;
}

function applyUnread(n) {
  document.querySelectorAll('.nav-unread').forEach((u) => {
    u.textContent = n > 99 ? '99+' : n;
    u.hidden = !n;
    u.setAttribute('aria-label', `${n} belum dibaca`);
  });
  setUnreadTotal(n);
}

async function refreshStatus() {
  try {
    const s = await api('/api/wa/status');
    prevWa = s.status;
    applyWa(s.status);
    applyUnread(s.unread || 0);
  } catch { /* abaikan; badge tetap di status terakhir */ }
}

// Pengingat di semua halaman selama balasan otomatis bot dimatikan (mis. saat admin mengatur promo).
function applyBotBanner() {
  const s = getSettings();
  const el = document.getElementById('bot-off');
  if (el && s) el.hidden = s.botEnabled !== false;
}

let brandColorSeen = null;
function applyBrand() {
  const s = getSettings();
  if (!s) return;
  const color = s.brandColor || '';
  if (brandColorSeen !== null && color !== brandColorSeen) refreshBrandAssets(); // warna diubah (mis. di tab lain atau dipulihkan dari riwayat)
  brandColorSeen = color;
  brand = s.brandName || brand;
  const tagline = s.brandTagline || '';
  $('#brand-name').textContent = brand;
  $('#brand-name').title = brand;
  $('#brand-tagline').textContent = tagline;
  $('#brand-tagline').title = tagline;
  $('#foot-brand').textContent = brand;
  $('#brand-link').setAttribute('aria-label', `${brand}, ke halaman CRM`);
  updateTitle();
}

// ---------- notifikasi ----------
function bellMenu() {
  const st = notificationState();
  const items = [];
  if (st === 'default') {
    items.push({ label: 'Aktifkan notifikasi browser', fn: async () => {
      const r = await requestNotifications();
      toast(r === 'granted' ? 'Notifikasi browser aktif' : 'Izin notifikasi tidak diberikan', r !== 'granted');
    } });
  } else if (st === 'granted') items.push({ label: 'Notifikasi browser: aktif', disabled: true });
  else if (st === 'denied') items.push({ label: 'Notifikasi diblokir (ubah di pengaturan situs browser)', disabled: true });
  else items.push({ label: 'Browser tidak mendukung notifikasi', disabled: true });
  items.push({ label: soundOn() ? 'Matikan bunyi notifikasi' : 'Aktifkan bunyi notifikasi', fn: () => { setSound(!soundOn()); toast(soundOn() ? 'Bunyi notifikasi aktif' : 'Bunyi notifikasi mati'); } });
  popMenu($('#bell-btn'), items);
}

function setupNotifications() {
  $('#bell-btn').innerHTML = icon('bell', 'icon-md');
  $('#bell-btn').onclick = bellMenu;
  // bunyi hanya boleh setelah ada gestur pengguna
  const unlock = () => { unlockAudio(); removeEventListener('pointerdown', unlock); removeEventListener('keydown', unlock); };
  addEventListener('pointerdown', unlock);
  addEventListener('keydown', unlock);
  try {
    if (notificationState() === 'default' && !sessionStorage.getItem('amnan:hint')) {
      sessionStorage.setItem('amnan:hint', '1');
      toast('Klik ikon lonceng di kanan atas untuk mengaktifkan notifikasi pesan baru.', false, { duration: 7000 });
    }
  } catch { /* abaikan */ }

  // Isi notifikasi sengaja generik: tidak memuat nama/nomor (layar kunci HP).
  onEvent('unread', (p) => applyUnread(p.total || 0));
  onEvent('wa:status', (p) => {
    applyWa(p.status);
    if (prevWa === 'connected' && p.status === 'disconnected') {
      notify('WhatsApp terputus', 'Bot tidak bisa membalas sampai terhubung kembali.', { level: 'alert', tag: 'wa-down', hash: '#/pengaturan' });
    }
    prevWa = p.status;
  });
  onEvent('message:new', (p) => {
    if (p.by && p.by !== 'customer') return;
    if (p.phone && getActiveChat() === p.phone && !document.hidden) return; // sedang dibaca
    notify('Pesan baru', 'Ada pesan baru dari pelanggan.', { tag: 'msg', hash: '#/percakapan' });
  });
  onEvent('lead:hot', () => notify('Lead Hot', 'Ada lead Hot yang perlu segera ditindaklanjuti.', { level: 'alert', tag: 'hot', hash: '#/crm' }));
  onEvent('conversation:attention', () => notify('Perlu perhatian', 'Ada percakapan yang butuh ditangani admin.', { level: 'alert', tag: 'attn', hash: '#/percakapan' }));
  onEvent('resync', debounce(refreshStatus, 500));
}

// ---------- menu akun (lingkaran kanan atas) ----------
function setupAccount() {
  const btn = $('#avatar-btn'), menu = $('#avatar-menu');
  const open = (on) => {
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (on) menu.querySelector('a,button')?.focus();
  };
  btn.onclick = (e) => { e.stopPropagation(); open(menu.hidden); };
  document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) open(false); });
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { open(false); btn.focus(); }
    else if (e.key === 'Tab') {
      const f = [...menu.querySelectorAll('a,button')];
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  });
  $('#btn-passwd').onclick = () => { open(false); changePassword(); };
  $('#btn-signout').onclick = async () => {
    try { await fetch('/logout', { method: 'POST', headers: { 'X-CSRF-Token': csrfToken() } }); } catch { /* tetap ke halaman login */ }
    location.href = '/login';
  };
  applyRole();
  getMe().then((m) => {
    $('#me-name').textContent = m.user;
    $('#me-role').textContent = ROLE_LABEL[m.role] || m.role || 'Admin';
    btn.setAttribute('aria-label', `Akun: ${m.user}`);
  }).catch(() => { $('#me-name').textContent = '-'; $('#me-role').textContent = '-'; });
}

// ---------- logo: pakai logo yang diunggah di Pengaturan bila ada (tanpa onload inline, sesuai CSP) ----------
// Urutan: /brand/logo (diunggah) -> assets/img/logo.png (cara lama) -> ikon favicon.
function setupLogo(v = '') {
  const show = (src) => {
    const logo = $('#brand-logo');
    logo.src = src;
    logo.hidden = false;
    $('#brand-mark').hidden = true;
  };
  const tryLoad = (src, next) => {
    const probe = new Image();
    probe.onload = () => show(probe.src);
    probe.onerror = next;
    probe.src = src;
  };
  const fallback = () => {
    $('#brand-logo').hidden = true;
    $('#brand-mark').hidden = false;
  };
  tryLoad(`/brand/logo${v ? `?v=${v}` : ''}`, () => tryLoad('assets/img/logo.png', fallback));
}

/** Muat ulang warna, favicon, dan logo setelah diubah (cache-bust agar langsung tampil). */
function refreshBrandAssets() {
  const v = Date.now();
  const css = $('#brand-css');
  if (css) css.href = `/brand.css?v=${v}`;
  const ico = $('#brand-icon');
  if (ico) ico.href = `/brand/favicon?v=${v}`;
  $('#brand-mark').src = `/brand/favicon?v=${v}`;
  setupLogo(v);
}

// ---------- mulai ----------
$('#year').textContent = new Date().getFullYear();
setupLogo();
setupAccount();
setupNotifications();
window.addEventListener('hashchange', go);
window.addEventListener('settings-changed', applyBrand);
window.addEventListener('settings-changed', applyBotBanner);
window.addEventListener('brand-changed', refreshBrandAssets);
loadSettings().then(() => { applyBrand(); applyBotBanner(); }).catch(() => {});
refreshStatus();
go();

// Ganti password sendiri. Server mengganti sesi ini dengan sesi baru (token CSRF baru); perangkat lain keluar.
function changePassword() {
  const pw = (name, label, auto, hint = '') => field(label, `<input name="${name}" type="password" class="${INP}" autocomplete="${auto}" required maxlength="200">`, hint);
  modal('Ganti password', [
    pw('currentPassword', 'Password lama', 'current-password'),
    pw('newPassword', 'Password baru', 'new-password', 'Minimal 8 karakter. Hindari sandi umum seperti 12345678.'),
    pw('confirmPassword', 'Ulangi password baru', 'new-password'),
  ].join(''), async (form) => {
    const f = new FormData(form);
    const currentPassword = String(f.get('currentPassword') || '');
    const newPassword = String(f.get('newPassword') || '');
    if (newPassword !== String(f.get('confirmPassword') || '')) throw new Error('Ulangi password baru: isinya belum sama.');
    const r = await send('/api/me/password', { currentPassword, newPassword });
    if (r?.csrfToken) setCsrfToken(r.csrfToken);
    toast('Password diganti. Perangkat lain perlu masuk ulang.');
  }, 'Ganti password');
}
