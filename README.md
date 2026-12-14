# WhatsApp ⇄ BUSY SMS Bridge

Customers get an automatic **WhatsApp** message when you save/print a bill in **BUSY Accounting Software** — using BUSY's own SMS configuration, with **no paid SMS gateway needed**.

BUSY thinks it is calling a normal SMS gateway. This app receives that HTTP request and delivers the message over WhatsApp through a WhatsApp Web (QR) login running on Render.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/backbenchergg-ai/whatsapp-busy-sms-bridge)

## How it works

```
BUSY bill (SMS enabled)
        |  HTTP GET
        v
https://your-app.onrender.com/send?mobile=MOB&message=MSG
        |
        v
This app (Node.js + Baileys, WhatsApp Web session)
        |
        v
Customer's WhatsApp  ->  1) bill details (stylish frame)  2) thank-you template + community link
```

- **MOB** and **MSG** are BUSY's own placeholders — BUSY replaces them with the customer number and the message text.
- From **v1.3.0** every BUSY request delivers **two messages**: first BUSY's own bill-details text wrapped in a stylish frame (date/amount auto-bolded), then the built-in **stylish thank-you message** with your community link right after. Set `FORCE_DEFAULT_MESSAGE=false` to send only BUSY's text without the template.
- If an old `DEFAULT_MESSAGE` env var exists on Render, **delete** it — since v1.2.2 the template lives in the code, env vars are no longer used.

## Features

- WhatsApp login by QR code from a web dashboard (no server terminal needed)
- Works with BUSY SMS API config (`MOB` / `MSG` placeholders)
- Understands all common parameter aliases: `mobile`, `mob`, `number`, `phone`, `to` and `message`, `msg`, `text`, `sms`
- Optional `API_KEY` protection so nobody else can use your gateway
- Queues messages and delivers them automatically once WhatsApp connects
- **BUSY activity log** — see on the dashboard whether BUSY requests are arriving (time, number, message, sent/queued/failed)
- **Customer replies** — incoming WhatsApp messages appear in the dashboard "Replies" tab; reply with text or photo directly from the dashboard
- **Broadcast** — send a message (text + photo) to ALL customers in one click, with live progress
- **Photos** — send images via `/send?...&image=URL`, dashboard replies and broadcast (URL or file upload)
- **STOP / START unsubscribe** — customer replies `STOP` (or `UNSUBSCRIBE`) → auto unsubscribed + confirmation message; BUSY messages, queue and broadcast skip them. Reply `START` (or `SUBSCRIBE`) → back on the list. Dashboard shows the unsubscribed list with manual resubscribe buttons.
- Self-ping keep-alive to reduce Render free-tier sleep
- Stylish two-message flow fixed in the code (v1.3.0): bill details first, then the thank-you template; `FORCE_DEFAULT_MESSAGE` is **on by default** (set `false` to turn the template off). Dashboard test messages keep their own text.

> Logs, chats and the customer list are kept in memory + `store.json` inside the container. Render **redeploys** wipe them (the customer list rebuilds automatically from new bills and replies).

## Deploy on Render (free)

1. Go to https://dashboard.render.com → **New → Web Service**.
2. Connect your GitHub account and select this repo (or use the **Deploy to Render** button above).
3. Settings:
   - Runtime: **Node**
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Plan: Free
4. Add environment variables (table below) — especially `COUNTRY_CODE`.
5. Click **Create Web Service** and wait for the build to finish.

## Login WhatsApp (one time per deploy/restart)

1. Open `https://your-app.onrender.com/` in a browser.
2. On your phone: WhatsApp → Settings → **Linked devices** → **Link a device**.
3. Scan the QR shown on the dashboard. Status turns green **Connected** and shows your number.

> The session is stored in the `auth/` folder inside the container. Render **redeploys/restarts** wipe it, so you may need to scan again after a deploy. The built-in self-ping (`KEEP_ALIVE=true`) keeps the free service awake between requests; for guaranteed 24/7 uptime use a paid plan or attach a persistent disk to `auth/`.

## Configure BUSY

1. BUSY → **Administration → Configuration → SMS Configuration** (name varies slightly by version).
2. Choose the **HTTP / API based (custom URL)** option.
3. Gateway URL:

Option A — stylish built-in message (recommended):

