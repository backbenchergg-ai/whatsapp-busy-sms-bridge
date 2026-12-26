/**
 * WhatsApp <-> BUSY SMS Bridge  (v1.7.0)
 * --------------------------------------------------------------
 * BUSY billing software (SMS Configuration) calls:
 *     GET /send?mobile=MOB&message=MSG
 * This server forwards that message to the customer through
 * WhatsApp using a WhatsApp Web (QR) session (Baileys).
 *
 * v1.4.0: a BUSY request now delivers THREE stylish messages --
 *   1) BUSY's own bill-details text, wrapped in a stylish frame
 *      (date and amount are auto-bolded when detected)
 *   2) a UPI payment QR code with the bill amount pre-filled
 *      (UPI ID: MSMAAMANASASAREEKUTHIR.eazypay@icici). The payment
 *      description carries the customer name + invoice number when
 *      BUSY includes them in the message text. The caption asks the
 *      customer to clear the bill payment -- ignore if already paid.
 *   3) the MA MANASHA SAREE KUTHIR thank-you template right after
 * Dashboard test messages keep their own text (single message).
 * v1.4.1: every /send log entry now also records the raw parameters BUSY
 *   actually sent (raw_params in /logs) so a template-only send (BUSY's
 *   message text missing or empty) can be diagnosed from the dashboard.
 *   Wider mobile/message alias coverage, and the /send JSON reply carries a
 *   NO_MESSAGE_TEXT_FROM_BUSY warning when BUSY sends no message text.
 * v1.4.2: ROOT-CAUSE FIX for "only one message goes". BUSY replaces its
 *   "message" placeholder EVERYWHERE in the gateway URL, so a URL like
 *   "...&message=message" arrives here with the whole SMS text as the
 *   PARAMETER NAME (and value): "?mobile=7407675702&Dear 'X', Please find
 *   attached 'Sales Invoice' for Rs. 1.00 ...=Dear 'X', ...". The server
 *   now recovers the bill text from the raw request automatically, so the
 *   current BUSY URL keeps working unchanged. The first message is also
 *   rebuilt for BUSY's real wording ("Dear 'NAME', Please find attached
 *   'Sales Invoice' for Rs. 1.00. Regards, MMSK" + files.busy.in PDF link):
 *   a clean structured bill card (customer / date / bill no / amount /
 *   invoice PDF link / regards) instead of the raw-text frame.
 * v1.5.0: customer manager on the dashboard (Customers tab) -- view, search,
 *   rename (edit), delete, CSV download of the whole list.
 * v1.6.0: full backup & restore as a FILE. GET /customers/backup downloads
 *   one JSON file containing every customer + their chat history + the STOP
 *   list. POST /customers/restore uploads it back (MERGE-only: never deletes
 *   anyone, chat messages de-duplicated). store.json now also persists logs,
 *   contacts, chats and STOP entries across process restarts.
 * v1.7.0: broadcast customer list as an editable CSV (download from the
 *   Broadcast tab, edit in Excel, upload back to merge). Incoming customer
 *   messages are now marked as read on WhatsApp (blue double tick) via
 *   sock.readMessages, so replies from a real phone no longer stay unread.
 *   Dashboard: dark / light / system theme + smooth animations. ONE shared
 *   normalizeNumber keeps "lid:" chats in a single thread (dashboard replies
 *   to LID customers record under the same contact, not a ghost number).
 *
 * Dashboard features:
 *   - Logs tab   : every BUSY/manual send request (received or not)
 *   - Replies tab: customer incoming messages, reply from dashboard
 *   - Broadcast  : send text + photo to ALL customers in one click
 *   - STOP opt-out: customer replies STOP -> auto unsubscribe;
 *                   BUSY messages & broadcast skip that customer
 *
 * Deploy target: Render (Node.js >= 20)
 * Gateway:       https://your-app.onrender.com/send?mobile=MOB&message=MSG
 */
'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  DisconnectReason,
} = require('@whiskeysockets/baileys');

// ---------------- configuration ----------------
const VERSION = '1.7.0';
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY || '';
const COUNTRY_CODE = (process.env.COUNTRY_CODE || '91').replace(/\D/g, '') || '91';
const SESSION_DIR = process.env.SESSION_DIR || path.join(__dirname, 'auth');
const MEDIA_DIR = process.env.MEDIA_DIR || path.join(__dirname, 'media');
const STORE_FILE = process.env.STORE_FILE || path.join(__dirname, 'store.json');
const KEEP_ALIVE = String(process.env.KEEP_ALIVE || 'true').toLowerCase() !== 'false';
const LOG_LEVEL = process.env.LOG_LEVEL || 'warn';
// v1.4.0: BUSY requests send BUSY's own details text FIRST (in a stylish
// frame), then a UPI payment QR with the bill amount, then the
// DEFAULT_MESSAGE template. Set FORCE_DEFAULT_MESSAGE=false to send only
// BUSY's raw text (the payment QR still follows unless you also set
// PAYMENT_QR_ENABLED=false). Dashboard test messages always keep their
// own text and never get a payment QR.
const FORCE_DEFAULT_MESSAGE = String(process.env.FORCE_DEFAULT_MESSAGE || 'true').toLowerCase() !== 'false';
// v1.4.0: after every BUSY bill the customer also gets a UPI payment QR
// with the bill amount pre-filled. Override via env vars if ever needed.
const PAYMENT_UPI_ID = (process.env.PAYMENT_UPI_ID || 'MSMAAMANASASAREEKUTHIR.eazypay@icici').trim();
const PAYMENT_PAYEE_NAME = (process.env.PAYMENT_PAYEE_NAME || 'MA MANASHA SAREE KUTHIR').trim();
const PAYMENT_QR_ENABLED = String(process.env.PAYMENT_QR_ENABLED || 'true').toLowerCase() !== 'false';

// exact MA MANASHA SAREE KUTHIR template is built into the code on purpose:
// an old DEFAULT_MESSAGE env var on Render can no longer override it with stale text
const DEFAULT_MESSAGE = [
      '\u{1F6CD}\uFE0F *MA MANASHA SAREE KUTHIR* \u{1F6CD}\uFE0F',
      '',
      '\u2728 *Thank You for Shopping!* \u2728',
      '_Your happiness is our priority_ \u{1F496}',
      '',
      '\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501',
      '\u{1F4E2} *JOIN OUR COMMUNITY*',
      '\u{1F449} Daily Updates \u2022 New Arrivals \u2022 Offers',
      '\u{1F517} https://chat.whatsapp.com/BSeCjchtIrn5KcDy7JszhQ?s=cl&p=a&iam=2',
    ].join('\n');

// v1.3.0: wrap BUSY's own bill-details text in a stylish frame.
// Date and amount are auto-bolded when the usual BUSY wording is found;
// everything else is kept exactly as BUSY sent it.
function styleBusyDetails(raw) {
  const text = String(raw || '').trim();
  if (!text) return text;
  const line = '\u2501'.repeat(18);
  const body = text
    .replace(/dated\s*[:\-]?\s*(\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4})/i, 'dated *$1*')
    .replace(/\b((?:rs|inr)\.?\s*)([\d][\d,]*(?:\.\d{1,2})?)/i, '*$1$2*');
  return [
    '\u{1F9FE} *MA MANASHA SAREE KUTHIR* \u{1F9FE}',
    line,
    '',
    body,
    '',
    line,
  ].join('\n');
}

