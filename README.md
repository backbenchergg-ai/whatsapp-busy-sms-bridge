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
Customer's WhatsApp  ->  "Thanks For Shopping - Ma Manasha Saree Kuthir..."
```

- **MOB** and **MSG** are BUSY's own placeholders — BUSY replaces them with the customer number and the message text.
- If BUSY sends no message text, the default thank-you message (with your community link) is sent.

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
- Self-ping keep-alive to reduce Render free-tier sleep
- Customisable default message via `DEFAULT_MESSAGE`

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

```
https://YOUR-APP.onrender.com/send?mobile=MOB&message=MSG
```

With `API_KEY` protection enabled:

```
https://YOUR-APP.onrender.com/send?mobile=MOB&message=MSG&key=YOUR_API_KEY
```

4. Save. Then save/print an invoice with the SMS option enabled — the customer gets it on WhatsApp.

Notes for BUSY:

- If your BUSY version shows different placeholder names (for example `##Mobile##` / `##Message##`), use exactly what it shows — this server accepts all common aliases.
- BUSY limits SMS length to 160 characters by default; increase that value in the same SMS Configuration screen (e.g. 999) so the full message goes out.

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `COUNTRY_CODE` | `91` | Prefix for 10-digit customer numbers. India = `91`, Bangladesh = `880`. Numbers starting with `+` or with country code already included are used as-is. |
| `API_KEY` | *(empty)* | If set, `/send` requires `&key=...` (or `x-api-key` header). Recommended. |
| `DEFAULT_MESSAGE` | see below | Used when no message text is passed. Use `\n` for line breaks. |
| `KEEP_ALIVE` | `true` | Self-ping every 10 minutes to avoid Render free-tier sleep. |
| `SESSION_DIR` | `./auth` | WhatsApp session folder. |
| `LOG_LEVEL` | `warn` | Baileys log level (`info` for more detail). |

Default message:

```
Thanks For Shopping - Ma Manasha Saree Kuthir

Join Community For Daily Updates:
https://chat.whatsapp.com/BSeCjchtIrn5KcDy7JszhQ?s=cl&p=a&iam=2
```

## Quick test (browser)

```
https://YOUR-APP.onrender.com/send?mobile=9876543210
```

Leave `message` empty to send the default message, or pass your own:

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
| `/broadcast` | POST `{message, imageUrl?, imageBase64?, numbers?}` — send to ALL customers (background job) |
| `/broadcast/status` | Broadcast progress + customer count |
| `/check?mobile=..` | Check whether a number is registered on WhatsApp |
| `/status` | JSON connection status (includes `customers` and `unread` counters) |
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
3. Environment-এ `COUNTRY_CODE` দিন (ভারত = `91`, বাংলাদেশ = `880`), চাইলে `API_KEY`-ও।
4. Deploy শেষে সাইট লিংক খুলুন → ফোনে WhatsApp → **Linked devices** → QR স্ক্যান করুন।
5. BUSY → **Administration → Configuration → SMS Configuration**-এ Gateway URL দিন:
   `https://আপনার-অ্যাপ.onrender.com/send?mobile=MOB&message=MSG`
6. বিল সেভ/প্রিন্ট করলেই কাস্টমারের WhatsApp-এ "Thanks For Shopping..." মেসেজ চলে যাবে।
7. Dashboard-এর **BUSY Logs** ট্যাবে BUSY থেকে ডেটা আসছে কিনা দেখা যায়, **Replies** ট্যাবে কাস্টমারের রিপ্লাই দেখা ও উত্তর দেওয়া যায়, আর **Broadcast** ট্যাব দিয়ে সব কাস্টমারকে একসাথে মেসেজ/ছবি পাঠানো যায়।
