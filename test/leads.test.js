// Uji logika deteksi dan pembuatan lead (tanpa WhatsApp).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'amnan-test-'));

// tes aturan "platform": salin keywords.json dengan leadRule platform (bawaan produksi: all)
const kw = JSON.parse(fs.readFileSync('config/keywords.json', 'utf8'));
process.env.KEYWORDS_FILE = path.join(process.env.DATA_DIR, 'keywords.test.json');
fs.writeFileSync(process.env.KEYWORDS_FILE, JSON.stringify({ ...kw, leadRule: 'platform' }));

const { detect, ingest, qualifies, classify, hotMatches, cleanWaName, isBlankName } = await import('../src/leads.js');
const store = await import('../src/store.js');

// deteksi platform dan keyword
let r = detect('Halo kak, saya lihat di Instagram, mau tanya harga paket');
assert.equal(r.platform, 'Instagram');
assert.deepEqual(r.keywords.sort(), ['harga', 'instagram', 'paket', 'tanya']);

r = detect('Kak info dong');
assert.equal(r.platform, 'Lainnya');
assert.deepEqual(r.keywords, ['info']);

// "ig" tidak boleh cocok di dalam kata lain
assert.equal(detect('digital marketing').platform, 'Lainnya');
assert.equal(detect('dari IG ya').platform, 'Instagram');

// pesan pertama membuat lead, pesan berikutnya dari nomor sama tidak
let a = ingest({ phone: '6281200000001', name: 'Budi', text: 'Halo, lihat iklan di facebook, mau order' });
assert.equal(a.created, true);
assert.equal(a.lead.platform, 'Facebook');
assert.equal(a.lead.status, 'Cold Leads'); // pesan pertama ('order' bukan sinyal transaksi)

a = ingest({ phone: '6281200000001', name: 'Budi', text: 'Ada promo?' });
assert.equal(a.created, false);
assert.equal(a.lead.messageCount, 2);
assert.equal(store.all().length, 1);

// chat tanpa kata kunci platform bukan lead (aturan default: platform)
a = ingest({ phone: '6281200000002', name: '', text: 'Selamat siang' });
assert.equal(a.created, false);
assert.equal(a.ignored, true);
assert.equal(store.all().length, 1);

// trigger saja (tanpa platform) juga belum cukup pada aturan default
a = ingest({ phone: '6281200000002', name: '', text: 'Mau tanya harga paket' });
assert.equal(a.ignored, true);
assert.equal(store.all().length, 1);

// platform disebut di chat berikutnya (bukan pesan pertama) -> tetap jadi lead (lead boleh dibuat di pesan mana pun)
a = ingest({ phone: '6281200000002', name: 'Sari', text: 'Saya lihat dari TikTok', customerCount: 3 });
assert.equal(a.created, true);
assert.equal(a.lead.messageCount, 3);
assert.equal(store.all().length, 2);
a = ingest({ phone: '6281200000003', name: 'Sari', text: 'Saya lihat dari TikTok' }); // pesan pertama
assert.equal(a.created, true);
assert.equal(a.lead.platform, 'TikTok');
assert.equal(store.all().length, 3);
store.flush();
const { getDb } = await import('../src/db.js');
assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM leads').get().n, 3);

// aturan lain
assert.equal(qualifies(detect('tanya harga'), 'keyword'), true);
assert.equal(qualifies(detect('selamat pagi'), 'keyword'), false);
assert.equal(qualifies(detect('selamat pagi'), 'all'), true);

// ubah status
const id = store.all()[0].id;
assert.equal(store.update(id, { status: 'Hot Leads' }).status, 'Hot Leads');
assert.equal(store.update('tidak-ada', { status: 'Hot Leads' }), null);

// ---- sinyal Hot: banyak kemungkinan, imbuhan, negasi ----
const H = (t) => hotMatches(t, ['booking', 'transfer', 'bayar', 'pembayaran', 'dp', 'sudah tf', 'lunas', 'konfirmasi pembayaran']);
assert.deepEqual(H('saya mau booking'), ['booking']);
assert.deepEqual(H('sudah ditransfer ya'), ['transfer']); // imbuhan di-
assert.deepEqual(H('ini bukti pembayarannya'), ['pembayaran']); // imbuhan -nya
assert.deepEqual(H('cara bayar gimana'), ['bayar']);
assert.deepEqual(H('DP nya berapa'), []); // pertanyaan bukan sinyal Hot
assert.deepEqual(H('belum transfer kak'), []); // negasi
assert.deepEqual(H('tidak jadi booking'), []);
assert.deepEqual(H('bunga ga transfer'), []);
assert.deepEqual(H('halo dp'), ['dp']);
assert.deepEqual(H('adpokat'), []); // bukan kata utuh