// ---- v1.4.0/v1.4.2: read bill details out of BUSY's own message text so the
// bill card, the payment QR caption and the UPI note can be personalised.
// Handles BUSY's real wording: "Dear 'TANMOY KUNDU', Please find attached
// 'Sales Invoice' for Rs. 1.00. Regards, MMSK \r\nfiles.busy.in/?AdXGg3Fe9"
function parseBusyBill(raw) {
  const text = String(raw || '');
  const bill = { amount: null, invoice: null, name: null, docType: null, date: null, fileLink: null, regards: null };
  const clean = (s) => String(s || '').replace(/^['"\u2018\u2019]+|['"\u2018\u2019]+$/g, '').trim();
  // amount: "Rs. 1890.00" / "RS 1890" / "INR 1,890.50" / rupee-symbol 1890
  const amt = text.match(/(?:\b(?:rs|inr)\.?\s*|\u20B9\s*)([\d][\d,]*(?:\.\d{1,2})?)/i);
  if (amt) bill.amount = amt[1].replace(/,/g, '');
  // invoice/bill number: "Invoice No: 123", "Bill No. MSK/24-25/045", "#INV-7".
  // the match must contain at least one digit so plain words never match
  const inv =
    text.match(/(?:invoice|bill)\s*(?:no|number|num)?\.?\s*[:.\-]?\s*#?\s*([A-Za-z0-9][A-Za-z0-9\/\-.]*\d[A-Za-z0-9\/\-.]*)/i) ||
    text.match(/#\s*([A-Za-z0-9][A-Za-z0-9\/\-]*\d[A-Za-z0-9\/\-]*)/);
  if (inv) bill.invoice = inv[1].trim();
  // document type: "Please find attached 'Sales Invoice'" (BUSY wording)
  const doc =
    text.match(/find attached\s+'([^']+)'/i) ||
    text.match(/\b(sales invoice|purchase invoice|quotation|estimate|proforma invoice|credit note|delivery challan|sales return)\b/i);
  if (doc) bill.docType = clean(doc[1]);
  // customer name: "Dear 'PRALAY HALDAR'," or "Dear PRALAY HALDAR,"
  // (generic "Dear Customer" is ignored)
  const nm = text.match(/\bDear\s+'([^']+)'/i) || text.match(/\bDear\s+([^,\n]{2,60}),/i);
  if (nm) {
    const n = clean(nm[1]).replace(/\s+/g, ' ');
    if (n && !/^customer$/i.test(n)) bill.name = n;
  }
  // bill date: "dated 14-12-2026" / "Date: 14/12/2026"
  const dt = text.match(/(?:dated?|date)\s*[:\-]?\s*(\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4})/i);
  if (dt) bill.date = dt[1];
  // BUSY cloud invoice PDF link: "files.busy.in/?AdXGg3Fe9"
  const fl = text.match(/((?:https?:\/\/)?files\.busy\.in\/[^\s'"<>]+)/i);
  if (fl) bill.fileLink = fl[1].replace(/[.,]+$/, '');
  // sign-off: "Regards, MMSK"
  const rg = text.match(/\bregards,?\s*([^\r\n]+)/i);
  if (rg) bill.regards = rg[1].trim().slice(0, 40);
  return bill;
}

// v1.4.2: build the FIRST message for BUSY's real bill wording -- a clean
// structured bill card (customer / date / bill no / amount / invoice PDF
// link / regards). If nothing was parsed, fall back to the old stylish
// frame around BUSY's own text (styleBusyDetails).
function buildBillDetails(raw, bill) {
  const text = String(raw || '').trim();
  if (!text) return text;
  if (!bill) bill = parseBusyBill(text);
  // structured card only for real bill indicators (amount / invoice no /
  // document type); anything else keeps the plain stylish frame
  if (!bill.amount && !bill.invoice && !bill.docType) return styleBusyDetails(text);
  const line = '\u2501'.repeat(18);
  const rows = [
    '\u{1F9FE} *MA MANASHA SAREE KUTHIR* \u{1F9FE}',
    line,
    '',
    '\u{1F4C4} *NEW ' + (bill.docType ? String(bill.docType).toUpperCase() : 'BILL GENERATED') + '*',
    '',
  ];
  if (bill.name) rows.push('\u{1F464} Customer: *' + bill.name + '*');
  if (bill.date) rows.push('\u{1F4C5} Date: *' + bill.date + '*');
  if (bill.invoice) rows.push('\u{1F9FE} Bill No: *' + bill.invoice + '*');
  if (bill.amount) rows.push('\u{1F4B0} Amount: *Rs. ' + bill.amount + '*');
  if (bill.fileLink) rows.push('', '\u{1F517} ' + bill.fileLink);
  rows.push('', line, '\u{1F48C} _Regards, ' + (bill.regards || 'MA MANASHA SAREE KUTHIR') + '_');
  return rows.join('\n');
}

// v1.4.0: UPI deep-link. The `tn` note is what the shop sees as the
// payment description: customer name + invoice number (or "Bill payment").
function buildUpiUri(bill) {
  const parts = [
    'pa=' + encodeURIComponent(PAYMENT_UPI_ID),
    'pn=' + encodeURIComponent(PAYMENT_PAYEE_NAME),
    'cu=INR',
  ];
  if (bill.amount) parts.push('am=' + bill.amount);
  const note = [bill.name, bill.invoice || bill.docType].filter(Boolean).join(' - ') || 'Bill payment';
  parts.push('tn=' + encodeURIComponent(note.slice(0, 50)));
  return 'upi://pay?' + parts.join('&');
}

// v1.4.0: stylish caption sent together with the payment QR image
function buildPaymentCaption(bill) {
  const line = '\u2501'.repeat(18);
  const rows = ['\u{1F4B3} *PLEASE CLEAR YOUR BILL PAYMENT* \u{1F4B3}', ''];
  if (bill.name) rows.push('\u{1F464} Customer: *' + bill.name + '*');
  if (bill.docType && !bill.invoice) rows.push('\u{1F9FE} ' + bill.docType);
  if (bill.invoice) rows.push('\u{1F9FE} Invoice: *' + bill.invoice + '*');
  if (bill.amount) rows.push('\u{1F4B0} Amount: *Rs. ' + bill.amount + '*');
  if (bill.name || bill.invoice || bill.amount) rows.push('');
  rows.push(
    '\u{1F4F1} Scan this QR with any UPI app',
    '(GPay \u2022 PhonePe \u2022 Paytm \u2022 BHIM)',
    '',
    '\u2705 _If you have already paid, please ignore this message._',
    '',
    line,
    '\u{1F3EA} *MA MANASHA SAREE KUTHIR*'
  );
  return rows.join('\n');
}

// v1.4.0: build the UPI payment QR (PNG buffer) for a BUSY bill text.
// Returns null when the payment QR is disabled or generation fails.
async function buildPaymentQr(busyText) {
  if (!PAYMENT_QR_ENABLED || !PAYMENT_UPI_ID) return null;
  const bill = parseBusyBill(busyText);
  const uri = buildUpiUri(bill);
  try {
    const buffer = await QRCode.toBuffer(uri, {
      type: 'png',
      width: 1024,
      margin: 3,
      errorCorrectionLevel: 'M',
    });
    return {
      buffer,
      caption: buildPaymentCaption(bill),
      uri,
      amount: bill.amount,
      invoice: bill.invoice,
      name: bill.name,
      docType: bill.docType,
    };
  } catch (e) {
    console.error('[PAYMENT] QR generation failed: ' + (e && e.message));
    return null;
  }
}

// ---- STOP / START unsubscribe keywords (customer reply text) ----
const STOP_RE = /^\s*(stop|unsubscribe|unsub|block)\s*[!.,]*\s*$/i;
const START_RE = /^\s*(start|subscribe|resubscribe|resub)\s*[!.,]*\s*$/i;

// stylish confirmation sent to the customer after STOP
const OPTOUT_CONFIRM_MESSAGE = [
  '\u{1F6CD}\uFE0F *MA MANASHA SAREE KUTHIR*',
  '',
  '\u{1F6AB} _You are now UNSUBSCRIBED_',
  '',
  '\u2705 Ar kono promotional message paben na',
  '\u{1F64F} Thank you for shopping with us',
  '',
  '\u{1F501} _Abar subscribe korte chaile_ *START* _likhe reply korun_',
].join('\n');

// stylish welcome-back sent after START
const RESUB_WELCOME_MESSAGE = [
  '\u{1F6CD}\uFE0F *MA MANASHA SAREE KUTHIR*',
  '',
  '\u2705 _You are SUBSCRIBED again!_ \u{1F389}',
  '',
  '\u{1F44B} Welcome back! Notun saree, offer ar daily update abar paben.',
  '',
  '\u{1F49A} *Ma Manasha Saree Kuthir* \u{1F49A}',
].join('\n');

const logger = pino({ level: LOG_LEVEL });
try { fs.mkdirSync(MEDIA_DIR, { recursive: true }); } catch (_) {}

// ---------------- state ----------------
let sock = null;
let state = 'starting'; // starting | scanning | connecting | connected | logged_out
let qrString = null;
let connectedNumber = null;
const queue = [];
let restarting = false;

// activity store (survives process restarts via store.json; wiped on Render redeploy)
const store = { logs: [], chats: {}, contacts: {}, unsub: {} };
const MAX_LOGS = 500;
const MAX_CHAT_ITEMS = 100;

let broadcastJob = null; // { id, startedAt, total, sent, failed, done, results }

// ---------------- store helpers ----------------
try {
  if (fs.existsSync(STORE_FILE)) {
    const loaded = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    if (loaded && typeof loaded === 'object') {
      store.logs = Array.isArray(loaded.logs) ? loaded.logs : [];
      store.chats = loaded.chats && typeof loaded.chats === 'object' ? loaded.chats : {};
      store.contacts = loaded.contacts && typeof loaded.contacts === 'object' ? loaded.contacts : {};
      store.unsub = loaded.unsub && typeof loaded.unsub === 'object' ? loaded.unsub : {};
      console.log('[store] loaded: ' + store.logs.length + ' logs, ' + Object.keys(store.contacts).length + ' contacts, ' + Object.keys(store.unsub).length + ' unsubscribed');
    }
  }
} catch (e) {
  console.error('[store] load failed: ' + (e && e.message));
}

let persistTimer = null;
function persistStore() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      fs.writeFileSync(STORE_FILE, JSON.stringify(store));
    } catch (e) {
      console.error('[store] save failed: ' + (e && e.message));
    }
  }, 2000);
}

