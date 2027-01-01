'use strict';
/**
 * MMSK v1.16.0 convenience layer (loaded BEFORE v14.js)
 * --------------------------------------------------------------
 * Loaded via package.json:  node --require ./v16.js --require ./v14.js index.js
 *
 * Purpose: the shop owner should NEVER have to open Render settings or
 * redeploy just to add the Z.ai (GLM) API key for the chatbot.
 *
 * What it does BEFORE v14.js loads:
 *   1. If v14-zai-key.json exists (a key pasted on the /v14 page), its
 *      key is copied into process.env.ZAI_API_KEY so v14.js's Z AI
 *      chatbot picks it up automatically at boot. A ZAI_API_KEY set on
 *      Render still wins (permanent option).
 *   2. Seeds v14-ai-kb.json ONCE from the owner's EXISTING manual
 *      replies already saved in store.json chats (in -> out pairs), so
 *      the AI starts trained from history without waiting for new
 *      replies. Previously learned pairs are never lost or duplicated.
 *
 * What it adds at runtime (small express patch, index.js untouched):
 *   - POST /v16/key      paste/save the Z.ai key (validated first with a
 *                        real free glm-4.5-flash ping, so a bad key can
 *                        never waste a restart)
 *   - GET  /v16/status   key present? masked? restart pending? KB size
 *   - POST /v16/restart  one-click service restart after saving a key.
 *                        Render restarts the service automatically and
 *                        the WhatsApp session stays on disk - NO QR
 *                        re-scan, AI is active when the page returns.
 *   - A "Z.ai API Key" card injected into the /v14 tools page.
 *
 * store.json / v14-settings.json / index.js / v14.js are never modified.
 */

const path = require('path');
const fs = require('fs');

const ROOT = process.cwd();
const API_KEY = String(process.env.API_KEY || '');
const STORE_FILE = process.env.STORE_FILE || path.join(ROOT, 'store.json');
const SETTINGS_FILE = process.env.V14_SETTINGS_FILE || path.join(ROOT, 'v14-settings.json');
const AI_KB_FILE = process.env.V14_AI_KB_FILE || path.join(ROOT, 'v14-ai-kb.json');
const KEY_FILE = process.env.V16_KEY_FILE || path.join(ROOT, 'v14-zai-key.json');
const AI_PAIRS_MAX = 400;

// mirror v14.js filters so only REAL owner replies become training data
const STOP_RE = /^\s*(stop|unsubscribe|unsub|block)\s*[!.,]*\s*$/i;
const START_RE = /^\s*(start|subscribe|resubscribe|resub)\s*[!.,]*\s*$/i;
const BUSY_TEMPLATE_RE = /\u20b9|rs\.?\s*\d|inr\b|find attached|dear\s+'|eazypay|upi\b|payment link|bill\s*no/i;

function nowIso() {
  return new Date().toISOString();
}

function readStoreJson() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

console.log('[V16] convenience layer loading (v1.16.0)');

// ---------------- 1) dashboard-pasted key -> ZAI_API_KEY ----------------
const envAtBoot = String(process.env.ZAI_API_KEY || '').trim();
let fileKeyAtBoot = '';
try {
  const raw = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
  fileKeyAtBoot = String((raw && raw.apiKey) || '').trim();
} catch (e) { /* no key file yet */ }

if (!envAtBoot && fileKeyAtBoot) {
  process.env.ZAI_API_KEY = fileKeyAtBoot;
  console.log('[V16] Z.ai key loaded from v14-zai-key.json (dashboard-pasted) - Z AI active this boot');
} else if (envAtBoot) {
  console.log('[V16] ZAI_API_KEY comes from Render env (wins over any pasted key)');
}

