// Backup salinan kedua (BACKUP_COPY_DIR) dan pemulihan penuh dari snapshot. Memakai DATA_DIR sementara (data uji).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-copy-'));
process.env.DATA_DIR = path.join(root, 'data');
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
const COPY = path.join(root, 'disk-lain');
process.env.BACKUP_COPY_DIR = COPY;
process.env.CLIENT_ID = 'uji';
delete process.env.DATA_KEY;

const D = await import('../src/db.js');
const store = await import('../src/store.js');

test('BACKUP_COPY_DIR di dalam DATA_DIR ditolak', () => {
  const prev = process.env.BACKUP_COPY_DIR;
  process.env.BACKUP_COPY_DIR = path.join(process.env.DATA_DIR, 'cadangan');
  assert.match(D.backupCopyRoot(process.env.DATA_DIR).error, /di dalam DATA_DIR/);
  process.env.BACKUP_COPY_DIR = process.env.DATA_DIR;
  assert.match(D.backupCopyRoot(process.env.DATA_DIR).error, /di dalam DATA_DIR/);
  process.env.BACKUP_COPY_DIR = prev;
  assert.equal(D.backupCopyRoot(process.env.DATA_DIR).error, null);
});

test('snapshot disalin ke lokasi kedua lalu seluruh instance dipulihkan dari salinan itu', () => {
  store.add({ phone: '6281100000001', name: 'Data Uji Satu' });
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'settings.json'), '{"uji":"asli"}');
  const f = D.backupNow({ force: true });
  const snap = D.backupDataSnapshot({ force: true, dbFile: f });
  const st = D.copyStatus();
  assert.equal(st.configured, true);
  assert.equal(st.ok, true, st.error || '');
  const copy = path.join(COPY, 'uji', path.basename(snap));
  assert.ok(fs.existsSync(path.join(copy, 'amnan.db')), 'database ada di salinan kedua');
  assert.ok(fs.existsSync(path.join(copy, 'settings.json')));

  // "bencana": data berubah/rusak setelah backup
  store.add({ phone: '6281100000002', name: 'Setelah Backup' });
  store.flush();
  D.closeAll();
  fs.writeFileSync(path.join(process.env.DATA_DIR, 'settings.json'), '{"uji":"rusak"}');

  const r = spawnSync(process.execPath, ['scripts/restore.js', '--from-snapshot', copy, '--yes'], {
    env: { ...process.env, ENV_FILE: path.join(root, 'tidak-ada.env') }, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'settings.json'), 'utf8')).uji, 'asli');
  assert.ok(fs.readdirSync(process.env.DATA_DIR).some((n) => n.startsWith('settings.json.before-restore-')), 'berkas lama disimpan, tidak dihapus');
  assert.deepEqual(store.all().map((l) => l.name), ['Data Uji Satu']);
  D.closeAll();
});

test('snapshot rusak: tidak ada yang diubah', () => {
  const bad = path.join(root, 'rusak');
  fs.mkdirSync(bad);
  fs.writeFileSync(path.join(bad, 'amnan.db'), 'bukan database');
  fs.writeFileSync(path.join(bad, 'settings.json'), '{"uji":"dari-rusak"}');
  const r = spawnSync(process.execPath, ['scripts/restore.js', '--from-snapshot', bad, '--yes'], { env: { ...process.env, ENV_FILE: path.join(root, 'tidak-ada.env') }, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'settings.json'), 'utf8')).uji, 'asli');
});