function nowIso() {
  return new Date().toISOString();
}

function addLog(entry) {
  store.logs.unshift(Object.assign({ time: nowIso() }, entry));
  if (store.logs.length > MAX_LOGS) store.logs.length = MAX_LOGS;
  persistStore();
}

function addChatMessage(number, dir, item) {
  if (!number) return;
  const msg = {
    dir,                       // 'in' | 'out'
    text: item.text || '',
    media: item.media || null, // '/media/xxx.jpg' or null
    mediaKind: item.mediaKind || null,
    time: nowIso(),
  };
  if (dir === 'in' && item.name) msg.name = item.name;
  if (!store.chats[number]) store.chats[number] = [];
  store.chats[number].push(msg);
  if (store.chats[number].length > MAX_CHAT_ITEMS) {
    store.chats[number] = store.chats[number].slice(-MAX_CHAT_ITEMS);
  }

  const c = store.contacts[number] || { name: '', source: '' };
  if (dir === 'in' && item.name) c.name = item.name;
  c.lastText = msg.text || (msg.mediaKind ? '[' + msg.mediaKind + ']' : '');
  c.lastTime = msg.time;
  c.lastDir = dir;
  if (dir === 'in') c.unread = (c.unread || 0) + 1;
  if (item.source && !c.source) c.source = item.source;
  store.contacts[number] = c;
  persistStore();
}

function totalUnread() {
  let n = 0;
  for (const k of Object.keys(store.contacts)) n += store.contacts[k].unread || 0;
  return n;
}

// ---- STOP unsubscribe helpers ----
function isUnsubscribed(number) {
  return Boolean(number && store.unsub[number]);
}

function unsubscribeNumber(number, source) {
  if (!number) return;
  store.unsub[number] = { time: nowIso(), source: source || 'reply' };
  persistStore();
  console.log('[UNSUB] ' + number + ' stopped the service');
}

function resubscribeNumber(number) {
  if (!number) return false;
  if (store.unsub[number]) {
    delete store.unsub[number];
    persistStore();
    return true;
  }
  return false;
}

function unsubCount() {
  return Object.keys(store.unsub).length;
}

// ---------------- helpers ----------------
function lowerKeys(obj) {
  const out = {};
  for (const k of Object.keys(obj || {})) out[String(k).toLowerCase()] = obj[k];
  return out;
}

