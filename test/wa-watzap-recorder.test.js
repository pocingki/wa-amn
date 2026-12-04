import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordWebhook, recordModeOn, RECORD_MAX_FILES } from '../src/wa-watzap-recorder.js';

const SECRET = 'token-rahasia-123456';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wz-rec-'));

test('recordModeOn hanya untuk nilai 1', () => {
  assert.equal(recordModeOn({ WATZAP_WEBHOOK_RECORD: '1' }), true);
  assert.equal(recordModeOn({ WATZAP_WEBHOOK_RECORD: 'true' }), false);
  assert.equal(recordModeOn({}), false);
});

test('token salah ditolak 401 dan tidak menulis file', () => {
  const dir = tmp();
  const r = recordWebhook({ rawBody: '{}', token: 'salah-salah-salah-xx', secret: SECRET, dir });
  assert.equal(r.status, 401);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('kiriman JSON disimpan apa adanya, header rahasia disamarkan', () => {
  const dir = tmp();
  const body = { event: 'message.received', data: { from: '628111', text: 'halo' } };
  const r = recordWebhook({ rawBody: Buffer.from(JSON.stringify(body)), headers: { 'content-type': 'application/json', cookie: 'sid=abc', 'x-watzap-x': 'y' }, token: SECRET, secret: SECRET, dir, now: () => 0 });
  assert.equal(r.status, 200);
  assert.equal(r.body.recorded, true);
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
  assert.deepEqual(saved.json, body);
  assert.equal(saved.headers.cookie, '[disamarkan]');
  assert.equal(saved.headers['x-watzap-x'], 'y');
  assert.ok(!JSON.stringify(saved).includes(SECRET));
});

test('body bukan JSON disimpan sebagai teks mentah', () => {
  const dir = tmp();
  recordWebhook({ rawBody: 'a=1&b=2', token: SECRET, secret: SECRET, dir });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'));
  assert.equal(saved.json, null);
  assert.equal(saved.raw, 'a=1&b=2');
});

test('berhenti merekam setelah batas file', () => {
  const dir = tmp();
  for (let i = 0; i < RECORD_MAX_FILES; i++) fs.writeFileSync(path.join(dir, `x${i}.json`), '{}');
  const r = recordWebhook({ rawBody: '{}', token: SECRET, secret: SECRET, dir });
  assert.equal(r.body.recorded, false);
  assert.equal(fs.readdirSync(dir).length, RECORD_MAX_FILES);
});