// ---- status & data leads otomatis ----
const m1 = { text: 'Halo dari Instagram', phone: '1', ts: 1000, customerCount: 1 };
const H24 = 24 * 3600000;
const c1 = classify(null, m1);
assert.equal(c1.lead.status, 'Cold Leads'); // pesan masuk pertama kali + keyword platform
assert.equal(c1.lead.dataType, 'New');
assert.equal(classify(null, { ...m1, text: 'mau booking' }).ignored, true); // tanpa platform bukan lead
assert.equal(classify(null, { ...m1, customerCount: 2 }).created, true); // lead boleh dibuat di pesan ke-2 dst
// Hot langsung di pesan pertama (sinyal pasti: sudah transfer dst); 'booking' saja hanya sinyal lemah
assert.equal(classify(null, { ...m1, text: 'dari Instagram, mau booking' }).lead.status, 'Cold Leads');
const h1 = classify(null, { ...m1, text: 'dari Instagram, sudah transfer' });
assert.equal(h1.lead.status, 'Hot Leads');
assert.equal(h1.lead.dataType, 'New');
assert.equal(h1.lead.transactionCount, 1);

// Cold -> Warm memakai skor (bukan lagi "lebih dari 10 pesan"): 11 pesan saja = 3 poin, tetap Cold
let w = c1.lead;
for (let n = 2; n <= 11; n++) {
  w = classify(w, { text: 'oke', ts: 1000 + n, customerCount: n }).lead;
  assert.equal(w.status, 'Cold Leads', 'pesan ke-' + n);
  assert.equal(w.dataType, 'New');
}
w = classify({ ...w, data: { nama: 'Budi', keluhan: 'pinggang' } }, { text: 'oke', ts: 2000, customerCount: 12 });
assert.equal(w.lead.status, 'Warm Leads'); // 4 (pesan) + 2 (data) >= 5
assert.match(w.lead.statusReason, /12 pesan dari customer/);
// Hot di pesan lanjutan, tidak turun lagi
let c4 = classify(w.lead, { text: 'saya transfer sekarang', ts: 3000, customerCount: 12 });
assert.equal(c4.lead.status, 'Hot Leads');
assert.equal(c4.lead.dataType, 'New'); // baru satu kali transaksi
assert.equal(c4.lead.transactionCount, 1);
// pesan lain dalam transaksi yang sama tidak dihitung transaksi baru
let c5 = classify(c4.lead, { text: 'ini bukti transfer', ts: 4000, customerCount: 13 });
assert.equal(c5.lead.transactionCount, 1);
assert.equal(c5.lead.dataType, 'New');
assert.equal(classify(c5.lead, { text: 'terima kasih', ts: 5000, customerCount: 14 }).lead.status, 'Hot Leads');
// chat biasa (tanpa sinyal transaksi) setelah jeda: tetap New
assert.equal(classify(c5.lead, { text: 'halo kak', ts: 4000 + H24, customerCount: 15 }).lead.dataType, 'New');
// sinyal lagi 24 jam kemudian masih siklus yang sama (siklus terbuka 30 hari) -> tetap New
const c6a = classify(c5.lead, { text: 'mau booking lagi', ts: 4000 + H24, customerCount: 15 });
assert.equal(c6a.lead.transactionCount, 1);
assert.equal(c6a.lead.dataType, 'New');
// sesudah siklus ditutup / lewat 30 hari -> siklus ke-2 -> Existing, permanen, tetap Hot
let c6 = classify(c5.lead, { text: 'mau booking lagi', ts: 4000 + 31 * H24, customerCount: 15 });
assert.equal(c6.lead.transactionCount, 2);
assert.equal(c6.lead.dataType, 'Existing');
assert.equal(c6.lead.status, 'Hot Leads');
assert.match(c6.lead.dataReason, /transaksi ke-2/);
assert.equal(classify(c6.lead, { text: 'halo', ts: 4000 + 60 * H24, customerCount: 16 }).lead.dataType, 'Existing');
// transaksi pertama saat Cold/Warm lalu kedua -> Existing juga; tapi tanpa transaksi pertama tidak Existing
assert.equal(classify(c1.lead, { text: 'halo lagi', ts: 1000 + 3 * H24, customerCount: 2 }).lead.dataType, 'New');
// lead lama berstatus Hot tanpa catatan transaksi dianggap sudah 1 transaksi
const legacy = { ...c1.lead, status: 'Hot Leads', lastMessageAt: 1000 };
delete legacy.transactionCount;
delete legacy.transactionCycles; // lead lama sungguhan tidak punya field siklus
assert.equal(classify(legacy, { text: 'sudah transfer lagi', ts: 1000 + 31 * H24, customerCount: 5 }).lead.dataType, 'Existing');
// Existing (lama) tidak lagi menjadikan Hot: konsep pelanggan lama kini Patient/Inactive dari data kunjungan Acesio
const ex = classify({ ...c1.lead, dataType: 'Existing', dataTypeManual: true }, { text: 'halo', ts: 2000, customerCount: 2 });
assert.equal(ex.lead.status, 'Cold Leads');
// Patient tidak turun ke Cold/Warm saat chat, tetapi naik ke Hot bila ada sinyal transaksi
const pt = { ...c1.lead, status: 'Patient', hotStage: null };
assert.equal(classify(pt, { text: 'berapa harga terapinya?', ts: 2000, customerCount: 9 }).lead.status, 'Patient');
assert.equal(classify(pt, { text: 'sudah transfer kak', ts: 2000, customerCount: 9 }).lead.status, 'Hot Leads');
// Inactive yang chat lagi -> Warm (pasien lama kembali)
const ia = classify({ ...c1.lead, status: 'Inactive', hotStage: null }, { text: 'halo kak', ts: 2000, customerCount: 9 });
assert.equal(ia.lead.status, 'Warm Leads');
assert.match(ia.lead.statusReason, /Pasien lama/);
// Klien: Warm = sudah bertanya harga atau layanan (cukup sekali)
assert.equal(classify(c1.lead, { text: 'layanannya apa saja kak', ts: 2000, customerCount: 2 }).lead.status, 'Warm Leads');
// nilai manual tidak ditimpa sistem (transaksi tetap dihitung)
const ms = classify({ ...c1.lead, statusManual: true }, { text: 'booking', ts: 2000, customerCount: 5 });
assert.equal(ms.lead.status, 'Cold Leads');
assert.equal(ms.lead.transactionCount, 1);
assert.equal(classify({ ...c5.lead, dataTypeManual: true }, { text: 'booking lagi', ts: 4000 + 31 * H24, customerCount: 15 }).lead.dataType, 'New');
// konfigurasi bisa ditimpa
const { warmScore: _ws, ...kwOld } = JSON.parse(fs.readFileSync('config/keywords.json', 'utf8'));
const cfg = { ...kwOld, warmAfterMessages: 1 }; // tanpa warmScore -> fallback warmAfterMessages
assert.equal(classify(c1.lead, { text: 'oke', ts: 2000, customerCount: 2 }, cfg).lead.status, 'Warm Leads');