function pickParam(params, names) {
  for (const n of names) {
    const v = params[n];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  return undefined;
}

// v1.4.1: compact dump of every parameter a /send request carried, stored in
// /logs (raw_params) so a missing/empty BUSY message text can be diagnosed.
function summarizeParams(params) {
  try {
    const out = {};
    for (const k of Object.keys(params || {})) {
      const v = String(params[k] === undefined || params[k] === null ? '' : params[k]);
      out[k] = v.length > 120 ? v.slice(0, 117) + '...' : v;
    }
    return JSON.stringify(out);
  } catch (_) {
    return undefined;
  }
}

// v1.4.2: message-parameter aliases, shared by the alias lookup and the
// raw-parameter recovery below.
const MESSAGE_PARAM_ALIASES = [
  'msg', 'message', 'text', 'sms', 'smsbody', 'sms_body', 'body',
  'message_text', 'sms_text', 'msgbody', 'msg_body', 'smscontent',
  'sms_content', 'textmessage', 'text_message', 'sms_message',
  'messagebody', 'message_body', 'sms_text_message',
];

// v1.4.2: BUSY replaces its "message" placeholder EVERYWHERE in the gateway
// URL. With a URL like "...&message=message" the request arrives as
//   ?mobile=7407675702&Dear 'TANMOY KUNDU', Please find attached 'Sales
//   Invoice' for Rs. 1.00. Regards, MMSK \r\nfiles.busy.in/?AdXGg3Fe9=Dear
//   'TANMOY KUNDU', Please find attached 'Sales Invoice' for Rs. 1.00 ...
// i.e. the whole SMS text is the PARAMETER NAME (and its value). Detect
// such a parameter and return the bill text so the three-message flow works
// even with BUSY's current URL configuration.
function looksLikeBillText(s) {
  const t = String(s || '');
  if (t.trim().length < 15) return false;
  if (/^-?\d+(\.\d+)?$/.test(t.trim())) return false; // a bare number = mobile
  return (
    /\bdear\b/i.test(t) ||
    /find attached/i.test(t) ||
    /\b(?:rs|inr)\.?\s*\d/i.test(t) ||
    /\binvoice\b/i.test(t)
  );
}

// scan the ORIGINAL (not lower-cased) query/body entries of a /send request:
// prefer a param whose VALUE is the bill text (keeps original casing), then
// one whose KEY is the bill text (BUSY's mangled "text=text" shape).
function findMessageInRawEntries(entries, aliasNames) {
  const aliases = new Set((aliasNames || []).map((a) => String(a).toLowerCase()));
  for (const [k, v] of entries || []) {
    if (aliases.has(String(k).toLowerCase())) continue;
    if (looksLikeBillText(v)) return String(v);
  }
  for (const [k, v] of entries || []) {
    if (aliases.has(String(k).toLowerCase())) continue;
    if (looksLikeBillText(k)) return String(k);
  }
  return undefined;
}

// v1.4.2: raw_params dump built from the ORIGINAL request entries, so the
// dashboard shows BUSY's parameter names with their real casing.
function summarizeRawEntries(entries) {
  try {
    const out = {};
    for (const [k, v] of entries || []) {
      const s = String(v === undefined || v === null ? '' : v);
      out[String(k)] = s.length > 120 ? s.slice(0, 117) + '...' : s;
    }
    return JSON.stringify(out);
  } catch (_) {
    return undefined;
  }
}

// Convert any mobile format to a WhatsApp JID
function normalizeJid(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (s.includes('@')) return s.split(',')[0].trim(); // already a jid (handles @lid too)
  const hadPlus = s.startsWith('+');
  const digits = s.replace(/\D/g, '');
  if (!digits) return null;
  if (hadPlus) return digits + '@s.whatsapp.net';
  const d = digits.replace(/^0+/, ''); // strip leading zeros (e.g. 01712345678)
  if (d.length === 10) return COUNTRY_CODE + d + '@s.whatsapp.net'; // 10-digit -> add country code
  if (d.length >= 11 && d.length <= 15) return d + '@s.whatsapp.net'; // already has country code
  return null;
}

// v1.7.0: ONE shared contact-key builder for the whole server (import,
// broadcast, /reply, /send, inbox). LID-addressed chats MUST keep their
// "lid:" prefix -- they are NOT phone numbers -- or a dashboard reply and a
// BUSY bill would be recorded under a separate ghost thread.
function normalizeNumber(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (s.startsWith('lid:')) return s;
  if (s.includes('@lid')) return 'lid:' + s.split('@')[0];
  const jid = normalizeJid(s);
  return jid ? jid.split('@')[0] : null;
}

// Verify a JID exists on WhatsApp and get the correct JID to send to.
// Baileys 7.x handles the new WhatsApp "@lid" addressing via onWhatsApp().
async function checkWhatsAppJid(jid) {
  if (!sock) return { exists: null, jid };
  try {
    const result = await Promise.race([
      sock.onWhatsApp(jid),
      new Promise((resolve) => setTimeout(() => resolve(null), 20000)),
    ]);
    if (Array.isArray(result) && result.length > 0 && result[0].exists) {
      return { exists: true, jid: result[0].jid || jid }; // 7.x returns the correct LID jid
    }
    if (Array.isArray(result)) return { exists: false, jid: null };
    return { exists: null, jid };
  } catch (e) {
    console.error('[WA] onWhatsApp check failed: ' + (e && e.message));
    return { exists: null, jid };
  }
}

// Download an image/sticker from an incoming message and save it to /media
function extractText(message) {
  if (!message) return '';
  return (
    message.conversation ||
    (message.extendedTextMessage && message.extendedTextMessage.text) ||
    (message.imageMessage && message.imageMessage.caption) ||
    (message.videoMessage && message.videoMessage.caption) ||
    (message.documentMessage && message.documentMessage.caption) ||
    ''
  );
}

function extractMedia(message) {
  if (!message) return null;
  if (message.imageMessage) return { kind: 'image', mime: message.imageMessage.mimetype || 'image/jpeg' };
  if (message.stickerMessage) return { kind: 'sticker', mime: message.stickerMessage.mimetype || 'image/webp' };
  if (message.videoMessage) return { kind: 'video', mime: message.videoMessage.mimetype || '' };
  if (message.audioMessage) return { kind: 'audio', mime: message.audioMessage.mimetype || '' };
  if (message.documentMessage)
    return {
      kind: 'document',
      mime: message.documentMessage.mimetype || '',
      fileName: message.documentMessage.fileName || 'file',
    };
  return null;
}

function saveMediaFile(buffer, mime) {
  const ext = String((mime || '').split('/')[1] || 'bin').split(';')[0].replace(/[^a-z0-9]/gi, '') || 'bin';
  const fname = Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
  fs.writeFileSync(path.join(MEDIA_DIR, fname), buffer);
  return fname;
}

async function downloadIncomingMedia(m, mediaInfo) {
  if (!mediaInfo) return null;
  // only download images/stickers for the dashboard; others just noted
  if (mediaInfo.kind !== 'image' && mediaInfo.kind !== 'sticker') return null;
  try {
    const buf = await downloadMediaMessage(
      m,
      'buffer',
      {},
      { logger, reuploadRequest: sock ? sock.updateMediaMessage : undefined }
    );
    if (buf && buf.length) {
      const fname = saveMediaFile(buf, mediaInfo.mime);
      return { media: '/media/' + fname, kind: mediaInfo.kind };
    }
  } catch (e) {
    console.error('[MEDIA] download failed: ' + (e && e.message));
  }
  return null;
}

// Resolve an image from { url } or { base64 } to a Buffer for sending
async function resolveImageBuffer(spec) {
  if (!spec) return null;
  if (spec.url) {
    const res = await fetch(String(spec.url), { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error('IMAGE_DOWNLOAD_FAILED (HTTP ' + res.status + ')');
    const mime = res.headers.get('content-type') || 'image/jpeg';
    if (!mime.startsWith('image/')) throw new Error('URL is not an image (' + mime + ')');
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > 15 * 1024 * 1024) throw new Error('Image too large (max 15MB)');
    return { buffer, mime };
  }
  if (spec.base64) {
    const s = String(spec.base64);
    const m = /^data:([^;]+);base64,/.exec(s);
    const mime = m ? m[1] : 'image/jpeg';
    const clean = s.replace(/^data:[^;]*;base64,/, '');
    const buffer = Buffer.from(clean, 'base64');
    if (!buffer.length) throw new Error('Empty image data');
    if (buffer.length > 15 * 1024 * 1024) throw new Error('Image too large (max 15MB)');
    return { buffer, mime };
  }
  return null;
}

function imageContent(img, text) {
  return img ? { image: img.buffer, caption: text || undefined } : { text };
}

// optional API key protection for the new dashboard endpoints
function requireKey(req, res, next) {
  if (!API_KEY) return next();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const params = lowerKeys(Object.assign({}, req.query || {}, body));
  const key = pickParam(params, ['key', 'api_key', 'apikey', 'token']) || req.get('x-api-key') || '';
  if (key !== API_KEY) {
    return res.status(401).json({ success: false, error: 'INVALID_KEY', hint: 'Append ?key=YOUR_API_KEY or send header x-api-key' });
  }
  next();
}

// ---------------- WhatsApp ----------------
async function startSock() {
  if (restarting || sock) return;
  restarting = true;
  try {
    const { state: authState, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
    let version;
    try {
      version = (await fetchLatestBaileysVersion()).version;
    } catch (_) {
      version = undefined;
    }

    sock = makeWASocket({
      version,
      auth: authState,
      logger,
      printQRInTerminal: false,
      syncFullHistory: false,
      markOnlineOnConnect: false,
      getMessage: async () => undefined,
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        qrString = qr;
        state = 'scanning';
        QRCode.toString(qr, { type: 'terminal', small: true })
          .then((t) => console.log('\n=== SCAN THIS QR IN LOGS, OR OPEN THE APP URL IN A BROWSER ===\n' + t))
          .catch(() => {});
      }

      if (connection === 'connecting') state = 'connecting';

      if (connection === 'open') {
        state = 'connected';
        qrString = null;
        connectedNumber = sock && sock.user && sock.user.id ? String(sock.user.id).split(':')[0] : null;
        console.log('[WA] connected as +' + connectedNumber);
        flushQueue();
      }

      if (connection === 'close') {
        const code =
          lastDisconnect && lastDisconnect.error && lastDisconnect.error.output
            ? lastDisconnect.error.output.statusCode
            : undefined;
        sock = null;
        if (code === DisconnectReason.loggedOut) {
          console.log('[WA] session logged out. Clearing session; a new QR will appear.');
          try { fs.rmSync(SESSION_DIR, { recursive: true, force: true }); } catch (_) {}
          state = 'logged_out';
          qrString = null;
          connectedNumber = null;
          setTimeout(startSock, 5000);
        } else {
          console.log('[WA] connection closed (code ' + code + '). Reconnecting in 5s...');
          state = 'connecting';
          setTimeout(startSock, 5000);
        }
      }
    });

    // ---- incoming customer messages -> dashboard "Replies" ----
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' || !Array.isArray(messages)) return;
      for (const m of messages) {
        try {
          if (!m || !m.key || m.key.fromMe) continue;
          const jid = String(m.key.remoteJid || '');
          if (!jid) continue;
          if (
            jid === 'status@broadcast' ||
            jid.endsWith('@g.us') ||
            jid.endsWith('@broadcast') ||
            jid.endsWith('@newsletter')
          ) {
            continue;
          }
          const ts = Number(m.messageTimestamp || 0) * 1000;
          if (ts && Date.now() - ts > 24 * 60 * 60 * 1000) continue; // skip stale history

          const text = extractText(m.message);
          const mediaInfo = extractMedia(m.message);
          if (!text && !mediaInfo) continue;

          const downloaded = await downloadIncomingMedia(m, mediaInfo);
          const key = jid.endsWith('@lid') ? 'lid:' + jid.split('@')[0] : jid.split('@')[0];
          addChatMessage(key, 'in', {
            text,
            media: downloaded ? downloaded.media : null,
            mediaKind: mediaInfo ? mediaInfo.kind : null,
            name: m.pushName || '',
            source: 'chat',
          });
          console.log('[INBOX] new message from ' + jid);

          // ---- STOP -> unsubscribe this customer ----
          const plain = String(text || '').trim();
          if (plain && STOP_RE.test(plain)) {
            unsubscribeNumber(key, 'reply');
            try {
              await sock.sendMessage(jid, { text: OPTOUT_CONFIRM_MESSAGE });
              addChatMessage(key, 'out', { text: OPTOUT_CONFIRM_MESSAGE, source: 'optout' });
              addLog({ source: 'optout', mobile: key, message: plain, status: 'unsubscribed' });
            } catch (e) {
              addLog({ source: 'optout', mobile: key, message: plain, status: 'unsubscribed', error: 'CONFIRM_SEND_FAILED: ' + String((e && e.message) || e) });
            }
            try { await sock.readMessages([m.key]); } catch (_) {}
            continue;
          }

          // ---- START -> subscribe again ----
          if (plain && START_RE.test(plain)) {
            if (resubscribeNumber(key)) {
              try {
                await sock.sendMessage(jid, { text: RESUB_WELCOME_MESSAGE });
                addChatMessage(key, 'out', { text: RESUB_WELCOME_MESSAGE, source: 'optin' });
              } catch (_) {}
            }
            addLog({ source: 'optin', mobile: key, message: plain, status: 'resubscribed' });
            try { await sock.readMessages([m.key]); } catch (_) {}
            continue;
          }

          // mark as read so no double blue-tick surprises
          try { await sock.readMessages([m.key]); } catch (_) {}
        } catch (e) {
          console.error('[INBOX] failed to process message: ' + (e && e.message));
        }
      }
    });
  } catch (e) {
    console.error('[WA] failed to start: ' + (e && e.message));
    setTimeout(startSock, 10000);
  } finally {
    restarting = false;
  }
}

