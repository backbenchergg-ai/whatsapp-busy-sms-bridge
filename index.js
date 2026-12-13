/**
 * WhatsApp <-> BUSY SMS Bridge
 * --------------------------------------------------------------
 * BUSY billing software (SMS Configuration) calls:
 *     GET /send?mobile=MOB&message=MSG
 * This server forwards that message to the customer through
 * WhatsApp using a WhatsApp Web (QR) session (Baileys).
 *
 * Deploy target: Render (Node.js)
 * Dashboard:     https://your-app.onrender.com/   -> QR login + test send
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
  DisconnectReason,
} = require('@whiskeysockets/baileys');

// ---------------- configuration ----------------
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY || '';
const COUNTRY_CODE = (process.env.COUNTRY_CODE || '91').replace(/\D/g, '') || '91';
const SESSION_DIR = process.env.SESSION_DIR || path.join(__dirname, 'auth');
const KEEP_ALIVE = String(process.env.KEEP_ALIVE || 'true').toLowerCase() !== 'false';
const LOG_LEVEL = process.env.LOG_LEVEL || 'warn';

const DEFAULT_MESSAGE = process.env.DEFAULT_MESSAGE
  ? process.env.DEFAULT_MESSAGE.replace(/\\n/g, '\n')
  : [
      'Thanks For Shopping - Ma Manasha Saree Kuthir',
      '',
      'Join Community For Daily Updates:',
      'https://chat.whatsapp.com/BSeCjchtIrn5KcDy7JszhQ?s=cl&p=a&iam=2',
    ].join('\n');

const logger = pino({ level: LOG_LEVEL });

// ---------------- state ----------------
let sock = null;
let state = 'starting'; // starting | scanning | connecting | connected | logged_out
let qrString = null;
let connectedNumber = null;
const queue = [];
let restarting = false;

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

// Convert any mobile format to a WhatsApp JID
function normalizeJid(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (s.includes('@s.whatsapp.net') || s.includes('@g.us')) return s.split(',')[0].trim();
  const hadPlus = s.startsWith('+');
  const digits = s.replace(/\D/g, '');
  if (!digits) return null;
  if (hadPlus) return digits + '@s.whatsapp.net';
  const d = digits.replace(/^0+/, ''); // strip leading zeros (e.g. 01712345678)
  if (d.length === 10) return COUNTRY_CODE + d + '@s.whatsapp.net'; // 10-digit -> add country code
  if (d.length >= 11 && d.length <= 15) return d + '@s.whatsapp.net'; // already has country code
  return null;
}

// Verify a JID exists on WhatsApp and get the correct JID to send to.
// Baileys 7.x handles the new WhatsApp "@lid" addressing via onWhatsApp().
// Returns: { exists: true, jid } -> number is on WhatsApp, use this jid
//          { exists: false }    -> number is NOT registered on WhatsApp
//          { exists: null, jid }-> could not verify, fall back to original jid
async function checkWhatsAppJid(jid) {
  if (!sock) return { exists: null, jid };
  try {
    const result = await Promise.race([
      sock.onWhatsApp(jid),
      new Promise((resolve) => setTimeout(() => resolve(null), 20000)),
    ]);
    if (Array.isArray(result) && result.length > 0 && result[0].exists) {
      return { exists: true, jid: result[0].jid || jid };
    }
    if (Array.isArray(result)) return { exists: false, jid: null };
    return { exists: null, jid };
  } catch (e) {
    console.error('[WA] onWhatsApp check failed: ' + (e && e.message));
    return { exists: null, jid };
  }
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
    const check = await checkWhatsAppJid(jid);
    if (check.exists === false) {
      console.log('[SEND] skipped (number not on WhatsApp) -> ' + jid);
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    const target = check.exists === true ? check.jid : jid;
    try {
      await sock.sendMessage(target, { text: item.message });
      console.log('[SEND] ok -> ' + target);
    } catch (e) {
      console.error('[SEND] failed -> ' + target + ': ' + (e && e.message));
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

// ---------------- express app ----------------
const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'dashboard.html')));

app.get('/ping', (req, res) => res.json({ ok: true, state, number: connectedNumber }));

app.get('/status', (req, res) =>
  res.json({ state, number: connectedNumber, queued: queue.length, country_code: COUNTRY_CODE })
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
  const params = lowerKeys(Object.assign({}, req.query || {}, body));

  // optional API key protection
  if (API_KEY) {
    const key = pickParam(params, ['key', 'api_key', 'apikey', 'token']) || req.get('x-api-key') || '';
    if (key !== API_KEY) {
      return res.status(401).json({
        success: false,
        error: 'INVALID_KEY',
        hint: 'Append &key=YOUR_API_KEY to the gateway URL',
      });
    }
  }

  // BUSY placeholders: MOB (mobile number) and MSG (message text)
  const mobile = pickParam(params, [
    'mob', 'mobile', 'mobile_no', 'mobileno', 'number', 'num',
    'phone', 'ph', 'to', 'msisdn', 'customer_mobile', 'dest',
  ]);
  let message = pickParam(params, [
    'msg', 'message', 'text', 'sms', 'smsbody', 'body', 'message_text',
  ]);

  if (!mobile) return res.status(400).json({ success: false, error: 'MISSING_MOBILE' });

  const jid = normalizeJid(mobile);
  if (!jid) return res.status(400).json({ success: false, error: 'INVALID_NUMBER', received: mobile });

  if (!message) message = DEFAULT_MESSAGE;

  // connected -> send now
  if (state === 'connected' && sock) {
    const check = await checkWhatsAppJid(jid);
    if (check.exists === false) {
      return res.status(404).json({
        success: false,
        error: 'NOT_ON_WHATSAPP',
        received: mobile,
        hint: 'This number is not registered on WhatsApp. Check the number and COUNTRY_CODE.',
      });
    }
    const target = check.exists === true ? check.jid : jid;
    try {
      await sock.sendMessage(target, { text: message });
      console.log('[SEND] ok -> ' + target);
      return res.json({ success: true, to: target, queued: false });
    } catch (e) {
      console.error('[SEND] error -> ' + jid + ': ' + (e && e.message));
      return res.status(500).json({ success: false, error: 'SEND_FAILED', detail: String((e && e.message) || e) });
    }
  }

  // not connected -> queue and deliver automatically after login
  if (queue.length >= 200) queue.shift();
  queue.push({ mobile, message });
  console.log('[QUEUE] message queued for ' + jid + ' (WhatsApp state: ' + state + ')');
  return res.status(202).json({
    success: true,
    queued: true,
    to: jid,
    note: 'WhatsApp is not connected yet. The message will be delivered automatically after QR login.',
  });
});

app.listen(PORT, () => {
  console.log('WhatsApp BUSY bridge listening on port ' + PORT);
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
