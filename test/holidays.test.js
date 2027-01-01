// Hari libur nasional: modul murni, simpan/muat pengaturan, dan blok yang masuk ke konteks AI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  HOLIDAYS_2027, HOLIDAY_DEFAULTS, cleanHolidaySettings, holidaySettingsProblem, mergeHolidayDefaults,
  buildHolidayContext, formatHolidayDate, isIsoDate, todayJakarta,
} from '../public/assets/js/holidays.js';
import { createAiReply } from '../src/ai-reply.js';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'amnan-hol-'));
delete process.env.DATA_KEY;
const settings = await import('../src/settings.js');

// 2027-03-09 08:00 WIB = 2027-03-09T01:00Z
const T = Date.parse('2027-03-09T01:00:00Z');

test('daftar 2027: 26 tanggal sah, urut, tanpa duplikat', () => {
  assert.equal(HOLIDAYS_2027.length, 26);
  const d = HOLIDAYS_2027.map((x) => x.date);
  assert.ok(d.every(isIsoDate));
  assert.deepEqual([...d].sort(), d);
  assert.equal(new Set(d).size, d.length);
  assert.equal(formatHolidayDate('2027-03-10'), 'Rabu, 10 Maret 2027');
  assert.equal(formatHolidayDate('2027-08-17'), 'Selasa, 17 Agustus 2027');
});

test('isIsoDate menolak tanggal yang tidak ada', () => {
  assert.ok(isIsoDate('2028-02-29'));
  for (const s of ['2027-02-29', '2027-13-01', '27-01-01', '', null, '2027-1-1']) assert.equal(isIsoDate(s), false, String(s));
});

test('todayJakarta memakai zona WIB', () => {
  assert.equal(todayJakarta(Date.parse('2027-03-08T18:00:00Z')), '2027-03-09'); // 01:00 WIB
  assert.equal(todayJakarta(Date.parse('2027-03-08T16:00:00Z')), '2027-03-08'); // 23:00 WIB
});

test('clean: buang rusak, satu per tanggal, urut; validasi memberi pesan', () => {
  const c = cleanHolidaySettings({ enabled: true, note: ' x ', dates: [
    { date: '2027-05-01', name: 'B' }, { date: '2027-01-01', name: ' A\n' }, { date: '2027-01-01', name: 'dup' },
    { date: 'salah', name: 'X' }, { date: '2027-02-02', name: '' }, null,
  ] });
  assert.deepEqual(c, { enabled: true, note: 'x', closedWeekdays: [0], dates: [{ date: '2027-01-01', name: 'A' }, { date: '2027-05-01', name: 'B' }] });
  assert.equal(holidaySettingsProblem({ dates: [{ date: '2027-02-30', name: 'A' }] }), 'Hari libur #1: tanggal tidak valid.');
  assert.match(holidaySettingsProblem({ dates: [{ date: '2027-02-03', name: ' ' }] }), /nama wajib/);
  assert.equal(holidaySettingsProblem({ enabled: true, dates: [] }), '');
  assert.equal(holidaySettingsProblem({ closedWeekdays: [7] }), 'Hari tutup mingguan tidak valid.');
  assert.deepEqual(cleanHolidaySettings({ closedWeekdays: [6, 0, 0, 9, 'x'] }).closedWeekdays, [0, 6]);
  assert.deepEqual(cleanHolidaySettings({ closedWeekdays: [] }).closedWeekdays, [], 'boleh tanpa hari tutup mingguan');
});

test('hari Minggu tutup: tercantum di konteks, Sabtu -> besok (Minggu) ditandai TUTUP', () => {
  const sat = Date.parse('2027-03-13T03:00:00Z'); // Sabtu 13 Maret 2027, 10:00 WIB
  const t = buildHolidayContext({ ...HOLIDAY_DEFAULTS, enabled: true }, sat);
  assert.match(t, /Klinik TUTUP setiap hari Minggu\./);
  assert.match(t, /Hari ini: Sabtu, 13 Maret 2027\. Besok: Minggu, 14 Maret 2027 \(klinik TUTUP\)\./);
  const none = buildHolidayContext({ ...HOLIDAY_DEFAULTS, enabled: true, closedWeekdays: [] }, sat);
  assert.ok(!/setiap hari/.test(none));
  assert.match(none, /Besok: Minggu, 14 Maret 2027\./);
  // Tanggal merah di hari kerja juga ditandai TUTUP pada "hari ini".
  assert.match(buildHolidayContext({ ...HOLIDAY_DEFAULTS, enabled: true }, T), /Hari ini: Selasa, 9 Maret 2027 \(klinik TUTUP\)/);
});