async function flushQueue() {
  if (!sock || state !== 'connected') return;
  while (queue.length) {
    const item = queue.shift();
    const jid = normalizeJid(item.mobile);
    if (!jid) continue;
    const numKey = normalizeNumber(jid);
    if (isUnsubscribed(numKey)) {
      addLog({ source: 'busy', mobile: numKey, message: item.message, status: 'skipped', error: 'UNSUBSCRIBED' });
      continue;
    }
    const check = await checkWhatsAppJid(jid);
    if (check.exists === false) {
      console.log('[SEND] skipped (number not on WhatsApp) -> ' + jid);
      addLog({ source: 'busy', mobile: normalizeNumber(jid), message: item.message, status: 'failed', error: 'NOT_ON_WHATSAPP' });
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    const target = check.exists === true ? check.jid : jid;
    let img = null;
    if (item.image) {
      try { img = await resolveImageBuffer({ url: item.image }); } catch (e) { img = null; }
    }
    try {
      await sock.sendMessage(target, imageContent(img, item.message));
      console.log('[SEND] ok -> ' + target);
      addLog({ source: 'busy', mobile: normalizeNumber(target), message: item.message || '[photo]', status: 'sent' });
      addChatMessage(normalizeNumber(target), 'out', { text: item.message || '[photo]', mediaKind: img ? 'image' : null, source: 'busy' });
      // v1.4.0: deliver the payment QR first, then the default template
      if (item.payment) {
        await new Promise((r) => setTimeout(r, 800));
        try {
          await sock.sendMessage(target, { image: item.payment.buffer, caption: item.payment.caption, mimetype: 'image/png' });
          console.log('[SEND] payment QR ok -> ' + target);
          addLog({ source: 'payment', mobile: normalizeNumber(target), message: '[UPI QR ' + (item.payment.amount ? 'Rs. ' + item.payment.amount : 'open amount') + ' -> ' + PAYMENT_UPI_ID + ']', status: 'sent' });
          addChatMessage(normalizeNumber(target), 'out', { text: item.payment.caption, mediaKind: 'image', source: 'payment' });
        } catch (e2) {
          console.error('[SEND] payment QR failed -> ' + target + ': ' + (e2 && e2.message));
          addLog({ source: 'payment', mobile: normalizeNumber(target), message: '[UPI payment QR]', status: 'failed', error: String((e2 && e2.message) || e2) });
        }
      }
      if (item.extra) {
        await new Promise((r) => setTimeout(r, 800));
        try {
          await sock.sendMessage(target, { text: item.extra });
          console.log('[SEND] template ok -> ' + target);
          addLog({ source: 'template', mobile: normalizeNumber(target), message: '[MA MANASHA default template]', status: 'sent' });
          addChatMessage(normalizeNumber(target), 'out', { text: item.extra, source: 'template' });
        } catch (e2) {
          console.error('[SEND] template failed -> ' + target + ': ' + (e2 && e2.message));
          addLog({ source: 'template', mobile: normalizeNumber(target), message: '[MA MANASHA default template]', status: 'failed', error: String((e2 && e2.message) || e2) });
        }
      }
    } catch (e) {
      console.error('[SEND] failed -> ' + target + ': ' + (e && e.message));
      addLog({ source: 'busy', mobile: normalizeNumber(target), message: item.message || '[photo]', status: 'failed', error: String((e && e.message) || e) });
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

// ---------------- express app ----------------
const app = express();
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use('/media', express.static(MEDIA_DIR));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));

app.get('/ping', (req, res) => res.json({ ok: true, state, number: connectedNumber }));

app.get('/status', (req, res) =>
  res.json({
    state,
    number: connectedNumber,
    queued: queue.length,
    country_code: COUNTRY_CODE,
    version: VERSION,
    payment_qr: PAYMENT_QR_ENABLED,
    payment_upi_id: PAYMENT_UPI_ID,
    customers: Object.keys(store.contacts).length,
    unsubscribed: unsubCount(),
    unread: totalUnread(),
    uptime_seconds: Math.floor(process.uptime()),
  })
);

app.get('/qr', async (req, res) => {
  let qrDataUrl = null;
  if (state === 'scanning' && qrString) {
    try {
      qrDataUrl = await QRCode.toDataURL(qrString, { margin: 1, width: 360 });
    } catch (_) {}
  }
  res.json({
    state,
    number: connectedNumber,
    queued: queue.length,
    qr: qrDataUrl,
    api_key_required: Boolean(API_KEY),
  });
});

// ---- activity logs (BUSY requests) ----
app.get('/logs', requireKey, (req, res) =>
  res.json({ count: store.logs.length, logs: store.logs })
);

// ---- customer chats (replies) ----
app.get('/chats', requireKey, (req, res) => {
  const contacts = Object.keys(store.contacts)
    .map((number) => {
      const c = store.contacts[number];
      return {
        number,
        name: c.name || '',
        lastText: c.lastText || '',
        lastTime: c.lastTime || '',
        lastDir: c.lastDir || '',
        unread: c.unread || 0,
        unsubscribed: Boolean(store.unsub[number]),
      };
    })
    .sort((a, b) => String(b.lastTime).localeCompare(String(a.lastTime)));
  res.json({ connected: state === 'connected', contacts, messages: store.chats });
});

app.post('/chats/read', requireKey, (req, res) => {
  const number = String((req.body && req.body.number) || '');
  if (number && store.contacts[number]) {
    store.contacts[number].unread = 0;
    persistStore();
  }
  res.json({ success: true });
});

// ---- customer management (v1.5.0): rename / delete / CSV export ----
app.post('/customers/rename', requireKey, (req, res) => {
  const number = String((req.body && req.body.number) || '').trim();
  const name = String((req.body && req.body.name) || '').trim().slice(0, 60);
  if (!number || !store.contacts[number]) {
    return res.status(404).json({ success: false, error: 'CUSTOMER_NOT_FOUND' });
  }
  store.contacts[number].name = name; // empty string clears the saved name
  persistStore();
  addLog({ source: 'dashboard', mobile: number, message: name ? '[renamed to: ' + name + ']' : '[name cleared]', status: 'renamed' });
  res.json({ success: true, number, name });
});

app.post('/customers/delete', requireKey, (req, res) => {
  const number = String((req.body && req.body.number) || '').trim();
  if (!number || !store.contacts[number]) {
    return res.status(404).json({ success: false, error: 'CUSTOMER_NOT_FOUND' });
  }
  delete store.contacts[number];
  if (store.chats[number]) delete store.chats[number];
  if (store.unsub[number]) delete store.unsub[number];
  persistStore();
  addLog({ source: 'dashboard', mobile: number, message: '[customer deleted]', status: 'deleted' });
  res.json({ success: true, number });
});

app.get('/customers/export', requireKey, (req, res) => {
  const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const rows = [['Number', 'Name', 'Source', 'Unsubscribed', 'Unread', 'LastText', 'LastTime']];
  Object.keys(store.contacts).forEach((n) => {
    const c = store.contacts[n];
    rows.push([
      n,
      c.name || '',
      c.source || '',
      isUnsubscribed(n) ? 'true' : 'false',
      c.unread || 0,
      c.lastText || '',
      c.lastTime || '',
    ]);
  });
  const csv = '\uFEFF' + rows.map((r) => r.map(q).join(',')).join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="MMSK_customers.csv"');
  res.send(csv);
});

// ---- v1.6.0: full backup file (customers + chat history + STOP list) ----
// Download on the dashboard (Customers tab) before a Render redeploy; the
// same file can be uploaded back via /customers/restore.
app.get('/customers/backup', requireKey, (req, res) => {
  const payload = {
    app: 'whatsapp-busy-sms-bridge',
    version: VERSION,
    exportedAt: nowIso(),
    contacts: store.contacts,
    chats: store.chats,
    unsub: store.unsub,
  };
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="MMSK_backup_' + stamp + '.json"');
  res.send(JSON.stringify(payload));
});

// ---- v1.6.0: restore from a backup file (uploaded from the dashboard) ----
// MERGE semantics: existing customers are never deleted. Backup data fills
// gaps; chat messages are de-duplicated by dir|time|text.
app.post('/customers/restore', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  // v1.7.0: accepts BOTH file shapes --
  //   1) /customers/backup shape: { contacts: {num:{...}}, chats: {num:[...]}, unsub: {} }
  //   2) /chats export shape:     { contacts: [ {number, name, ...} ], messages: {num:[...]} }
  let rawContacts = body.contacts;
  if (Array.isArray(rawContacts)) {
    const byNum = {};
    rawContacts.forEach((c) => { if (c && c.number) byNum[String(c.number)] = c; });
    rawContacts = byNum;
  }
  const contacts = rawContacts && typeof rawContacts === 'object' ? rawContacts : null;
  if (!contacts) {
    return res.status(400).json({ success: false, error: 'INVALID_BACKUP', detail: '"contacts" section missing - ei file ta MMSK backup file na' });
  }
  const validKey = (n) => /^[0-9]+$/.test(String(n)) || String(n).startsWith('lid:');
  const chats =
    (body.chats && typeof body.chats === 'object' ? body.chats : null) ||
    (body.messages && typeof body.messages === 'object' ? body.messages : null) ||
    {};
  const unsub = body.unsub && typeof body.unsub === 'object' ? body.unsub : {};

  let contactsAdded = 0, contactsUpdated = 0;
  Object.keys(contacts).forEach((n) => {
    const b = contacts[n];
    if (!validKey(n) || !b || typeof b !== 'object') return;
    const cur = store.contacts[n];
    if (!cur) {
      store.contacts[n] = {
        name: String(b.name || ''),
        source: String(b.source || ''),
        lastText: String(b.lastText || ''),
        lastTime: String(b.lastTime || ''),
        lastDir: String(b.lastDir || ''),
        unread: Number(b.unread) || 0,
      };
      contactsAdded++;
    } else {
      if (b.name && !cur.name) cur.name = String(b.name);
      if (!cur.source && b.source) cur.source = String(b.source);
      // the newer conversation tip wins
      if (String(b.lastTime || '') > String(cur.lastTime || '')) {
        cur.lastText = String(b.lastText || '');
        cur.lastTime = String(b.lastTime || '');
        cur.lastDir = String(b.lastDir || '');
      }
      // unread never decreases during a restore
      if ((Number(b.unread) || 0) > (cur.unread || 0)) cur.unread = Number(b.unread);
      contactsUpdated++;
    }
    // /chats exports carry the STOP flag on the contact itself
    if (b.unsubscribed && !store.unsub[n]) {
      store.unsub[n] = { time: String(b.lastTime || nowIso()), source: 'restore' };
    }
  });

  let chatsRestored = 0, chatsMerged = 0, messagesAdded = 0;
  Object.keys(chats).forEach((n) => {
    const arr = chats[n];
    if (!validKey(n) || !Array.isArray(arr) || !arr.length) return;
    if (!store.contacts[n]) return; // only restore chats for known customers
    if (!store.chats[n]) store.chats[n] = [];
    const before = store.chats[n].length;
    const seen = new Set(store.chats[n].map((m) => (m.dir || '') + '|' + (m.time || '') + '|' + (m.text || '')));
    arr.forEach((m) => {
      if (!m || typeof m !== 'object') return;
      const k = (m.dir || '') + '|' + (m.time || '') + '|' + (m.text || '');
      if (seen.has(k)) return;
      seen.add(k);
      store.chats[n].push({
        dir: m.dir === 'out' ? 'out' : 'in',
        text: String(m.text || ''),
        media: m.media || null,
        mediaKind: m.mediaKind || null,
        time: String(m.time || ''),
      });
      messagesAdded++;
    });
    if (before === 0 && store.chats[n].length) chatsRestored++;
    else if (store.chats[n].length > before) chatsMerged++;
    if (store.chats[n].length > MAX_CHAT_ITEMS) store.chats[n] = store.chats[n].slice(-MAX_CHAT_ITEMS);
  });

  let unsubAdded = 0;
  Object.keys(unsub).forEach((n) => {
    if (validKey(n) && !store.unsub[n]) {
      store.unsub[n] = unsub[n] && typeof unsub[n] === 'object' ? unsub[n] : { time: nowIso(), source: 'restore' };
      unsubAdded++;
    }
  });

  persistStore();
  addLog({ source: 'dashboard', mobile: '', message: '[backup restored: +' + contactsAdded + ' new, ~' + contactsUpdated + ' updated]', status: 'restored' });
  res.json({
    success: true,
    contactsAdded,
    contactsUpdated,
    chatsRestored,
    chatsMerged,
    messagesAdded,
    unsubscribedAdded: unsubAdded,
    totalCustomers: Object.keys(store.contacts).length,
  });
});

// ---- v1.7.0: broadcast customer list download + CSV import/restore ----
// Parse a CSV string into rows of fields (handles quotes, BOM, CRLF).
function parseCsvRows(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0].trim() !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.length > 1 || row[0].trim() !== '') rows.push(row);
  return rows;
}

