'use strict';
/**
 * MMSK v1.14.0 feature layer (preload patch)
 * --------------------------------------------------------------
 * Loaded BEFORE index.js via:  node --require ./v14.js index.js
 * (package.json "start" already does this)
 *
 * Adds three features WITHOUT touching index.js:
 *   #10 Smart FAQ chatbot  - customers asking "dam koto?", "kothay?",
 *      "koto theke khule?" get an instant answer instead of the menu.
 *      Rules are editable on the /v14 tools page.
 *   #5  Google review request - send a review-request WhatsApp message
 *      to one customer or all active customers from the /v14 tools page.
 *   #12 PWA - serves /manifest.json, /sw.js, /icon.svg and injects the
 *      PWA meta tags + service-worker registration into the dashboard,
 *      so the site installs like a phone app.
 *
 * How the FAQ hook works:
 *   - makeWASocket is wrapped so every new WhatsApp socket registers an
 *     extra messages.upsert listener that watches for FAQ keyword hits.
 *   - When a customer sends an FAQ-matching text, the outgoing menu that
 *     index.js would normally send is suppressed (sendMessage wrapper),
 *     and ~2.6s later the FAQ answer is sent through the REAL /reply
 *     endpoint so it is tracked, receipted and visible in the Replies tab.
 *   - If anything else already replied to that customer (menu option,
 *     manual dashboard reply), the FAQ answer is skipped automatically.
 *
 * Settings persist in v14-settings.json (ephemeral on Render, same as
 * store.json). store.json is only ever READ here, never written.
 */

const path = require('path');
const fs = require('fs');

const ROOT = process.cwd();
const COUNTRY_CODE = (process.env.COUNTRY_CODE || '91').replace(/\D/g, '') || '91';
const PORT = Number(process.env.PORT || 3000);
const API_KEY = String(process.env.API_KEY || '');
const SHOP_ADDRESS = (process.env.SHOP_ADDRESS || 'Santipur Gobindapur Sonitala nearby Samiti ghorer samne').trim().slice(0, 300);
const DEFAULT_LOCATION = 'Santipur, Gobindapur Sonitala nearby Samiti ghorer samne';
const DEFAULT_VIDEO_RULES = 'Prepaid orders only. Minimum purchase: Rs. 3,000. Video-call facility is available for orders meeting these conditions.';
const DEFAULT_SHOP_TIME = 'Open every day from 9:00 AM to 8:00 PM.';
const GROUP_LINK = 'https://chat.whatsapp.com/BSeCjchtIrn5KcDy7JszhQ?s=cl&p=a&iam=2';
const STORE_FILE = process.env.STORE_FILE || path.join(ROOT, 'store.json');
const SETTINGS_FILE = process.env.V14_SETTINGS_FILE || path.join(ROOT, 'v14-settings.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DASHBOARD_FILE = path.join(PUBLIC_DIR, 'dashboard.html');

const STOP_RE = /^\s*(stop|unsubscribe|unsub|block)\s*[!.,]*\s*$/i;
const START_RE = /^\s*(start|subscribe|resubscribe|resub)\s*[!.,]*\s*$/i;

console.log('[V14] feature layer loading (v1.14.0)');

// ---------------- Smart FAQ chatbot engine ----------------
const FAQ_RULES_MAX = 30;
const FAQ_KEYWORDS_MAX = 10;
const FAQ_ANSWER_MAX = 2000;

function defaultAutoReplyFaq() {
  return [
    {
      id: 'faq-price',
      keywords: ['dam', 'dam koto', 'koto dam', 'price', 'rate'],
      answer: '*Saree-r dam*\n\nAmader kache Tant, Silk, Georgette, Cotton sob dhoroner saree ache, dam diker ei. Apnar pochondo bole din - ei message er reply te *1* likhe location peye jetey paren, ar *2* likhe video call kore ghore boshe giye saree dekhte paren.',
    },
    {
      id: 'faq-location',
      keywords: ['kothay', 'location', 'address', 'thikana', 'dokan kothay', 'shop kothay'],
      answer: '*Shop Location*\n\n' + DEFAULT_LOCATION + '\n\nEi message er reply te *1* likhe korlei location abar peye jaben.',
    },
    {
      id: 'faq-time',
      keywords: ['khule', 'khola', 'open', 'timing', 'somoy', 'koto theke khule'],
      answer: '*Shop Time*\n\n' + DEFAULT_SHOP_TIME + '\n\nSesh somoyte aste giye khugte paren.',
    },
    {
      id: 'faq-exchange',
      keywords: ['return', 'exchange', 'ferot', 'badle', 'badal'],
      answer: '*Return / Exchange Policy*\n\n\u2022 Return date = bill date + 100 din\n\u2022 Maximum exchange value = kinbar dam er 20%\n\u2022 Exchange korar somoy bill soho saree niye ashben',
    },
    {
      id: 'faq-video',
      keywords: ['video call', 'videocall', 'video dekha', 'video dekhte chai'],
      answer: '*Video Call Facility*\n\n' + DEFAULT_VIDEO_RULES + '\n\nEi message er reply te *2* likhe video call request korte paren.',
    },
    {
      id: 'faq-new',
      keywords: ['notun', 'new saree', 'new arrival', 'new collection', 'design'],
      answer: '*New Arrivals*\n\nNotun saree ar design gulo sobar age amader WhatsApp community group e share kora hoy. Group join korar link niche dilam.\n\n\ud83d\udd17 ' + GROUP_LINK,
    },
  ];
}

function normalizeFaqText(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeFaqRules(value) {
  const input = Array.isArray(value) ? value : [];
  const seenIds = new Set();
  const rules = [];
  input.forEach((rule) => {
    if (!rule || typeof rule !== 'object' || rules.length >= FAQ_RULES_MAX) return;
    const keywords = (Array.isArray(rule.keywords) ? rule.keywords : String(rule.keywords || '').split(/[,\n;|]/))
      .map(normalizeFaqText).filter(Boolean).slice(0, FAQ_KEYWORDS_MAX);
    const answer = String(rule.answer == null ? '' : rule.answer).trim().slice(0, FAQ_ANSWER_MAX);
    if (!keywords.length || !answer) return;
    let id = String(rule.id || '').trim().slice(0, 60);
    if (!id || seenIds.has(id)) id = 'faq-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    seenIds.add(id);
    rules.push({ id: id, keywords: keywords, answer: answer, enabled: rule.enabled === false ? false : true });
  });
  return rules;
}

function findFaqMatch(plain, rules) {
  const text = normalizeFaqText(plain);
  if (!text || !rules || !rules.length) return null;
  for (const rule of rules) {
    if (!rule || rule.enabled === false) continue;
    const keywords = Array.isArray(rule.keywords) ? rule.keywords : [];
    for (const keyword of keywords) {
      const key = normalizeFaqText(keyword);
      if (!key) continue;
      // whole-word / whole-phrase match so "dam" never fires inside "damini"
      const pattern = '(^|\\s)' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|\\s)';
      try {
        if (new RegExp(pattern).test(text)) return rule;
      } catch (_) {}
    }
  }
  return null;
}

// ---------------- settings (v14-settings.json) ----------------
let settings = loadSettings();

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return {
      reviewLink: String((raw && raw.reviewLink) || process.env.REVIEW_LINK || '').trim().slice(0, 300),
      // existing settings file without a faq section -> seed the built-in rules
      faq: Array.isArray(raw && raw.faq) ? normalizeFaqRules(raw.faq) : normalizeFaqRules(defaultAutoReplyFaq()),
    };
  } catch (e) {
    return {
      reviewLink: String(process.env.REVIEW_LINK || '').trim().slice(0, 300),
      faq: normalizeFaqRules(defaultAutoReplyFaq()), // fresh install -> built-in defaults
    };
  }
}

