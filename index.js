/**
 * WhatsApp <-> BUSY SMS Bridge  (v1.13.0)
 * --------------------------------------------------------------
 * BUSY billing software (SMS Configuration) calls:
 *     GET /send?mobile=MOB&message=MSG
 * This server forwards that message to the customer through
 * WhatsApp using a WhatsApp Web (QR) session (Baileys).
 *
 * v1.4.0: a BUSY request now delivers THREE stylish messages --
 *   1) MA MANASHA SAREE KUTHIR's bill slip with the BUSY date,
 *      invoice number and total amount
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
 *   a clean structured bill slip (customer / date / invoice number / total
 *   amount / invoice PDF link / regards) instead of the raw-text frame.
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
 * v1.8.0: scheduled broadcasts (persistent store.schedules + 15-second
 *   scheduler), WhatsApp sent/delivered/read receipts (/deliveries), customer
 *   tags and parsed bill history, editable message templates with variables,
 *   PDF documents (including BUSY file links), and /analytics dashboard aggregates. Old store.json/backup files migrate
 *   without losing their existing contacts, chats or STOP entries.
 * v1.9.0: themed main-dashboard RAM/CPU/current-time/active cards, persistent shop address, bill-date +100-day
 *   return dates, and incoming-customer 1–4 choice-menu + bill-history auto-replies (STOP/START and opted-out customers excluded).
 * v1.10.0: persistent Auto Reply Studio (menu/default options/custom template CRUD), menu-only initial replies with
 *   details after option selection, auto-reply backup/restore, and a modern digital dashboard theme.
 * v1.11.0: persistent custom menu body, two-minute per-customer menu sessions, per-chat Dashboard composer
 *   suppression with heartbeats, stable chat-message identities, and animated incoming/outgoing message bullets.
 * v1.12.0: persistent Auto Reply ON/OFF control, latest-chat Replies visibility, and confirmed video-call
 *   requests with numbered time slots plus a persistent pending-video customer tag/status.
 * Video-call booking update: after CONFIRM, ask Personal use/Business use and accept a free-text preferred
 *   date/time; the purpose and requested time are saved with the pending request.
 * v1.13.0: filled MA MANASHA SAREE KUTHIR PDF template with current bill values and a bill-data QR;
 *   Dashboard Bill Exchange scanning shows elapsed/remaining days and a 20% purchase-amount exchange limit.
 *
 * Dashboard features:
 *   - Logs tab   : every BUSY/manual send request (received or not)
 *   - Replies tab: customer incoming messages, reply from dashboard
 *   - Broadcast  : send text + photo/PDF now or at a scheduled time
 *   - Reports    : analytics + WhatsApp delivery receipt report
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
const os = require('os');
const QRCode = require('qrcode');
const billSlip = require('./bill-slip');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
  DisconnectReason,
} = require('@whiskeysockets/baileys');

// ---------------- configuration ----------------
const VERSION = '1.13.0';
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
// Shop identity is shared by the dashboard, bill cards, templates and the
// incoming-message bill-history auto-reply. Set SHOP_ADDRESS to change it.
const SHOP_ADDRESS = (process.env.SHOP_ADDRESS || 'Santipur Gobindapur Sonitala nearby Samiti ghorer samne').trim().slice(0, 300);
const AUTO_REPLY_ENABLED = String(process.env.AUTO_REPLY_ENABLED || 'true').toLowerCase() !== 'false';
// Video-call requests use numbered, fixed slots so customers never have to
// guess a date/time format. Deployments can override the comma-separated list.
const DEFAULT_VIDEO_CALL_TIME_SLOTS = ['Today 10:00 AM', 'Today 6:00 PM', 'Tomorrow 11:00 AM'];
const VIDEO_CALL_TIME_SLOTS = String(process.env.VIDEO_CALL_TIME_SLOTS || DEFAULT_VIDEO_CALL_TIME_SLOTS.join(','))
  .split(',').map((slot) => slot.trim()).filter(Boolean).slice(0, 9);
const VIDEO_CALL_SESSION_TIMEOUT_MS = Math.max(1, Number(process.env.VIDEO_CALL_SESSION_TIMEOUT_MS) || 600000);
const VIDEO_PENDING_TAG = 'pending video';
const VIDEO_CALL_PURPOSE_LABELS = { personal: 'Personal use', business: 'Business use' };
const VIDEO_CALL_TIME_INPUT_MAX = 120;
// A customer menu session becomes inactive after two minutes. The timeout is
// configurable only to make local/integration testing practical; production
// default remains exactly two minutes.
const AUTO_REPLY_SESSION_TIMEOUT_MS = Math.max(1, Number(process.env.AUTO_REPLY_SESSION_TIMEOUT_MS) || 120000);
const REPLY_COMPOSER_TTL_MS = Math.max(1, Number(process.env.REPLY_COMPOSER_TTL_MS) || 45000);
const AUTO_REPLY_MAX_BILLS = 10;
const AUTO_REPLY_LOCATION = 'Santipur, Gobindapur Sonitala nearby Samiti ghorer samne';
const AUTO_REPLY_VIDEO_CALL_RULES = 'Prepaid orders only. Minimum purchase: Rs. 3,000. Video-call facility is available for orders meeting these conditions.';
const AUTO_REPLY_SHOP_TIME = 'Open every day from 9:00 AM to 8:00 PM.';

// exact MA MANASHA SAREE KUTHIR template is built into the code on purpose:
// an old DEFAULT_MESSAGE env var on Render can no longer override it with stale text
let DEFAULT_MESSAGE = [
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
  const parsedBill = parseBusyBill(text);
  const returnDate = calculateReturnDate(parsedBill.date, 100).display;
  return [
    '\u{1F9FE} *MA MANASHA SAREE KUTHIR* \u{1F9FE}',
    line,
    '',
    body,
    '',
    ...(returnDate ? ['\u{1F5D3}\uFE0F Return Date: *' + returnDate + '* (Bill Date + 100 days)', ''] : []),
    ...(SHOP_ADDRESS ? ['\u{1F3EA} *Shop Address:* ' + SHOP_ADDRESS, ''] : []),
    line,
  ].join('\n');
}

// ---- v1.4.0/v1.4.2: read bill details out of BUSY's own message text so the
// bill card, the payment QR caption and the UPI note can be personalised.
// Handles BUSY's real wording: "Dear 'TANMOY KUNDU', Please find attached
// 'Sales Invoice' for Rs. 1.00. Regards, MMSK \r\nfiles.busy.in/?AdXGg3Fe9"
function parseBusyBill(raw) {
  const text = String(raw || '').replace(/[\u2010-\u2015\u2212]/g, '-');
  const fieldText = text.replace(/\s*([/-])\s*/g, '$1').replace(/(\d)\s*\.\s*(\d)/g, '$1.$2');
  const bill = { amount: null, invoice: null, name: null, mobile: null, product: null, productAmount: null, docType: null, date: null, fileLink: null, regards: null };
  const clean = (s) => String(s || '').replace(/^['"\u2018\u2019]+|['"\u2018\u2019]+$/g, '').trim();
  // amount: "Rs. 1890.00" / "RS 1890" / "INR 1,890.50" / rupee-symbol 1890
  const totalAmt =
    text.match(/(?:total\s+amount|grand\s+total|net\s+amount|net\s+total|total\s+bill|bill\s+total|invoice\s+total|payable\s+amount|total)\s*(?:is)?\s*:?\s*(?:(?:rs|inr)\.?\s*|\u20B9\s*)?([\d][\d,]*(?:\.\d{1,2})?)/i);
  const amt = totalAmt ||
    text.match(/(?:\b(?:rs|inr)\.?\s*|\u20B9\s*)([\d][\d,]*(?:\.\d{1,2})?)/i) ||
    text.match(/(?:total\s+amount|grand\s+total|net\s+amount|amount)\s*(?:is)?\s*:?\s*(?:(?:rs|inr)\.?\s*|\u20B9\s*)?([\d][\d,]*(?:\.\d{1,2})?)/i);
  if (amt) bill.amount = amt[1].replace(/,/g, '');
  const productAmt = text.match(/(?:product|item|saree)\s*(?:amount|price)\s*(?:is)?\s*:?\s*(?:(?:rs|inr)\.?\s*|\u20B9\s*)?([\d][\d,]*(?:\.\d{1,2})?)/i);
  if (productAmt) bill.productAmount = productAmt[1].replace(/,/g, '');
  const productName = text.match(/(?:product(?:\s+name)?|item(?:\s+name)?|saree)\s*:\s*([^,\r\n]+)/i);
  if (productName) {
    bill.product = clean(productName[1])
      .replace(/\s+(?:https?:\/\/|files\.busy\.in)\S*.*$/i, '')
      .split(/\s+(?:product|item)\s+(?:amount|price)\b/i)[0]
      .trim().slice(0, 180);
  }
  const mobileNo = text.match(/\b(?:mobile|mobile\s*no|phone)\s*(?:no|number)?\s*[:.\-]?\s*([+]?[\d][\d \t-]{7,15})/i);
  if (mobileNo) bill.mobile = mobileNo[1].replace(/[\s-]/g, '');
  // invoice/bill number: "Invoice No: 123", "Bill No. MSK/24-25/045",
  // "Sale Vch No: N/5667/2026-27", or "#INV-7". The match must contain at
  // least one digit so plain words never match.
  const inv =
    fieldText.match(/(?:invoice|bill|vch|(?:sale|sales|purchase|purchases)\s+(?:vch|voucher))\s*(?:no|number|num)?\.?\s*[:.\-]?\s*#?\s*([A-Za-z0-9][A-Za-z0-9\/\-.]*\d[A-Za-z0-9\/\-.]*)/i) ||
    fieldText.match(/#\s*([A-Za-z0-9][A-Za-z0-9\/\-]*\d[A-Za-z0-9\/\-]*)/);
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
  // BUSY/PDF exports may use "Customer:" (including a value on the next
  // line) instead of Dear 'NAME'. Reuse the shared parser for that fallback
  // so the WhatsApp card and uploaded-PDF path accept the same layouts.
  if (!bill.name && /\b(?:customer|party|buyer)\b/i.test(text)) {
    const extractedName = billSlip.parseBusyBillText(text).name;
    if (extractedName) bill.name = extractedName;
  }
  // bill date: "dated 14-12-2026" / "Date: 14/12/2026". PDF text can
  // contain Unicode dashes or spaces around the separators.
  const dt = fieldText.match(/(?:dated?|date)\s*[:\-]?\s*(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i);
  if (dt) bill.date = dt[1];
  // BUSY cloud invoice PDF link: "files.busy.in/?AdXGg3Fe9"
  const fl = text.match(/((?:https?:\/\/)?files\.busy\.in\/[^\s'"<>]+)/i);
  if (fl) bill.fileLink = fl[1].replace(/[.,]+$/, '');
  // sign-off: "Regards, MMSK"
  const rg = text.match(/\bregards,?\s*([^\r\n]+)/i);
  if (rg) bill.regards = rg[1].trim().slice(0, 40);
  return bill;
}

// Bill dates arrive from BUSY as DD-MM-YYYY or DD/MM/YYYY (and older backups
// may contain ISO dates). Keep date arithmetic in UTC so daylight-saving or
// the server timezone can never move the return date by one day.
function parseBillDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  const raw = String(value).trim();
  let year, month, day;
  let match = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:\b|T|\s)/);
  if (match) {
    year = Number(match[1]); month = Number(match[2]); day = Number(match[3]);
  } else {
    match = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:\b|\s)/);
    if (!match) return null;
    day = Number(match[1]); month = Number(match[2]); year = Number(match[3]);
    if (year < 100) year += 2000;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

function formatBillDate(date, separator) {
  const pad = (value) => String(value).padStart(2, '0');
  return [pad(date.getUTCDate()), pad(date.getUTCMonth() + 1), date.getUTCFullYear()].join(separator || '-');
}

function calculateReturnDate(value, days) {
  const date = parseBillDate(value);
  if (!date) return { display: '', iso: '' };
  const raw = String(value || '');
  const separator = raw.includes('/') ? '/' : raw.includes('.') ? '.' : '-';
  date.setUTCDate(date.getUTCDate() + (Number(days) || 100));
  return { display: formatBillDate(date, separator), iso: date.toISOString().slice(0, 10) };
}

function ensureBillReturnDate(bill) {
  if (!bill || typeof bill !== 'object') return bill;
  // Preserve a return date imported from a newer backup, but fill the ISO
  // alias for older records which only had the display value.
  const existing = parseBillDate(bill.returnDate);
  if (existing) {
    bill.returnDateISO = existing.toISOString().slice(0, 10);
    return bill;
  }
  const calculated = calculateReturnDate(bill.date || bill.time, 100);
  if (calculated.iso) {
    bill.returnDate = calculated.display;
    bill.returnDateISO = calculated.iso;
  }
  return bill;
}

// Build the FIRST customer-facing message as Ma Manasha Saree Kuthir's bill
// slip. BUSY supplies the values; keep the slip deterministic and show only
// fields that are actually present. If BUSY sent no recognisable bill data,
// retain the previous stylish frame rather than inventing missing values.
function buildBillDetails(raw, bill) {
  const text = String(raw || '').trim();
  if (!text) return text;
  if (!bill) bill = parseBusyBill(text);
  if (!bill.amount && !bill.invoice && !bill.docType && !bill.date) return styleBusyDetails(text);
  const line = '\u2501'.repeat(18);
  const rows = [
    '\u{1F9FE} *MA MANASHA SAREE KUTHIR* \u{1F9FE}',
    line,
    '',
    '\u{1F4C4} *BILL SLIP*',
    '',
  ];
  if (bill.name) rows.push('\u{1F464} Customer: *' + bill.name + '*');
  if (bill.product) rows.push('\u{1F455} Product: *' + bill.product + '*');
  if (bill.productAmount && bill.productAmount !== bill.amount) rows.push('\u{1F4B0} Product Amount: *Rs. ' + bill.productAmount + '*');
  if (bill.date) rows.push('\u{1F4C5} Date: *' + bill.date + '*');
  const returnDate = bill.returnDate || bill.returnDateISO || calculateReturnDate(bill.date, 100).display;
  if (returnDate) rows.push('\u{1F5D3}\uFE0F Return Date: *' + returnDate + '* (Bill Date + 100 days)');
  if (bill.invoice) rows.push('\u{1F9FE} Invoice Number: *' + bill.invoice + '*');
  if (bill.amount) rows.push('\u{1F4B0} Total Amount: *Rs. ' + bill.amount + '*');
  if (bill.fileLink) rows.push('', '\u{1F517} ' + bill.fileLink);
  if (SHOP_ADDRESS) rows.push('', '\u{1F3EA} *Shop Address:* ' + SHOP_ADDRESS);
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
  if (bill.date) rows.push('\u{1F4C5} Date: *' + bill.date + '*');
  if (bill.docType && !bill.invoice) rows.push('\u{1F9FE} ' + bill.docType);
  if (bill.invoice) rows.push('\u{1F9FE} Invoice Number: *' + bill.invoice + '*');
  if (bill.amount) rows.push('\u{1F4B0} Total Amount: *Rs. ' + bill.amount + '*');
  if (bill.name || bill.date || bill.invoice || bill.amount) rows.push('');
  rows.push(
    '\u{1F4F1} Scan this QR with any UPI app',
    '(GPay \u2022 PhonePe \u2022 Paytm \u2022 BHIM)',
    '',
    '\u2705 _If you have already paid, please ignore this message._',
    '',
    ...(SHOP_ADDRESS ? ['\u{1F3EA} *Shop Address:* ' + SHOP_ADDRESS, ''] : []),
    line,
    '\u{1F3EA} *MA MANASHA SAREE KUTHIR*'
  );
  return rows.join('\n');
}

// v1.4.0: build the UPI payment QR (PNG buffer) for a BUSY bill text.
// Returns null when the payment QR is disabled or generation fails.
async function buildPaymentQr(busyText, suppliedBill) {
  if (!PAYMENT_QR_ENABLED || !PAYMENT_UPI_ID) return null;
  const bill = suppliedBill || parseBusyBill(busyText);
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

const DEFAULT_TEMPLATE_SEED = [
  { id: 'thank_you', name: 'Thank you / community', body: DEFAULT_MESSAGE },
  { id: 'payment_reminder', name: 'Payment reminder', body: 'Dear {{customer_name}}, your invoice {{invoice}} for Rs. {{amount}} is pending. Please clear your payment. - {{shop}}' },
  { id: 'offer_update', name: 'Offer update', body: 'Hello {{customer_name}}, new arrivals and offers are waiting for you at {{shop}}. Reply STOP to unsubscribe.' },
];

function defaultAutoReplySettings() {
  return {
    enabled: AUTO_REPLY_ENABLED,
    menuTitle: 'AUTO REPLY MENU',
    menuInstruction: 'Please reply with 1, 2, 3 or 4 for details:',
    menuMessage: '',
    menuBody: '',
    custom_body: '',
    options: [
      { id: '1', label: 'Location', body: AUTO_REPLY_LOCATION },
      { id: '2', label: 'Video Call Rules', body: AUTO_REPLY_VIDEO_CALL_RULES },
      { id: '3', label: 'Shop Time', body: AUTO_REPLY_SHOP_TIME },
      { id: '4', label: 'Bill History', body: '{{bill_history}}' },
    ],
    templates: [],
  };
}

// activity store (survives process restarts via store.json; wiped on Render redeploy)
// v1.8.0 adds bill history, customer tags, WhatsApp delivery receipts and
// persistent scheduled broadcasts. Older store.json files are migrated below.
const store = {
  logs: [],
  chats: {},
  contacts: {},
  unsub: {},
  bills: [],
  deliveries: [],
  schedules: [],
  templates: DEFAULT_TEMPLATE_SEED.map((template) => Object.assign({ createdAt: nowIso(), updatedAt: nowIso() }, template)),
  autoReply: defaultAutoReplySettings(),
};

// Temporary, per-customer interaction state. These maps deliberately are not
// written to store.json: a process restart starts each menu session fresh.
const autoReplySessions = new Map(); // number -> { lastActivityAt, menuSentAt }
const replyComposerSessions = new Map(); // number -> expiresAt (dashboard typing heartbeat)
const autoReplyQueues = new Map(); // number -> Promise, serializes rapid incoming messages
let chatMessageSequence = 0;
function makeChatMessageId() {
  chatMessageSequence += 1;
  return 'chat-' + Date.now().toString(36) + '-' + chatMessageSequence + '-' + Math.random().toString(36).slice(2, 6);
}
function ensureChatMessageIds() {
  let changed = false;
  Object.keys(store.chats).forEach((number) => {
    if (!Array.isArray(store.chats[number])) return;
    store.chats[number].forEach((message) => {
      if (message && !message.id) {
        message.id = makeChatMessageId();
        changed = true;
      }
    });
  });
  return changed;
}
const MAX_LOGS = 500;
const MAX_CHAT_ITEMS = 100;
const MAX_BILLS = 1000;
const MAX_DELIVERIES = 1500;
const MAX_SCHEDULES = 200;
const MAX_TEMPLATES = 100;
const MAX_AUTO_REPLY_TEMPLATES = 50;

let broadcastJob = null; // { id, startedAt, total, sent, failed, done, results }
let schedulerTimer = null;
let schedulerRunning = false;

// ---------------- store helpers ----------------
try {
  if (fs.existsSync(STORE_FILE)) {
    const loaded = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    if (loaded && typeof loaded === 'object') {
      store.logs = Array.isArray(loaded.logs) ? loaded.logs : [];
      store.chats = loaded.chats && typeof loaded.chats === 'object' ? loaded.chats : {};
      store.contacts = loaded.contacts && typeof loaded.contacts === 'object' ? loaded.contacts : {};
      store.unsub = loaded.unsub && typeof loaded.unsub === 'object' ? loaded.unsub : {};
      store.bills = Array.isArray(loaded.bills) ? loaded.bills : [];
      store.deliveries = Array.isArray(loaded.deliveries) ? loaded.deliveries : [];
      store.schedules = Array.isArray(loaded.schedules) ? loaded.schedules : [];
      store.templates = Array.isArray(loaded.templates) ? loaded.templates : store.templates;
      if (loaded.autoReply && typeof loaded.autoReply === 'object') store.autoReply = loaded.autoReply;
      store.bills.forEach(ensureBillReturnDate);
      // Contacts created by older versions did not have a tags field.
      Object.keys(store.contacts).forEach((number) => {
        const contact = store.contacts[number];
        if (contact && typeof contact === 'object') {
          contact.tags = normalizeTags(contact.tags);
          ensureVideoPendingTag(contact);
        }
      });
      // A process crash can leave a schedule in running state. Make it due
      // again rather than leaving it stuck forever (at-least-once delivery).
      store.schedules.forEach((schedule) => {
        if (schedule && schedule.status === 'running') schedule.status = 'scheduled';
      });
      console.log('[store] loaded: ' + store.logs.length + ' logs, ' + Object.keys(store.contacts).length + ' contacts, ' + Object.keys(store.unsub).length + ' unsubscribed, ' + store.bills.length + ' bills, ' + store.schedules.length + ' schedules, ' + store.templates.length + ' templates');
    }
  }
} catch (e) {
  console.error('[store] load failed: ' + (e && e.message));
}
// Give messages saved by older versions a stable identity for dashboard
// notifications. Existing IDs are never changed.
const chatMessageIdsMigrated = ensureChatMessageIds();
normalizeAutoReplySettings();
syncDefaultTemplate();

let persistTimer = null;
if (chatMessageIdsMigrated) persistStore();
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

// ---- persistent auto-reply editor settings ----
function cleanAutoReplyText(value, maxLength) {
  return String(value == null ? '' : value).trim().slice(0, maxLength);
}

function autoReplyOptionKey(value) {
  return cleanAutoReplyText(value, 40).toLowerCase();
}

function customMenuMessageValue(source) {
  if (!source || typeof source !== 'object') return '';
  // menuMessage is canonical. The other names are accepted only when the
  // canonical field is absent, so an explicit empty value can clear old data.
  if (source.menuMessage !== undefined) return source.menuMessage;
  if (source.custom_body !== undefined) return source.custom_body;
  if (source.customBody !== undefined) return source.customBody;
  if (source.menuBody !== undefined) return source.menuBody;
  return '';
}

function normalizeAutoReplyEnabled(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (!normalized) return fallback;
    return !['false', '0', 'off', 'no', 'disabled'].includes(normalized);
  }
  return value !== false && value !== 0;
}

function isAutoReplyEnabled() {
  return normalizeAutoReplyEnabled(store.autoReply && store.autoReply.enabled, AUTO_REPLY_ENABLED);
}

function makeAutoReplyId() {
  return 'ar-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

function normalizeAutoReplySettings() {
  const defaults = defaultAutoReplySettings();
  const current = store.autoReply && typeof store.autoReply === 'object' ? store.autoReply : {};
  const savedOptions = Array.isArray(current.options) ? current.options : [];
  const options = defaults.options.map((fallback) => {
    const saved = savedOptions.find((option) => option && String(option.id) === fallback.id);
    return {
      id: fallback.id,
      label: cleanAutoReplyText(saved && saved.label, 80) || fallback.label,
      body: cleanAutoReplyText(saved && saved.body, 5000) || fallback.body,
    };
  });
  const usedOptions = new Set(options.map((option) => autoReplyOptionKey(option.id)));
  const templateIds = new Set();
  const templates = [];
  const savedTemplates = Array.isArray(current.templates) ? current.templates : [];
  let nextOption = 5;
  savedTemplates.forEach((template) => {
    if (!template || typeof template !== 'object' || templates.length >= MAX_AUTO_REPLY_TEMPLATES) return;
    const label = cleanAutoReplyText(template.label || template.name, 80);
    const body = cleanAutoReplyText(template.body, 5000);
    if (!label || !body) return;
    let option = cleanAutoReplyText(template.option || template.trigger, 40);
    if (!option) {
      while (usedOptions.has(String(nextOption))) nextOption++;
      option = String(nextOption++);
    }
    const key = autoReplyOptionKey(option);
    if (!key || usedOptions.has(key)) return;
    let id = cleanAutoReplyText(template.id, 80) || makeAutoReplyId();
    if (templateIds.has(id)) id = makeAutoReplyId();
    templateIds.add(id);
    usedOptions.add(key);
    templates.push({
      id,
      option,
      label,
      body,
      createdAt: String(template.createdAt || nowIso()).slice(0, 50),
      updatedAt: String(template.updatedAt || nowIso()).slice(0, 50),
    });
  });
  store.autoReply = {
    enabled: normalizeAutoReplyEnabled(current.enabled, AUTO_REPLY_ENABLED),
    menuTitle: cleanAutoReplyText(current.menuTitle, 100) || defaults.menuTitle,
    menuInstruction: cleanAutoReplyText(current.menuInstruction, 300) || defaults.menuInstruction,
    menuMessage: cleanAutoReplyText(customMenuMessageValue(current), 2000),
    // Keep the legacy aliases in sync for older API clients and backups.
    menuBody: cleanAutoReplyText(customMenuMessageValue(current), 2000),
    custom_body: cleanAutoReplyText(customMenuMessageValue(current), 2000),
    options,
    templates,
  };
}

function getAutoReplyOptions() {
  const settings = store.autoReply || defaultAutoReplySettings();
  return (settings.options || []).map((option) => ({
    id: option.id,
    option: option.id,
    label: option.label,
    body: option.body,
    custom: false,
  })).concat((settings.templates || []).map((template) => ({
    id: template.id,
    option: template.option,
    label: template.label,
    body: template.body,
    custom: true,
  })));
}

function findAutoReplyOption(choice) {
  const key = autoReplyOptionKey(choice);
  if (!key) return null;
  const settings = store.autoReply || defaultAutoReplySettings();
  const option = (settings.options || []).find((item) => autoReplyOptionKey(item.id) === key);
  if (option) return { id: option.id, option: option.id, label: option.label, body: option.body, custom: false };
  const template = (settings.templates || []).find((item) => autoReplyOptionKey(item.option) === key);
  return template ? { id: template.id, option: template.option, label: template.label, body: template.body, custom: true } : null;
}

function nextAutoReplyOption() {
  const used = new Set(getAutoReplyOptions().map((option) => autoReplyOptionKey(option.option)));
  let number = 5;
  while (used.has(String(number))) number++;
  return String(number);
}

function renderAutoReplyText(body, number, raw) {
  const contact = ensureContact(number) || {};
  const optionBody = (id) => {
    const option = (store.autoReply.options || []).find((item) => item.id === id);
    return option ? option.body : '';
  };
  const values = {
    bill_history: () => buildBillHistoryAutoReply(number),
    shop_address: () => SHOP_ADDRESS,
    customer_name: () => contact.name || 'Customer',
    number: () => number || '',
    message: () => String(raw || ''),
    location: () => optionBody('1'),
    video_call_rules: () => optionBody('2'),
    shop_time: () => optionBody('3'),
  };
  return String(body || '').replace(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g, (match, key) => {
    const normalized = key.toLowerCase().replace(/-/g, '_');
    if (!Object.prototype.hasOwnProperty.call(values, normalized)) return '';
    return String(values[normalized]() || '');
  });
}

// ---- v1.8.0: customer tags, bill history and delivery receipts ----
function normalizeTags(value) {
  const input = Array.isArray(value) ? value : String(value || '').split(/[,|]/);
  const seen = new Set();
  const tags = [];
  input.forEach((tag) => {
    const clean = String(tag || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      tags.push(clean);
    }
  });
  return tags.slice(0, 12);
}

function ensureVideoPendingTag(contact) {
  if (!contact || !contact.videoCall || contact.videoCall.status !== 'pending') return;
  // Keep the system tag ahead of the user-tag limit so a full tag list cannot
  // hide the pending-video state from the Dashboard.
  contact.tags = normalizeTags([VIDEO_PENDING_TAG].concat(contact.tags || []));
}

function ensureContact(number) {
  if (!number) return null;
  if (!store.contacts[number]) {
    store.contacts[number] = {
      name: '', source: '', lastText: '', lastTime: '', lastDir: '', unread: 0, tags: [],
    };
  }
  const contact = store.contacts[number];
  if (!Array.isArray(contact.tags)) contact.tags = normalizeTags(contact.tags);
  ensureVideoPendingTag(contact);
  return contact;
}

function billsForCustomer(number) {
  return store.bills.filter((bill) => bill && bill.number === number);
}

function findTemplate(id) {
  if (!id) return null;
  const wanted = String(id).toLowerCase();
  return store.templates.find((template) => template && (String(template.id).toLowerCase() === wanted || String(template.name || '').toLowerCase() === wanted)) || null;
}

function syncDefaultTemplate() {
  const thankYou = store.templates.find((template) => template && template.id === 'thank_you');
  DEFAULT_MESSAGE = thankYou && thankYou.body ? thankYou.body : DEFAULT_TEMPLATE_SEED[0].body;
}

function renderTemplate(template, number, raw, bill) {
  const contact = store.contacts[number] || {};
  const latest = billsForCustomer(number)[0] || {};
  ensureBillReturnDate(latest);
  const parsed = typeof bill === 'string' ? parseBusyBill(bill) : bill || (raw ? parseBusyBill(raw) : {}) || {};
  const parsedReturnDate = calculateReturnDate(parsed.date, 100);
  const customerName = parsed.name || contact.name || latest.name || 'Customer';
  const invoice = parsed.invoice || latest.invoice || '';
  const context = {
    customer_name: customerName,
    customer: customerName,
    name: customerName,
    number: number || '',
    mobile: number || '',
    invoice,
    invoice_no: invoice,
    bill_no: invoice,
    amount: parsed.amount || latest.amount || '',
    date: parsed.date || latest.date || '',
    bill_date: parsed.date || latest.date || '',
    return_date: parsed.returnDate || parsedReturnDate.display || latest.returnDate || '',
    return_date_iso: parsed.returnDateISO || parsedReturnDate.iso || latest.returnDateISO || '',
    doc_type: parsed.docType || latest.docType || '',
    file_link: parsed.fileLink || latest.fileLink || '',
    message: String(raw || ''),
    shop: PAYMENT_PAYEE_NAME,
    shop_address: SHOP_ADDRESS,
  };
  const body = typeof template === 'string' ? template : String((template && template.body) || '');
  return body.replace(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g, (match, key) => {
    const normalized = key.toLowerCase().replace(/-/g, '_');
    const value = context[normalized];
    return value === undefined || value === null ? '' : String(value);
  });
}

function recordBill(number, raw, status, details) {
  if (!number || !raw) return null;
  const parsed = Object.assign(parseBusyBill(raw), details || {});
  const contact = ensureContact(number) || {};
  const normalizedBill = billSlip.normalizeBill(parsed);
  const amountValue = normalizedBill.amountValue;
  const recordedAt = nowIso();
  const returnDate = calculateReturnDate(parsed.date || recordedAt, 100);
  const entry = {
    id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    number,
    name: parsed.name || contact.name || '',
    mobile: parsed.mobile || number,
    invoice: parsed.invoice || '',
    product: normalizedBill.product,
    productAmount: normalizedBill.productAmount,
    amount: parsed.amount || '',
    amountValue,
    date: parsed.date || '',
    returnDate: returnDate.display,
    returnDateISO: returnDate.iso,
    docType: parsed.docType || '',
    fileLink: parsed.fileLink || '',
    raw: String(raw || '').slice(0, 4000),
    status: status || 'sent',
    time: recordedAt,
  };
  store.bills.unshift(entry);
  if (store.bills.length > MAX_BILLS) store.bills.length = MAX_BILLS;
  persistStore();
  return entry;
}

function mergeBillData(base, overrides) {
  const result = Object.assign({}, base || {});
  const fields = ['id', 'invoice', 'date', 'name', 'number', 'mobile', 'product', 'productAmount', 'amount'];
  fields.forEach((key) => {
    const value = overrides && overrides[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') result[key] = value;
  });
  return result;
}

function requestBillDetails(params) {
  const details = {};
  const fields = {
    name: ['customer', 'customername', 'customer_name', 'name'],
    invoice: ['invoice', 'invoiceno', 'invoicenumber', 'invoice_number', 'billno', 'billnumber'],
    date: ['date', 'billdate', 'bill_date', 'invoicedate'],
    product: ['product', 'productname', 'product_name', 'item', 'itemname', 'saree', 'sareename'],
    productAmount: ['productamount', 'product_amount', 'itemamount', 'item_amount', 'productprice', 'sareeamount', 'sareeprice'],
    amount: ['amount', 'totalamount', 'total_amount', 'grandtotal', 'totalbill', 'billtotal', 'netamount', 'billamount'],
  };
  Object.keys(fields).forEach((key) => {
    const value = pickParam(params, fields[key]);
    if (value !== undefined && value !== null && String(value).trim() !== '') details[key] = String(value).trim();
  });
  return details;
}

function decorateBillForDashboard(bill) {
  if (!bill || typeof bill !== 'object') return bill;
  ensureBillReturnDate(bill);
  // History is evaluated on the scan/dashboard date, not on the bill's issue
  // date (which would always report zero elapsed days).
  const details = billSlip.buildExchangeDetails(bill);
  bill.elapsedDays = details.elapsedDays;
  bill.remainingDays = details.remainingDays;
  bill.daysAgo = details.daysAgo;
  bill.daysRemaining = details.daysRemaining;
  bill.futureDays = details.futureDays || 0;
  bill.windowActive = details.windowActive;
  bill.windowStatus = details.windowStatus;
  bill.exchangeLimit = details.exchangeLimit;
  bill.maxExchangeValue = details.maxExchangeValue;
  bill.exchangeLimitDisplay = details.exchangeLimitDisplay;
  bill.exchangeWindowDays = details.exchangeWindowDays;
  return bill;
}

function updateBillStatus(id, status, error) {
  if (!id) return;
  const bill = store.bills.find((item) => item && item.id === id);
  if (!bill) return;
  bill.status = status;
  bill.updatedAt = nowIso();
  if (error) bill.error = String(error).slice(0, 500);
  persistStore();
}

// Incoming customer messages receive a useful, non-promotional receipt:
// their saved bill history, bill date + 100 days return date, and shop address.
// STOP/START and opted-out customers are handled before this function is called.
function buildBillHistoryAutoReply(number) {
  const contact = ensureContact(number) || {};
  const allBills = billsForCustomer(number);
  const bills = allBills.slice(0, AUTO_REPLY_MAX_BILLS).map(ensureBillReturnDate);
  const rows = [
    '\u{1F6CD}\uFE0F *MA MANASHA SAREE KUTHIR*',
    '',
    '\u2705 *Thank you for contacting us.*',
  ];
  const customerName = contact.name || (bills[0] && bills[0].name) || '';
  if (customerName) rows.push('Dear *' + customerName + '*,');
  rows.push('', '\u{1F4C4} *Your Bill History*');
  if (!bills.length) {
    rows.push('', '_No saved bill history yet._');
  } else {
    rows.push('');
    bills.forEach((bill, index) => {
      ensureBillReturnDate(bill);
      const title = String(bill.invoice || bill.docType || ('Bill ' + (index + 1))).slice(0, 100);
      const lines = [(index + 1) + '. *' + title + '*'];
      if (bill.date) lines.push('Bill Date: ' + bill.date);
      const returnDate = bill.returnDate || bill.returnDateISO || calculateReturnDate(bill.date, 100).display || calculateReturnDate(bill.time, 100).display;
      if (returnDate) lines.push('Return Date: ' + returnDate + ' (Bill Date + 100 days)');
      if (bill.amount) lines.push('Amount: Rs. ' + bill.amount);
      if (bill.status) lines.push('Status: ' + bill.status);
      rows.push(lines.join('\n'));
    });
    if (allBills.length > bills.length) rows.push('_...and ' + (allBills.length - bills.length) + ' more bill(s) in the dashboard._');
  }
  if (SHOP_ADDRESS) rows.push('', '\u{1F3EA} *Shop Address:*', SHOP_ADDRESS);
  rows.push('', '_Reply STOP to unsubscribe._');
  return rows.join('\n');
}

function buildAutoReplyMenu(number) {
  const settings = store.autoReply || defaultAutoReplySettings();
  const rows = [settings.menuTitle, settings.menuInstruction];
  // The optional custom body belongs inside the menu, above the choices.
  // Render only safe menu variables; bill history must never leak into the
  // initial menu, even if an administrator adds {{bill_history}} here.
  const customMessage = cleanAutoReplyText(customMenuMessageValue(settings), 2000);
  if (customMessage) {
    const contact = ensureContact(number) || {};
    const menuValues = {
      customer_name: contact.name || 'Customer',
      number: number || '',
      shop_address: SHOP_ADDRESS,
    };
    const customBody = customMessage.replace(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g, (match, key) => {
      const normalized = key.toLowerCase().replace(/-/g, '_');
      return Object.prototype.hasOwnProperty.call(menuValues, normalized) ? String(menuValues[normalized]) : '';
    });
    if (customBody) rows.push('', customBody);
  }
  rows.push('');
  getAutoReplyOptions().forEach((option) => rows.push(option.option + '. *' + option.label + '*'));
  rows.push('', '_Select an option to view details._');
  return rows.join('\n');
}

function getAutoReplySession(number) {
  const session = autoReplySessions.get(number);
  if (!session) return null;
  if (Date.now() - Number(session.lastActivityAt || 0) >= AUTO_REPLY_SESSION_TIMEOUT_MS) {
    autoReplySessions.delete(number);
    return null;
  }
  return session;
}

function touchAutoReplySession(number, menuSent) {
  const previous = autoReplySessions.get(number) || {};
  const session = {
    lastActivityAt: Date.now(),
    menuSentAt: menuSent ? Date.now() : previous.menuSentAt || null,
  };
  autoReplySessions.set(number, session);
  return session;
}

function clearAutoReplySession(number) {
  autoReplySessions.delete(number);
}

function queueAutoReply(number, task) {
  const previous = autoReplyQueues.get(number) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  autoReplyQueues.set(number, next);
  return next.finally(() => {
    if (autoReplyQueues.get(number) === next) autoReplyQueues.delete(number);
  });
}

function isReplyComposing(number) {
  const expiresAt = Number(replyComposerSessions.get(number) || 0);
  if (!expiresAt) return false;
  if (expiresAt <= Date.now()) {
    replyComposerSessions.delete(number);
    return false;
  }
  return true;
}

function setReplyComposing(number, active) {
  if (!number) return false;
  if (active) replyComposerSessions.set(number, Date.now() + REPLY_COMPOSER_TTL_MS);
  else replyComposerSessions.delete(number);
  return isReplyComposing(number);
}

function parseAutoReplyChoice(text) {
  const clean = String(text || '').trim().replace(/\s*[!.,]$/, '').trim();
  return clean && clean.length <= 40 ? clean : null;
}

function isVideoCallOption(option) {
  return Boolean(option && !option.custom && String(option.option) === '2');
}

function buildAutoReplyChoice(number, choice) {
  const option = findAutoReplyOption(choice);
  if (!option) return buildAutoReplyMenu(number);
  const rendered = renderAutoReplyText(option.body, number, '');
  if (!rendered) return buildAutoReplyMenu(number);
  const settings = store.autoReply || defaultAutoReplySettings();
  // Option 4 (or any custom template) can embed the live bill history with
  // {{bill_history}}. Video Call Rules has its own confirmation step below.
  if (!isVideoCallOption(option) && /\{\{\s*bill_history\s*\}\}/i.test(option.body)) return rendered;
  const footer = isVideoCallOption(option)
    ? '_Reply CONFIRM to request a video call, or CANCEL to cancel._'
    : '_Please reply with an option to view more details._';
  return [
    settings.menuTitle,
    '',
    '*' + option.option + '. ' + option.label + '*',
    rendered,
    '',
    footer,
  ].join('\n');
}

function getVideoCallSlots() {
  const configured = VIDEO_CALL_TIME_SLOTS.length ? VIDEO_CALL_TIME_SLOTS : DEFAULT_VIDEO_CALL_TIME_SLOTS;
  const slots = configured.map((slot) => String(slot).trim()).filter(Boolean).slice(0, 9);
  return slots.length ? slots : DEFAULT_VIDEO_CALL_TIME_SLOTS;
}

function parseVideoCallPurpose(value) {
  const key = String(value || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[-_]/g, ' ').replace(/[.!?,]$/, '').trim();
  const personal = ['1', 'personal', 'personal use', 'personal call', 'personal video call', 'ব্যক্তিগত', 'ব্যক্তিগত ব্যবহার'];
  const business = ['2', 'business', 'business use', 'business call', 'business video call', 'ব্যবসা', 'ব্যবসায়িক', 'ব্যবসায়িক ব্যবহার'];
  if (personal.includes(key)) return { value: 'personal', label: VIDEO_CALL_PURPOSE_LABELS.personal };
  if (business.includes(key)) return { value: 'business', label: VIDEO_CALL_PURPOSE_LABELS.business };
  return null;
}

function normalizeVideoCallTimeInput(value) {
  const text = String(value || '').trim().replace(/\s+/g, ' ');
  if (!text || text.length > VIDEO_CALL_TIME_INPUT_MAX || /^\d+$/.test(text)) return '';
  // Accept natural date/time wording without restricting customers to the
  // legacy fixed slots. Digits-only replies are not useful preferred times.
  const hasTimeHint = /[\d\u09E6-\u09EF]|today|tomorrow|tonight|morning|afternoon|evening|night|noon|midnight|\b(?:am|pm)\b|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next\s+(?:week|month)|আজ|কাল|সকাল|বিকাল|বিকেল|রাত|দুপুর|মধ্যরাত|সোম|মঙ্গল|বুধ|বৃহস্প|শুক্র|শনি|রবি/i.test(text);
  return hasTimeHint ? text : '';
}

function getActiveVideoCallState(number) {
  const contact = store.contacts[number];
  const state = contact && contact.videoCall;
  if (!state || !['awaiting_confirm', 'awaiting_purpose', 'awaiting_time'].includes(state.stage)) return null;
  const updated = Date.parse(state.updatedAt || state.requestedAt || '');
  if (Number.isFinite(updated) && Date.now() - updated >= VIDEO_CALL_SESSION_TIMEOUT_MS) {
    contact.videoCall = Object.assign({}, state, {
      stage: null,
      status: 'expired',
      expiredAt: nowIso(),
      updatedAt: nowIso(),
    });
    persistStore();
    return null;
  }
  return state;
}

function setVideoCallState(number, stage, status, extra) {
  const contact = ensureContact(number);
  if (!contact) return null;
  contact.videoCall = Object.assign({}, contact.videoCall || {}, {
    stage,
    status,
    updatedAt: nowIso(),
  }, extra || {});
  persistStore();
  return contact.videoCall;
}

function clearActiveVideoCallFlow(number) {
  const contact = store.contacts[number];
  const state = contact && contact.videoCall;
  if (!state || !['awaiting_confirm', 'awaiting_purpose', 'awaiting_time'].includes(state.stage)) return;
  contact.videoCall = Object.assign({}, state, { stage: null, status: 'cancelled', updatedAt: nowIso() });
  persistStore();
}

function buildVideoCallPurposePrompt() {
  return [
    '*Video call purpose*',
    '',
    'Is this video call for *personal use* or *business use*?',
    '1. Personal use',
    '2. Business use',
    '',
    '_Reply 1 or 2. Reply CANCEL to cancel._',
  ].join('\n');
}

function buildVideoCallTimePrompt() {
  const examples = getVideoCallSlots().slice(0, 3);
  const rows = [
    '*Preferred date and time for your video call:*',
    '',
    'What date and time do you want? Reply with your preferred date and time in your own words.',
  ];
  if (examples.length) rows.push('', '_For example: ' + examples.join(' or ') + '._');
  rows.push('', '_You can enter any date/time. Reply CANCEL to cancel._');
  return rows.join('\n');
}

function buildVideoCallPendingMessage(number, slot, slotNumber, purpose) {
  const contact = ensureContact(number) || {};
  const purposeValue = purpose && (purpose.value || purpose);
  const purposeLabel = purpose && (purpose.label || VIDEO_CALL_PURPOSE_LABELS[purposeValue]);
  const rows = [
    '*PENDING VIDEO CALL*',
    '',
    'Dear *' + (contact.name || 'Customer') + '*,',
    'Your video call request is *pending*.',
  ];
  if (purposeLabel) rows.push('Purpose: *' + purposeLabel + '*.');
  if (slotNumber) rows.push('Preferred time: *' + slot + '* (slot ' + slotNumber + ').');
  else rows.push('Preferred date/time: *' + slot + '*.');
  rows.push('Our team will confirm the time with you shortly.', '', '_Status: pending video_');
  if (SHOP_ADDRESS) rows.push('', '*Shop:* ' + SHOP_ADDRESS);
  return rows.join('\n');
}

function markVideoCallPending(number, slot, slotNumber, purpose) {
  const contact = ensureContact(number);
  if (!contact) return;
  const requestedAt = nowIso();
  const purposeValue = purpose && (purpose.value || purpose);
  const purposeLabel = purpose && (purpose.label || VIDEO_CALL_PURPOSE_LABELS[purposeValue]);
  const update = {
    stage: null,
    status: 'pending',
    slot,
    slotNumber: slotNumber || null,
    preferredTime: slot,
    tag: VIDEO_PENDING_TAG,
    requestedAt,
    updatedAt: requestedAt,
  };
  if (purposeValue) {
    update.purpose = purposeValue;
    update.purposeLabel = purposeLabel;
  }
  contact.videoCall = Object.assign({}, contact.videoCall || {}, update);
  ensureVideoPendingTag(contact);
  persistStore();
  addLog({ source: 'auto_reply', mobile: number, message: '[pending video: ' + slot + (purposeLabel ? ' / ' + purposeLabel : '') + ']', status: 'video_pending' });
}

async function sendAutoReplyText(number, jid, text) {
  const result = await sendTracked(jid, { text }, { source: 'auto_reply', message: text });
  const deliveryId = deliveryIdFromResult(result);
  addChatMessage(number, 'out', { text, deliveryId, source: 'auto_reply' });
  addLog({ source: 'auto_reply', mobile: number, message: text, status: 'sent', deliveryId });
  return deliveryId;
}

async function processVideoCallMessage(number, jid, plain, state) {
  if (isReplyComposing(number)) {
    clearAutoReplySession(number);
    return true;
  }
  const text = String(plain || '').trim();
  const key = text.replace(/\s*[!.,]$/, '').trim().toLowerCase();
  const cancel = /^(cancel|cancelled|canceled|no|cancel video|cancel video call)$/i.test(key);
  if (cancel) {
    await sendAutoReplyText(number, jid, '*Video call request cancelled.*\n\nYou can reply 2 to request it again.');
    setVideoCallState(number, null, 'cancelled');
    touchAutoReplySession(number, false);
    return true;
  }

  if (state.stage === 'awaiting_confirm') {
    // A different exact menu option always remains available. This preserves
    // the existing 1/3/4 and custom-keyword flows after viewing option 2.
    const choice = parseAutoReplyChoice(text);
    const option = choice ? findAutoReplyOption(choice) : null;
    if (option && !isVideoCallOption(option)) {
      clearActiveVideoCallFlow(number);
      return false;
    }
    const confirmed = /^(confirm|confirmed|yes|y|video|video call|book|book video|request video call)$/i.test(key);
    if (!confirmed) {
      await sendAutoReplyText(number, jid, '*Video call request*\n\nReply *CONFIRM* to select a time, or *CANCEL* to cancel.');
      touchAutoReplySession(number, false);
      return true;
    }
    await sendAutoReplyText(number, jid, buildVideoCallPurposePrompt());
    setVideoCallState(number, 'awaiting_purpose', 'awaiting_purpose', {
      purpose: null,
      purposeLabel: '',
      preferredTime: '',
      slot: null,
      slotNumber: null,
    });
    touchAutoReplySession(number, false);
    return true;
  }

  if (state.stage === 'awaiting_purpose') {
    const purpose = parseVideoCallPurpose(text);
    if (!purpose) {
      await sendAutoReplyText(number, jid, '*Please choose personal use or business use.*\n\n' + buildVideoCallPurposePrompt());
      touchAutoReplySession(number, false);
      return true;
    }
    await sendAutoReplyText(number, jid, buildVideoCallTimePrompt());
    setVideoCallState(number, 'awaiting_time', 'awaiting_time', {
      purpose: purpose.value,
      purposeLabel: purpose.label,
      preferredTime: '',
    });
    touchAutoReplySession(number, false);
    return true;
  }

  if (state.stage === 'awaiting_time') {
    // Requests created by the older fixed-slot flow may not have a purpose.
    // Ask for it before accepting a new preferred time rather than saving an
    // incomplete request during deployment.
    if (!state.purpose) {
      await sendAutoReplyText(number, jid, buildVideoCallPurposePrompt());
      setVideoCallState(number, 'awaiting_purpose', 'awaiting_purpose', {
        purpose: null,
        purposeLabel: '',
        preferredTime: '',
        slot: null,
        slotNumber: null,
      });
      touchAutoReplySession(number, false);
      return true;
    }
    // A free-text preferred date/time is intentional. Reject empty, overly
    // long, digits-only, or non-time replies instead of treating them as a slot.
    const preferredTime = normalizeVideoCallTimeInput(plain);
    if (!preferredTime) {
      await sendAutoReplyText(number, jid, '*Please enter your preferred date and time.*\n\n' + buildVideoCallTimePrompt());
      touchAutoReplySession(number, false);
      return true;
    }
    const purpose = state.purpose ? { value: state.purpose, label: state.purposeLabel || VIDEO_CALL_PURPOSE_LABELS[state.purpose] } : null;
    await sendAutoReplyText(number, jid, buildVideoCallPendingMessage(number, preferredTime, null, purpose));
    markVideoCallPending(number, preferredTime, null, purpose);
    touchAutoReplySession(number, false);
    return true;
  }
  return false;
}

async function processAutoReply(number, jid, plain) {
  if (!isAutoReplyEnabled() || isUnsubscribed(number)) return;
  if (isReplyComposing(number)) {
    clearAutoReplySession(number);
    console.log('[AUTO_REPLY] paused while dashboard reply is being composed -> ' + jid);
    return;
  }
  try {
    const videoState = getActiveVideoCallState(number);
    if (videoState && await processVideoCallMessage(number, jid, plain, videoState)) return;

    const choice = parseAutoReplyChoice(plain);
    const option = choice ? findAutoReplyOption(choice) : null;
    const existingSession = getAutoReplySession(number);
    let autoReply = null;
    let menuSent = false;
    let videoRulesSent = false;
    if (option) {
      // An option whose variables render to an empty string falls back to the
      // menu, so record that fact for the next ordinary message as well.
      const renderedOption = renderAutoReplyText(option.body, number, '');
      if (renderedOption) {
        autoReply = buildAutoReplyChoice(number, choice);
        videoRulesSent = isVideoCallOption(option);
      } else {
        autoReply = buildAutoReplyMenu(number);
        menuSent = true;
      }
    } else if (!existingSession || !existingSession.menuSentAt) {
      autoReply = buildAutoReplyMenu(number);
      menuSent = true;
    } else {
      // Keep the session alive without sending a duplicate menu.
      touchAutoReplySession(number, false);
      return;
    }
    // The heartbeat may have started while the reply was being rendered.
    if (isReplyComposing(number)) {
      clearAutoReplySession(number);
      return;
    }
    await sendAutoReplyText(number, jid, autoReply);
    if (videoRulesSent) setVideoCallState(number, 'awaiting_confirm', 'awaiting_confirmation');
    touchAutoReplySession(number, menuSent);
    console.log('[AUTO_REPLY] sent -> ' + jid);
  } catch (e) {
    addLog({ source: 'auto_reply', mobile: number, message: '[auto-reply]', status: 'failed', error: String((e && e.message) || e) });
  }
}

const DELIVERY_STATUS_BY_CODE = {
  0: 'failed', // WhatsApp error
  1: 'pending',
  2: 'sent', // server acknowledgement
  3: 'delivered',
  4: 'read',
  5: 'read', // played
};

function trackDelivery(key, meta) {
  if (!key || !key.id) return null;
  const id = String(key.id);
  let delivery = store.deliveries.find((item) => item && item.id === id);
  if (!delivery) {
    delivery = {
      id,
      number: String((meta && meta.number) || (key.remoteJid || '').split('@')[0] || ''),
      jid: String((meta && meta.jid) || key.remoteJid || ''),
      source: String((meta && meta.source) || 'unknown'),
      message: String((meta && meta.message) || '').slice(0, 2000),
      jobId: meta && meta.jobId ? String(meta.jobId) : null,
      scheduleId: meta && meta.scheduleId ? String(meta.scheduleId) : null,
      status: 'sent',
      rawStatus: 2,
      sentAt: nowIso(),
      updatedAt: nowIso(),
    };
    store.deliveries.unshift(delivery);
    if (store.deliveries.length > MAX_DELIVERIES) store.deliveries.length = MAX_DELIVERIES;
  }
  persistStore();
  return delivery;
}

function updateChatDelivery(deliveryId, status, time) {
  if (!deliveryId) return;
  Object.keys(store.chats).forEach((number) => {
    (store.chats[number] || []).forEach((message) => {
      if (String(message.deliveryId || '') === String(deliveryId)) {
        message.deliveryStatus = status;
        message.deliveryUpdatedAt = time;
        if (status === 'delivered' && !message.deliveredAt) message.deliveredAt = time;
        if (status === 'read' && !message.readAt) message.readAt = time;
      }
    });
  });
}

function updateDeliveryFromEvent(update) {
  if (!update) return;
  const key = update.key || update;
  const id = key && key.id;
  const event = update.update && typeof update.update === 'object' ? update.update : update;
  let rawStatus = event && event.status;
  if (rawStatus === undefined && event && event.message) rawStatus = event.message.status;
  if (!id || rawStatus === undefined || rawStatus === null) return;
  const delivery = store.deliveries.find((item) => item && item.id === String(id));
  if (!delivery) return; // never turn an incoming message into an outgoing receipt
  let status = DELIVERY_STATUS_BY_CODE[Number(rawStatus)];
  if (!status && typeof rawStatus === 'string') {
    const normalized = rawStatus.toLowerCase();
    if (normalized === 'delivered' || normalized === 'delivery_ack') status = 'delivered';
    else if (normalized === 'read' || normalized === 'played') status = 'read';
    else if (normalized === 'failed' || normalized === 'error') status = 'failed';
    else if (normalized === 'sent' || normalized === 'server_ack') status = 'sent';
    else if (normalized === 'pending') status = 'pending';
  }
  if (!status) return;
  const time = nowIso();
  delivery.status = status;
  delivery.rawStatus = rawStatus;
  delivery.updatedAt = time;
  if (status === 'delivered') delivery.deliveredAt = delivery.deliveredAt || time;
  if (status === 'read') {
    delivery.readAt = delivery.readAt || time;
    delivery.deliveredAt = delivery.deliveredAt || time;
  }
  if (status === 'failed' && event && event.error) delivery.error = String(event.error).slice(0, 500);
  updateChatDelivery(String(id), status, time);
  persistStore();
}

async function sendTracked(target, content, meta) {
  const result = await sock.sendMessage(target, content);
  if (result && result.key) {
    trackDelivery(result.key, Object.assign({
      number: normalizeNumber(target),
      jid: target,
    }, meta || {}));
  }
  return result;
}

function deliveryIdFromResult(result) {
  return result && result.key && result.key.id ? String(result.key.id) : null;
}

function addLog(entry) {
  store.logs.unshift(Object.assign({ time: nowIso() }, entry));
  if (store.logs.length > MAX_LOGS) store.logs.length = MAX_LOGS;
  persistStore();
}

function addChatMessage(number, dir, item) {
  if (!number) return;
  item = item || {};
  const messageId = item.id || item.deliveryId || makeChatMessageId();
  const msg = {
    id: String(messageId),
    dir,                       // 'in' | 'out'
    text: item.text || '',
    media: item.media || null, // '/media/xxx.jpg' or null
    mediaKind: item.mediaKind || null,
    documentName: item.documentName || null,
    time: nowIso(),
  };
  if (item.deliveryId) {
    msg.deliveryId = String(item.deliveryId);
    const delivery = store.deliveries.find((item) => item && item.id === msg.deliveryId);
    msg.deliveryStatus = delivery ? delivery.status : 'sent';
    if (delivery && delivery.deliveredAt) msg.deliveredAt = delivery.deliveredAt;
    if (delivery && delivery.readAt) msg.readAt = delivery.readAt;
  }
  if (dir === 'in' && item.name) msg.name = item.name;
  if (item.source) msg.source = item.source;
  if (!store.chats[number]) store.chats[number] = [];
  const duplicate = store.chats[number].find((existing) => existing && String(existing.id || '') === String(msg.id));
  if (duplicate) return duplicate;
  store.chats[number].push(msg);
  if (store.chats[number].length > MAX_CHAT_ITEMS) {
    store.chats[number] = store.chats[number].slice(-MAX_CHAT_ITEMS);
  }

  const c = ensureContact(number);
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

// Lightweight server metrics for the main dashboard. CPU is calculated from
// consecutive os.cpus() samples (not process.cpuUsage(), which would only show
// this Node process). The first sample establishes a baseline; later status
// polls report the average usage since the previous sample.
let lastCpuSample = null;
let cachedCpuPercent = 0;
function readCpuTimes() {
  return (os.cpus() || []).reduce((total, cpu) => {
    const times = cpu && cpu.times ? cpu.times : {};
    ['user', 'nice', 'sys', 'idle', 'irq'].forEach((key) => { total[key] = (total[key] || 0) + (Number(times[key]) || 0); });
    return total;
  }, {});
}

function getSystemMetrics() {
  const now = Date.now();
  const times = readCpuTimes();
  if (!lastCpuSample) {
    lastCpuSample = { at: now, times };
  } else if (now - lastCpuSample.at >= 500) {
    const keys = ['user', 'nice', 'sys', 'idle', 'irq'];
    const previous = lastCpuSample.times || {};
    let totalDelta = 0;
    let idleDelta = 0;
    keys.forEach((key) => {
      const delta = Math.max(0, (times[key] || 0) - (previous[key] || 0));
      totalDelta += delta;
      if (key === 'idle') idleDelta += delta;
    });
    if (totalDelta > 0) cachedCpuPercent = Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 1000) / 10));
    lastCpuSample = { at: now, times };
  }
  const totalMemory = Math.max(0, Number(os.totalmem()) || 0);
  const freeMemory = Math.max(0, Math.min(totalMemory, Number(os.freemem()) || 0));
  const usedMemory = Math.max(0, totalMemory - freeMemory);
  const mb = (bytes) => Math.round((bytes / 1024 / 1024) * 10) / 10;
  return {
    current_time: nowIso(),
    uptime_seconds: Math.floor(process.uptime()),
    ram: {
      used: usedMemory,
      total: totalMemory,
      free: freeMemory,
      used_mb: mb(usedMemory),
      total_mb: mb(totalMemory),
      free_mb: mb(freeMemory),
      percent: totalMemory ? Math.round((usedMemory / totalMemory) * 1000) / 10 : 0,
    },
    cpu_percent: cachedCpuPercent,
    cpu_load_average: (os.loadavg() || [0])[0] || 0,
  };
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
  if (s.startsWith('lid:')) return 'lid:' + s.slice(4).split('@')[0];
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
  // Download images/stickers and PDF documents for the dashboard. Other
  // document types are only noted in the chat to avoid saving arbitrary files.
  const isPdf = mediaInfo.kind === 'document' && (
    String(mediaInfo.mime || '').toLowerCase() === 'application/pdf' ||
    /\.pdf$/i.test(String(mediaInfo.fileName || ''))
  );
  if (mediaInfo.kind !== 'image' && mediaInfo.kind !== 'sticker' && !isPdf) return null;
  try {
    const buf = await downloadMediaMessage(
      m,
      'buffer',
      {},
      { logger, reuploadRequest: sock ? sock.updateMediaMessage : undefined }
    );
    if (buf && buf.length) {
      const fname = saveMediaFile(buf, mediaInfo.kind === 'document' ? 'application/pdf' : mediaInfo.mime);
      return { media: '/media/' + fname, kind: mediaInfo.kind, fileName: mediaInfo.fileName || null };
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

function normalizeRemoteUrl(value) {
  let url = String(value || '').trim();
  if (!url) return null;
  if (/^files\.busy\.in\//i.test(url)) url = 'https://' + url;
  return /^https?:\/\//i.test(url) ? url : null;
}

// PDF bills can come from BUSY's files.busy.in link, an explicit document URL,
// or a dashboard file upload (base64). Keep the same 15 MB safety limit as photos.
async function resolveDocumentBuffer(spec) {
  if (!spec) return null;
  let buffer;
  let mime = 'application/pdf';
  let fileName = String(spec.fileName || '');
  if (spec.buffer) {
    buffer = Buffer.from(spec.buffer);
  } else if (spec.url) {
    const url = normalizeRemoteUrl(spec.url);
    if (!url) throw new Error('INVALID_PDF_URL');
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error('PDF_DOWNLOAD_FAILED (HTTP ' + res.status + ')');
    mime = String(res.headers.get('content-type') || 'application/pdf').split(';')[0].toLowerCase();
    const looksPdf = /\.pdf(?:$|[?#])/i.test(url) || mime === 'application/pdf' || mime === 'application/octet-stream';
    if (!looksPdf && mime !== 'application/pdf') throw new Error('URL is not a PDF (' + mime + ')');
    buffer = Buffer.from(await res.arrayBuffer());
    if (!fileName) {
      try { fileName = decodeURIComponent(url.split('/').pop().split('?')[0]) || ''; } catch (_) {}
    }
  } else if (spec.base64) {
    const value = String(spec.base64);
    const match = /^data:([^;]+);base64,/.exec(value);
    if (match) mime = match[1].toLowerCase();
    buffer = Buffer.from(value.replace(/^data:[^;]*;base64,/, ''), 'base64');
  } else {
    return null;
  }
  if (!fileName) fileName = 'bill.pdf';
  if (!buffer.length) throw new Error('EMPTY_PDF');
  if (buffer.length > 15 * 1024 * 1024) throw new Error('PDF too large (max 15MB)');
  // A PDF header may have a small amount of leading data in some BUSY exports.
  if (!buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('INVALID_PDF_FILE');
  if (mime !== 'application/pdf' && mime !== 'application/octet-stream') throw new Error('INVALID_PDF_MIME');
  fileName = fileName.replace(/[\/\\\u0000-\u001F]/g, '_');
  if (!/\.pdf$/i.test(fileName)) fileName += '.pdf';
  return { buffer, mime: 'application/pdf', fileName: fileName.slice(0, 180) };
}

function documentContent(doc, text) {
  return doc ? {
    document: doc.buffer,
    mimetype: 'application/pdf',
    fileName: doc.fileName || 'bill.pdf',
    caption: text || undefined,
  } : { text };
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
          if (!m || !m.key) continue;
          if (m.key.fromMe) {
            // Some Baileys versions deliver outgoing receipts through upsert
            // instead of messages.update. Feed both shapes to the same tracker.
            updateDeliveryFromEvent({ key: m.key, update: { status: m.status } });
            continue;
          }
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
          const key = normalizeNumber(jid) || (jid.endsWith('@lid') ? 'lid:' + jid.split('@')[0] : jid.split('@')[0]);
          addChatMessage(key, 'in', {
            id: m.key.id ? 'wa-' + m.key.id : null,
            text,
            media: downloaded ? downloaded.media : null,
            mediaKind: mediaInfo ? mediaInfo.kind : null,
            documentName: downloaded && downloaded.fileName ? downloaded.fileName : (mediaInfo && mediaInfo.fileName) || null,
            name: m.pushName || '',
            source: 'chat',
          });
          console.log('[INBOX] new message from ' + jid);

          // ---- STOP -> unsubscribe this customer ----
          const plain = String(text || '').trim();
          if (plain && STOP_RE.test(plain)) {
            clearAutoReplySession(key);
            clearActiveVideoCallFlow(key);
            unsubscribeNumber(key, 'reply');
            try {
              const confirmationResult = await sendTracked(jid, { text: OPTOUT_CONFIRM_MESSAGE }, { source: 'optout', message: OPTOUT_CONFIRM_MESSAGE });
              const confirmationDeliveryId = deliveryIdFromResult(confirmationResult);
              addChatMessage(key, 'out', { text: OPTOUT_CONFIRM_MESSAGE, deliveryId: confirmationDeliveryId, source: 'optout' });
              addLog({ source: 'optout', mobile: key, message: plain, status: 'unsubscribed', deliveryId: confirmationDeliveryId });
            } catch (e) {
              addLog({ source: 'optout', mobile: key, message: plain, status: 'unsubscribed', error: 'CONFIRM_SEND_FAILED: ' + String((e && e.message) || e) });
            }
            try { await sock.readMessages([m.key]); } catch (_) {}
            continue;
          }

          // ---- START -> subscribe again ----
          if (plain && START_RE.test(plain)) {
            clearAutoReplySession(key);
            clearActiveVideoCallFlow(key);
            if (resubscribeNumber(key)) {
              try {
                const welcomeResult = await sendTracked(jid, { text: RESUB_WELCOME_MESSAGE }, { source: 'optin', message: RESUB_WELCOME_MESSAGE });
                addChatMessage(key, 'out', { text: RESUB_WELCOME_MESSAGE, deliveryId: deliveryIdFromResult(welcomeResult), source: 'optin' });
              } catch (_) {}
            }
            addLog({ source: 'optin', mobile: key, message: plain, status: 'resubscribed' });
            try { await sock.readMessages([m.key]); } catch (_) {}
            continue;
          }

          // General auto-reply for every other incoming customer chat. A new
          // session gets only the choice menu; an exact option/keyword gets its
          // details. Ordinary messages inside an active two-minute session do
          // not repeatedly send the menu. After inactivity, the next ordinary
          // message starts a fresh session and receives the menu again.
          // STOP/START above keep their dedicated flows. While the dashboard
          // user is composing a reply in this chat, general auto-reply is paused.
          if (isAutoReplyEnabled() && !isUnsubscribed(key)) {
            await queueAutoReply(key, () => processAutoReply(key, jid, plain));
          }

          // mark as read so no double blue-tick surprises
          try { await sock.readMessages([m.key]); } catch (_) {}
        } catch (e) {
          console.error('[INBOX] failed to process message: ' + (e && e.message));
        }
      }
    });

    // WhatsApp delivery/read receipts. Baileys exposes these as message
    // updates; the tracker ignores unknown/incoming ids safely.
    sock.ev.on('messages.update', (updates) => {
      if (!Array.isArray(updates)) return;
      updates.forEach(updateDeliveryFromEvent);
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
    const source = item.source || 'busy';
    if (isUnsubscribed(numKey)) {
      updateBillStatus(item.billId, 'skipped', 'UNSUBSCRIBED');
      addLog({ source, mobile: numKey, message: item.message, status: 'skipped', error: 'UNSUBSCRIBED' });
      continue;
    }
    const check = await checkWhatsAppJid(jid);
    if (check.exists === false) {
      console.log('[SEND] skipped (number not on WhatsApp) -> ' + jid);
      updateBillStatus(item.billId, 'failed', 'NOT_ON_WHATSAPP');
      addLog({ source, mobile: normalizeNumber(jid), message: item.message, status: 'failed', error: 'NOT_ON_WHATSAPP' });
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    const target = check.exists === true ? check.jid : jid;
    let img = null;
    let doc = null;
    let documentError = null;
    if (item.image) {
      try { img = await resolveImageBuffer({ url: item.image }); } catch (e) { img = null; }
    }
    if (item.document) {
      try { doc = await resolveDocumentBuffer(item.document); }
      catch (e) { documentError = e; }
    }
    try {
      if (item.documentPrimary && documentError) throw documentError;
      let result;
      const meta = { source, message: item.message || (doc ? '[PDF ' + (doc.fileName || 'bill.pdf') : '[photo]') };
      if ((item.documentPrimary || !item.message) && doc) result = await sendTracked(target, documentContent(doc, item.message || ''), meta);
      else result = await sendTracked(target, imageContent(img, item.message), meta);
      const deliveryId = deliveryIdFromResult(result);
      updateBillStatus(item.billId, 'sent');
      console.log('[SEND] ok -> ' + target);
      addLog({ source, mobile: normalizeNumber(target), message: item.message || (doc ? '[PDF]' : '[photo]'), status: 'sent', deliveryId });
      addChatMessage(normalizeNumber(target), 'out', {
        text: item.message || (doc ? '[PDF ' + (doc.fileName || 'bill.pdf') + ']' : '[photo]'),
        mediaKind: (item.documentPrimary || !item.message) && doc ? 'document' : img ? 'image' : null,
        documentName: doc ? doc.fileName : null,
        deliveryId,
        source,
      });
      // An explicit/automatic PDF accompanies the bill as a separate document.
      if (item.document && !item.documentPrimary) {
        if (documentError) {
          addLog({ source: 'document', mobile: normalizeNumber(target), message: '[PDF bill]', status: 'failed', error: String(documentError.message || documentError) });
        } else {
          await new Promise((r) => setTimeout(r, 800));
          try {
            const docResult = await sendTracked(target, documentContent(doc, item.documentCaption || ''), { source: 'document', message: '[PDF ' + doc.fileName + ']' });
            addLog({ source: 'document', mobile: normalizeNumber(target), message: '[PDF ' + doc.fileName + ']', status: 'sent', deliveryId: deliveryIdFromResult(docResult) });
            addChatMessage(normalizeNumber(target), 'out', { text: item.documentCaption || '[PDF ' + doc.fileName + ']', mediaKind: 'document', documentName: doc.fileName, deliveryId: deliveryIdFromResult(docResult), source: 'document' });
          } catch (e2) {
            addLog({ source: 'document', mobile: normalizeNumber(target), message: '[PDF bill]', status: 'failed', error: String((e2 && e2.message) || e2) });
          }
        }
      }
      if (item.payment) {
        await new Promise((r) => setTimeout(r, 800));
        try {
          const paymentResult = await sendTracked(target, { image: item.payment.buffer, caption: item.payment.caption, mimetype: 'image/png' }, { source: 'payment', message: '[UPI payment QR]' });
          console.log('[SEND] payment QR ok -> ' + target);
          addLog({ source: 'payment', mobile: normalizeNumber(target), message: '[UPI QR ' + (item.payment.amount ? 'Rs. ' + item.payment.amount : 'open amount') + ' -> ' + PAYMENT_UPI_ID + ']', status: 'sent', deliveryId: deliveryIdFromResult(paymentResult) });
          addChatMessage(normalizeNumber(target), 'out', { text: item.payment.caption, mediaKind: 'image', deliveryId: deliveryIdFromResult(paymentResult), source: 'payment' });
        } catch (e2) {
          console.error('[SEND] payment QR failed -> ' + target + ': ' + (e2 && e2.message));
          addLog({ source: 'payment', mobile: normalizeNumber(target), message: '[UPI payment QR]', status: 'failed', error: String((e2 && e2.message) || e2) });
        }
      }
      if (item.extra) {
        await new Promise((r) => setTimeout(r, 800));
        try {
          const templateResult = await sendTracked(target, { text: item.extra }, { source: 'template', message: item.extra });
          console.log('[SEND] template ok -> ' + target);
          addLog({ source: 'template', mobile: normalizeNumber(target), message: '[MA MANASHA default template]', status: 'sent', deliveryId: deliveryIdFromResult(templateResult) });
          addChatMessage(normalizeNumber(target), 'out', { text: item.extra, deliveryId: deliveryIdFromResult(templateResult), source: 'template' });
        } catch (e2) {
          console.error('[SEND] template failed -> ' + target + ': ' + (e2 && e2.message));
          addLog({ source: 'template', mobile: normalizeNumber(target), message: '[MA MANASHA default template]', status: 'failed', error: String((e2 && e2.message) || e2) });
        }
      }
    } catch (e) {
      console.error('[SEND] failed -> ' + target + ': ' + (e && e.message));
      updateBillStatus(item.billId, 'failed', String((e && e.message) || e));
      addLog({ source, mobile: normalizeNumber(target), message: item.message || '[photo]', status: 'failed', error: String((e && e.message) || e) });
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

// ---------------- express app ----------------
const app = express();
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
// Local browser decoder assets keep QR scanning working without a CDN.
app.get('/vendor/jsqr.js', (req, res) => res.sendFile(require.resolve('jsqr/dist/jsQR.js')));
app.get('/vendor/pdfjs/pdf.mjs', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs')));
app.get('/vendor/pdfjs/pdf.worker.mjs', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.worker.mjs')));
app.use('/vendor/pdfjs/standard_fonts', express.static(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'standard_fonts')));
app.use('/media', express.static(MEDIA_DIR));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));

app.get('/ping', (req, res) => res.json({ ok: true, state, number: connectedNumber }));

app.get('/status', (req, res) => {
  const system = getSystemMetrics();
  res.json({
    state,
    active: state === 'connected',
    number: connectedNumber,
    queued: queue.length,
    country_code: COUNTRY_CODE,
    version: VERSION,
    payment_qr: PAYMENT_QR_ENABLED,
    payment_upi_id: PAYMENT_UPI_ID,
    customers: Object.keys(store.contacts).length,
    unsubscribed: unsubCount(),
    unread: totalUnread(),
    deliveries: store.deliveries.length,
    scheduled: store.schedules.filter((schedule) => schedule && schedule.status === 'scheduled').length,
    uptime_seconds: system.uptime_seconds,
    current_time: system.current_time,
    ram: system.ram,
    cpu: system.cpu_percent,
    system,
    shop_address: SHOP_ADDRESS,
    auto_reply: isAutoReplyEnabled(),
  });
});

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

// ---- v1.8.0: WhatsApp delivery report ----
app.get('/deliveries', requireKey, (req, res) => {
  const status = String(req.query.status || '').toLowerCase();
  const number = String(req.query.number || '').trim();
  const q = String(req.query.q || '').toLowerCase();
  const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 100));
  const summary = { total: store.deliveries.length, sent: 0, delivered: 0, read: 0, failed: 0, pending: 0 };
  store.deliveries.forEach((delivery) => {
    if (!delivery) return;
    if (Object.prototype.hasOwnProperty.call(summary, delivery.status)) summary[delivery.status]++;
  });
  const deliveries = store.deliveries
    .filter((delivery) => {
      if (!delivery) return false;
      if (status && delivery.status !== status) return false;
      if (number && delivery.number !== number) return false;
      if (q && !(String(delivery.number || '') + ' ' + String(delivery.message || '') + ' ' + String(delivery.source || '')).toLowerCase().includes(q)) return false;
      return true;
    })
    .slice()
    .sort((a, b) => String(b.updatedAt || b.sentAt || '').localeCompare(String(a.updatedAt || a.sentAt || '')))
    .slice(0, limit);
  res.json({ success: true, count: deliveries.length, total: store.deliveries.length, summary, deliveries });
});

function buildAnalytics(requestedDays) {
  const days = Math.max(7, Math.min(90, Number(requestedDays) || 7));
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const start = new Date(today.getTime() - (days - 1) * 86400000);
  const daily = [];
  const buckets = new Map();
  for (let i = 0; i < days; i++) {
    const date = new Date(start.getTime() + i * 86400000);
    const bucket = { date: date.toISOString().slice(0, 10), sent: 0, delivered: 0, read: 0, failed: 0, bills: 0, replies: 0 };
    daily.push(bucket);
    buckets.set(bucket.date, bucket);
  }
  function add(iso, field, amount) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return;
    const bucket = buckets.get(date.toISOString().slice(0, 10));
    if (bucket) bucket[field] += amount || 1;
  }

  // Logs without a delivery id are kept as a fallback for old entries. New
  // sends are counted from their receipt records, avoiding double counting.
  store.logs.forEach((log) => {
    if (!log || log.deliveryId) return;
    if (log.status === 'sent') add(log.time, 'sent');
    if (log.status === 'failed') add(log.time, 'failed');
  });
  store.deliveries.forEach((delivery) => {
    if (!delivery) return;
    add(delivery.sentAt || delivery.updatedAt, 'sent');
    if (delivery.deliveredAt) add(delivery.deliveredAt, 'delivered');
    if (delivery.readAt) add(delivery.readAt, 'read');
    if (delivery.status === 'failed') add(delivery.updatedAt || delivery.sentAt, 'failed');
  });
  let periodBillValue = 0;
  store.bills.forEach((bill) => {
    if (!bill) return;
    add(bill.time, 'bills');
    const date = new Date(bill.time);
    const bucket = !Number.isNaN(date.getTime()) && buckets.get(date.toISOString().slice(0, 10));
    if (bucket) periodBillValue += Number(bill.amountValue) || 0;
  });
  Object.keys(store.chats).forEach((number) => {
    (store.chats[number] || []).forEach((message) => {
      if (message && message.dir === 'in') add(message.time, 'replies');
    });
  });
  const sum = (field) => daily.reduce((total, bucket) => total + bucket[field], 0);
  const contacts = Object.keys(store.contacts);
  const summary = {
    customers: contacts.length,
    activeCustomers: contacts.filter((number) => !isUnsubscribed(number)).length,
    unsubscribed: unsubCount(),
    messagesSent: sum('sent'),
    delivered: sum('delivered'),
    read: sum('read'),
    failed: sum('failed'),
    bills: sum('bills'),
    billValue: Number(periodBillValue.toFixed(2)),
    replies: sum('replies'),
    trackedDeliveries: store.deliveries.length,
    scheduled: store.schedules.filter((schedule) => schedule && schedule.status === 'scheduled').length,
    templates: store.templates.length,
    totalBills: store.bills.length,
    totalBillValue: Number(store.bills.reduce((total, bill) => total + (Number(bill && bill.amountValue) || 0), 0).toFixed(2)),
  };
  return { days, start: start.toISOString(), generatedAt: nowIso(), summary, daily };
}

app.get('/analytics', requireKey, (req, res) => {
  const report = buildAnalytics(req.query.days);
  res.json(Object.assign({ success: true }, report));
});

// ---- customer chats (replies) ----
app.get('/chats', requireKey, (req, res) => {
  const contacts = Object.keys(store.contacts)
    .map((number) => {
      const c = ensureContact(number) || {};
      const bills = billsForCustomer(number);
      return {
        number,
        name: c.name || '',
        lastText: c.lastText || '',
        lastTime: c.lastTime || '',
        lastDir: c.lastDir || '',
        unread: c.unread || 0,
        tags: c.tags || [],
        videoCall: c.videoCall || null,
        unsubscribed: Boolean(store.unsub[number]),
        billCount: bills.length,
        lastBillAt: bills.length ? bills[0].time : '',
        totalBillAmount: bills.reduce((sum, bill) => sum + (Number(bill.amountValue) || 0), 0),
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

// Dashboard reply-composer heartbeat. The browser sends this while a reply is
// focused or being edited; the entry expires automatically if the tab closes.
app.post('/chats/reply-activity', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const number = normalizeNumber(body.number || body.mobile || body.chat);
  if (!number) return res.status(400).json({ success: false, error: 'MISSING_CHAT' });
  const active = body.active === true || body.active === 'true' || body.composing === true || body.composing === 'true';
  const composing = setReplyComposing(number, active);
  res.json({ success: true, number, composing, expires_in_ms: composing ? REPLY_COMPOSER_TTL_MS : 0 });
});

// ---- v1.8.0: customer tags + complete available history ----
app.get('/customers/history', requireKey, (req, res) => {
  const number = String(req.query.number || '').trim();
  if (!number || !store.contacts[number]) {
    return res.status(404).json({ success: false, error: 'CUSTOMER_NOT_FOUND' });
  }
  const contact = ensureContact(number);
  res.json({
    success: true,
    number,
    contact: Object.assign({}, contact, { unsubscribed: isUnsubscribed(number) }),
    messages: store.chats[number] || [],
    bills: billsForCustomer(number).map(decorateBillForDashboard),
    shop_address: SHOP_ADDRESS,
    auto_reply: isAutoReplyEnabled(),
  });
});

// Scan a legacy customer-slip QR or read values from an uploaded BUSY PDF.
// QR scans retain the saved-bill preference; PDF uploads use their current
// values first and use a matching saved bill only for missing fields.
app.post('/bills/scan', requireKey, async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const pdfText = body.pdfText || body.billText || '';
  const pdfInput = body.pdfBase64 || body.pdf || '';
  const isPdf = Boolean(pdfText || pdfInput);
  let reference;
  let source = 'bill_qr';
  try {
    if (pdfText) {
      reference = billSlip.parseBusyBillText(pdfText);
      source = 'pdf';
    } else if (pdfInput) {
      reference = await billSlip.billFromPdf(pdfInput);
      source = 'pdf';
    } else {
      reference = billSlip.parseBillQrPayload(body.payload || body.qr || body.data);
    }
    if (source === 'pdf' && !billSlip.hasBillSlipData(reference) && !reference.name && !reference.number) {
      return res.status(400).json({ success: false, error: 'INVALID_BILL_PDF', detail: 'No readable bill values found in this PDF.' });
    }
  } catch (_) {
    return res.status(400).json({
      success: false,
      error: isPdf ? 'INVALID_BILL_PDF' : 'INVALID_BILL_QR',
      detail: isPdf ? 'Upload a PDF with readable BUSY bill text.' : 'Scan a QR from an MMSK filled bill slip.',
    });
  }
  const sameNumber = (a, b) => {
    const left = normalizeNumber(a) || String(a || '').trim();
    const right = normalizeNumber(b) || String(b || '').trim();
    return left && right && left.toLowerCase() === right.toLowerCase();
  };
  const sameInvoice = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  let saved = null;
  if (reference.id) saved = store.bills.find((bill) => bill && String(bill.id || '') === String(reference.id)) || null;
  if (!saved && reference.invoice) {
    saved = store.bills.find((bill) => bill && sameInvoice(bill.invoice, reference.invoice)
      && (!reference.number || sameNumber(bill.number || bill.mobile, reference.number))) || null;
  }
  if (!saved && reference.number && reference.date && reference.amount) {
    saved = store.bills.find((bill) => bill && sameNumber(bill.number || bill.mobile, reference.number)
      && sameInvoice(bill.date, reference.date)
      && billSlip.amountNumber(bill.amount) === billSlip.amountNumber(reference.amount)) || null;
  }
  const sourceBill = source === 'pdf'
    ? (saved ? billSlip.normalizeBill(mergeBillData(saved, reference)) : reference)
    : (saved || reference);
  const hasSourceBillData = billSlip.hasBillSlipData(sourceBill);
  if (!hasSourceBillData && (source !== 'pdf' || (!sourceBill.name && !sourceBill.number))) {
    return res.status(404).json({ success: false, error: 'BILL_NOT_FOUND' });
  }
  const details = billSlip.buildExchangeDetails(sourceBill);
  if (saved && source !== 'pdf') decorateBillForDashboard(saved);
  res.json(Object.assign({
    success: true,
    source: saved && source !== 'pdf' ? 'saved_bill' : source,
    retrievedAt: nowIso(),
  }, details));
});

app.post('/customers/tags', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const number = String(body.number || '').trim();
  const contact = store.contacts[number] && ensureContact(number);
  if (!number || !contact) {
    return res.status(404).json({ success: false, error: 'CUSTOMER_NOT_FOUND' });
  }
  let tags;
  if (Array.isArray(body.tags) || typeof body.tags === 'string') {
    tags = normalizeTags(body.tags); // replace the tag list
  } else {
    const current = (contact.tags || []).slice();
    const add = normalizeTags(body.add);
    const remove = new Set(normalizeTags(body.remove).map((tag) => tag.toLowerCase()));
    tags = normalizeTags(current.concat(add).filter((tag) => !remove.has(tag.toLowerCase())));
  }
  contact.tags = tags;
  ensureVideoPendingTag(contact);
  tags = contact.tags;
  persistStore();
  addLog({ source: 'dashboard', mobile: number, message: '[tags: ' + (tags.join(', ') || 'none') + ']', status: 'tagged' });
  res.json({ success: true, number, tags });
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
  store.bills = store.bills.filter((bill) => bill && bill.number !== number);
  store.deliveries = store.deliveries.filter((delivery) => delivery && delivery.number !== number);
  clearAutoReplySession(number);
  setReplyComposing(number, false);
  persistStore();
  addLog({ source: 'dashboard', mobile: number, message: '[customer deleted]', status: 'deleted' });
  res.json({ success: true, number });
});

app.get('/customers/export', requireKey, (req, res) => {
  const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const rows = [['Number', 'Name', 'Source', 'Tags', 'Unsubscribed', 'Unread', 'Bills', 'TotalBillAmount', 'LastText', 'LastTime']];
  Object.keys(store.contacts).forEach((n) => {
    const c = ensureContact(n) || {};
    const bills = billsForCustomer(n);
    rows.push([
      n,
      c.name || '',
      c.source || '',
      (c.tags || []).join(' | '),
      isUnsubscribed(n) ? 'true' : 'false',
      c.unread || 0,
      bills.length,
      bills.reduce((sum, bill) => sum + (Number(bill.amountValue) || 0), 0).toFixed(2),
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
    bills: store.bills,
    deliveries: store.deliveries,
    schedules: store.schedules,
    templates: store.templates,
    autoReply: store.autoReply,
  };
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="MMSK_backup_' + stamp + '.json"');
  res.send(JSON.stringify(payload));
});

// ---- v1.6.0: restore from a backup file (uploaded from the dashboard) ----
// MERGE semantics: existing customers are never deleted. Backup data fills
// gaps; chat messages are de-duplicated by stable id or dir|time|text.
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
        tags: normalizeTags(b.tags),
        videoCall: b.videoCall && typeof b.videoCall === 'object' ? Object.assign({}, b.videoCall) : null,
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
      cur.tags = normalizeTags((cur.tags || []).concat(normalizeTags(b.tags)));
      if (b.videoCall && typeof b.videoCall === 'object') {
        const backupTime = String(b.videoCall.updatedAt || b.videoCall.requestedAt || '');
        const currentTime = String(cur.videoCall && (cur.videoCall.updatedAt || cur.videoCall.requestedAt) || '');
        if (!cur.videoCall || backupTime >= currentTime) cur.videoCall = Object.assign({}, b.videoCall);
      }
      contactsUpdated++;
    }
    ensureVideoPendingTag(store.contacts[n]);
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
    const seenIds = new Set(store.chats[n].map((m) => String(m && m.id || '')).filter(Boolean));
    arr.forEach((m) => {
      if (!m || typeof m !== 'object') return;
      const id = m.id ? String(m.id) : (m.deliveryId ? String(m.deliveryId) : '');
      const k = (m.dir || '') + '|' + (m.time || '') + '|' + (m.text || '');
      if (id && seenIds.has(id)) return;
      if (seen.has(k)) {
        if (id) seenIds.add(id);
        return;
      }
      seen.add(k);
      if (id) seenIds.add(id);
      store.chats[n].push({
        id: id || makeChatMessageId(),
        dir: m.dir === 'out' ? 'out' : 'in',
        text: String(m.text || ''),
        media: m.media || null,
        mediaKind: m.mediaKind || null,
        documentName: m.documentName || null,
        name: m.name || '',
        source: m.source || '',
        deliveryId: m.deliveryId ? String(m.deliveryId) : null,
        deliveryStatus: m.deliveryStatus || (m.deliveryId ? 'sent' : null),
        deliveredAt: m.deliveredAt || null,
        readAt: m.readAt || null,
        deliveryUpdatedAt: m.deliveryUpdatedAt || null,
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

  // v1.8.0 backup sections are optional so old v1.6/v1.7 files still restore.
  let billsAdded = 0;
  const billKeys = new Set(store.bills.map((bill) => String(bill && (bill.id || ((bill.number || '') + '|' + (bill.invoice || '') + '|' + (bill.time || ''))))));
  if (Array.isArray(body.bills)) {
    body.bills.forEach((bill) => {
      if (!bill || typeof bill !== 'object') return;
      const number = String(bill.number || '');
      if (!validKey(number)) return;
      const key = String(bill.id || (number + '|' + (bill.invoice || '') + '|' + (bill.time || '')));
      if (billKeys.has(key)) return;
      billKeys.add(key);
      const restoredBill = Object.assign({}, bill, {
        id: key,
        number,
        raw: String(bill.raw || '').slice(0, 4000),
        amountValue: Number(bill.amountValue) || null,
      });
      ensureBillReturnDate(restoredBill);
      store.bills.push(restoredBill);
      billsAdded++;
    });
    store.bills.sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')));
    if (store.bills.length > MAX_BILLS) store.bills.length = MAX_BILLS;
  }

  let deliveriesAdded = 0;
  const deliveryIds = new Set(store.deliveries.map((delivery) => String(delivery && delivery.id)));
  if (Array.isArray(body.deliveries)) {
    body.deliveries.forEach((delivery) => {
      if (!delivery || !delivery.id || deliveryIds.has(String(delivery.id))) return;
      deliveryIds.add(String(delivery.id));
      store.deliveries.push(Object.assign({}, delivery, { id: String(delivery.id) }));
      deliveriesAdded++;
    });
    store.deliveries.sort((a, b) => String(b.sentAt || b.updatedAt || '').localeCompare(String(a.sentAt || a.updatedAt || '')));
    if (store.deliveries.length > MAX_DELIVERIES) store.deliveries.length = MAX_DELIVERIES;
  }

  let schedulesAdded = 0;
  const scheduleIds = new Set(store.schedules.map((schedule) => String(schedule && schedule.id)));
  if (Array.isArray(body.schedules)) {
    body.schedules.forEach((schedule) => {
      if (!schedule || !schedule.id || scheduleIds.has(String(schedule.id))) return;
      if (!schedule.message && !schedule.imageUrl && !schedule.documentUrl) return;
      const runAt = new Date(schedule.runAt);
      if (Number.isNaN(runAt.getTime())) return;
      scheduleIds.add(String(schedule.id));
      store.schedules.push(Object.assign({}, schedule, {
        id: String(schedule.id),
        runAt: runAt.toISOString(),
        status: schedule.status === 'scheduled' || schedule.status === 'running' ? 'scheduled' : String(schedule.status || 'scheduled'),
        tags: normalizeTags(schedule.tags),
        numbers: Array.isArray(schedule.numbers) ? schedule.numbers.map((n) => normalizeNumber(n)).filter(Boolean) : [],
      }));
      schedulesAdded++;
    });
    if (store.schedules.length > MAX_SCHEDULES) store.schedules.length = MAX_SCHEDULES;
  }

  let templatesAdded = 0;
  let templatesUpdated = 0;
  if (Array.isArray(body.templates)) {
    body.templates.forEach((template) => {
      if (!template || typeof template !== 'object') return;
      const name = String(template.name || '').trim().slice(0, 80);
      const text = String(template.body || '').trim();
      if (!name || !text) return;
      const id = String(template.id || (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)));
      const existing = findTemplate(id);
      if (existing) {
        existing.name = name;
        existing.body = text;
        existing.updatedAt = template.updatedAt || nowIso();
        templatesUpdated++;
      } else {
        store.templates.push(Object.assign({}, template, { id, name, body: text, createdAt: template.createdAt || nowIso(), updatedAt: template.updatedAt || nowIso() }));
        templatesAdded++;
      }
    });
    if (store.templates.length > MAX_TEMPLATES) store.templates.length = MAX_TEMPLATES;
  }
  syncDefaultTemplate();
  const autoReplyRestored = Boolean(body.autoReply && typeof body.autoReply === 'object');
  if (autoReplyRestored) {
    store.autoReply = body.autoReply;
    autoReplySessions.clear();
    normalizeAutoReplySettings();
  }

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
    billsAdded,
    deliveriesAdded,
    schedulesAdded,
    templatesAdded,
    templatesUpdated,
    autoReplyRestored,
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
  const rows = [['Number', 'Name', 'Tags', 'Status']];
  Object.keys(store.contacts).forEach((n) => {
    const contact = ensureContact(n) || {};
    rows.push([n, contact.name || '', (contact.tags || []).join(' | '), store.unsub[n] ? 'STOP' : 'Active']);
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
  const tagsCol = head.indexOf('tags');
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
    const importedTags = tagsCol >= 0 && cells[tagsCol] ? normalizeTags(cells[tagsCol]) : [];
    const stopVal = statusCol >= 0 && cells[statusCol] ? String(cells[statusCol]).trim().toLowerCase() : '';
    const isStop = /stop|true|unsub|yes|1/.test(stopVal);
    if (!store.contacts[num]) {
      store.contacts[num] = { name, source: 'import', lastText: '', lastTime: '', lastDir: '', unread: 0, tags: importedTags };
      added++;
    } else {
      const contact = ensureContact(num);
      if (name && !contact.name) contact.name = name;
      if (tagsCol >= 0) contact.tags = normalizeTags((contact.tags || []).concat(importedTags));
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

// ---- v1.8.0: editable message templates ----
app.get('/templates', requireKey, (req, res) => {
  res.json({ success: true, count: store.templates.length, templates: store.templates });
});

app.post('/templates', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const name = String(body.name || '').trim().slice(0, 80);
  const text = String(body.body || body.message || '').trim();
  if (!name || !text) return res.status(400).json({ success: false, error: 'MISSING_TEMPLATE_FIELDS', detail: 'Template name and body are required.' });
  if (text.length > 5000) return res.status(400).json({ success: false, error: 'TEMPLATE_TOO_LONG' });
  const id = String(body.id || '').trim();
  const existing = id ? findTemplate(id) : null;
  if (id && !existing) return res.status(404).json({ success: false, error: 'TEMPLATE_NOT_FOUND' });
  const duplicate = store.templates.find((template) => template && String(template.name || '').toLowerCase() === name.toLowerCase() && String(template.id) !== String(existing ? existing.id : id));
  if (duplicate) return res.status(409).json({ success: false, error: 'TEMPLATE_NAME_EXISTS' });
  const template = existing || {
    id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    createdAt: nowIso(),
  };
  template.name = name;
  template.body = text;
  template.updatedAt = nowIso();
  if (!existing) store.templates.unshift(template);
  if (store.templates.length > MAX_TEMPLATES) store.templates.length = MAX_TEMPLATES;
  syncDefaultTemplate();
  persistStore();
  addLog({ source: 'dashboard', mobile: '', message: '[template saved: ' + name + ']', status: 'template_saved', templateId: template.id });
  res.json({ success: true, template });
});

app.post('/templates/render', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const template = findTemplate(body.templateId || body.id);
  if (!template) return res.status(404).json({ success: false, error: 'TEMPLATE_NOT_FOUND' });
  const number = String(body.number || body.mobile || '').trim();
  res.json({ success: true, text: renderTemplate(template, number, body.message || body.raw || '', body.bill || null) });
});

function deleteTemplate(req, res) {
  const id = String((req.params && req.params.id) || (req.body && (req.body.id || req.body.templateId)) || '').trim();
  const template = findTemplate(id);
  if (!template) return res.status(404).json({ success: false, error: 'TEMPLATE_NOT_FOUND' });
  store.templates = store.templates.filter((item) => item !== template);
  syncDefaultTemplate();
  persistStore();
  addLog({ source: 'dashboard', mobile: '', message: '[template deleted: ' + template.name + ']', status: 'template_deleted', templateId: template.id });
  res.json({ success: true, id: template.id });
}
app.post('/templates/delete', requireKey, deleteTemplate);
app.delete('/templates/:id', requireKey, deleteTemplate);

// ---- persistent Auto Reply Studio (menu + options + custom templates) ----
app.get('/auto-reply', requireKey, (req, res) => {
  normalizeAutoReplySettings();
  res.json(Object.assign({ success: true }, store.autoReply, {
    enabled: isAutoReplyEnabled(),
    session_timeout_ms: AUTO_REPLY_SESSION_TIMEOUT_MS,
    session_timeout_seconds: AUTO_REPLY_SESSION_TIMEOUT_MS / 1000,
    video_call_slots: getVideoCallSlots(), // optional examples; retained for API compatibility
    video_call_time_input: 'free_text',
    video_call_purpose_options: Object.values(VIDEO_CALL_PURPOSE_LABELS),
    video_call_session_timeout_ms: VIDEO_CALL_SESSION_TIMEOUT_MS,
    video_pending_tag: VIDEO_PENDING_TAG,
  }));
});

function setAutoReplyEnabled(req, res) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const current = isAutoReplyEnabled();
  const requested = body.enabled !== undefined ? body.enabled : body.active;
  const enabled = requested === undefined
    ? !current
    : normalizeAutoReplyEnabled(requested, !current);
  store.autoReply.enabled = enabled;
  autoReplySessions.clear();
  if (!enabled) Object.keys(store.contacts).forEach(clearActiveVideoCallFlow);
  normalizeAutoReplySettings();
  persistStore();
  addLog({ source: 'dashboard', mobile: '', message: '[auto-reply ' + (enabled ? 'enabled' : 'disabled') + ']', status: enabled ? 'auto_reply_enabled' : 'auto_reply_disabled' });
  res.json({ success: true, enabled: isAutoReplyEnabled() });
}
app.post('/auto-reply/toggle', requireKey, setAutoReplyEnabled);
app.post('/auto-reply/enabled', requireKey, setAutoReplyEnabled);

app.post('/auto-reply/menu', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const title = cleanAutoReplyText(
    body.menuTitle !== undefined || body.title !== undefined ? (body.menuTitle || body.title) : store.autoReply.menuTitle,
    100
  );
  const instruction = cleanAutoReplyText(
    body.menuInstruction !== undefined || body.instruction !== undefined ? (body.menuInstruction || body.instruction) : store.autoReply.menuInstruction,
    300
  );
  const hasCustomBody = body.menuMessage !== undefined || body.custom_body !== undefined
    || body.customBody !== undefined || body.menuBody !== undefined;
  const menuMessage = cleanAutoReplyText(
    hasCustomBody ? customMenuMessageValue(body) : store.autoReply.menuMessage,
    2000
  );
  if (!title || !instruction) return res.status(400).json({ success: false, error: 'MISSING_MENU_FIELDS' });
  store.autoReply.menuTitle = title;
  store.autoReply.menuInstruction = instruction;
  store.autoReply.menuMessage = menuMessage;
  autoReplySessions.clear();
  normalizeAutoReplySettings();
  persistStore();
  addLog({ source: 'dashboard', mobile: '', message: '[auto-reply menu updated]', status: 'auto_reply_menu_updated' });
  res.json(Object.assign({ success: true }, store.autoReply));
});

app.post('/auto-reply/options', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const id = String(body.id || body.option || '').trim();
  const option = store.autoReply.options.find((item) => item.id === id);
  if (!option) return res.status(404).json({ success: false, error: 'AUTO_REPLY_OPTION_NOT_FOUND' });
  const label = cleanAutoReplyText(body.label || body.name, 80);
  const text = cleanAutoReplyText(body.body || body.message, 5000);
  if (!label || !text) return res.status(400).json({ success: false, error: 'MISSING_OPTION_FIELDS' });
  option.label = label;
  option.body = text;
  option.updatedAt = nowIso();
  autoReplySessions.clear();
  normalizeAutoReplySettings();
  persistStore();
  addLog({ source: 'dashboard', mobile: '', message: '[auto-reply option ' + id + ' updated]', status: 'auto_reply_option_updated', option: id });
  res.json({ success: true, option });
});

app.post('/auto-reply/templates', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const id = String(body.id || '').trim();
  const existing = id ? store.autoReply.templates.find((template) => template.id === id) : null;
  if (id && !existing) return res.status(404).json({ success: false, error: 'AUTO_REPLY_TEMPLATE_NOT_FOUND' });
  const label = cleanAutoReplyText(body.label || body.name, 80);
  const text = cleanAutoReplyText(body.body || body.message, 5000);
  if (!label || !text) return res.status(400).json({ success: false, error: 'MISSING_TEMPLATE_FIELDS' });
  const option = cleanAutoReplyText(body.option || body.trigger, 40) || (existing ? existing.option : nextAutoReplyOption());
  const key = autoReplyOptionKey(option);
  if (!key) return res.status(400).json({ success: false, error: 'MISSING_OPTION_KEY' });
  const duplicate = getAutoReplyOptions().find((item) => autoReplyOptionKey(item.option) === key && (!existing || item.id !== existing.id));
  if (duplicate) return res.status(409).json({ success: false, error: 'AUTO_REPLY_OPTION_EXISTS' });
  if (!existing && store.autoReply.templates.length >= MAX_AUTO_REPLY_TEMPLATES) {
    return res.status(400).json({ success: false, error: 'AUTO_REPLY_TEMPLATE_LIMIT' });
  }
  let template = existing;
  if (template) {
    template.option = option;
    template.label = label;
    template.body = text;
    template.updatedAt = nowIso();
  } else {
    template = { id: makeAutoReplyId(), option, label, body: text, createdAt: nowIso(), updatedAt: nowIso() };
    store.autoReply.templates.push(template);
  }
  autoReplySessions.clear();
  normalizeAutoReplySettings();
  persistStore();
  addLog({ source: 'dashboard', mobile: '', message: '[auto-reply template ' + (existing ? 'updated' : 'created') + ': ' + label + ']', status: 'auto_reply_template_saved', templateId: template.id });
  res.json({ success: true, template });
});

function deleteAutoReplyTemplate(req, res) {
  const id = String((req.params && req.params.id) || (req.body && (req.body.id || req.body.templateId)) || '').trim();
  const template = store.autoReply.templates.find((item) => item.id === id);
  if (!template) return res.status(404).json({ success: false, error: 'AUTO_REPLY_TEMPLATE_NOT_FOUND' });
  store.autoReply.templates = store.autoReply.templates.filter((item) => item.id !== id);
  autoReplySessions.clear();
  normalizeAutoReplySettings();
  persistStore();
  addLog({ source: 'dashboard', mobile: '', message: '[auto-reply template deleted: ' + template.label + ']', status: 'auto_reply_template_deleted', templateId: template.id });
  res.json({ success: true, id: template.id });
}
app.post('/auto-reply/templates/delete', requireKey, deleteAutoReplyTemplate);
app.delete('/auto-reply/templates/:id', requireKey, deleteAutoReplyTemplate);

// ---- reply to one customer from the dashboard (photo or PDF) ----
app.post('/reply', requireKey, async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  let message = String(body.message || '').trim();
  const hasImage = Boolean(body.imageUrl || body.imageBase64);
  const hasDocument = Boolean(body.documentUrl || body.documentBase64);
  if (!message && !hasImage && !hasDocument && !body.templateId && !body.template_id) {
    return res.status(400).json({ success: false, error: 'MISSING_MESSAGE' });
  }
  if (hasImage && hasDocument) {
    return res.status(400).json({ success: false, error: 'MULTIPLE_ATTACHMENTS', detail: 'Choose either one photo or one PDF, not both.' });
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
    jid = mobileRaw.slice(4).split('@')[0] + '@lid';
  } else {
    jid = normalizeJid(mobileRaw);
  }
  if (!jid) return res.status(400).json({ success: false, error: 'MISSING_MOBILE' });

  const selectedTemplate = findTemplate(body.templateId || body.template_id);
  if ((body.templateId || body.template_id) && !selectedTemplate) {
    return res.status(404).json({ success: false, error: 'TEMPLATE_NOT_FOUND' });
  }
  if (selectedTemplate) {
    message = renderTemplate({ body: body.templateBody || selectedTemplate.body }, normalizeNumber(jid), body.rawMessage || '');
  }
  if (!message && !hasImage && !hasDocument) {
    return res.status(400).json({ success: false, error: 'MISSING_MESSAGE' });
  }

  let img = null;
  let doc = null;
  try {
    if (hasImage) img = await resolveImageBuffer(body.imageUrl ? { url: body.imageUrl } : { base64: body.imageBase64 });
    if (hasDocument) doc = await resolveDocumentBuffer({
      url: body.documentUrl,
      base64: body.documentBase64,
      fileName: body.documentName || 'bill.pdf',
    });
  } catch (e) {
    return res.status(400).json({ success: false, error: hasDocument ? 'INVALID_PDF' : 'INVALID_IMAGE', detail: String(e.message || e) });
  }

  try {
    const content = doc ? documentContent(doc, message) : imageContent(img, message);
    const result = await sendTracked(jid, content, { source: 'dashboard', message: message || (doc ? '[PDF ' + doc.fileName + ']' : '[photo]') });
    const number = normalizeNumber(jid);
    const deliveryId = deliveryIdFromResult(result);
    const fallback = doc ? '[PDF ' + doc.fileName + ']' : '[photo]';
    addLog({ source: 'dashboard', mobile: number, message: message || fallback, status: 'sent', deliveryId });
    addChatMessage(number, 'out', {
      text: message || fallback,
      mediaKind: doc ? 'document' : img ? 'image' : null,
      documentName: doc ? doc.fileName : null,
      deliveryId,
      source: 'dashboard',
    });
    // A successful manual reply ends this chat's composer suppression. Other
    // chats keep their own independent composer/session state.
    setReplyComposing(number, false);
    return res.json({ success: true, to: jid, deliveryId, document: doc ? doc.fileName : null, templateId: selectedTemplate ? selectedTemplate.id : null });
  } catch (e) {
    addLog({ source: 'dashboard', mobile: normalizeNumber(jid), message: message || (doc ? '[PDF]' : '[photo]'), status: 'failed', error: String((e && e.message) || e) });
    return res.status(500).json({ success: false, error: 'SEND_FAILED', detail: String((e && e.message) || e) });
  }
});

// ---- reusable broadcast jobs + v1.8.0 scheduled broadcasts ----
function broadcastError(code, detail, status) {
  const error = new Error(detail || code);
  error.code = code;
  error.status = status || 400;
  return error;
}

function resolveBroadcastTargets(body) {
  const rawNumbers = Array.isArray(body.numbers)
    ? body.numbers
    : typeof body.numbers === 'string' ? body.numbers.split(',') : [];
  const rawTags = Array.isArray(body.tags) ? body.tags : typeof body.tags === 'string' ? body.tags.split(/[,|]/) : [];
  let targets = [];
  if (rawNumbers.length) {
    targets = rawNumbers.map((n) => normalizeNumber(n)).filter((n) => n && /^[0-9]+$/.test(n));
  } else if (rawTags.length) {
    const wanted = normalizeTags(rawTags).map((tag) => tag.toLowerCase());
    targets = Object.keys(store.contacts).filter((number) => {
      if (!/^[0-9]+$/.test(number)) return false;
      const contact = ensureContact(number) || {};
      const tags = (contact.tags || []).map((tag) => String(tag).toLowerCase());
      return wanted.every((tag) => tags.includes(tag));
    });
  } else {
    targets = Object.keys(store.contacts).filter((n) => /^[0-9]+$/.test(n));
  }
  targets = Array.from(new Set(targets));
  const skippedUnsub = targets.filter((number) => isUnsubscribed(number)).length;
  return { targets: targets.filter((number) => !isUnsubscribed(number)), skippedUnsub };
}

async function prepareBroadcast(body) {
  let message = String(body.message || '').trim();
  const hasImage = Boolean(body.imageUrl || body.imageBase64);
  const hasDocument = Boolean(body.documentUrl || body.documentBase64);
  if (!message && !hasImage && !hasDocument && !body.templateId && !body.template_id) throw broadcastError('MISSING_MESSAGE', 'Message or an attachment is required.');
  if (hasImage && hasDocument) throw broadcastError('MULTIPLE_ATTACHMENTS', 'Choose either one photo or one PDF, not both.');
  const selectedTemplate = findTemplate(body.templateId || body.template_id);
  if ((body.templateId || body.template_id) && !selectedTemplate) throw broadcastError('TEMPLATE_NOT_FOUND', 'Template not found.', 404);
  if (selectedTemplate) message = String(body.templateBody || selectedTemplate.body || '').trim();
  if (!message && !hasImage && !hasDocument) throw broadcastError('MISSING_MESSAGE', 'Rendered template is empty.');
  const selection = resolveBroadcastTargets(body);
  if (!selection.targets.length) {
    const hint = selection.skippedUnsub
      ? 'All ' + selection.skippedUnsub + ' selected customer(s) replied STOP.'
      : 'No receivable customers match this audience.';
    throw broadcastError('NO_CUSTOMERS', hint);
  }
  let img = null;
  let doc = null;
  try {
    if (hasImage) img = await resolveImageBuffer(body.imageUrl ? { url: body.imageUrl } : { base64: body.imageBase64 });
    if (hasDocument) doc = await resolveDocumentBuffer({
      url: body.documentUrl,
      base64: body.documentBase64,
      fileName: body.documentName || 'broadcast.pdf',
    });
  } catch (e) {
    throw broadcastError(hasDocument ? 'INVALID_PDF' : 'INVALID_IMAGE', String(e.message || e));
  }
  return {
    message,
    img,
    doc,
    targets: selection.targets,
    skippedUnsub: selection.skippedUnsub,
    template: selectedTemplate ? { id: selectedTemplate.id, body: String(body.templateBody || selectedTemplate.body || '') } : null,
    rawMessage: String(body.rawMessage || ''),
  };
}

function broadcastContent(prepared, text) {
  return prepared.doc ? documentContent(prepared.doc, text) : imageContent(prepared.img, text);
}

function startBroadcastJob(prepared, options) {
  const opts = options || {};
  const job = {
    id: Date.now(),
    startedAt: nowIso(),
    total: prepared.targets.length,
    sent: 0,
    failed: 0,
    done: false,
    skippedUnsub: prepared.skippedUnsub,
    scheduleId: opts.scheduleId || null,
    results: [],
  };
  broadcastJob = job;
  const promise = (async () => {
    const baseText = prepared.message;
    for (const num of prepared.targets) {
      const text = prepared.template
        ? renderTemplate({ body: prepared.template.body }, num, prepared.rawMessage || '')
        : baseText;
      const fallback = prepared.doc ? '[PDF ' + prepared.doc.fileName + ']' : prepared.img ? '[photo]' : text ? '[message]' : '[empty message]';
      if (opts.scheduleId) {
        const schedule = store.schedules.find((item) => String(item.id) === String(opts.scheduleId));
        if (schedule && schedule.status === 'cancelled') {
          job.cancelled = true;
          break;
        }
      }
      if (!sock || state !== 'connected') {
        job.results.push({ number: num, ok: false, error: 'WHATSAPP_DISCONNECTED' });
        job.failed++;
        continue;
      }
      const jid = num + '@s.whatsapp.net';
      try {
        let timer;
        const result = await Promise.race([
          sendTracked(jid, broadcastContent(prepared, text), {
            source: opts.scheduleId ? 'scheduled' : 'broadcast',
            message: text || fallback,
            jobId: job.id,
            scheduleId: opts.scheduleId || null,
          }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('SEND_TIMEOUT')), 45000); }),
        ]).finally(() => clearTimeout(timer));
        const deliveryId = deliveryIdFromResult(result);
        job.sent++;
        job.results.push({ number: num, ok: true, deliveryId });
        addChatMessage(num, 'out', {
          text: text || fallback,
          mediaKind: prepared.doc ? 'document' : prepared.img ? 'image' : null,
          documentName: prepared.doc ? prepared.doc.fileName : null,
          deliveryId,
          source: opts.scheduleId ? 'scheduled' : 'broadcast',
        });
        addLog({ source: 'broadcast', mobile: num, message: text || fallback, status: 'sent', deliveryId, scheduleId: opts.scheduleId || null });
      } catch (e) {
        job.failed++;
        job.results.push({ number: num, ok: false, error: String((e && e.message) || e) });
        addLog({ source: 'broadcast', mobile: num, message: text || fallback, status: 'failed', error: String((e && e.message) || e), scheduleId: opts.scheduleId || null });
      }
      await new Promise((r) => setTimeout(r, 700)); // anti-flood delay
    }
    job.done = true;
    job.finishedAt = nowIso();
    if (opts.scheduleId) {
      const schedule = store.schedules.find((item) => String(item.id) === String(opts.scheduleId));
      if (schedule) {
        schedule.status = job.cancelled || schedule.status === 'cancelled' ? 'cancelled' : job.failed && !job.sent ? 'failed' : 'completed';
        schedule.finishedAt = job.finishedAt;
        schedule.jobId = String(job.id);
        schedule.sent = job.sent;
        schedule.failed = job.failed;
      }
    }
    console.log('[BROADCAST] finished: ' + job.sent + ' sent, ' + job.failed + ' failed');
    persistStore();
  })();
  return { job, promise };
}

app.post('/broadcast', requireKey, async (req, res) => {
  if (!sock || state !== 'connected') {
    return res.status(503).json({ success: false, error: 'WHATSAPP_NOT_CONNECTED' });
  }
  if (broadcastJob && !broadcastJob.done) {
    return res.status(409).json({ success: false, error: 'BROADCAST_ALREADY_RUNNING', progress: broadcastJob });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  try {
    const prepared = await prepareBroadcast(body);
    const started = startBroadcastJob(prepared, {});
    res.json({ success: true, started: true, jobId: started.job.id, total: started.job.total, skipped_unsubscribed: started.job.skippedUnsub });
  } catch (e) {
    res.status(e.status || 400).json({ success: false, error: e.code || 'BROADCAST_FAILED', detail: String(e.message || e), hint: e.code === 'NO_CUSTOMERS' ? e.message : undefined });
  }
});

app.post('/broadcast/schedule', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  let message = String(body.message || '').trim();
  const hasImage = Boolean(body.imageUrl);
  const hasDocument = Boolean(body.documentUrl);
  if (!message && !hasImage && !hasDocument && !body.templateId && !body.template_id) return res.status(400).json({ success: false, error: 'MISSING_MESSAGE' });
  if (hasImage && hasDocument) return res.status(400).json({ success: false, error: 'MULTIPLE_ATTACHMENTS' });
  const selectedTemplate = findTemplate(body.templateId || body.template_id);
  if ((body.templateId || body.template_id) && !selectedTemplate) return res.status(404).json({ success: false, error: 'TEMPLATE_NOT_FOUND' });
  if (selectedTemplate) message = String(body.templateBody || selectedTemplate.body || '').trim();
  if (!message && !hasImage && !hasDocument) return res.status(400).json({ success: false, error: 'MISSING_MESSAGE' });
  if (body.imageBase64 || body.documentBase64) {
    return res.status(400).json({ success: false, error: 'SCHEDULE_MEDIA_UNSUPPORTED', detail: 'Scheduled broadcasts accept imageUrl/documentUrl; upload media for an immediate broadcast instead.' });
  }
  const runAt = new Date(body.runAt || body.time || body.datetime);
  if (Number.isNaN(runAt.getTime())) return res.status(400).json({ success: false, error: 'INVALID_RUN_AT', detail: 'Send an ISO date/time, for example 2026-12-27T10:30:00.000Z' });
  let selection;
  try { selection = resolveBroadcastTargets(body); }
  catch (e) { return res.status(400).json({ success: false, error: 'INVALID_AUDIENCE', detail: String(e.message || e) }); }
  if (!selection.targets.length) return res.status(400).json({ success: false, error: 'NO_CUSTOMERS', hint: selection.skippedUnsub ? 'All selected customers are unsubscribed.' : 'No customers match this audience.' });
  const schedule = {
    id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
    message,
    templateId: selectedTemplate ? selectedTemplate.id : null,
    templateBody: selectedTemplate ? String(body.templateBody || selectedTemplate.body || '') : null,
    runAt: runAt.toISOString(),
    imageUrl: body.imageUrl || null,
    documentUrl: body.documentUrl || null,
    documentName: body.documentName || (body.documentUrl ? 'broadcast.pdf' : null),
    numbers: (Array.isArray(body.numbers) ? body.numbers : typeof body.numbers === 'string' ? body.numbers.split(',') : []).map((n) => normalizeNumber(n)).filter((n) => n && /^[0-9]+$/.test(n)),
    tags: normalizeTags(body.tags),
    status: 'scheduled',
    createdAt: nowIso(),
  };
  store.schedules.unshift(schedule);
  if (store.schedules.length > MAX_SCHEDULES) store.schedules.length = MAX_SCHEDULES;
  persistStore();
  addLog({ source: 'dashboard', mobile: '', message: '[scheduled broadcast: ' + runAt.toISOString() + ' -> ' + selection.targets.length + ' customers]', status: 'scheduled', scheduleId: schedule.id });
  res.json({ success: true, schedule, total: selection.targets.length });
});

app.get('/broadcast/schedules', requireKey, (req, res) => {
  const schedules = store.schedules.slice().sort((a, b) => String(a.runAt || '').localeCompare(String(b.runAt || '')));
  res.json({ success: true, count: schedules.length, now: nowIso(), schedules });
});

app.post('/broadcast/schedule/cancel', requireKey, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const id = String(body.id || body.scheduleId || '');
  const schedule = store.schedules.find((item) => String(item.id) === id);
  if (!schedule) return res.status(404).json({ success: false, error: 'SCHEDULE_NOT_FOUND' });
  if (!['scheduled', 'running'].includes(schedule.status)) return res.status(409).json({ success: false, error: 'SCHEDULE_NOT_CANCELABLE', status: schedule.status });
  schedule.status = 'cancelled';
  schedule.cancelledAt = nowIso();
  persistStore();
  res.json({ success: true, schedule });
});

async function processDueSchedules() {
  if (schedulerRunning || !sock || state !== 'connected' || (broadcastJob && !broadcastJob.done)) return;
  schedulerRunning = true;
  try {
    const due = store.schedules
      .filter((schedule) => schedule && schedule.status === 'scheduled' && !Number.isNaN(new Date(schedule.runAt).getTime()) && new Date(schedule.runAt).getTime() <= Date.now())
      .sort((a, b) => String(a.runAt).localeCompare(String(b.runAt)));
    for (const schedule of due) {
      if (broadcastJob && !broadcastJob.done) break;
      if (schedule.status !== 'scheduled') continue;
      schedule.status = 'running';
      schedule.lastRunAt = nowIso();
      persistStore();
      try {
        const prepared = await prepareBroadcast(schedule);
        if (schedule.status === 'cancelled') continue;
        const started = startBroadcastJob(prepared, { scheduleId: schedule.id });
        await started.promise;
      } catch (e) {
        schedule.status = 'failed';
        schedule.error = String((e && e.message) || e).slice(0, 500);
        schedule.finishedAt = nowIso();
        addLog({ source: 'dashboard', mobile: '', message: '[scheduled broadcast failed: ' + schedule.error + ']', status: 'failed', scheduleId: schedule.id });
        persistStore();
      }
    }
  } catch (e) {
    console.error('[SCHEDULER] error: ' + (e && e.message));
  } finally {
    schedulerRunning = false;
  }
}

function startScheduler() {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(processDueSchedules, 15000);
  processDueSchedules();
  console.log('[scheduler] checking scheduled broadcasts every 15 seconds');
}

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
  const requestedBillDetails = requestBillDetails(params);
  let busyBill = (message || Object.keys(requestedBillDetails).length)
    ? Object.assign(parseBusyBill(message || ''), requestedBillDetails) : null;
  if (busyBill && !busyBill.mobile) busyBill.mobile = mobile;
  const explicitDocumentUrl = params.document || params.pdf || params.file || params.document_url || params.documenturl;
  const documentBase64 = body.documentBase64 || params.documentbase64 || params.document_base64 || null;
  // A recognisable BUSY bill is rendered on the supplied MMSK template instead
  // of forwarding BUSY's stale PDF. Explicit Dashboard PDF uploads remain
  // unchanged, and non-bill BUSY file links keep their old behaviour.
  const automaticDocumentUrl = source === 'busy' && busyBill && busyBill.fileLink ? busyBill.fileLink : null;
  const hasBillAttachment = Boolean(explicitDocumentUrl || automaticDocumentUrl || (source === 'busy' && documentBase64));
  let shouldFillBillSlip = Boolean(source === 'busy' && busyBill && billSlip.hasBillSlipData(busyBill) && hasBillAttachment);
  const documentUrl = explicitDocumentUrl || (!shouldFillBillSlip ? automaticDocumentUrl : null);
  let documentSpec = (documentUrl || documentBase64) ? {
    url: documentUrl || undefined,
    base64: documentBase64 || undefined,
    fileName: String(body.documentName || params.documentname || params.document_name || (busyBill && busyBill.invoice ? 'invoice-' + busyBill.invoice : 'bill.pdf')).slice(0, 180),
  } : null;
  let documentPrimary = Boolean(documentSpec && !message && !imageUrl);
  let documentCaption = String(body.documentCaption || params.documentcaption || (busyBill && busyBill.invoice ? 'Invoice: ' + busyBill.invoice : '')).slice(0, 500);
  let filledBillSlip = null;
  let billPdfError = null;
  let sourceDocumentBuffer = null;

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

  if (busyBill) {
    busyBill.mobile = mobile || numKey;
    const contact = ensureContact(numKey);
    if (!busyBill.name && contact && contact.name) busyBill.name = contact.name;
  }

  // Read an attached BUSY PDF before rendering the replacement slip. PDF
  // values win only when present; message/parameter values fill any blanks.
  // Extraction is best-effort so a stale or unavailable link cannot suppress
  // the existing bill card, payment QR, template, or original PDF fallback.
  if (source === 'busy' && hasBillAttachment) {
    const sourceSpec = documentBase64 ? {
      base64: documentBase64,
      fileName: String(body.documentName || params.documentname || params.document_name || 'bill.pdf'),
    } : {
      url: explicitDocumentUrl || automaticDocumentUrl,
      fileName: String(busyBill && busyBill.invoice ? 'invoice-' + busyBill.invoice : 'bill.pdf'),
    };
    try {
      const resolvedSource = await resolveDocumentBuffer(sourceSpec);
      sourceDocumentBuffer = resolvedSource.buffer;
      const pdfBill = await billSlip.billFromPdf(resolvedSource.buffer);
      if (documentSpec) documentSpec = Object.assign({}, documentSpec, { buffer: resolvedSource.buffer });
      if (busyBill) {
        busyBill = mergeBillData(busyBill, pdfBill);
        if (pdfBill.number) busyBill.mobile = pdfBill.number;
      } else if (billSlip.hasBillSlipData(pdfBill) || pdfBill.name || pdfBill.number) {
        busyBill = Object.assign({}, pdfBill, { mobile: pdfBill.number || mobile || numKey });
      }
      if (busyBill) {
        if (!busyBill.mobile) busyBill.mobile = mobile || numKey;
        if (!busyBill.name) {
          const contact = ensureContact(numKey);
          if (contact && contact.name) busyBill.name = contact.name;
        }
      }
    } catch (e) {
      console.warn('[BILL PDF] source extraction failed; using available BUSY values: ' + String((e && e.message) || e));
    }
  }
  shouldFillBillSlip = Boolean(source === 'busy' && busyBill && billSlip.hasBillSlipData(busyBill) && hasBillAttachment);

  // Build the filled PDF before either the immediate-send or queued-send path.
  // PDF generation is best-effort: a font/template problem must not suppress
  // the existing bill card, UPI QR or thank-you message.
  if (shouldFillBillSlip) {
    try {
      filledBillSlip = await billSlip.createFilledBillPdf(Object.assign({}, busyBill, { mobile: busyBill.mobile || numKey }));
      documentSpec = { buffer: filledBillSlip.buffer, fileName: filledBillSlip.fileName };
      documentPrimary = Boolean(documentSpec && !message && !imageUrl);
    } catch (e) {
      billPdfError = String((e && e.message) || e);
      console.error('[BILL PDF] generation failed: ' + billPdfError);
      addLog({ source: 'document', mobile: numKey, message: '[filled bill PDF]', status: 'failed', error: 'PDF_GENERATION_FAILED: ' + billPdfError });
      // If BUSY supplied its original link, retain that as a fallback rather
      // than losing the document entirely.
      const fallbackDocumentUrl = explicitDocumentUrl || automaticDocumentUrl;
      const fallbackFileName = String(busyBill.invoice ? 'invoice-' + busyBill.invoice : 'bill.pdf').slice(0, 180);
      if (sourceDocumentBuffer) {
        documentSpec = { buffer: sourceDocumentBuffer, fileName: fallbackFileName };
        documentPrimary = Boolean(documentSpec && !message && !imageUrl);
      } else if (fallbackDocumentUrl) {
        documentSpec = { url: fallbackDocumentUrl, fileName: fallbackFileName };
        documentPrimary = Boolean(documentSpec && !message && !imageUrl);
      }
    }
  }

  // v1.4.0: a BUSY request delivers THREE messages --
  //   1) BUSY's own bill-details text, wrapped in a stylish frame
  //   2) a UPI payment QR (bill amount pre-filled) with a
  //      "please clear bill payment" caption (ignore if already paid)
  //   3) the MA MANASHA SAREE KUTHIR thank-you template right after
  // (dashboard test messages keep their own text and get nothing extra)
  const busyText = message;
  const requestedTemplateId = body.templateId || body.template_id || params.templateid || params.template_id;
  const selectedTemplate = findTemplate(requestedTemplateId);
  if (requestedTemplateId && !selectedTemplate) {
    addLog({ source, mobile: numKey, message: '[template not found]', status: 'failed', error: 'TEMPLATE_NOT_FOUND', raw_params: rawParams });
    return res.status(404).json({ success: false, error: 'TEMPLATE_NOT_FOUND' });
  }
  if (selectedTemplate && source !== 'busy') {
    message = renderTemplate({ body: body.templateBody || params.templatebody || selectedTemplate.body }, numKey, busyText);
  }
  let templateAfter = null;
  let payment = null;
  if (!message && !imageUrl && !documentSpec && !shouldFillBillSlip) message = renderTemplate(DEFAULT_MESSAGE, numKey, busyText);
  if (FORCE_DEFAULT_MESSAGE && source === 'busy') {
    if (busyText) {
      message = buildBillDetails(busyText, busyBill); // v1.4.2: structured bill card
      templateAfter = renderTemplate(DEFAULT_MESSAGE, numKey, busyText);
    } else if (imageUrl || documentSpec) {
      templateAfter = renderTemplate(DEFAULT_MESSAGE, numKey, busyText); // photo/PDF-only request: template follows the attachment
    }
  }
  if (selectedTemplate && source === 'busy') {
    const renderedTemplate = renderTemplate({ body: body.templateBody || params.templatebody || selectedTemplate.body }, numKey, busyText);
    if (!busyText && !imageUrl && !documentSpec) {
      // No BUSY bill/photo/PDF: use the selected template as the only message.
      message = renderedTemplate;
      templateAfter = null;
    } else {
      templateAfter = renderedTemplate;
    }
  }
  // the payment QR follows every BUSY bill that carries text (independent
  // of FORCE_DEFAULT_MESSAGE; turn off with PAYMENT_QR_ENABLED=false)
  if (source === 'busy' && busyText) {
    payment = await buildPaymentQr(busyText, busyBill);
  }
  const billEntry = source === 'busy' && busyText
    ? recordBill(numKey, busyText, state === 'connected' ? 'processing' : 'queued', Object.assign({}, busyBill, { mobile: busyBill.mobile || numKey }))
    : null;

  // connected -> send now
  if (state === 'connected' && sock) {
    const check = await checkWhatsAppJid(jid);
    if (check.exists === false) {
      updateBillStatus(billEntry && billEntry.id, 'failed', 'NOT_ON_WHATSAPP');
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
        updateBillStatus(billEntry && billEntry.id, 'failed', String(e.message || e));
        addLog({ source, mobile: normalizeNumber(jid), message: message || '', status: 'failed', error: String(e.message || e), raw_params: rawParams });
        return res.status(400).json({ success: false, error: 'INVALID_IMAGE', detail: String(e.message || e) });
      }
    }

    let primaryDocument = null;
    if (documentPrimary && documentSpec) {
      try { primaryDocument = await resolveDocumentBuffer(documentSpec); }
      catch (e) {
        updateBillStatus(billEntry && billEntry.id, 'failed', String(e.message || e));
        addLog({ source, mobile: normalizeNumber(jid), message: '[PDF]', status: 'failed', error: String(e.message || e), raw_params: rawParams });
        return res.status(400).json({ success: false, error: 'INVALID_PDF', detail: String(e.message || e) });
      }
    }

    try {
      const primaryContent = primaryDocument ? documentContent(primaryDocument, message) : imageContent(img, message);
      const sendResult = await sendTracked(target, primaryContent, { source, message: message || (primaryDocument ? '[PDF]' : '[photo]') });
      const deliveryId = deliveryIdFromResult(sendResult);
      updateBillStatus(billEntry && billEntry.id, 'sent');
      console.log('[SEND] ok -> ' + target);
      const number = normalizeNumber(target);
      const primaryFallback = primaryDocument ? '[PDF ' + primaryDocument.fileName + ']' : '[photo]';
      addLog({ source, mobile: number, message: message || primaryFallback, status: 'sent', deliveryId, raw_params: rawParams });
      addChatMessage(number, 'out', {
        text: message || primaryFallback,
        mediaKind: primaryDocument ? 'document' : img ? 'image' : null,
        documentName: primaryDocument ? primaryDocument.fileName : null,
        deliveryId,
        source,
      });
      // v1.4.0: payment QR first, then the thank-you template follow the
      // bill in the background. BUSY gets its HTTP reply immediately, so a
      // short BUSY timeout can never cause duplicate sends. Every extra
      // message is logged (source: payment / template) for the dashboard.
      const extras = [];
      if (documentSpec && !documentPrimary) extras.push('document');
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
          deliveryId,
          document: documentSpec ? documentSpec.fileName : null,
          bill_id: billEntry ? billEntry.id : null,
          filled_bill_pdf: Boolean(filledBillSlip),
          bill_pdf_error: billPdfError || undefined,
        });
        (async () => {
          for (const kind of extras) {
            await new Promise((r) => setTimeout(r, 800));
            try {
              if (kind === 'document') {
                const doc = await resolveDocumentBuffer(documentSpec);
                const docResult = await sendTracked(target, documentContent(doc, documentCaption), { source: 'document', message: '[PDF ' + doc.fileName + ']' });
                console.log('[SEND] PDF ok -> ' + target);
                addLog({ source: 'document', mobile: number, message: '[PDF ' + doc.fileName + ']', status: 'sent', deliveryId: deliveryIdFromResult(docResult) });
                addChatMessage(number, 'out', { text: documentCaption || '[PDF ' + doc.fileName + ']', mediaKind: 'document', documentName: doc.fileName, deliveryId: deliveryIdFromResult(docResult), source: 'document' });
              } else if (kind === 'payment') {
                const paymentResult = await sendTracked(target, { image: payment.buffer, caption: payment.caption, mimetype: 'image/png' }, { source: 'payment', message: '[UPI payment QR]' });
                console.log('[SEND] payment QR ok -> ' + target);
                addLog({ source: 'payment', mobile: number, message: '[UPI QR ' + (payment.amount ? 'Rs. ' + payment.amount : 'open amount') + ' -> ' + PAYMENT_UPI_ID + ']', status: 'sent', deliveryId: deliveryIdFromResult(paymentResult) });
                addChatMessage(number, 'out', { text: payment.caption, mediaKind: 'image', deliveryId: deliveryIdFromResult(paymentResult), source: 'payment' });
              } else {
                const templateResult = await sendTracked(target, { text: templateAfter }, { source: 'template', message: templateAfter });
                console.log('[SEND] template ok -> ' + target);
                addLog({ source: 'template', mobile: number, message: '[MA MANASHA default template]', status: 'sent', deliveryId: deliveryIdFromResult(templateResult) });
                addChatMessage(number, 'out', { text: templateAfter, deliveryId: deliveryIdFromResult(templateResult), source: 'template' });
              }
            } catch (e2) {
              console.error('[SEND] ' + kind + ' failed -> ' + target + ': ' + (e2 && e2.message));
              addLog({ source: kind, mobile: number, message: kind === 'payment' ? '[UPI payment QR]' : kind === 'document' ? '[PDF bill]' : '[MA MANASHA default template]', status: 'failed', error: String((e2 && e2.message) || e2) });
            }
          }
        })().catch((e3) => console.error('[SEND] extras error: ' + (e3 && e3.message)));
        return;
      }
      const reply = { success: true, to: target, queued: false, deliveryId, document: documentSpec ? documentSpec.fileName : null, bill_id: billEntry ? billEntry.id : null, filled_bill_pdf: Boolean(filledBillSlip), bill_pdf_error: billPdfError || undefined };
      if (source === 'busy' && !busyText && !imageUrl && !documentSpec && !selectedTemplate) {
        reply.warning = 'NO_MESSAGE_TEXT_FROM_BUSY';
        reply.note = 'Only the thank-you template was sent: the request carried no message text. In BUSY SMS Configuration add the message parameter to the gateway URL (e.g. &message=MSG using the placeholder names BUSY shows) and make sure the SMS body template is not empty.';
      }
      return res.json(reply);
    } catch (e) {
      console.error('[SEND] error -> ' + jid + ': ' + (e && e.message));
      updateBillStatus(billEntry && billEntry.id, 'failed', String((e && e.message) || e));
      addLog({ source, mobile: normalizeNumber(jid), message: message || '[photo]', status: 'failed', error: String((e && e.message) || e), raw_params: rawParams });
      return res.status(500).json({ success: false, error: 'SEND_FAILED', detail: String((e && e.message) || e) });
    }
  }

  // not connected -> queue and deliver automatically after login
  if (isUnsubscribed(numKey)) {
    addLog({ source, mobile: numKey, message: message || '[default]', status: 'skipped', error: 'UNSUBSCRIBED', raw_params: rawParams });
    return res.json({ success: false, skipped: true, error: 'UNSUBSCRIBED', note: 'Customer replied STOP. Message not queued.' });
  }
  if (queue.length >= 200) {
    const overflow = queue.shift();
    updateBillStatus(overflow && overflow.billId, 'failed', 'QUEUE_OVERFLOW');
  }
  queue.push({
    mobile,
    message: message || ((imageUrl || documentSpec) ? '' : renderTemplate(DEFAULT_MESSAGE, numKey, busyText)),
    image: imageUrl || null,
    document: documentSpec,
    documentPrimary,
    documentCaption,
    source,
    billId: billEntry ? billEntry.id : null,
    payment: payment ? { buffer: payment.buffer, caption: payment.caption, amount: payment.amount, invoice: payment.invoice, name: payment.name, docType: payment.docType } : null,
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
    document_queued: Boolean(documentSpec),
    bill_id: billEntry ? billEntry.id : null,
    filled_bill_pdf: Boolean(filledBillSlip),
    bill_pdf_error: billPdfError || undefined,
    note: 'WhatsApp is not connected yet. The message will be delivered automatically after QR login.',
  };
  if (source === 'busy' && !busyText && !imageUrl && !documentSpec && !selectedTemplate) {
    reply202.warning = 'NO_MESSAGE_TEXT_FROM_BUSY';
    reply202.note += ' NOTE: the request carried no message text, so only the thank-you template was queued. Add the message parameter (e.g. &message=MSG) to the BUSY gateway URL.';
  }
  return res.status(202).json(reply202);
});

app.listen(PORT, () => {
  console.log('WhatsApp BUSY bridge v' + VERSION + ' listening on port ' + PORT);
  console.log('Country code used for 10-digit numbers: +' + COUNTRY_CODE);
  startSock();
  startScheduler();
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
