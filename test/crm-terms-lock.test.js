// Agen CRM tidak bisa disimpan aktif tanpa teks S&K (instalasi baru: S&K bawaan kosong).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'terms-lock-'));
const settings = await import('../src/settings.js');

test('Agen CRM tidak bisa diaktifkan tanpa S&K; setelah S&K diisi bisa', () => {
  assert.equal(String(settings.get().crmAgent.termsText || ''), '', 'bawaan kosong');
  assert.throws(() => settings.update({ crmAgent: { enabled: true } }), /Isi teks S&K dulu/);
  assert.equal(settings.get().crmAgent.enabled, false, 'tidak tersimpan');
  assert.equal(settings.update({ crmAgent: { enabled: false, dpAmount: 'Rp 50.000' } }).crmAgent.dpAmount, 'Rp 50.000', 'agen mati tetap bisa disimpan');
  assert.ok(settings.update({ crmAgent: { enabled: true, termsText: '1. DP hangus bila batal' } }).crmAgent.enabled);
});