function saveSettings() {
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ reviewLink: settings.reviewLink, faq: settings.faq, savedAt: new Date().toISOString() }, null, 2));
  } catch (e) {
    console.error('[V14] settings save failed: ' + (e && e.message));
  }
}

// ---------------- store.json readers (read-only!) ----------------
function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

function normalizeAutoReplyEnabled(raw) {
  if (raw === undefined || raw === null || raw === '') return true;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (!normalized) return true;
    return !['false', '0', 'off', 'no', 'disabled'].includes(normalized);
  }
  return raw !== false && raw !== 0;
}

function isAutoReplyOn(store) {
  store = store || readStore();
  return normalizeAutoReplyEnabled((store.autoReply || {}).enabled);
}

function isUnsubscribedKey(numKey, store) {
  store = store || readStore();
  return Boolean(numKey && store.unsub && store.unsub[numKey]);
}

function contactName(numKey, store) {
  store = store || readStore();
  const contact = store.contacts && store.contacts[numKey];
  return contact && contact.name ? String(contact.name).trim() : '';
}

// menu signature comes from index.js's editable auto-reply settings (cached 15s)
const menuSig = { title: 'AUTO REPLY MENU', instruction: '' };
let menuSigAt = 0;
function menuSignature() {
  if (Date.now() - menuSigAt > 15000) {
    const ar = (readStore().autoReply) || {};
    menuSig.title = String(ar.menuTitle || 'AUTO REPLY MENU').trim();
    menuSig.instruction = String(ar.menuInstruction || '').trim();
    menuSigAt = Date.now();
  }
  return menuSig;
}

// ---------------- number helpers (mirror index.js exactly) ----------------
function normalizeJid(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (s.includes('@')) return s.split(',')[0].trim();
  const hadPlus = s.startsWith('+');
  const digits = s.replace(/\D/g, '');
  if (!digits) return null;
  if (hadPlus) return digits + '@s.whatsapp.net';
  const d = digits.replace(/^0+/, '');
  if (d.length === 10) return COUNTRY_CODE + d + '@s.whatsapp.net';
  if (d.length >= 11 && d.length <= 15) return d + '@s.whatsapp.net';
  return null;
}