// (normalizeNumber lives above, shared by every route)

// Editable broadcast list: Number, Name, Status (Active / STOP). Users can
// edit it in Excel and upload it back via /customers/import.
app.get('/broadcast/list', requireKey, (req, res) => {
  const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const rows = [['Number', 'Name', 'Status']];
  Object.keys(store.contacts).forEach((n) => {
    rows.push([n, store.contacts[n].name || '', store.unsub[n] ? 'STOP' : 'Active']);
  });
  const csv = '\uFEFF' + rows.map((r) => r.map(q).join(',')).join('\r\n');
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="MMSK_broadcast_customers_' + stamp + '.csv"');
  res.send(csv);
});

// Import/restore customers from a CSV file (uploaded from the Broadcast tab).
// MERGE-only: existing customers are never deleted, and STOP entries are
// never removed by an upload (unsubscribe history is protected). A Status /
// Unsubscribed column marked STOP/true adds the number to the STOP list.
app.post('/customers/import', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const csvText = String(body.csv || '');
  if (!csvText.trim()) {
    return res.status(400).json({ success: false, error: 'EMPTY_FILE', detail: 'File khaali mone hocche' });
  }
  const rows = parseCsvRows(csvText);
  if (!rows.length) {
    return res.status(400).json({ success: false, error: 'EMPTY_FILE' });
  }

  // header detection: our exports use Number,Name[,Status|Unsubscribed,...]
  const head = rows[0].map((h) => h.trim().toLowerCase());
  let numCol = head.indexOf('number');
  let nameCol = head.indexOf('name');
  let statusCol = head.indexOf('status');
  const unsubCol = head.indexOf('unsubscribed');
  if (statusCol < 0 && unsubCol >= 0) statusCol = unsubCol;
  let start = 0;
  if (numCol >= 0 || /\D/.test(rows[0][0] || '')) {
    start = 1; // header row present
    if (numCol < 0) numCol = 0;
    if (nameCol < 0 && rows[0].length > 1) nameCol = 1;
  } else if (rows[0].length > 1) {
    nameCol = 1; // headerless: Number,Name
  }

  let added = 0, updated = 0, invalid = 0, stopMarked = 0;
  for (let r = start; r < rows.length; r++) {
    const cells = rows[r];
    if (!cells.length || !cells.join('').trim()) continue;
    const num = normalizeNumber(numCol >= 0 ? cells[numCol] : cells[0]);
    if (!num) { invalid++; continue; }
    const name = nameCol >= 0 && cells[nameCol] ? String(cells[nameCol]).trim().slice(0, 60) : '';
    const stopVal = statusCol >= 0 && cells[statusCol] ? String(cells[statusCol]).trim().toLowerCase() : '';
    const isStop = /stop|true|unsub|yes|1/.test(stopVal);
    if (!store.contacts[num]) {
      store.contacts[num] = { name, source: 'import', lastText: '', lastTime: '', lastDir: '', unread: 0 };
      added++;
    } else {
      if (name && !store.contacts[num].name) store.contacts[num].name = name;
      updated++;
    }
    if (isStop && !store.unsub[num]) {
      store.unsub[num] = { time: nowIso(), source: 'import' };
      stopMarked++;
    }
  }
  persistStore();
  addLog({ source: 'dashboard', mobile: '', message: '[customer file imported: +' + added + ' new, ~' + updated + ' existing]', status: 'imported' });
  res.json({ success: true, added, updated, invalid, stopMarked, totalCustomers: Object.keys(store.contacts).length });
});