```
https://YOUR-APP.onrender.com/send?mobile=MOB
```

Option B — BUSY sends its own text:

```
https://YOUR-APP.onrender.com/send?mobile=MOB&message=MSG
```

With `API_KEY` protection enabled, add `&key=YOUR_API_KEY` to either URL.

4. Save. Then save/print an invoice with the SMS option enabled — the customer gets it on WhatsApp.

> **Two messages per bill (v1.3.0):** with `message=MSG` the customer first gets BUSY's bill details in a stylish frame, then the stylish thank-you template below right after. Without `message=` only the thank-you template goes out. Keep `FORCE_DEFAULT_MESSAGE` = `true` (or unset — default is on); set it to `false` only if you do NOT want the template after BUSY's text.

Notes for BUSY:

- If your BUSY version shows different placeholder names (for example `##Mobile##` / `##Message##`), use exactly what it shows — this server accepts all common aliases.
- BUSY limits SMS length to 160 characters by default; increase that value in the same SMS Configuration screen (e.g. 999) so the full message goes out.

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `COUNTRY_CODE` | `91` | Prefix for 10-digit customer numbers. India = `91`, Bangladesh = `880`. Numbers starting with `+` or with country code already included are used as-is. |
| `API_KEY` | *(empty)* | If set, `/send` requires `&key=...` (or `x-api-key` header). Recommended. |
| `DEFAULT_MESSAGE` | *(removed in v1.2.2)* | No longer used — the exact template is built into the code. **Delete this env var on Render if it exists.** |
| `FORCE_DEFAULT_MESSAGE` | `true` (v1.3.0) | On by default: after BUSY's own bill-details message, the built-in stylish thank-you template is sent as a second message. Set `false` to send only BUSY's MSG text. Dashboard test messages keep their own text. |
| `KEEP_ALIVE` | `true` | Self-ping every 10 minutes to avoid Render free-tier sleep. |
| `SESSION_DIR` | `./auth` | WhatsApp session folder. |
| `LOG_LEVEL` | `warn` | Baileys log level (`info` for more detail). |

BUSY's own bill-details message (MSG) goes out FIRST, wrapped like this (date and amount bolded automatically when detected):

```
🧾 *MA MANASHA SAREE KUTHIR* 🧾
━━━━━━━━━━━━━━━━━━

Dear Customer, dated *14-12-2026* for *Rs. 1890.00* has been generated. If there is a rejection of a product, you can change it within 100 days. - MA MANASHA SAREE KUTHIR

━━━━━━━━━━━━━━━━━━
```

Then the stylish thank-you template goes right after (WhatsApp shows *bold* and _italic_):

```
🛍️ *MA MANASHA SAREE KUTHIR* 🛍️

✨ *Thank You for Shopping!* ✨
_Your happiness is our priority_ 💖

━━━━━━━━━━━━━━━━━━
📢 *JOIN OUR COMMUNITY*
👉 Daily Updates • New Arrivals • Offers
🔗 https://chat.whatsapp.com/BSeCjchtIrn5KcDy7JszhQ?s=cl&p=a&iam=2
```

## STOP / START unsubscribe

Customers control their own messages — no dashboard action needed:

| Customer replies | Result |
|---|---|
| `STOP`, `UNSUBSCRIBE`, `UNSUB`, `BLOCK` | Unsubscribed + stylish confirmation. BUSY bills, queued messages and broadcast no longer reach them. |
| `START`, `SUBSCRIBE`, `RESUBSCRIBE` | Subscribed again + welcome-back message. |

- Matching is case-insensitive and the reply must be just the keyword (e.g. `STOP` or `stop!`).
- The dashboard **Broadcast** tab shows the unsubscribed list and a **Resubscribe** button for manual re-adding.
- Logs tab shows `unsubscribed` / `resubscribed` / `skipped (UNSUBSCRIBED)` entries.

## Quick test (browser)

```
https://YOUR-APP.onrender.com/send?mobile=9876543210
```

Leave `message` empty to send only the thank-you template, or pass your own text to see the full BUSY flow (your text in a stylish frame + the template after it):

```
https://YOUR-APP.onrender.com/send?mobile=9876543210&message=Hello%20from%20my%20shop
```

## Endpoints