function normalizeNumber(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (s.startsWith('lid:')) return 'lid:' + s.slice(4).split('@')[0];
  if (s.includes('@lid')) return 'lid:' + s.split('@')[0];
  const jid = normalizeJid(s);
  return jid ? jid.split('@')[0] : null;
}

function numberKeyToJid(numKey) {
  if (!numKey) return null;
  if (numKey.startsWith('lid:')) return numKey.slice(4) + '@lid';
  return numKey + '@s.whatsapp.net';
}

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

function nowIso() {
  return new Date().toISOString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------- runtime state ----------------
let currentSock = null;      // latest WhatsApp socket (updated on every reconnect)
let sendBypass = false;      // true while the v14 layer itself is sending
const faqPending = new Map();   // numKey -> { at, ruleId, gen }
const lastOutgoing = new Map(); // numKey -> epoch ms of last outgoing message
const faqTimers = new Map();    // numKey -> pending reply timer
const faqHits = [];             // newest-first log for the tools page (cap 60)
const FAQ_PENDING_TTL_MS = 12000;
const FAQ_REPLY_DELAY_MS = 2600;

function pushFaqHit(entry) {
  entry.time = entry.time || nowIso();
  faqHits.unshift(entry);
  if (faqHits.length > 60) faqHits.length = 60;
}

function isMenuLike(text) {
  const t = String(text || '');
  if (!t) return false;
  const sig = menuSignature();
  if (sig.title && t.indexOf(sig.title) !== -1) return true;
  if (sig.instruction && sig.instruction.length > 8 && t.indexOf(sig.instruction.slice(0, 40)) !== -1) return true;
  return /^\s*AUTO\s*REPLY\s*MENU/i.test(t);
}

// ---------------- outgoing send (FAQ answer + review) ----------------
async function internalReply(jid, message) {
  if (!jid || !message) throw new Error('MISSING_MESSAGE');
  sendBypass = true;
  try {
    try {
      const res = await fetch('http://127.0.0.1:' + PORT + '/reply', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, API_KEY ? { 'x-api-key': API_KEY } : {}),
        body: JSON.stringify({ jid: jid, message: message }),
      });
      let body = null;
      try { body = await res.json(); } catch (_) {}
      if (res.ok && body && body.success) return { via: 'reply', deliveryId: body.deliveryId || null };
      if (body && body.error === 'WHATSAPP_NOT_CONNECTED') throw new Error('WHATSAPP_NOT_CONNECTED');
      throw new Error('REPLY_HTTP_' + res.status + (body && body.error ? ':' + body.error : ''));
    } catch (httpErr) {
      if (String(httpErr && httpErr.message) === 'WHATSAPP_NOT_CONNECTED') throw httpErr;
      // fallback: send directly through the wrapped socket
      if (!currentSock) throw new Error('WHATSAPP_NOT_CONNECTED');
      return { via: 'direct', result: await currentSock.sendMessage(jid, { text: String(message) }) };
    }
  } finally {
    setTimeout(() => { sendBypass = false; }, 400);
  }
}

function renderAnswer(body, numKey, rawText) {
  const store = readStore();
  const optionBody = (id, fallback) => {
    const options = ((store.autoReply || {}).options) || [];
    const option = options.find((item) => item && item.id === id);
    return option && option.body ? option.body : fallback;
  };
  const values = {
    customer_name: contactName(numKey, store) || 'Customer',
    name: contactName(numKey, store) || 'Customer',
    number: numKey || '',
    shop_address: SHOP_ADDRESS,
    shop_time: optionBody('3', DEFAULT_SHOP_TIME),
    location: optionBody('1', DEFAULT_LOCATION),
    video_call_rules: optionBody('2', DEFAULT_VIDEO_RULES),
    message: String(rawText || ''),
  };
  return String(body || '').replace(/\{\{\s*([A-Za-z0-9_-]+)\s*\}\}/g, (match, key) => {
    const normalized = key.toLowerCase().replace(/-/g, '_');
    return Object.prototype.hasOwnProperty.call(values, normalized) ? String(values[normalized] || '') : '';
  });
}

function scheduleFaqReply(numKey, jid, rule, incomingAt, gen) {
  const prev = faqTimers.get(numKey);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    faqTimers.delete(numKey);
    sendFaqAnswer(numKey, jid, rule, incomingAt, gen).catch((e) => {
      console.error('[V14] faq reply failed: ' + (e && e.message));
    });
  }, FAQ_REPLY_DELAY_MS);
  faqTimers.set(numKey, timer);
}

async function sendFaqAnswer(numKey, jid, rule, incomingAt, gen) {
  const pending = faqPending.get(numKey);
  if (!pending || pending.gen !== gen) return;
  faqPending.delete(numKey);
  const store = readStore();
  if (!isAutoReplyOn(store)) return;
  if (isUnsubscribedKey(numKey, store)) return;
  if (!currentSock) return;
  // if anything already went out to this customer after the incoming
  // message (menu option details, manual dashboard reply...), stay silent
  if ((lastOutgoing.get(numKey) || 0) >= incomingAt) return;
  const live = (settings.faq || []).find((item) => item && item.id === rule.id && item.enabled !== false);
  if (!live) return;
  const answer = renderAnswer(live.answer, numKey, '');
  pushFaqHit({ number: numKey, ruleId: live.id, via: 'auto' });
  console.log('[V14] FAQ "' + live.id + '" -> ' + numKey);
  await internalReply(jid, answer);
}

