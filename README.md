# WhatsApp \u21c4 BUSY SMS Bridge

Customers get an automatic **WhatsApp** message when you save/print a bill in **BUSY Accounting Software** \u2014 using BUSY's own SMS configuration, with **no paid SMS gateway needed**.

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

- **MOB** and **MSG** are BUSY's own placeholders \u2014 BUSY replaces them with the customer number and the message text.
- If BUSY sends no message text, the default thank-you message (with your community link) is sent.

## Features

- WhatsApp login by QR code from a web dashboard (no server terminal needed)
- Works with BUSY SMS API config (`MOB` / `MSG` placeholders)
- Understands all common parameter aliases: `mobile`, `mob`, `number`, `phone`, `to` and `message`, `msg`, `text`, `sms`
- Optional `API_KEY` protection so nobody else can use your gateway
- Queues messages and delivers them automatically once WhatsApp connects
- Self-ping keep-alive to reduce Render free-tier sleep
- Customisable default message via `DEFAULT_MESSAGE`
- `/check` endpoint to verify a number is on WhatsApp before sending

## Deploy on Render (free)

1. Go to https://dashboard.render.com \u2192 **New \u2192 Web Service**.
2. Connect your GitHub account and select this repo (or use the **Deploy to Render** button above).
3. Settings:
   - Runtime: **Node**
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Plan: Free
4. Add environment variables (table below) \u2014 especially `COUNTRY_CODE`.
5. Click **Create Web Service** and wait for the build to finish.

## Login WhatsApp (one time per deploy/restart)

1. Open `https://your-app.onrender.com/` in a browser.
2. On your phone: WhatsApp \u2192 Settings \u2192 **Linked devices** \u2192 **Link a device**.
3. Scan the QR shown on the dashboard. Status turns green **Connected** and shows your number.

> The session is stored in the `auth/` folder inside the container. Render **redeploys/restarts** wipe it, so you may need to scan again after a deploy. The built-in self-ping (`KEEP_ALIVE=true`) keeps the free service awake between requests; for guaranteed 24/7 uptime use a paid plan or attach a persistent disk to `auth/`.

## Configure BUSY

1. BUSY \u2192 **Administration \u2192 Configuration \u2192 SMS Configuration** (name varies slightly by version).
2. Choose the **HTTP / API based (custom URL)** option.
3. Gateway URL:

```
https://YOUR-APP.onrender.com/send?mobile=MOB&message=MSG
```

With `API_KEY` protection enabled:

```
https://YOUR-APP.onrender.com/send?mobile=MOB&message=MSG&key=YOUR_API_KEY
```

4. Save. Then save/print an invoice with the SMS option enabled \u2014 the customer gets it on WhatsApp.

Notes for BUSY:

- If your BUSY version shows different placeholder names (for example `##Mobile##` / `##Message##`), use exactly what it shows \u2014 this server accepts all common aliases.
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

Check whether a number is on WhatsApp:

```
https://YOUR-APP.onrender.com/check?mobile=9876543210
```

## Endpoints

| Path | Purpose |
|---|---|
| `/` | QR login dashboard + test send form |
| `/send?mobile=..&message=..` | Gateway endpoint for BUSY (GET/POST) |
| `/check?mobile=..` | Check whether a number is registered on WhatsApp |
| `/status` | JSON connection status |
| `/qr` | JSON + QR image for login |
| `/ping` | Health check |

## Important notes

- This uses WhatsApp through an unofficial library (Baileys). Automation is against WhatsApp's Terms of Service \u2014 use a dedicated business number, keep volume low, at your own risk.
- The customer's number must have WhatsApp installed.
- Never share or commit the `auth/` folder \u2014 it contains your WhatsApp session.

## Run locally

```bash
git clone https://github.com/backbenchergg-ai/whatsapp-busy-sms-bridge
cd whatsapp-busy-sms-bridge
npm install
node index.js
# open http://localhost:3000
```

## \u09ac\u09be\u0982\u09b2\u09be \u09a6\u09cd\u09b0\u09c1\u09a4 \u0997\u09be\u0987\u09a1

1. Render.com \u098f \u0997\u09bf\u09af\u09bc\u09c7 **New \u2192 Web Service** \u2192 GitHub repo \u09b8\u09bf\u09b2\u09c7\u0995\u09cd\u099f \u0995\u09b0\u09c1\u09a8\u0964
2. Build: `npm install`, Start: `npm start`, Plan: Free\u0964
3. Environment-\u098f `COUNTRY_CODE` \u09a6\u09bf\u09a8 (\u09ad\u09be\u09b0\u09a4 = `91`, \u09ac\u09be\u0982\u09b2\u09be\u09a6\u09c7\u09b6 = `880`), \u099a\u09be\u0987\u09b2\u09c7 `API_KEY`-\u0993\u0964
4. Deploy \u09b6\u09c7\u09b7\u09c7 \u09b8\u09be\u0987\u099f \u09b2\u09bf\u0982\u0995 \u0996\u09c1\u09b2\u09c1\u09a8 \u2192 \u09ab\u09cb\u09a8\u09c7 WhatsApp \u2192 **Linked devices** \u2192 QR \u09b8\u09cd\u0995\u09cd\u09af\u09be\u09a8 \u0995\u09b0\u09c1\u09a8\u0964
5. BUSY \u2192 **Administration \u2192 Configuration \u2192 SMS Configuration**-\u098f Gateway URL \u09a6\u09bf\u09a8:
   `https://\u0986\u09aa\u09a8\u09be\u09b0-\u0985\u09cd\u09af\u09be\u09aa.onrender.com/send?mobile=MOB&message=MSG`
6. \u09ac\u09bf\u09b2 \u09b8\u09c7\u09ad/\u09aa\u09cd\u09b0\u09bf\u09a8\u09cd\u099f \u0995\u09b0\u09b2\u09c7\u0987 \u0995\u09be\u09b8\u09cd\u099f\u09ae\u09be\u09b0\u09c7\u09b0 WhatsApp-\u098f "Thanks For Shopping..." \u09ae\u09c7\u09b8\u09c7\u099c \u099a\u09b2\u09c7 \u09af\u09be\u09ac\u09c7\u0964
