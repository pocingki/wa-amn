// Identifikasi keluhan: tanda [KELUHAN]/[DARURAT] dari AI, penggabungan, validasi admin, prompt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractTags, mergeComplaint, sanitizeComplaint, complaintText, profileText } from '../src/complaint.js';
import { hardRules, buildSystemPrompt } from '../src/ai-reply.js';

test('extractTags: baris tanda dibuang dari teks; kategori/cerita/lama terbaca; "-" = kosong', () => {
  const r = extractTags('Baik Kak, semoga lekas membaik ya.\nBoleh tahu sudah berapa lama?\n[KELUHAN] kategori: Nyeri punggung | cerita: sakit saat membungkuk | lama: -');
  assert.equal(r.text, 'Baik Kak, semoga lekas membaik ya.\nBoleh tahu sudah berapa lama?');
  assert.deepEqual(r.complaint, { category: 'Nyeri punggung', story: 'sakit saat membungkuk', duration: '' });
  assert.equal(r.emergency, null);
  const d = extractTags('Mohon segera ke IGD terdekat ya Kak.\n[DARURAT] nyeri dada menjalar');
  assert.equal(d.text, 'Mohon segera ke IGD terdekat ya Kak.');
  assert.equal(d.emergency, 'nyeri dada menjalar');
  assert.deepEqual(extractTags('Halo Kak'), { text: 'Halo Kak', complaint: null, emergency: null, booking: false });
  assert.equal(extractTags('[KELUHAN] kategori: - | cerita: - | lama: -').complaint, null);
});

test('mergeComplaint: nilai kosong tidak menghapus; tanpa perubahan -> null', () => {
  const a = mergeComplaint(null, { category: 'Nyeri lutut', story: '', duration: '' }, 1000);
  assert.equal(a.category, 'Nyeri lutut');
  assert.equal(a.createdAt, 1000);
  const b = mergeComplaint(a, { category: '', story: 'setelah jatuh', duration: '2 minggu' }, 2000);
  assert.deepEqual([b.category, b.story, b.duration, b.createdAt, b.updatedAt], ['Nyeri lutut', 'setelah jatuh', '2 minggu', 1000, 2000]);
  assert.equal(mergeComplaint(b, { category: 'Nyeri lutut' }, 3000), null);
});

test('sanitizeComplaint: potong panjang, kosong -> null, bukan objek -> galat', () => {
  assert.equal(sanitizeComplaint({ category: ' ', story: '' }), null);
  assert.equal(sanitizeComplaint(null), null);
  assert.throws(() => sanitizeComplaint('teks'), /tidak valid/);
  assert.equal(sanitizeComplaint({ category: 'x'.repeat(100) }).category.length, 60);
  assert.equal(complaintText({ category: 'A', story: 'B', duration: 'C' }), 'Kategori: A; Cerita: B; Lama: C');
});

test('prompt: aturan keluhan kontekstual + format tanda; profil keluhan tercatat/belum', () => {
  const rules = hardRules(600).join('\n');
  assert.match(rules, /Jangan menanyakan keluhan ketika customer sedang membahas harga/);
  assert.match(rules, /\[KELUHAN\] kategori: \.\.\. \| cerita: \.\.\. \| lama: \.\.\./);
  assert.match(rules, /\[DARURAT\]/);
  const p1 = buildSystemPrompt({ maxReplyChars: 600, contextText: 'x', profile: profileText({ complaint: null, status: 'Warm Leads' }) });
  assert.match(p1, /Keluhan customer belum diketahui/);
  const p2 = profileText({ complaint: { category: 'Nyeri leher' } });
  assert.match(p2, /Jangan menanyakannya lagi/);
});

test('extractTags: [BOOKING] dikenali di baris sendiri atau di akhir kalimat, dan dibuang dari teks', async () => {
  for (const raw of ['Baik Kak, formulir kami kirim.\n[BOOKING]', 'Baik Kak, formulir kami kirim. [BOOKING]', 'Baik Kak, formulir kami kirim.\n- [booking]']) {
    const r = extractTags(raw);
    assert.equal(r.booking, true, raw);
    assert.equal(r.text, 'Baik Kak, formulir kami kirim.', raw);
  }
  assert.equal(extractTags('Klinik buka jam 8.').booking, false);
  const both = extractTags('Siap Kak.\n[KELUHAN] kategori: Nyeri punggung | cerita: - | lama: 2 minggu\n[BOOKING]');
  assert.equal(both.booking, true); assert.equal(both.complaint.category, 'Nyeri punggung'); assert.equal(both.text, 'Siap Kak.');
});