// ---------------- incoming message hook ----------------
async function onUpsert(update) {
  try {
    if (!update || update.type !== 'notify' || !Array.isArray(update.messages)) return;
    for (const m of update.messages) {
      try {
        if (!m || !m.key || m.key.fromMe) continue;
        const jid = String(m.key.remoteJid || '');
        if (!jid || jid === 'status@broadcast' || jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) continue;
        const text = extractText(m.message);
        if (!text) continue;
        const ts = Number(m.messageTimestamp || 0) * 1000;
        if (ts && Date.now() - ts > 24 * 60 * 60 * 1000) continue; // stale history
        const plain = String(text).trim();
        if (!plain || STOP_RE.test(plain) || START_RE.test(plain)) continue; // index.js owns these
        const numKey = normalizeNumber(jid);
        if (!numKey) continue;
        const store = readStore();
        if (isUnsubscribedKey(numKey, store)) continue;
        if (!isAutoReplyOn(store)) continue;
        const rule = findFaqMatch(plain, settings.faq);
        if (!rule) continue;
        const gen = ((faqPending.get(numKey) || {}).gen || 0) + 1;
        faqPending.set(numKey, { at: Date.now(), ruleId: rule.id, gen: gen });
        scheduleFaqReply(numKey, jid, rule, Date.now(), gen);
        console.log('[V14] FAQ match "' + rule.id + '" from ' + numKey + ' (menu suppressed)');
      } catch (e) {
        console.error('[V14] faq message error: ' + (e && e.message));
      }
    }
  } catch (e) {
    console.error('[V14] upsert error: ' + (e && e.message));
  }
}

// ---------------- socket wrapper ----------------
function wrapSocket(sock) {
  if (!sock || !sock.ev || typeof sock.ev.on !== 'function' || typeof sock.sendMessage !== 'function') return sock;
  currentSock = sock;
  const origSend = sock.sendMessage.bind(sock);
  sock.sendMessage = async function (jid, content, opts) {
    const text = content && typeof content === 'object' && typeof content.text === 'string' ? content.text : '';
    const numKey = !sendBypass && text ? normalizeNumber(jid) : null;
    if (numKey) {
      const pending = faqPending.get(numKey);
      if (pending && Date.now() - pending.at < FAQ_PENDING_TTL_MS && isMenuLike(text) && isAutoReplyOn()) {
        pushFaqHit({ number: numKey, ruleId: pending.ruleId, via: 'menu_suppressed' });
        throw new Error('FAQ_OVERRIDE: menu suppressed, customer asked an FAQ question');
      }
    }
    const result = await origSend(jid, content, opts);
    const outKey = normalizeNumber(jid);
    if (outKey) lastOutgoing.set(outKey, Date.now());
    return result;
  };
  const origOn = sock.ev.on.bind(sock.ev);
  let upsertHooked = false;
  sock.ev.on = function (name, handler) {
    if (name === 'messages.upsert' && !upsertHooked) {
      upsertHooked = true;
      origOn('messages.upsert', onUpsert);
    }
    return origOn(name, handler);
  };
  console.log('[V14] WhatsApp socket wrapped (FAQ + menu suppression active)');
  return sock;
}

function patchBaileys() {
  try {
    // Baileys 7 resolves to an ESM namespace object via require(), which is
    // frozen (properties read-only). Mutating it throws. Instead, intercept
    // the require call itself (Module._load) and hand index.js a Proxy whose
    // "default" is our wrapped makeWASocket; every other export passes through.
    const Module = require('module');
    const origLoad = Module._load;
    let hooked = false;
    Module._load = function (request, parent, isMain) {
      const exports = origLoad.apply(this, arguments);
      if (!hooked && request === '@whiskeysockets/baileys' && exports && typeof exports.default === 'function') {
        hooked = true;
        const origDefault = exports.default;
        const patchedDefault = function () {
          const sock = origDefault.apply(this, arguments);
          try { wrapSocket(sock); } catch (e) { console.error('[V14] socket wrap failed: ' + (e && e.message)); }
          return sock;
        };
        const dummy = function () {};
        return new Proxy(dummy, {
          get(target, prop) {
            if (prop === 'default') return patchedDefault;
            const value = exports[prop];
            return typeof value === 'function' ? value.bind(exports) : value;
          },
        });
      }
      return exports;
    };
    console.log('[V14] baileys require-hook armed (FAQ + menu suppression active)');
  } catch (e) {
    console.error('[V14] baileys patch failed: ' + (e && e.message));
  }
}

// ---------------- review request ----------------
let reviewJob = { running: false, total: 0, sent: 0, failed: 0, done: false, startedAt: null, errors: [] };