test('isi ulang bawaan tidak menimpa tanggal yang sudah ada', () => {
  const out = mergeHolidayDefaults([{ date: '2027-01-01', name: 'Libur kantor' }, { date: '2028-01-01', name: 'Tahun Baru 2028' }]);
  assert.equal(out.length, 27);
  assert.equal(out[0].name, 'Libur kantor');
  assert.equal(out.at(-1).date, '2028-01-01');
});

test('konteks: kosong bila nonaktif; aktif memuat hari ini, BESOK, hanya tanggal ke depan', () => {
  assert.equal(buildHolidayContext({ ...HOLIDAY_DEFAULTS, enabled: false }, T), '');
  const t = buildHolidayContext({ ...HOLIDAY_DEFAULTS, enabled: true }, T);
  assert.match(t, /Hari ini: Selasa, 9 Maret 2027 \(klinik TUTUP\)\. Besok: Rabu, 10 Maret 2027 \(klinik TUTUP\)\./);
  assert.match(t, /- Selasa, 9 Maret 2027: Cuti bersama Idul Fitri \(HARI INI\)/);
  assert.match(t, /- Rabu, 10 Maret 2027: Idul Fitri 1448 H \(BESOK\)/);
  assert.ok(!t.includes('1 Januari 2027'), 'tanggal lewat tidak dikirim');
  assert.match(t, /Klinik tutup/);
  const none = buildHolidayContext({ enabled: true, dates: [] }, T);
  assert.match(none, /Tidak ada hari libur/);
});

test('pengaturan: bawaan nonaktif + daftar 2027; simpan, validasi, publicView', () => {
  const c = settings.get();
  assert.equal(c.holidays.enabled, false);
  assert.deepEqual(c.holidays.closedWeekdays, [0], 'bawaan: Minggu tutup');
  assert.equal(c.holidays.dates.length, 26);
  const r = settings.update({ holidays: { enabled: true, dates: [{ date: '2027-03-10', name: 'Lebaran' }] } });
  assert.equal(r.holidays.enabled, true);
  assert.deepEqual(r.holidays.dates, [{ date: '2027-03-10', name: 'Lebaran' }]);
  assert.equal(r.holidays.note, HOLIDAY_DEFAULTS.note, 'catatan tidak diubah bila tidak dikirim');
  assert.throws(() => settings.update({ holidays: { dates: [{ date: 'x', name: 'y' }] } }), (e) => e.code === 'VALIDATION');
  assert.equal(settings.get().holidays.dates.length, 1, 'galat -> tidak berubah');
  assert.equal(settings.publicView(settings.get()).holidays.enabled, true);
});

test('AI: blok libur ikut di system prompt bila aktif, tidak bila nonaktif', async () => {
  const run = async (holidays) => {
    const seen = [];
    const ai = createAiReply({
      chat: async (a) => { seen.push(a); return { text: 'Mohon maaf Kak, besok klinik tutup.', usage: {} }; },
      quota: { reserve: () => ({ ok: true }), commit: () => {}, refund: () => {} },
      knowledge: () => ({ text: '### Jam buka\nSenin-Sabtu 09.00-17.00', used: 1, truncated: false }),
      getSettings: () => ({ ai: { enabled: true, provider: 'anthropic', model: 'm' }, knowledge: [], holidays }),
      getKey: () => 'k', now: () => T,
    });
    const r = await ai.reply({ conv: { messages: [] }, msg: { text: 'besok buka ga?', kind: 'text' }, key: 'w', customerKey: 'c' });
    assert.equal(r.ok, true);
    return seen[0].system;
  };
  const on = await run({ ...HOLIDAY_DEFAULTS, enabled: true });
  assert.match(on, /Hari libur nasional \(klinik tutup\)[\s\S]*\(BESOK\)[\s\S]*### Jam buka/);
  const off = await run({ ...HOLIDAY_DEFAULTS, enabled: false });
  assert.ok(!off.includes('Hari libur nasional'));
  assert.match(off, /### Jam buka/);
});