// bawaan produksi (leadRule all): pesan pertama tanpa keyword apa pun langsung Cold; bukan pesan pertama tetap tidak
assert.equal(kw.leadRule, 'all');
const al = classify(null, { text: 'Halo kak', phone: '9', ts: 1000, customerCount: 1 }, kw);
assert.equal(al.lead.status, 'Cold Leads');
assert.equal(al.lead.platform, 'Lainnya');
assert.equal(classify(null, { text: 'Halo kak', ts: 1000, customerCount: 2 }, kw).created, true); // pesan ke-2 pun boleh jadi lead

console.log('Semua uji lolos');

// ---- sesi C2: nama WhatsApp (waName) dan nomor ----
// cleanWaName: spasi/baris baru dirapikan, 2-100 karakter, selain itu ''
assert.equal(cleanWaName('  Rina   Putri '), 'Rina Putri');
assert.equal(cleanWaName('Rina\nPutri\r\n\tS'), 'Rina Putri S'); // tanpa baris baru
assert.equal(cleanWaName('A'), '');
assert.equal(cleanWaName('   '), '');
assert.equal(cleanWaName('ab'), 'ab');
assert.equal(cleanWaName('x'.repeat(100)), 'x'.repeat(100));
assert.equal(cleanWaName('x'.repeat(101)), '');
assert.equal(cleanWaName(null), '');
assert.equal(cleanWaName(undefined), '');
assert.equal(cleanWaName(12345), '');
assert.equal(isBlankName(''), true);
assert.equal(isBlankName('  '), true);
assert.equal(isBlankName('Tanpa Nama'), true);
assert.equal(isBlankName(' tanpa nama '), true);
assert.equal(isBlankName('Budi'), false);