function buildReviewMessage(name, link) {
  return [
    '\ud83d\ude4f *MA MANASHA SAREE KUTHIR* \ud83d\ude4f',
    '',
    'Dear ' + name + ',',
    'apnar kach theke abar kinbar obhijogi hoye khub bhalo lagche! Apnar experience niye Google e choto ekta review likhe dile amra khub upokrito hobo.',
    '',
    '\ud83d\udd17 Google Review: ' + link,
    '',
    'Apnar 5-star review amader ke aro bhalo service dite sahayoga korbe \ud83d\udc9c',
  ].join('\n');
}

function startBulkReview() {
  if (reviewJob.running) return { ok: false, error: 'JOB_RUNNING' };
  if (!settings.reviewLink) return { ok: false, error: 'REVIEW_LINK_MISSING' };
  const store = readStore();
  const contacts = store.contacts || {};
  const numbers = Object.keys(contacts).filter((key) => {
    if (!key) return false;
    if (!(/^\d+$/.test(key) || key.startsWith('lid:'))) return false;
    return !isUnsubscribedKey(key, store);
  });
  reviewJob = { running: true, total: numbers.length, sent: 0, failed: 0, done: false, startedAt: nowIso(), errors: [] };
  (async () => {
    for (const numKey of numbers) {
      if (!currentSock) { reviewJob.errors.push('WHATSAPP_NOT_CONNECTED - stopped'); break; }
      try {
        const name = contactName(numKey, store) || 'Customer';
        await internalReply(numberKeyToJid(numKey), buildReviewMessage(name, settings.reviewLink));
        reviewJob.sent++;
      } catch (e) {
        reviewJob.failed++;
        reviewJob.errors.push(numKey + ': ' + String((e && e.message) || e));
        if (reviewJob.failed >= 5) { reviewJob.errors.push('stopped after 5 failures'); break; }
      }
      await sleep(1700);
    }
    reviewJob.running = false;
    reviewJob.done = true;
    console.log('[V14] bulk review done: ' + reviewJob.sent + ' sent, ' + reviewJob.failed + ' failed');
  })();
  return { ok: true, started: true, total: numbers.length };
}

// ---------------- express patch ----------------
function requireV14Key(req, res, next) {
  if (!API_KEY) return next();
  const key = req.get('x-api-key') || String(req.query.key || '');
  if (key && key === API_KEY) return next();
  return res.status(401).json({ ok: false, error: 'INVALID_KEY' });
}

function installV14Routes(app) {
  // PWA static files (files already committed to public/)
  app.get('/manifest.json', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'manifest.json'));
  });
  app.get('/icon.svg', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(path.join(PUBLIC_DIR, 'icon.svg'));
  });
  app.get('/sw.js', (req, res) => {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, 'sw.js'));
  });

  // /v14 tools page
  app.get('/v14', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.type('html').send(TOOLS_HTML);
  });

  app.get('/v14/settings', requireV14Key, (req, res) => {
    res.json({
      ok: true,
      version: '1.14.0',
      reviewLink: settings.reviewLink,
      faq: settings.faq,
      autoReplyEnabled: isAutoReplyOn(),
      faqHits: faqHits.slice(0, 25),
    });
  });

  app.post('/v14/settings', requireV14Key, (req, res) => {
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    if (body.reviewLink !== undefined) settings.reviewLink = String(body.reviewLink || '').trim().slice(0, 300);
    saveSettings();
    res.json({ ok: true, reviewLink: settings.reviewLink });
  });

  app.post('/v14/faq', requireV14Key, (req, res) => {
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const rules = Array.isArray(body.faq) ? body.faq : Array.isArray(body.rules) ? body.rules : null;
    if (!rules) return res.status(400).json({ ok: false, error: 'MISSING_RULES' });
    settings.faq = normalizeFaqRules(rules);
    saveSettings();
    res.json({ ok: true, faq: settings.faq });
  });

  app.post('/v14/faq/test', requireV14Key, (req, res) => {
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const rule = findFaqMatch(String(body.text || ''), settings.faq);
    res.json({ ok: true, matched: rule ? { id: rule.id, answer: rule.answer } : null });
  });

  app.post('/v14/review/send', requireV14Key, async (req, res) => {
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const number = String(body.number || body.mobile || '').trim();
    if (!number) return res.status(400).json({ ok: false, error: 'MISSING_NUMBER' });
    if (!settings.reviewLink) return res.status(400).json({ ok: false, error: 'REVIEW_LINK_MISSING', detail: 'Age review link save korun' });
    const numKey = normalizeNumber(number);
    if (!numKey) return res.status(400).json({ ok: false, error: 'INVALID_NUMBER' });
    const store = readStore();
    if (isUnsubscribedKey(numKey, store)) return res.status(400).json({ ok: false, error: 'UNSUBSCRIBED' });
    try {
      const name = contactName(numKey, store) || 'Customer';
      const result = await internalReply(numberKeyToJid(numKey), buildReviewMessage(name, settings.reviewLink));
      res.json({ ok: true, number: numKey, via: result.via });
    } catch (e) {
      res.status(502).json({ ok: false, error: 'SEND_FAILED', detail: String((e && e.message) || e) });
    }
  });

  app.post('/v14/review/bulk', requireV14Key, (req, res) => {
    const result = startBulkReview();
    if (!result.ok) return res.status(400).json(result);
    res.json(result);
  });

  app.get('/v14/review/job', requireV14Key, (req, res) => {
    res.json({ ok: true, job: reviewJob });
  });

  // PWA meta injection: replace index.js's own GET / route handler IN PLACE.
  // (Route-layer surgery is deterministic; middleware reordering proved
  // unreliable across Express internals. readFileSync costs ~2ms on GET /.)
  let injectedRoot = false;
  try {
    const stack = app._router && app._router.stack;
    if (Array.isArray(stack)) {
      for (const layer of stack) {
        const route = layer && layer.route;
        if (route && route.path === '/' && route.methods && route.methods.get && Array.isArray(route.stack) && route.stack.length) {
          const origHandle = route.stack[route.stack.length - 1].handle;
          route.stack[route.stack.length - 1].handle = function (req, res, next) {
            try {
              let html = fs.readFileSync(DASHBOARD_FILE, 'utf8');
              if (typeof html === 'string' && html.indexOf('/manifest.json') === -1) {
                html = html
                  .replace('</head>', INJECT_HEAD + '</head>')
                  .replace('</body>', INJECT_BODY + '</body>');
              }
              res.set('Cache-Control', 'no-store');
              res.type('html').send(html);
              return;
            } catch (e) {
              return origHandle.call(this, req, res, next); // fall back to the original sendFile
            }
          };
          injectedRoot = true;
          break;
        }
      }
    }
    console.log('[V14] PWA meta injection ' + (injectedRoot ? 'installed on GET /' : 'SKIPPED (root route not found)'));
  } catch (e) {
    console.warn('[V14] PWA injection failed: ' + (e && e.message));
  }
  console.log('[V14] routes installed: /v14, /v14/settings, /v14/faq, /v14/review/*, /manifest.json, /sw.js, /icon.svg');
}

