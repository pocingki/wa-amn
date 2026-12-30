// Isian otomatis di teks pesan, versi ramah admin: di editor ditulis [Nama], [Tanggal], ...; disimpan sebagai {nama}, {tanggal}, ...
// Dipakai editor pesan di Pengaturan (tombol sisip + pratinjau) supaya admin tidak perlu mengetik kurung kurawal.

/** [kunci, label di editor, contoh untuk pratinjau] */
export const SCHEDULE_VARS = [
  ['nama', 'Nama', 'Budi'],
  ['tanggal', 'Tanggal', 'Rabu, 6 Januari 2027'],
  ['jam', 'Jam', '10:00'],
  ['layanan', 'Layanan', 'Fisioterapi'],
  ['klinik', 'Klinik', ''],
];

const keyOf = (vars, label) => vars.find(([, l]) => l.toLowerCase() === String(label).trim().toLowerCase())?.[0];

/** {nama} -> [Nama] (hanya kunci yang dikenal). */
export function toFriendly(text, vars = SCHEDULE_VARS) {
  return String(text ?? '').replace(/\{([a-z]+)\}/gi, (all, k) => {
    const v = vars.find(([key]) => key === k.toLowerCase());
    return v ? `[${v[1]}]` : all;
  });
}

/** [Nama] / [nama] / [ Nama ] -> {nama}; kurung siku lain dibiarkan. */
export function fromFriendly(text, vars = SCHEDULE_VARS) {
  return String(text ?? '').replace(/\[\s*([A-Za-z]+)\s*\]/g, (all, label) => {
    const k = keyOf(vars, label);
    return k ? `{${k}}` : all;
  });
}

/** Pratinjau: isian diganti contoh (klinik = nama brand). */
export function previewFriendly(text, vars = SCHEDULE_VARS, extra = {}) {
  const ex = Object.fromEntries(vars.map(([k, , e]) => [k, extra[k] ?? e]));
  return fromFriendly(text, vars).replace(/\{([a-z]+)\}/g, (all, k) => (k in ex ? ex[k] : all));
}