| Path | Purpose |
|---|---|
| `/` | Dashboard: QR login, BUSY logs, customer replies, broadcast |
| `/send?mobile=..&message=..` | Gateway endpoint for BUSY (GET/POST). Optional `&image=URL` sends a photo with the message as caption |
| `/logs` | Recent BUSY/manual send activity (JSON) |
| `/chats` | Customer contacts + last 100 messages per chat (JSON) |
| `/chats/read` | POST `{number}` — mark that chat as read |
| `/reply` | POST `{mobile, message, imageBase64?, imageUrl?}` — reply to one customer from the dashboard |
| `/broadcast` | POST `{message, imageUrl?, imageBase64?, numbers?}` — send to ALL customers (background job). STOP-koro customers are skipped automatically |
| `/broadcast/status` | Broadcast progress + customer / unsubscribed counters |
| `/unsub` | List of unsubscribed customers (JSON) |
| `/unsub/remove` | POST `{number}` — manually resubscribe a customer |
| `/check?mobile=..` | Check whether a number is registered on WhatsApp |
| `/status` | JSON connection status (includes `customers`, `unsubscribed` and `unread` counters) |
| `/qr` | JSON + QR image for login |
| `/media/..` | Photos customers sent you (downloaded by the app) |
| `/ping` | Health check |

## Important notes

- This uses WhatsApp through an unofficial library (Baileys). Automation is against WhatsApp's Terms of Service — use a dedicated business number, keep volume low, at your own risk.
- The customer's number must have WhatsApp installed.
- Never share or commit the `auth/` folder — it contains your WhatsApp session.

## Run locally

```bash
git clone https://github.com/backbenchergg-ai/whatsapp-busy-sms-bridge
cd whatsapp-busy-sms-bridge
npm install
node index.js
# open http://localhost:3000
```

## বাংলা দ্রুত গাইড

1. Render.com এ গিয়ে **New → Web Service** → GitHub repo সিলেক্ট করুন।
2. Build: `npm install`, Start: `npm start`, Plan: Free।
3. Environment-এ `COUNTRY_CODE` দিন (ভারত = `91`, বাংলাদেশ = `880`), চাইলে `API_KEY`-ও। পুরনো `DEFAULT_MESSAGE` env var থাকলে **Delete** করুন — v1.3.0 থেকে BUSY রিকোয়েস্টে দুটো মেসেজ যায়: আগে বিল ডিটেইলস (স্টাইলিশ ফ্রেমে), পরে স্টাইলিশ টেমপ্লেট (`FORCE_DEFAULT_MESSAGE` = `true`)।
4. Deploy শেষে সাইট লিংক খুলুন → ফোনে WhatsApp → **Linked devices** → QR স্ক্যান করুন।
5. BUSY → **Administration → Configuration → SMS Configuration**-এ Gateway URL দিন:
   `https://আপনার-অ্যাপ.onrender.com/send?mobile=MOB&message=MSG`
6. বিল সেভ/প্রিন্ট করলেই কাস্টমারের WhatsApp-এ দুটো স্টাইলিশ মেসেজ যাবে — প্রথমে BUSY-র বিল ডিটেইলস, তার ঠিক পরেই "Thank You for Shopping" টেমপ্লেট (v1.3.0)। শুধু টেমপ্লেট পাঠাতে চাইলে Gateway URL-এ `message=MSG` বাদ দিন; টেমপ্লেট বাদ দিতে চাইলে `FORCE_DEFAULT_MESSAGE`=`false` করুন। পুরনো `DEFAULT_MESSAGE` env var **Delete** করা থাকা জরুরি।
7. Dashboard-এর **BUSY Logs** ট্যাবে BUSY থেকে ডেটা আসছে কিনা দেখা যায়, **Replies** ট্যাবে কাস্টমারের রিপ্লাই দেখা ও উত্তর দেওয়া যায়, আর **Broadcast** ট্যাব দিয়ে সব কাস্টমারকে একসাথে মেসেজ/ছবি পাঠানো যায়।
8. কাস্টমার **STOP** রিপ্লাই দিলে সে auto-unsubscribe হবে (BUSY মেসেজ ও broadcast তার কাছে আর যাবে না), **START** রিপ্লাই দিলে আবার subscribe হবে। Broadcast ট্যাবে unsubscribed লিস্ট ও Resubscribe বাটন আছে।