function enhanceApp(app) {
  const origListen = app.listen;
  app.listen = function () {
    try { installV14Routes(app); } catch (e) { console.error('[V14] route install failed: ' + (e && e.message)); }
    return origListen.apply(this, arguments);
  };
}

function patchExpress() {
  try {
    const express = require('express');
    if (typeof express !== 'function') {
      console.warn('[V14] express export is not a function - routes skipped');
      return;
    }
    const orig = express;
    function patchedExpress() {
      const app = orig.apply(this, arguments);
      try { enhanceApp(app); } catch (e) { console.error('[V14] enhance failed: ' + (e && e.message)); }
      return app;
    }
    Object.keys(orig).forEach((key) => { try { patchedExpress[key] = orig[key]; } catch (_) {} });
    try { Object.setPrototypeOf(patchedExpress, orig); } catch (_) {}
    const resolved = require.resolve('express');
    if (require.cache[resolved]) require.cache[resolved].exports = patchedExpress;
    console.log('[V14] express patched');
  } catch (e) {
    console.error('[V14] express patch failed: ' + (e && e.message));
  }
}

// ---------------- /v14 tools page ----------------
const INJECT_HEAD = '<link rel="manifest" href="/manifest.json">'
  + '<link rel="icon" href="/icon.svg" type="image/svg+xml">'
  + '<link rel="apple-touch-icon" href="/icon.svg">'
  + '<meta name="theme-color" content="#0b141a">'
  + '<meta name="mobile-web-app-capable" content="yes">'
  + '<meta name="apple-mobile-web-app-capable" content="yes">'
  + '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">'
  + '<meta name="apple-mobile-web-app-title" content="MMSK Bridge">';
const INJECT_BODY = '<script>if("serviceWorker" in navigator){navigator.serviceWorker.register("/sw.js").catch(function(){})}</script>'
  + '<a href="/v14" target="_blank" style="position:fixed;right:14px;bottom:14px;z-index:9999;background:#00a884;color:#fff;padding:9px 16px;border-radius:999px;font:600 13px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-decoration:none;box-shadow:0 4px 14px rgba(0,0,0,.35);">&#9881;&#65039; v1.14 Tools</a>';