// ---- reply to one customer from the dashboard ----
app.post('/reply', requireKey, async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const message = String(body.message || '').trim();
  if (!message && !body.imageUrl && !body.imageBase64) {
    return res.status(400).json({ success: false, error: 'MISSING_MESSAGE' });
  }
  if (!sock || state !== 'connected') {
    return res.status(503).json({ success: false, error: 'WHATSAPP_NOT_CONNECTED' });
  }

  // accepts: plain number, 'lid:xxxx' key, or a full jid
  let jid = null;
  const mobileRaw = String(body.mobile || '').trim();
  if (body.jid && String(body.jid).includes('@')) {
    jid = String(body.jid).split(',')[0].trim();
  } else if (mobileRaw.startsWith('lid:')) {
    jid = mobileRaw.slice(4) + '@lid';
  } else {
    jid = normalizeJid(mobileRaw);
  }
  if (!jid) return res.status(400).json({ success: false, error: 'MISSING_MOBILE' });

  let img = null;
  try {
    img = await resolveImageBuffer(body.imageUrl ? { url: body.imageUrl } : body.imageBase64 ? { base64: body.imageBase64 } : null);
  } catch (e) {
    return res.status(400).json({ success: false, error: 'INVALID_IMAGE', detail: String(e.message || e) });
  }

  try {
    await sock.sendMessage(jid, imageContent(img, message));
    const number = normalizeNumber(jid);
    addLog({ source: 'dashboard', mobile: number, message: message || '[photo]', status: 'sent' });
    addChatMessage(number, 'out', { text: message, mediaKind: img ? 'image' : null, source: 'dashboard' });
    return res.json({ success: true, to: jid });
  } catch (e) {
    addLog({ source: 'dashboard', mobile: normalizeNumber(jid), message: message || '[photo]', status: 'failed', error: String((e && e.message) || e) });
    return res.status(500).json({ success: false, error: 'SEND_FAILED', detail: String((e && e.message) || e) });
  }
});

