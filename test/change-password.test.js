// Ganti password sendiri (menu Akun): POST /api/me/password. Menjalankan server.js sungguhan.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Client, PASSWORD } from './helpers/server.js';

let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });

const NEW_PW = 'Sandi-Baru-Acesio-2027';

test('ganti password: sandi lama salah ditolak, sandi baru lemah ditolak, tanpa CSRF ditolak', async () => {
  const c = new Client(srv.base);
  await c.login();
  const wrong = await c.post('/api/me/password', { currentPassword: 'bukan-sandi-lama', newPassword: NEW_PW });
  assert.equal(wrong.status, 400);
  assert.match(wrong.json.error, /lama salah/i);
  const weak = await c.post('/api/me/password', { currentPassword: PASSWORD, newPassword: 'pendek' });
  assert.equal(weak.status, 400);
  assert.match(weak.json.error, /minimal 8/i);
  const same = await c.post('/api/me/password', { currentPassword: PASSWORD, newPassword: PASSWORD });
  assert.equal(same.status, 400);
  const noCsrf = await c.post('/api/me/password', { currentPassword: PASSWORD, newPassword: NEW_PW }, { noCsrf: true });
  assert.equal(noCsrf.status, 403);
  // Sandi lama masih berlaku setelah semua penolakan di atas.
  assert.equal((await new Client(srv.base).login()).headers.get('location'), '/');
});

test('ganti password: sesi ini tetap masuk, sesi lain keluar, sandi lama tidak berlaku lagi', async () => {
  const me = new Client(srv.base);
  await me.login();
  const other = new Client(srv.base);
  await other.login();
  assert.equal((await other.get('/api/me')).status, 200);

  const r = await me.post('/api/me/password', { currentPassword: PASSWORD, newPassword: NEW_PW });
  assert.equal(r.status, 200, r.text);
  assert.equal(typeof r.json.csrfToken, 'string');
  assert.equal(r.json.csrfToken, decodeURIComponent(me.jar.get('csrf')), 'cookie csrf baru dikirim');

  assert.equal((await me.get('/api/me')).status, 200, 'sesi yang mengganti tetap masuk');
  assert.equal((await me.post('/api/me/password', { currentPassword: 'x', newPassword: 'y' })).status, 400, 'CSRF baru berlaku');
  assert.equal((await other.get('/api/me')).status, 401, 'sesi lain dikeluarkan');

  const oldLogin = await new Client(srv.base).login();
  assert.match(oldLogin.headers.get('location') || '', /error/, 'sandi lama ditolak');
  const newLogin = await new Client(srv.base).login(undefined, NEW_PW);
  assert.equal(newLogin.headers.get('location'), '/', 'sandi baru diterima');
});