const TOOLS_HTML = [
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
  '<title>MMSK v1.14 Tools - FAQ Chatbot + Google Review</title>',
  '<style>',
  ':root { color-scheme: dark; }',
  'body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background:#0b141a; color:#e9edef; margin:0; padding:16px; }',
  '.card { max-width:760px; margin:0 auto 14px; background:#111b21; border:1px solid #222d34; border-radius:14px; padding:18px; }',
  'h1 { font-size:19px; margin:0 0 4px; } h2 { font-size:15px; margin:0 0 8px; }',
  '.muted { color:#8696a0; font-size:13px; line-height:1.6; }',
  'input, textarea { width:100%; padding:10px 12px; margin:6px 0; border-radius:8px; border:1px solid #2a3942; background:#0b141a; color:#e9edef; font-size:14px; font-family:inherit; box-sizing:border-box; }',
  'textarea { resize:vertical; min-height:70px; }',
  'button { background:#00a884; border:0; color:#fff; padding:10px 16px; border-radius:8px; font-size:14px; cursor:pointer; margin-top:4px; }',
  'button.sec { background:#202c33; color:#e9edef; } button.danger { background:#b3283c; }',
  '.row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }',
  '.rule { border:1px solid #2a3942; border-radius:10px; padding:10px 12px; margin:8px 0; background:#0b141a; }',
  '.rule textarea { min-height:60px; font-size:13px; }',
  'table { width:100%; border-collapse:collapse; font-size:12.5px; }',
  'td { padding:6px 8px; border-bottom:1px solid #1b262d; word-break:break-word; }',
  '#out { margin-top:6px; font-size:13px; color:#25d366; min-height:18px; }',
  '.bar { height:8px; background:#202c33; border-radius:999px; overflow:hidden; margin-top:8px; }',
  '.bar span { display:block; height:100%; background:#00a884; width:0; transition:width .3s; }',
  '</style></head><body>',
  '<div class="card"><h1>&#129504; MMSK v1.14 Tools</h1>',
  '<div class="muted">Smart FAQ chatbot + Google review request + PWA. Ei page ta dashboard er sathe ek-i server e chole (index.js untouched). API key set thakle niche dite hobe (ekbar dile browser e save thakbe).</div>',
  '<input id="key" placeholder="API key (Render e API_KEY set thakle)" style="margin-top:10px;">',
  '<div id="out"></div></div>',

  '<div class="card"><h2>&#11088; Google Review Request</h2>',
  '<div class="muted">Step 1: apnar shop er Google review/maps link ekhane paste kore Save korun. Step 2: customer number diye review request pathan, othoba sob active customer ke ek sathe pathan (1.7 sec gap e, STOP kora customer skip hobe).</div>',
  '<input id="rlink" placeholder="Google review link (https://...)">',
  '<div class="row"><button onclick="saveLink()">Save link</button></div>',
  '<input id="rnum" placeholder="Customer number (e.g. 9876543210) - khali rakle bulk cholbe na">',
  '<div class="row"><button onclick="sendOne()">&#11088; Ei customer ke pathao</button><button class="sec" onclick="sendBulk()">Sob active customer ke pathao</button><button class="sec" onclick="loadAll()">Refresh</button></div>',
  '<div class="muted" id="rprog"></div><div class="bar" id="rbar" style="display:none;"><span id="rbarfill"></span></div></div>',

  '<div class="card"><h2>&#129302; Smart FAQ Chatbot Rules</h2>',
  '<div class="muted">Customer je question e ei keyword gulo match korbe (puro word hisebe), tar sathe sathe ei answer jabe - menu er bodole. Answer e variable chole: {{customer_name}}, {{shop_address}}, {{shop_time}}, {{location}}, {{video_call_rules}}. Rule OFF korle oi rule ar fire hobe na. Menu option (1/2/3/4) sob somoy FAQ er age check hoy.</div>',
  '<div id="rules"></div>',
  '<div class="row"><button onclick="addRule()">+ Notun rule</button><button onclick="saveFaq()">Save FAQ rules</button><button class="sec" onclick="loadAll()">Reload</button></div>',
  '<input id="testq" placeholder="Test: ekta customer question likhun (e.g. dam koto?)">',
  '<div class="row"><button class="sec" onclick="testFaq()">Match test</button></div>',
  '<div class="muted" id="testout"></div></div>',

  '<div class="card"><h2>&#128220; Recent FAQ activity</h2><div class="muted">auto = uttor pathano hoyeche; menu_suppressed = customer FAQ korse tai menu bad deya hoyeche.</div>',
  '<div id="hits"><div class="muted">Loading...</div></div></div>',

  '<div class="card"><div class="muted">&#128241; <b>PWA:</b> dashboard ta ekhon phone e app er moto install kora jay. Chrome/Android: menu &#8594; "Add to Home screen". iPhone: Share &#8594; "Add to Home Screen". &#9881;&#65039; floating button diye bar bar ei page e asha jabe.</div></div>',

  '<script>',
  'var rules = [];',
  'function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}',
  'function out(m, isErr){var el=document.getElementById("out");el.textContent=m;el.style.color=isErr?"#f15c6d":"#25d366";}',
  'function key(){var k=document.getElementById("key").value.trim();try{localStorage.setItem("v14_key",k);}catch(e){}return k;}',
  '(function(){var saved="";try{saved=localStorage.getItem("v14_key")||"";}catch(e){}if(saved)document.getElementById("key").value=saved;})();',
  'function headers(){return {"Content-Type":"application/json","x-api-key":key()};}',
  'async function api(path, opts){opts=opts||{};opts.headers=headers();var r=await fetch(path,opts);var j=null;try{j=await r.json();}catch(e){}if(!r.ok||!j||j.ok===false){throw new Error((j&&j.error)||("HTTP "+r.status));}return j;}',
  'async function loadAll(){try{var j=await api("/v14/settings");document.getElementById("rlink").value=j.reviewLink||"";rules=j.faq||[];renderRules();renderHits(j.faqHits||[]);out("Loaded: "+rules.length+" FAQ rules");}catch(e){out("Load failed: "+e.message,true);}}',
  'async function saveLink(){try{await api("/v14/settings",{method:"POST",body:JSON.stringify({reviewLink:document.getElementById("rlink").value.trim()})});out("Review link save hoyeche");}catch(e){out("Save failed: "+e.message,true);}}',
  'async function sendOne(){var n=document.getElementById("rnum").value.trim();if(!n){out("Age customer number din",true);return;}try{var j=await api("/v14/review/send",{method:"POST",body:JSON.stringify({number:n})});out("Review request pathano hoyeche -> "+j.number);}catch(e){out("Pathano hoy nai: "+e.message,true);}}',
  'var pollTimer=null;',
  'async function sendBulk(){if(!confirm("Sob active (STOP na-kora) customer ke Google review request pathabe. Continue?"))return;try{await api("/v14/review/bulk",{method:"POST",body:JSON.stringify({})});out("Bulk review shuru holo");if(pollTimer)clearInterval(pollTimer);pollTimer=setInterval(pollJob,1500);pollJob();}catch(e){out("Bulk start hoy nai: "+e.message,true);}}',
  'async function pollJob(){try{var r=await fetch("/v14/review/job",{headers:headers()});var j=await r.json();var job=j.job||{};var done=job.sent+job.failed;var pct=job.total?Math.round(done/job.total*100):0;document.getElementById("rprog").textContent="Cholche: "+job.sent+" pathano / "+job.failed+" fail / "+job.total+" total"+(job.done?" (sesh)":"");document.getElementById("rbar").style.display="block";document.getElementById("rbarfill").style.width=pct+"%";if(job.done&&pollTimer){clearInterval(pollTimer);pollTimer=null;}}catch(e){}}',
  'function renderRules(){var wrap=document.getElementById("rules");if(!rules.length){wrap.innerHTML="<div class=\'muted\'>Kono rule nai. + Notun rule chapun.</div>";return;}var html="";for(var i=0;i<rules.length;i++){var r=rules[i];html+=\'<div class="rule"><div class="row" style="justify-content:space-between;"><b style="font-size:12.5px;">\'+esc(r.id)+\'</b><label style="font-size:12px;"><input type="checkbox" class="r-on" \'+(r.enabled!==false?"checked":"")+\' /> ON</label></div>\';html+=\'<input class="r-kw" value="\'+esc((r.keywords||[]).join(", "))+\'" placeholder="Keywords (comma separated)">\';html+=\'<textarea class="r-ans" placeholder="Auto answer">\'+esc(r.answer||"")+\'</textarea>\';html+=\'<button class="danger" onclick="delRule(\'+i+\')">Delete</button></div>\';}wrap.innerHTML=html;}',
  'function addRule(){rules.push({id:"faq-custom-"+Date.now().toString(36),keywords:[],answer:"",enabled:true});renderRules();}',
  'function delRule(i){rules.splice(i,1);renderRules();}',
  'async function saveFaq(){try{var nodes=document.querySelectorAll("#rules .rule");var payload=[];for(var i=0;i<nodes.length;i++){var node=nodes[i];var src=rules[i]||{};payload.push({id:src.id,keywords:node.querySelector(".r-kw").value,answer:node.querySelector(".r-ans").value,enabled:node.querySelector(".r-on").checked});}var j=await api("/v14/faq",{method:"POST",body:JSON.stringify({faq:payload})});rules=j.faq||[];renderRules();out("FAQ rules save hoyeche ("+rules.length+")");}catch(e){out("Save failed: "+e.message,true);}}',
  'async function testFaq(){var t=document.getElementById("testq").value.trim();if(!t)return;try{var j=await api("/v14/faq/test",{method:"POST",body:JSON.stringify({text:t})});document.getElementById("testout").textContent=j.matched?("Match: "+j.matched.id):"Kono rule match hoy nai (menu jabe)";}catch(e){document.getElementById("testout").textContent="Test failed: "+e.message;}}',
  'function renderHits(hits){var wrap=document.getElementById("hits");if(!hits||!hits.length){wrap.innerHTML=\'<div class="muted">Ekhono kono FAQ activity nai.</div>\';return;}var html="<table>";for(var i=0;i<hits.length;i++){var h=hits[i];html+="<tr><td>"+esc(h.time||"")+"</td><td>"+esc(h.number||"")+"</td><td>"+esc(h.ruleId||"")+"</td><td>"+esc(h.via||"")+"</td></tr>";}wrap.innerHTML=html+"</table>";}',
  'loadAll();',
  '</script></body></html>',
].join('\n');

// ---------------- boot ----------------
patchExpress();
patchBaileys();
setInterval(() => {
  const now = Date.now();
  faqPending.forEach((pending, key) => { if (now - pending.at > FAQ_PENDING_TTL_MS * 3) faqPending.delete(key); });
  lastOutgoing.forEach((at, key) => { if (now - at > 3600000) lastOutgoing.delete(key); });
}, 30000);
console.log('[V14] feature layer ready (FAQ chatbot, review request, PWA)');