function currentFileKey() {
  try {
    return String((JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')).apiKey) || '').trim();
  } catch (e) {
    return '';
  }
}

function maskedOf(key) {
  return key ? '****' + key.slice(-4) : '';
}

// ---------------- 2) seed the AI KB from chat history ----------------
let kbSeedResult = { added: 0, total: 0 };

function seedKbFromStoreHistory() {
  try {
    let existing = [];
    try {
      const raw = JSON.parse(fs.readFileSync(AI_KB_FILE, 'utf8'));
      existing = Array.isArray(raw && raw.pairs)
        ? raw.pairs.filter((p) => p && typeof p.q === 'string' && typeof p.a === 'string')
        : [];
    } catch (e) { /* fresh install */ }

    const seen = new Set(existing.map((p) => (p.q + '|' + p.a).toLowerCase()));

    // FAQ answers are automated texts - never treat them as owner replies
    const faqAnswers = new Set();
    try {
      const s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      (Array.isArray(s && s.faq) ? s.faq : []).forEach((rule) => {
        if (rule && rule.answer) faqAnswers.add(String(rule.answer).replace(/\s+/g, ' ').trim().slice(0, 200));
      });
    } catch (e) { /* no settings file yet */ }

    const store = readStoreJson();
    const chats = (store && store.chats) || {};
    const auto = (store && store.autoReply) || {};
    const menuTitle = String(auto.menuTitle || 'AUTO REPLY MENU');
    const room = Math.max(0, AI_PAIRS_MAX - existing.length);
    const add = [];

    Object.keys(chats).forEach((numKey) => {
      const msgs = chats[numKey];
      if (!Array.isArray(msgs) || msgs.length < 2) return;
      for (let i = 0; i < msgs.length - 1 && add.length < room; i++) {
        const inMsg = msgs[i];
        const outMsg = msgs[i + 1];
        if (!inMsg || !outMsg || inMsg.dir !== 'in' || outMsg.dir !== 'out') continue;
        const q = String(inMsg.text || '').trim();
        const a = String(outMsg.text || '').trim();
        if (q.length < 2 || q.length > 500 || a.length < 2 || a.length > 1000) continue;
        if (/^\[.*\]$/.test(a)) continue;                            // [photo] / [PDF ...]
        if (STOP_RE.test(q) || START_RE.test(q)) continue;
        if (/^\s*[0-9]+\s*$/.test(q)) continue;                      // menu digits
        if (BUSY_TEMPLATE_RE.test(q) || BUSY_TEMPLATE_RE.test(a)) continue; // bills/payments
        if (a.indexOf(menuTitle) !== -1) continue;                   // auto menu
        if (faqAnswers.has(a.replace(/\s+/g, ' ').trim().slice(0, 200))) continue; // FAQ auto answers
        if (/google review/i.test(a)) continue;
        if (/confirm kore janaben/i.test(a)) continue;               // AI fallback text
        if (/saree\s*kuthir/i.test(a) && a.length > 60) continue;    // marketing/template style
        const sig = (q + '|' + a).toLowerCase();
        if (seen.has(sig)) continue;
        seen.add(sig);
        add.push({ q: q, a: a, t: String(outMsg.time || inMsg.time || nowIso()), number: numKey });
      }
    });

    if (add.length) {
      // newest chat pairs first (same spirit as v14's addKbPair unshift),
      // then the previously learned pairs, capped at the KB limit
      const merged = existing.concat(add.reverse()).slice(0, AI_PAIRS_MAX);
      fs.writeFileSync(AI_KB_FILE, JSON.stringify({ pairs: merged, savedAt: nowIso() }, null, 2));
      kbSeedResult.added = add.length;
      console.log('[V16] AI KB seeded from chat history: +' + add.length + ' owner-reply pairs (total ' + merged.length + ')');
    }
    kbSeedResult.total = existing.length + kbSeedResult.added;
  } catch (e) {
    console.error('[V16] KB seed failed: ' + (e && e.message));
  }
}

seedKbFromStoreHistory();

// ---------------- key validation (real free ping before saving) ----------------
async function validateZaiKey(key) {
  const base = String(process.env.ZAI_BASE_URL || 'https://api.z.ai/api/paas/v4').trim().replace(/\/+$/, '');
  const model = String(process.env.ZAI_MODEL || 'glm-4.5-flash').trim();
  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model: model,
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 1,
      thinking: { type: 'disabled' },
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 401 || res.status === 403) {
    return { ok: false, error: 'Z.ai key reject korlo (HTTP ' + res.status + '). Key ta puro copy hoche to? z.ai/manage-apikey/apikey-list theke abar copy korun.' };
  }
  if (res.status === 429) return { ok: true }; // free model busy - key itself is valid
  if (!res.ok) {
    return { ok: true, warning: 'Z.ai test call HTTP ' + res.status + ' dile save korlam - /v14 page er AI test box diye check korun' };
  }
  return { ok: true };
}

// ---------------- express patch (routes + /v14 card injection) ----------------
function requireV16Key(req, res, next) {
  if (!API_KEY) return next();
  const key = req.get('x-api-key') || String(req.query.key || '');
  if (key && key === API_KEY) return next();
  return res.status(401).json({ ok: false, error: 'INVALID_KEY' });
}

function statusPayload() {
  const file = currentFileKey();
  const fileChanged = file !== fileKeyAtBoot;
  const restartNeeded = fileChanged && (file ? !envAtBoot : Boolean(fileKeyAtBoot));
  let kbCount = 0;
  try {
    const raw = JSON.parse(fs.readFileSync(AI_KB_FILE, 'utf8'));
    kbCount = Array.isArray(raw && raw.pairs) ? raw.pairs.length : 0;
  } catch (e) { /* none yet */ }
  return {
    ok: true,
    keyPresent: Boolean(envAtBoot || file),
    masked: maskedOf(envAtBoot || file),
    keySource: envAtBoot ? 'env' : (file ? 'file' : 'none'),
    restartNeeded: restartNeeded,
    kbCount: kbCount,
    kbSeeded: kbSeedResult.added,
    model: String(process.env.ZAI_MODEL || 'glm-4.5-flash').trim(),
  };
}

const KEYBOX_CARD = [
  '<div class="card"><h2>&#128273; Z.ai API Key - ekhane paste korun (Render e dhukar DORKAR NEI)</h2>',
  '<div class="muted">Step 1: <b>z.ai/model-api</b> te free account khulun (email + password, credit card lagbe na). Step 2: <b>z.ai/manage-apikey/apikey-list</b> e "Create API Key" chapun -> puro key copy korun (GLM-4.5-Flash 100% free tier). Step 3: niche paste kore <b>Save key</b> chapun - ami age ekta free test call kore key ta check kore nei. Step 4: <b>Restart</b> chapun - service 1 minute e abar up asbe, WhatsApp session disk e save ache tai <b>QR scan lagbe NA</b>, ar AI sathe sathe active hoye jabe.</div>',
  '<div id="keystat" class="muted" style="margin:8px 0;">Loading...</div>',
  '<input id="zaikey" placeholder="Apnar Z.ai API key ekhane paste korun">',
  '<div class="row"><button onclick="saveApiKey()">Save key</button><button class="sec" onclick="clearApiKey()">Key muchhe felun</button><button class="danger" onclick="restartServer()">Restart (save er por ekbar)</button></div>',
  '<div class="muted" style="margin-top:6px;">Key ta server er v14-zai-key.json file e save hoy (repo/GitHub e jay na). Render re-deploy hole file muche gele abar paste + Restart korlei hobe. Permanent rakhte chaile Render Environment e ZAI_API_KEY o rekhe dite paren (env priority pabe).</div>',
  '</div>',
].join('\n');

const KEYBOX_JS = [
  'async function saveApiKey(){var k=document.getElementById("zaikey").value.trim();if(!k){out("Age key paste korun",true);return;}out("Key check korchi... (free test call)");try{var j=await api("/v16/key",{method:"POST",body:JSON.stringify({apiKey:k})});document.getElementById("zaikey").value="";out("Key save hoyeche ("+(j.masked||"")+")"+(j.warning?" - note: "+j.warning:"")+". Ekhon Restart chapun - 1 minute por AI active.");loadKeyStat();}catch(e){out("Key save hoy nai: "+e.message,true);}}',
  'async function clearApiKey(){if(!confirm("Saved key muchhe felbe? (Render env e ZAI_API_KEY thakle seta cholbe)"))return;try{var j=await api("/v16/key",{method:"POST",body:JSON.stringify({clear:true})});out("Key muchhe geche."+(j.restartNeeded?" Restart korle AI OFF hobe.":""));loadKeyStat();}catch(e){out("Clear fail: "+e.message,true);}}',
  'async function restartServer(){if(!confirm("Service restart hobe (1-2 minute downtime). WhatsApp session disk e save ache - QR scan lagbe na. Continue?"))return;out("Restart hocche... 1 minute por ei page reload korun.");try{await api("/v16/restart",{method:"POST",body:"{}"});}catch(e){}}',
  'async function loadKeyStat(){var el=document.getElementById("keystat");try{var j=await api("/v16/status");var line=j.keyPresent?("Key: SET ("+j.masked+", "+j.keySource+")"):"Key: nei - upore paste korun";if(j.keyPresent&&j.restartNeeded)line+=" - <b style=\'color:#f15c6d\'>RESTART BAKI</b> (Restart button chapun)";else if(j.keyPresent)line+=" - ACTIVE";el.innerHTML="<b>"+line+"</b> | Model: "+esc(j.model||"")+" | AI KB: "+(j.kbCount||0)+" pairs"+(j.kbSeeded?(" (history-seed: +"+j.kbSeeded+")"):"");}catch(e){el.textContent="Status load fail: "+e.message;}}',
  'loadKeyStat();',
].join('\n');

function installV16Routes(app) {
  app.get('/v16/status', requireV16Key, (req, res) => res.json(statusPayload()));

  app.post('/v16/key', requireV16Key, async (req, res) => {
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    if (body.clear === true) {
      try {
        fs.writeFileSync(KEY_FILE, JSON.stringify({ apiKey: '', masked: '', savedAt: nowIso() }, null, 2));
      } catch (e) {
        return res.status(500).json({ ok: false, error: 'SAVE_FAILED', detail: String((e && e.message) || e) });
      }
      console.log('[V16] pasted key cleared');
      return res.json({ ok: true, keyPresent: Boolean(envAtBoot), restartNeeded: Boolean(fileKeyAtBoot) });
    }
    const key = String(body.apiKey || body.key || '').trim();
    if (!key) return res.status(400).json({ ok: false, error: 'MISSING_KEY' });
    if (key.length < 20 || key.length > 200 || /\s/.test(key)) {
      return res.status(400).json({ ok: false, error: 'INVALID_KEY', detail: 'Key ta thik dekhacche na. z.ai/manage-apikey/apikey-list theke PURO key abar copy kore paste korun (spacio chara).' });
    }
    let validation;
    try {
      validation = await validateZaiKey(key);
    } catch (e) {
      validation = { ok: true, warning: 'test call fail hoyeche (' + String((e && e.message) || e).slice(0, 100) + ') - save korlam, Restart er por AI test box diye check korun' };
    }
    if (!validation.ok) return res.status(400).json({ ok: false, error: 'KEY_REJECTED', detail: validation.error });
    try {
      fs.writeFileSync(KEY_FILE, JSON.stringify({ apiKey: key, masked: maskedOf(key), savedAt: nowIso() }, null, 2));
    } catch (e) {
      return res.status(500).json({ ok: false, error: 'SAVE_FAILED', detail: String((e && e.message) || e) });
    }
    console.log('[V16] Z.ai key saved from dashboard (' + maskedOf(key) + '), restart pending');
    res.json({ ok: true, keyPresent: true, masked: maskedOf(key), restartNeeded: !envAtBoot && currentFileKey() !== fileKeyAtBoot, warning: validation.warning || undefined });
  });

  app.post('/v16/restart', requireV16Key, (req, res) => {
    res.json({ ok: true, note: 'Restarting now. The site comes back in about a minute; the WhatsApp session stays saved on disk (no QR re-scan).' });
    console.log('[V16] restart requested - exiting so the platform restarts the service');
    setTimeout(() => process.exit(0), 800);
  });

  // Inject the key card into the /v14 tools page. v14.js installed its
  // /v14 route before this layer enhanced the app, so wrap its handler
  // and post-process the HTML string it sends.
  try {
    const stack = app._router && app._router.stack;
    if (Array.isArray(stack)) {
      for (const layer of stack) {
        const route = layer && layer.route;
        if (route && route.path === '/v14' && route.methods && route.methods.get && Array.isArray(route.stack) && route.stack.length) {
          const origHandle = route.stack[route.stack.length - 1].handle;
          route.stack[route.stack.length - 1].handle = function (req, res, next) {
            const origSend = res.send.bind(res);
            res.send = function (body) {
              try {
                if (typeof body === 'string' && body.indexOf('</body>') !== -1 && body.indexOf('id="zaikey"') === -1) {
                  body = body
                    .replace('<div class="card"><h2>&#11088; Google Review Request</h2>', KEYBOX_CARD + '\n<div class="card"><h2>&#11088; Google Review Request</h2>')
                    .replace('</script></body></html>', KEYBOX_JS + '\n</script></body></html>');
                }
              } catch (e) { /* never break the tools page */ }
              return origSend(body);
            };
            return origHandle.call(this, req, res, next);
          };
          console.log('[V16] Z.ai key card injected into the /v14 tools page');
          break;
        }
      }
    }
  } catch (e) {
    console.warn('[V16] /v14 injection failed: ' + (e && e.message));
  }
  console.log('[V16] routes ready: /v16/status, /v16/key, /v16/restart');
}

function patchExpress() {
  try {
    const express = require('express');
    if (typeof express !== 'function') {
      console.warn('[V16] express export is not a function - routes skipped');
      return;
    }
    const orig = express;
    function patchedExpress() {
      const app = orig.apply(this, arguments);
      try {
        const origListen = app.listen;
        app.listen = function () {
          try { installV16Routes(app); } catch (e) { console.error('[V16] route install failed: ' + (e && e.message)); }
          return origListen.apply(this, arguments);
        };
      } catch (e) { console.error('[V16] enhance failed: ' + (e && e.message)); }
      return app;
    }
    Object.keys(orig).forEach((key) => { try { patchedExpress[key] = orig[key]; } catch (e) { /* keep going */ } });
    try { Object.setPrototypeOf(patchedExpress, orig); } catch (e) { /* optional */ }
    const resolved = require.resolve('express');
    if (require.cache[resolved]) require.cache[resolved].exports = patchedExpress;
    console.log('[V16] express patched (v1.16.0 layer active)');
  } catch (e) {
    console.error('[V16] express patch failed: ' + (e && e.message));
  }
}

patchExpress();
console.log('[V16] convenience layer ready (v1.16.0): dashboard key paste + one-click restart + AI KB history seed');