// lead baru: waName tersimpan, name diisi dari nama WhatsApp (sudah dibersihkan)
const wa1 = ingest({ phone: '6281300000001', name: '  Rina   Putri ', text: 'dari Instagram' });
assert.equal(wa1.created, true);
assert.equal(wa1.lead.waName, 'Rina Putri');
assert.equal(wa1.lead.name, 'Rina Putri');
// pushName berubah: waName ikut terbaru, name yang sudah terisi TIDAK ditimpa
const wa2 = ingest({ phone: '6281300000001', name: 'Rina P', text: 'oke' });
assert.equal(wa2.lead.waName, 'Rina P');
assert.equal(wa2.lead.name, 'Rina Putri');
// hasil edit admin tidak pernah ditimpa
store.update(wa1.lead.id, { name: 'Bu Rina (VIP)' });
const wa3 = ingest({ phone: '6281300000001', name: 'Rina Baru', text: 'oke lagi' });
assert.equal(wa3.lead.waName, 'Rina Baru');
assert.equal(wa3.lead.name, 'Bu Rina (VIP)');
// nama WhatsApp tidak valid tidak menghapus waName yang sudah ada
const wa4 = ingest({ phone: '6281300000001', name: 'X', text: 'halo' });
assert.equal(wa4.lead.waName, 'Rina Baru');
assert.equal(ingest({ phone: '6281300000001', name: '', text: 'halo' }).lead.waName, 'Rina Baru');
assert.equal(ingest({ phone: '6281300000001', name: 'y'.repeat(101), text: 'halo' }).lead.waName, 'Rina Baru');
// name kosong atau "Tanpa Nama" diisi dari nama WhatsApp (nomor baru / data belum lengkap)
store.update(wa1.lead.id, { name: 'Tanpa Nama' });
assert.equal(ingest({ phone: '6281300000001', name: 'Rina Final', text: 'halo' }).lead.name, 'Rina Final');
store.update(wa1.lead.id, { name: '' });
assert.equal(ingest({ phone: '6281300000001', name: 'Rina Lagi', text: 'halo' }).lead.name, 'Rina Lagi');
// lead tanpa waName (data lama) + nama WA masuk: kedua field terisi
const lama = store.add({ phone: '6281300000002', name: '', platform: 'Instagram', keyword: '', status: 'Cold Leads', dataType: 'New', createdAt: 1, lastMessageAt: 1, messageCount: 1 });
const wa5 = ingest({ phone: '6281300000002', name: 'Sari', text: 'halo' });
assert.equal(wa5.lead.id, lama.id);
assert.equal(wa5.lead.waName, 'Sari');
assert.equal(wa5.lead.name, 'Sari');
// lead baru dengan nama WhatsApp tidak valid: name dan waName kosong
const wa6 = ingest({ phone: '6281300000003', name: 'Z', text: 'dari Instagram' });
assert.equal(wa6.created, true);
assert.equal(wa6.lead.waName, '');
assert.equal(wa6.lead.name, '');
const wa7 = classify(null, { text: 'dari Instagram', phone: '7', name: 'Dewi\nAyu' });
assert.equal(wa7.lead.name, 'Dewi Ayu');
assert.equal(wa7.lead.waName, 'Dewi Ayu');

// lead.phone tidak diubah oleh teks pesan; hanya LID -> phone kosong
const lid1 = ingest({ lid: 'US.4455667788', name: 'Tamu LID', text: 'dari Instagram, nomor saya 081381688802' });
assert.equal(lid1.created, true);
assert.equal(lid1.lead.phone, null);
assert.equal(lid1.lead.lid, 'US.4455667788');
assert.equal(ingest({ lid: 'US.4455667788', name: 'Tamu LID', text: 'wa saya +62 813-8168-8802' }).lead.phone, null);
assert.equal(ingest({ phone: '6281300000001', name: 'Rina Lagi', text: 'nomor saya 08123456789 ya' }).lead.phone, '6281300000001');
// pesan dari nomor yang sama sesudah JID asli muncul: phone terisi dari JID (bukan dari teks)
assert.equal(ingest({ phone: '6281381688802', lid: 'US.4455667788', name: 'Tamu LID', text: 'halo' }).lead.phone, '6281381688802');
