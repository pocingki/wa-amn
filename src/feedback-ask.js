// Penilaian di akhir percakapan booking. Setelah admin menekan "Selesaikan percakapan" -> Sudah bayar DP,
// percakapan diberi tanda feedbackPending. Begitu chat sepi FEEDBACK_IDLE_MS (tidak ada pesan dari siapa pun),
// bot mengirim satu pesan "Beri nilai" (daftar 1-5), lalu alur feedback-chat.js menanyakan kritik & saran.
// Hanya dalam jendela 24 jam WhatsApp (gratis); lewat dari itu penilaian dibatalkan. Sekali per booking.
// Nilai disimpan di lead dan tampil di menu Penilaian WA-AMN (tidak dikirim ke Acesio).
import { feedbackTexts, textFallback, startFeedback, RATING_ROWS, RATING_BUTTON } from './feedback-chat.js';
import { agentCfg } from './crm-agent.js';

export const FEEDBACK_IDLE_MS = 30 * 60_000;
export const WINDOW_MS = 23.5 * 3600_000; // margin 30 menit dari batas 24 jam WhatsApp

const realMsg = (m) => m && m.by !== 'system' && m.type !== 'reaction';
const lastAt = (conv, pred) => {
  for (let i = (conv.messages || []).length - 1; i >= 0; i--) if (pred(conv.messages[i])) return conv.messages[i].ts || 0;
  return 0;
};

/** Tandai percakapan: minta penilaian setelah chat sepi. */
export function scheduleFeedback(conv, { bookingId = '', now = Date.now() } = {}) {
  conv.feedbackPending = { bookingId: String(bookingId || ''), at: now };
}

/**
 * Status satu percakapan: 'send' (kirim sekarang) | 'wait' | 'expired' (jendela 24 jam habis) | null (tidak ada).
 * Menunggu bila admin memegang chat, formulir/penilaian lain sedang berjalan, atau chat belum sepi.
 */
export function feedbackDue(conv, now = Date.now(), idleMs = FEEDBACK_IDLE_MS) {
  if (!conv?.feedbackPending) return null;
  const cust = lastAt(conv, (m) => m.by === 'customer' && realMsg(m));
  if (!cust || now - cust > WINDOW_MS) return 'expired';
  if (conv.mode !== 'bot' || conv.feedback || ['collecting', 'terms'].includes(conv.form?.stage)) return 'wait';
  const last = Math.max(lastAt(conv, realMsg), conv.feedbackPending.at || 0);
  return now - last >= idleMs ? 'send' : 'wait';
}

/**
 * Kirim pesan penilaian ke satu percakapan. d: { send, sendList, addMessage, now }.
 * Daftar "Beri nilai" gagal -> teks dengan petunjuk "balas angka 1-5". Gagal total dilempar (dicoba lagi nanti).
 */
export async function sendFeedbackAsk(conv, S, d) {
  const q = feedbackTexts(agentCfg(S)).ratingQuestion;
  let r = null, list = false, text = q;
  if (typeof d.sendList === 'function') {
    try { r = (await d.sendList(conv.jid, q, RATING_BUTTON, RATING_ROWS)) || {}; list = true; } catch { r = null; }
  }
  if (!r) { text = textFallback(q); r = await d.send(conv.jid, text); }
  const now = d.now();
  const m = d.addMessage(conv, 'bot', text, now);
  Object.assign(m, { type: 'text', status: 'sent', waId: r?.waId, replyKind: 'rating_ask' }, list ? { list: RATING_ROWS.map((x) => x.title), listButton: RATING_BUTTON } : {});
  conv.choices = null; // angka 1-5 = nilai, bukan pilihan menu lama
  startFeedback(conv, { bookingId: conv.feedbackPending?.bookingId, now });
  conv.feedbackPending = null;
  return m;
}

/**
 * Satu putaran pemeriksaan semua percakapan (dipanggil berkala).
 * deps: { list(): conv[], settings(), send, sendList, addMessage, save(conv), emit?, now, log? }
 */
export async function runFeedbackAsks(deps) {
  const S = deps.settings();
  if (!S?.botEnabled || !agentCfg(S).enabled) return 0;
  let sent = 0;
  for (const conv of deps.list()) {
    const due = feedbackDue(conv, deps.now());
    if (due === 'expired') {
      conv.feedbackPending = null;
      deps.addMessage(conv, 'system', 'Penilaian tidak dikirim: jendela 24 jam WhatsApp sudah lewat.', deps.now());
      deps.save(conv);
    } else if (due === 'send') {
      try {
        await sendFeedbackAsk(conv, S, deps);
        sent++;
        deps.save(conv);
        deps.emit?.('message:new', { phone: conv.phone, by: 'bot', type: 'text' });
      } catch (e) {
        deps.log?.('penilaian akhir gagal dikirim:', e?.code || e?.name || 'galat'); // dicoba lagi putaran berikutnya
      }
    }
  }
  return sent;
}