// ---- broadcast to ALL customers (background job with progress) ----
app.post('/broadcast', requireKey, async (req, res) => {
  if (!sock || state !== 'connected') {
    return res.status(503).json({ success: false, error: 'WHATSAPP_NOT_CONNECTED' });
  }
  if (broadcastJob && !broadcastJob.done) {
    return res.status(409).json({ success: false, error: 'BROADCAST_ALREADY_RUNNING', progress: broadcastJob });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const message = String(body.message || '').trim();
  if (!message && !body.imageUrl && !body.imageBase64) {
    return res.status(400).json({ success: false, error: 'MISSING_MESSAGE' });
  }

  const unsubFilter = (n) => !store.unsub[n];
  let targets = [];
  let skippedUnsub = 0;
  if (Array.isArray(body.numbers) && body.numbers.length) {
    targets = body.numbers.map((n) => normalizeNumber(n)).filter((n) => n && /^[0-9]+$/.test(n));
  } else {
    targets = Object.keys(store.contacts).filter((n) => /^[0-9]+$/.test(n));
  }
  skippedUnsub = targets.filter((n) => !unsubFilter(n)).length;
  targets = targets.filter(unsubFilter); // STOP-koro customer auto-skip
  if (!targets.length) {
    const err = { success: false, error: 'NO_CUSTOMERS' };
    if (skippedUnsub) {
      err.hint = 'All ' + skippedUnsub + ' customer(s) replied STOP (unsubscribed). Nothing to send.';
    } else {
      err.hint = 'Customer list builds automatically from BUSY bills and customer replies. Send a bill first or wait for replies.';
    }
    return res.status(400).json(err);
  }

  let img = null;
  try {
    img = await resolveImageBuffer(body.imageUrl ? { url: body.imageUrl } : body.imageBase64 ? { base64: body.imageBase64 } : null);
  } catch (e) {
    return res.status(400).json({ success: false, error: 'INVALID_IMAGE', detail: String(e.message || e) });
  }

  broadcastJob = {
    id: Date.now(),
    startedAt: nowIso(),
    total: targets.length,
    sent: 0,
    failed: 0,
    done: false,
    skippedUnsub,
    results: [],
  };
  res.json({ success: true, started: true, jobId: broadcastJob.id, total: targets.length, skipped_unsubscribed: skippedUnsub });

  (async () => {
    const text = message; // may be '' when only a photo is sent
    for (const num of targets) {
      if (!sock || state !== 'connected') {
        broadcastJob.results.push({ number: num, ok: false, error: 'WHATSAPP_DISCONNECTED' });
        broadcastJob.failed++;
        continue;
      }
      const jid = num + '@s.whatsapp.net';
      try {
        await Promise.race([
          sock.sendMessage(jid, imageContent(img, text)),
          new Promise((_, rej) => setTimeout(() => rej(new Error('SEND_TIMEOUT')), 45000)),
        ]);
        broadcastJob.sent++;
        broadcastJob.results.push({ number: num, ok: true });
        addChatMessage(num, 'out', { text: text || '[photo]', mediaKind: img ? 'image' : null, source: 'broadcast' });
        addLog({ source: 'broadcast', mobile: num, message: text || '[photo]', status: 'sent' });
      } catch (e) {
        broadcastJob.failed++;
        broadcastJob.results.push({ number: num, ok: false, error: String((e && e.message) || e) });
        addLog({ source: 'broadcast', mobile: num, message: text || '[photo]', status: 'failed', error: String((e && e.message) || e) });
      }
      await new Promise((r) => setTimeout(r, 700)); // anti-flood delay
    }
    broadcastJob.done = true;
    broadcastJob.finishedAt = nowIso();
    console.log('[BROADCAST] finished: ' + broadcastJob.sent + ' sent, ' + broadcastJob.failed + ' failed');
    persistStore();
  })();
});

app.get('/broadcast/status', requireKey, (req, res) =>
  res.json({
    job: broadcastJob,
    customers: Object.keys(store.contacts).length,
    unsubscribed: unsubCount(),
    reachable: Object.keys(store.contacts).filter((n) => /^[0-9]+$/.test(n) && !store.unsub[n]).length,
  })
);

// ---- STOP unsubscribe list + manual resubscribe (dashboard) ----
app.get('/unsub', requireKey, (req, res) => {
  const list = Object.keys(store.unsub).map((number) => ({
    number,
    time: store.unsub[number].time || '',
    source: store.unsub[number].source || '',
  }));
  res.json({ count: list.length, unsubscribed: list });
});

app.post('/unsub/remove', requireKey, (req, res) => {
  const number = String((req.body && req.body.number) || '').trim();
  const ok = resubscribeNumber(number);
  res.json({
    success: ok,
    number,
    note: ok ? 'Customer resubscribed. Broadcast + BUSY messages will reach them again.' : 'Number was not unsubscribed.',
  });
});

// Check if a number is registered on WhatsApp
app.get('/check', async (req, res) => {
  const jid = normalizeJid(String(req.query.mobile || req.query.number || ''));
  if (!jid) return res.status(400).json({ success: false, error: 'INVALID_NUMBER' });
  if (!sock || state !== 'connected') {
    return res.status(503).json({ success: false, error: 'WHATSAPP_NOT_CONNECTED' });
  }
  const check = await checkWhatsAppJid(jid);
  res.json({ success: true, input: jid, on_whatsapp: check.exists, jid: check.jid || null });
});

// SMS-gateway endpoint that BUSY calls
app.all('/send', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const rawEntries = Object.entries(req.query || {}).concat(Object.entries(body));
  const params = lowerKeys(Object.assign({}, req.query || {}, body));
  const rawParams = summarizeRawEntries(rawEntries); // v1.4.2: original-case params
  const source = params.source === 'dashboard' ? 'dashboard' : 'busy';

  // optional API key protection
  if (API_KEY) {
    const key = pickParam(params, ['key', 'api_key', 'apikey', 'token']) || req.get('x-api-key') || '';
    if (key !== API_KEY) {
      addLog({ source, mobile: params.mob || params.mobile || '', message: params.msg || params.message || '', status: 'blocked', error: 'INVALID_KEY', raw_params: rawParams });
      return res.status(401).json({
        success: false,
        error: 'INVALID_KEY',
        hint: 'Append &key=YOUR_API_KEY to the gateway URL',
      });
    }
  }

  // BUSY placeholders: MOB (mobile number) and MSG (message text)
  const mobile = pickParam(params, [
    'mob', 'mobile', 'mobile_no', 'mobileno', 'mobilenumber', 'mobile_number',
    'number', 'num', 'phone', 'phone_no', 'phoneno', 'ph', 'to', 'msisdn',
    'customer_mobile', 'customerphone', 'customer_phone', 'customer_no', 'dest',
  ]);
  let message = pickParam(params, MESSAGE_PARAM_ALIASES);
  let messageRecovered = false;
  // v1.4.2: BUSY's "message=message" URL shape puts the SMS text into the
  // parameter NAME. When no known message parameter matched, recover the
  // bill text from the raw request entries so all three messages go out.
  if (!message && source === 'busy') {
    const recovered = findMessageInRawEntries(rawEntries, MESSAGE_PARAM_ALIASES);
    if (recovered) {
      message = recovered;
      messageRecovered = true;
      console.log('[SEND] message text recovered from raw request parameters (BUSY placeholder replaced in param name)');
    }
  }
  const imageUrl = params.image || params.photo || undefined;

  if (!mobile) {
    addLog({ source, mobile: '', message: message || '', status: 'failed', error: 'MISSING_MOBILE', raw_params: rawParams });
    return res.status(400).json({ success: false, error: 'MISSING_MOBILE' });
  }

  const jid = normalizeJid(mobile);
  if (!jid) {
    addLog({ source, mobile, message: message || '', status: 'failed', error: 'INVALID_NUMBER', raw_params: rawParams });
    return res.status(400).json({ success: false, error: 'INVALID_NUMBER', received: mobile });
  }

  // customer replied STOP earlier -> skip (BUSY still gets a 200 so billing is not blocked)
  const numKey = normalizeNumber(jid);
  if (isUnsubscribed(numKey)) {
    addLog({ source, mobile: numKey, message: message || '[default]', status: 'skipped', error: 'UNSUBSCRIBED', raw_params: rawParams });
    return res.json({
      success: false,
      skipped: true,
      error: 'UNSUBSCRIBED',
      note: 'Customer replied STOP. No message sent. Customer can reply START to subscribe again.',
    });
  }

  // v1.4.0: a BUSY request delivers THREE messages --
  //   1) BUSY's own bill-details text, wrapped in a stylish frame
  //   2) a UPI payment QR (bill amount pre-filled) with a
  //      "please clear bill payment" caption (ignore if already paid)
  //   3) the MA MANASHA SAREE KUTHIR thank-you template right after
  // (dashboard test messages keep their own text and get nothing extra)
  const busyText = message;
  let templateAfter = null;
  let payment = null;
  if (!message && !imageUrl) message = DEFAULT_MESSAGE;
  if (FORCE_DEFAULT_MESSAGE && source === 'busy') {
    if (busyText) {
      message = buildBillDetails(busyText); // v1.4.2: structured bill card
      templateAfter = DEFAULT_MESSAGE;
    } else if (imageUrl) {
      templateAfter = DEFAULT_MESSAGE; // photo-only request: template follows the photo
    }
  }
  // the payment QR follows every BUSY bill that carries text (independent
  // of FORCE_DEFAULT_MESSAGE; turn off with PAYMENT_QR_ENABLED=false)
  if (source === 'busy' && busyText) {
    payment = await buildPaymentQr(busyText);
  }

  // connected -> send now
  if (state === 'connected' && sock) {
    const check = await checkWhatsAppJid(jid);
    if (check.exists === false) {
      addLog({ source, mobile: normalizeNumber(jid), message: message || '[photo]', status: 'failed', error: 'NOT_ON_WHATSAPP', raw_params: rawParams });
      return res.status(404).json({
        success: false,
        error: 'NOT_ON_WHATSAPP',
        received: mobile,
        hint: 'This number is not registered on WhatsApp. Check the number and COUNTRY_CODE.',
      });
    }
    const target = check.exists === true ? check.jid : jid;

    let img = null;
    if (imageUrl) {
      try {
        img = await resolveImageBuffer({ url: imageUrl });
      } catch (e) {
        addLog({ source, mobile: normalizeNumber(jid), message: message || '', status: 'failed', error: String(e.message || e), raw_params: rawParams });
        return res.status(400).json({ success: false, error: 'INVALID_IMAGE', detail: String(e.message || e) });
      }
    }

    try {
      await sock.sendMessage(target, imageContent(img, message));
      console.log('[SEND] ok -> ' + target);
      const number = normalizeNumber(target);
      addLog({ source, mobile: number, message: message || '[photo]', status: 'sent', raw_params: rawParams });
      addChatMessage(number, 'out', { text: message || '[photo]', mediaKind: img ? 'image' : null, source });
      // v1.4.0: payment QR first, then the thank-you template follow the
      // bill in the background. BUSY gets its HTTP reply immediately, so a
      // short BUSY timeout can never cause duplicate sends. Every extra
      // message is logged (source: payment / template) for the dashboard.
      const extras = [];
      if (payment) extras.push('payment');
      if (templateAfter) extras.push('template');
      if (extras.length) {
        res.json({
          success: true,
          to: target,
          queued: false,
          following: extras,
          amount: payment ? payment.amount : null,
          invoice: payment ? payment.invoice : null,
          upi: payment ? payment.uri : null,
        });
        (async () => {
          for (const kind of extras) {
            await new Promise((r) => setTimeout(r, 800));
            try {
              if (kind === 'payment') {
                await sock.sendMessage(target, { image: payment.buffer, caption: payment.caption, mimetype: 'image/png' });
                console.log('[SEND] payment QR ok -> ' + target);
                addLog({ source: 'payment', mobile: number, message: '[UPI QR ' + (payment.amount ? 'Rs. ' + payment.amount : 'open amount') + ' -> ' + PAYMENT_UPI_ID + ']', status: 'sent' });
                addChatMessage(number, 'out', { text: payment.caption, mediaKind: 'image', source: 'payment' });
              } else {
                await sock.sendMessage(target, { text: templateAfter });
                console.log('[SEND] template ok -> ' + target);
                addLog({ source: 'template', mobile: number, message: '[MA MANASHA default template]', status: 'sent' });
                addChatMessage(number, 'out', { text: templateAfter, source: 'template' });
              }
            } catch (e2) {
              console.error('[SEND] ' + kind + ' failed -> ' + target + ': ' + (e2 && e2.message));
              addLog({ source: kind, mobile: number, message: kind === 'payment' ? '[UPI payment QR]' : '[MA MANASHA default template]', status: 'failed', error: String((e2 && e2.message) || e2) });
            }
          }
        })().catch((e3) => console.error('[SEND] extras error: ' + (e3 && e3.message)));
        return;
      }
      const reply = { success: true, to: target, queued: false };
      if (source === 'busy' && !busyText && !imageUrl) {
        reply.warning = 'NO_MESSAGE_TEXT_FROM_BUSY';
        reply.note = 'Only the thank-you template was sent: the request carried no message text. In BUSY SMS Configuration add the message parameter to the gateway URL (e.g. &message=MSG using the placeholder names BUSY shows) and make sure the SMS body template is not empty.';
      }
      return res.json(reply);
    } catch (e) {
      console.error('[SEND] error -> ' + jid + ': ' + (e && e.message));
      addLog({ source, mobile: normalizeNumber(jid), message: message || '[photo]', status: 'failed', error: String((e && e.message) || e), raw_params: rawParams });
      return res.status(500).json({ success: false, error: 'SEND_FAILED', detail: String((e && e.message) || e) });
    }
  }

  // not connected -> queue and deliver automatically after login
  if (isUnsubscribed(numKey)) {
    addLog({ source, mobile: numKey, message: message || '[default]', status: 'skipped', error: 'UNSUBSCRIBED', raw_params: rawParams });
    return res.json({ success: false, skipped: true, error: 'UNSUBSCRIBED', note: 'Customer replied STOP. Message not queued.' });
  }
  if (queue.length >= 200) queue.shift();
  queue.push({
    mobile,
    message: message || DEFAULT_MESSAGE,
    image: imageUrl || null,
    payment: payment ? { buffer: payment.buffer, caption: payment.caption, amount: payment.amount } : null,
    extra: templateAfter,
  });
  addLog({ source, mobile: normalizeNumber(jid), message: message || '[default]', status: 'queued', raw_params: rawParams });
  console.log('[QUEUE] message queued for ' + jid + ' (WhatsApp state: ' + state + ')');
  const reply202 = {
    success: true,
    queued: true,
    to: jid,
    template_queued: Boolean(templateAfter),
    payment_queued: Boolean(payment),
    note: 'WhatsApp is not connected yet. The message will be delivered automatically after QR login.',
  };
  if (source === 'busy' && !busyText && !imageUrl) {
    reply202.warning = 'NO_MESSAGE_TEXT_FROM_BUSY';
    reply202.note += ' NOTE: the request carried no message text, so only the thank-you template was queued. Add the message parameter (e.g. &message=MSG) to the BUSY gateway URL.';
  }
  return res.status(202).json(reply202);
});

app.listen(PORT, () => {
  console.log('WhatsApp BUSY bridge v' + VERSION + ' listening on port ' + PORT);
  console.log('Country code used for 10-digit numbers: +' + COUNTRY_CODE);
  startSock();
});

// ---------------- keep-alive (avoid Render free-tier sleep) ----------------
const externalUrl = process.env.RENDER_EXTERNAL_URL || process.env.KEEP_ALIVE_URL;
if (KEEP_ALIVE && externalUrl) {
  const ping = () => {
    fetch(externalUrl.replace(/\/+$/, '') + '/ping').catch(() => {});
  };
  setInterval(ping, 10 * 60 * 1000);
  console.log('[keep-alive] self-ping every 10 minutes: ' + externalUrl + '/ping');
}
