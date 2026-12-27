# WhatsApp ⇄ BUSY SMS Bridge

Customers get an automatic **WhatsApp** message when you save/print a bill in **BUSY Accounting Software** — using BUSY's own SMS configuration, with **no paid SMS gateway needed**. From **v1.4.0** every bill also carries a **UPI payment QR code** with the bill amount pre-filled. From **v1.7.0** the dashboard is a full control centre: dark/light/system theme, auto read-marking, customer management (rename / delete / CSV) and one-click **backup + restore** of customers, chat history and the STOP list — all inside the website. **v1.8.0** adds scheduled broadcasts, WhatsApp delivery receipts, customer tags + bill history, PDF bill/document sending and dashboard analytics. **v1.9.0** adds a themed live server overview (WhatsApp active state, current time, RAM and CPU), bill-date +100-day return dates, shop address, and bill-history auto-replies for incoming customer messages. **v1.10.0** adds the persistent Auto Reply Studio, menu-only initial replies with details after option selection, auto-reply backup/restore, and a modern digital dashboard theme. **v1.11.0** adds a persistent custom menu body, two-minute per-customer menu sessions, per-chat Dashboard composer suppression, stable chat-message identities, and animated incoming/outgoing message bullets. **v1.12.0** adds a persistent Auto Reply ON/OFF control, latest-chat Replies visibility, and confirmed video-call requests with numbered time slots and pending-video customer tags.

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
Customer's WhatsApp  ->  1) Ma Manasha Saree Kuthir bill slip
                         2) UPI payment QR (bill amount pre-filled)
                         3) thank-you template + community link
```

- **MOB** and **MSG** are BUSY's own placeholders — BUSY replaces them with the customer number and the message text.
- **No `source` parameter is needed** (v1.4.0) — every `/send` request that is not a dashboard test is automatically treated as a BUSY bill.
- If an old `DEFAULT_MESSAGE` env var exists on Render, **delete** it — since v1.2.2 the template lives in the code, env vars are no longer used.

## What's new in v1.7.0 (dashboard upgrade)

- ☑️ **Auto read-marking** — replies from a real phone are marked as read (blue ticks) automatically, so the WhatsApp app on the shop phone and the dashboard chat always agree.
- 💬 **Reply drafts auto-save** per customer — switch between chats without losing your half-typed reply.
- 🌗 **Dark / Light / System theme** — one button on the header; System mode follows your phone automatically. Saved in the browser.
- ✨ **Smooth dashboard animations** — fade-in cards, chat bubbles, pulsing QR and status dots. Automatic reduced-motion fallback (renders instantly with animations off).
- 👥 **Full customer management** (Customers tab): view, search, **rename**, **delete** and **CSV download** of the customer list.
- 💾 **One-click backup & restore inside the website** (Customers tab): the **💾 Backup download** button saves one JSON file with **all customers + full chat history + STOP list + tags/bills/schedules/delivery records + auto-reply settings**; the **♻️ Restore from file** button uploads it after a redeploy and **merges** everything back (no customer is deleted, messages are not duplicated).
- 📢 **Broadcast list as editable CSV** (Broadcast tab): download the customer list, edit it in Excel, then **♻️ Restore from file** imports it back with a merge. Numbers marked **STOP** in the CSV stay excluded from broadcast.

## What's new in v1.8.0

- 📅 **Scheduled broadcast** (Broadcast tab): choose all customers, comma-separated numbers, or customers with tags. The scheduler checks every 15 seconds, respects STOP, keeps progress and can be cancelled while scheduled/running. Scheduled photo/PDF media uses a public `imageUrl` / `documentUrl`.
- ✅ **Delivery report** (Reports tab): outgoing WhatsApp message IDs are tracked and `messages.update` receipts change status to **sent / delivered / read / failed**. `/deliveries` supports status, number and text filters.
- 👥 **Customer tags + history**: add tags such as `VIP` or `regular`, filter broadcasts by them, and open a customer's saved chats + parsed BUSY bills. Tags are included in CSV and JSON backup/restore.
- ✍️ **Editable message templates** (Templates tab): create/edit/delete saved templates and use `{{customer_name}}`, `{{number}}`, `{{invoice}}`, `{{amount}}`, `{{date}}`, `{{doc_type}}`, `{{file_link}}`, `{{message}}` and `{{shop}}`. Reply, broadcast, scheduled broadcast and BUSY custom-template flows render variables per customer.
- 📄 **PDF bills/documents**: BUSY `files.busy.in` links are downloaded and sent as WhatsApp PDF documents in addition to the bill card, payment QR and template. You can also send a PDF from dashboard reply/broadcast or with `/send?...&document=PDF_URL` (maximum 15 MB).
- 📊 **Dashboard analytics** (Reports tab): 7/30/90-day sent, delivered, read, failed, bill, bill-value and reply totals with daily charts. Bill value means generated bill value, **not confirmed payment**.

## What's new in v1.9.0

- 🖥️ **Main dashboard overview**: beautiful dark/light/system-themed cards show WhatsApp **Active/Offline**, a live current clock, RAM used/total and CPU usage. `/status` also exposes `current_time`, `ram`, `cpu` and `system` metrics.
- 📍 **Shop address**: `Santipur Gobindapur Sonitala nearby Samiti ghorer samne` is shown on the dashboard, bill cards, payment captions and auto-replies. Override with `SHOP_ADDRESS`.
- 🗓️ **Bill history + return date**: each parsed bill stores `returnDate` and `returnDateISO`, calculated as **bill date + 100 days** (not today + 100 days). Old saved bills are migrated automatically; the Customers → History panel shows both dates.
- 🤖 **Professional choice menu + bill-history auto-reply**: the auto-reply system supports a polished menu and latest saved bills (up to 10), bill date, return date, amount/status and shop address. In v1.10, a normal incoming message receives **only the menu**; reply exactly **1** for Location, **2** for Video Call Rules, **3** for Shop Time, or **4** for Bill History to receive that detail. The menu uses the confirmed wording: **“Prepaid orders only. Minimum purchase: Rs. 3,000. Video-call facility is available for orders meeting these conditions.”** Shop time is **“Open every day from 9:00 AM to 8:00 PM.”** Replies are deterministic; no external AI service is required. STOP/START keep their dedicated replies, and opted-out customers are not messaged. Set `AUTO_REPLY_ENABLED=false` to disable this feature.
- ✍️ **Template variables**: `{{bill_date}}`, `{{return_date}}`, `{{return_date_iso}}` and `{{shop_address}}` are also available in editable templates.

## What's new in v1.10.0

- 🛠️ **Auto Reply Studio** (new dashboard tab): edit the menu title/instruction and default options 1–4, or create/edit/delete custom auto-reply options and templates. Changes persist in `store.json` and are included in JSON backup/restore.
- 💬 **Menu-only initially**: a normal incoming message now sends only the choice menu. Customer details are sent after an exact option/keyword reply (`1`, `2`, `3`, `4`, a custom number such as `5`, or a keyword such as `payment`). Option 4 uses `{{bill_history}}` for live bill history.
- 🎨 **Modern digital dashboard**: wider responsive workspace, gradient cards, modern navigation, softer shadows and dark/light/system-compatible styling.
- 🔗 **Auto Reply API**: `GET /auto-reply`, `POST /auto-reply/menu`, `POST /auto-reply/options`, `POST /auto-reply/templates`, `POST /auto-reply/templates/delete`, and `DELETE /auto-reply/templates/:id`.

## What's new in v1.11.0

- 🧾 **Custom menu body**: Auto Reply Studio now has an optional **Custom menu message** field with a live preview. It is saved inside the existing menu above the choices, persists in `store.json`, and is included in backup/restore. `menuMessage` is the canonical API field; `custom_body`, `customBody`, and `menuBody` are accepted as legacy aliases. An explicitly empty `menuMessage` clears the body instead of falling back to an old alias. Safe menu variables are `{{customer_name}}`, `{{number}}`, and `{{shop_address}}`; bill history remains exclusive to option/details replies.
- ⏱️ **Two-minute menu sessions**: each customer has an independent menu session. Ordinary messages do not repeatedly duplicate an active menu; after two minutes of customer-chat inactivity, the next ordinary message sends the menu again. Exact option/keyword replies still return their details, including live bill history for option 4.
- ✍️ **Per-chat composer suppression**: focusing or editing a Dashboard reply sends a heartbeat for only that chat. General auto-reply is paused for that chat while composing, while incoming messages remain visible and manual text/photo/PDF replies stay available. Other chats continue auto-replying, and the heartbeat expires automatically if the tab closes. A successful manual reply clears the pause.
- 🔔 **Live message bullets**: incoming and outgoing Dashboard messages produce deduplicated animated toast bullets and a clickable live feed on the Replies tab. Notifications open the existing conversation without hiding its messages or reply controls. Stable message IDs also make backup/restore and polling deduplication reliable.

## Video-call booking update

- 📞 **Purpose + free-text preferred time**: option **2** shows the Video Call Rules and asks for **CONFIRM**. Confirmation then asks whether the call is for **Personal use** or **Business use**. The customer selects `1` or `2`, then enters any preferred date/time as free text (for example, `Today 6:00 PM` or `27-12-2026 6:00 PM`); fixed numbered slots are no longer required.
- 🏷️ **Pending video status**: a valid purpose and preferred-time entry sends a WhatsApp confirmation containing **pending video**, the purpose, and the requested date/time. The same information is saved on the customer and appears in Customers, customer History, chat data, and JSON backup/restore.

## What's new in v1.12.0

- 📋 **Latest Replies are visible**: opening the Replies tab automatically opens the most recent conversation, so a newly sent menu or customer message is not hidden behind an empty chat pane. Automatic selections follow newer messages; manual selection stays stable during refreshes, and an active reply draft is preserved when the tab is reopened.
- 📞 **Confirmed video-call requests**: option **2** shows the Video Call Rules and asks for **CONFIRM**. Confirmation sends a fixed numbered preferred-time slot list; the customer replies with a slot number instead of free-text date/time input.
- 🏷️ **Pending video status**: a valid slot selection sends a WhatsApp confirmation containing **pending video** and saves the same status/tag on the customer. It appears in Customers, customer History, chat data, and JSON backup/restore.
- 🔘 **Persistent Auto Reply switch**: the Auto Reply Studio has an ON/OFF control for all general auto-replies, including the video-call flow. The choice is saved in `store.json` and backup/restore; manual Dashboard replies and BUSY bill messages are unaffected. The existing two-minute menu session and duplicate suppression are unchanged.

## What's new in v1.13.0+ — filled bill PDF + exchange details

- 🧾 **Filled customer slip:** when a BUSY bill has a PDF link (or an explicit BUSY PDF URL/upload), the app generates the outgoing document from `templates/bill-slip-template.pdf` instead of forwarding the stale BUSY PDF. The original layout is retained, with **Date**, **Invoice Number**, customer/mobile, product, product amount and **Total Amount** filled from the current BUSY request or the attached PDF. A bill without a PDF attachment keeps the existing text/UPI/thank-you flow; explicit Dashboard reply/broadcast PDF uploads are not rewritten.
- 🔳 **Code128 barcode on the new PDF:** the filled slip uses a scannable linear **Code128 barcode** in the original barcode area, carrying the invoice/reference. It does not contain the old bill-data QR. Legacy `MMSK-BILL:v1:` QR scanning remains available for older slips, and the UPI payment QR behavior is unchanged.
- 📱 **Dashboard Bill Exchange tab:** scan a legacy printed QR with the camera, upload a photo/PDF, or paste the decoded QR text. PDF uploads read the current bill values directly (including new Code128 slips). The Dashboard retrieves a matching saved bill for missing fields and shows customer, invoice, product, amounts, **elapsed days ago**, **remaining days**, return date and exchange status.
- 🗓️ **100-day window:** calculations use UTC calendar dates. On the bill date, elapsed = **0** and remaining = **100**; on bill date +100 days, remaining = **0** and the window is still active. Later scans show the window as expired. Customer History also includes these day counts and the exchange limit.
- 💱 **20% exchange limit:** maximum exchange value = **20% of the purchase/bill amount**. For example, ₹100 of goods has a maximum exchange value of **₹20**; ₹1,890 has a maximum of **₹378**. It is not a fee, refund or flat ₹20 rule.
- 🔗 **Scan API:** `POST /bills/scan` accepts `{ "payload": "MMSK-BILL:v1:..." }` for legacy QR scans, or `{ "pdfText": "..." }` / `{ "pdfBase64": "data:application/pdf;base64,..." }` for uploaded bill PDFs (and uses the same `API_KEY` protection as the Dashboard). The browser decoder assets are served locally; no CDN is required. Bengali/Latin font licenses are included under `assets/fonts/`.

## The base messages per bill (v1.4.0)

Every BUSY request delivers **three base messages**, a few seconds apart so WhatsApp never blocks them. When BUSY includes a `files.busy.in` PDF link, the PDF is sent as an **additional document** before the payment QR/template:

**1) MA MANASHA SAREE KUTHIR bill slip** — Date, Invoice Number and Total Amount are taken from BUSY's message:

```
🧾 *MA MANASHA SAREE KUTHIR* 🧾
━━━━━━━━━━━━━━━━━━

📄 *BILL SLIP*

👤 Customer: *Rahul Kumar*
📅 Date: *14-12-2026*
🧾 Invoice Number: *123*
💰 Total Amount: *Rs. 1890.00*

━━━━━━━━━━━━━━━━━━
💬 _Regards, MA MANASHA SAREE KUTHIR_
```

BUSY should supply the actual date, invoice number and total amount. The parser accepts common BUSY labels such as `Bill No`, `Invoice No`, `Invoice Number`, `dated`, `Date`, `Rs.`, `INR`, `₹`, `Amount`, and `Total Amount`.

**2) UPI payment QR** — sent ~0.8 s later as an image. The QR is a UPI deep-link:

```
upi://pay?pa=MSMAAMANASASAREEKUTHIR.eazypay@icici&pn=MA%20MANASHA%20SAREE%20KUTHIR&am=1890.00&cu=INR&tn=<customer>-<invoice>
```

- `am=` — the bill amount is detected from BUSY's own text (`Rs. 1890.00`, `RS 1890`, `INR 1,890.50`, `₹1890` …). If no amount is found, the customer types the amount after scanning.
- `tn=` (payment description) — customer name + invoice number when BUSY includes them (`Dear Rahul Kumar,` / `Invoice No: 123` / `#INV-7`), otherwise `Bill payment`.
- Caption asks the customer to clear the payment — ignore if already paid:

```
💳 *PLEASE CLEAR YOUR BILL PAYMENT* 💳

📅 Date: *14-12-2026*
🧾 Invoice Number: *MSK/24-25/045*
💰 Total Amount: *Rs. 1890.00*

📱 Scan this QR with any UPI app
(GPay • PhonePe • Paytm • BHIM)

✅ _If you have already paid, please ignore this message._

━━━━━━━━━━━━━━━━━━
🏪 *MA MANASHA SAREE KUTHIR*
```

**3) Thank-you template** — the stylish MA MANASHA message with the community link right after:

```
🛍️ *MA MANASHA SAREE KUTHIR* 🛍️

✨ *Thank You for Shopping!* ✨
_Your happiness is our priority_ 💖

━━━━━━━━━━━━━━━━━━
📢 *JOIN OUR COMMUNITY*
👉 Daily Updates • New Arrivals • Offers
🔗 https://chat.whatsapp.com/BSeCjchtIrn5KcDy7JszhQ?s=cl&p=a&iam=2
```

## Features

- WhatsApp login by QR code from a web dashboard (no server terminal needed)
- Works with BUSY SMS API config (`MOB` / `MSG` placeholders) — no `source` parameter needed
- Understands all common parameter aliases: `mobile`, `mob`, `number`, `phone`, `to` and `message`, `msg`, `text`, `sms`
- **UPI payment QR** after every BUSY bill (v1.4.0): amount pre-filled from the bill text, UPI ID `MSMAAMANASASAREEKUTHIR.eazypay@icici`, "already paid? ignore" note in the caption
- Optional `API_KEY` protection so nobody else can use your gateway
- Queues messages and delivers them automatically once WhatsApp connects
- **BUSY activity log** — see on the dashboard whether BUSY requests are arriving (time, number, message, sent/queued/failed)
- **Customer replies** — incoming WhatsApp messages appear in the dashboard "Replies" tab; reply with text or photo directly from the dashboard
- **Auto read-marking + draft auto-save** in the chat (v1.7.0)
- **Customer management** — rename, delete, CSV export on the Customers tab (v1.7.0)
- **Backup & restore file** — customers + chat history + STOP list + tags/bills/schedules/delivery records + auto-reply settings in one JSON, download/upload inside the website (v1.7.0/v1.10.0)
- **Broadcast list CSV** — editable download and import/restore on the Broadcast tab (v1.7.0)
- **Broadcast** — send a message (text + photo/PDF) to ALL customers in one click, with live progress
- **Scheduled broadcast** — persistent date/time jobs with all/numbers/tags audiences and cancel support (v1.8.0)
- **Delivery report + analytics** — WhatsApp sent/delivered/read receipts and 7/30/90-day dashboard charts (v1.8.0)
- **Customer tags + bill history** — tag customers, filter broadcasts and open saved chats/parsed bills (v1.8.0)
- **Editable message templates** — saved template CRUD + per-customer variable substitution in reply/broadcast/BUSY flows (v1.8.0)
- **Live dashboard overview** — themed WhatsApp active state, current time, RAM and CPU cards (v1.9.0)
- **Bill return dates + choice auto-reply** — bill date +100 days in history/bill cards, plus a 1–4 Location/Video Call Rules/Shop Time/Bill History menu for incoming customers (v1.9.0)
- **Auto Reply Studio + modern theme** — persistent menu/default-option/custom-template CRUD, custom menu body, menu-only initial replies and a modern digital dashboard (v1.10.0/v1.11.0)
- **Live Dashboard messages** — two-minute per-chat menu sessions, per-chat composer suppression and deduplicated animated incoming/outgoing bullets (v1.11.0)
- **Video-call requests + persistent Auto Reply control** — CONFIRM → Personal/Business purpose → free-text preferred date/time, pending-video WhatsApp/Dashboard status, latest-chat Replies visibility, and a saved ON/OFF switch (v1.12.0 + booking update)
- **PDF documents** — automatic BUSY bill PDFs plus dashboard/API PDF sending (v1.8.0); v1.13.0+ fills the MMSK template with current bill values and a scannable Code128 barcode; legacy QR and PDF exchange scanning remain supported
- **Photos** — send images via `/send?...&image=URL`, dashboard replies and broadcast (URL or file upload)
- **STOP / START unsubscribe** — customer replies `STOP` (or `UNSUBSCRIBE`) → auto unsubscribed + confirmation message; BUSY messages, queue and broadcast skip them. Reply `START` (or `SUBSCRIBE`) → back on the list. Dashboard shows the unsubscribed list with manual resubscribe buttons.
- **Dark / Light / System theme + animations** (v1.7.0)
- Self-ping keep-alive to reduce Render free-tier sleep
- Stylish flow fixed in the code: bill details first, optional PDF document, payment QR, thank-you template last. `FORCE_DEFAULT_MESSAGE` is **on by default** (set `false` to skip the bill-details frame + template; the payment QR stays on unless you also set `PAYMENT_QR_ENABLED=false`). Dashboard test messages keep their own text and never get a payment QR.

> Logs, chats, customers, tags, bills, delivery records and schedules are kept in memory + `store.json` inside the container. Render **redeploys** wipe them — use the Customers tab **💾 Backup download** button before a deploy and **♻️ Restore from file** afterwards to bring everything back (v1.7.0/v1.8.0).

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

Option A — thank-you template only:

```
https://YOUR-APP.onrender.com/send?mobile=MOB
```

Option B — full flow (recommended): BUSY sends its own bill text, the customer gets the bill details frame + payment QR + thank-you template:

```
https://YOUR-APP.onrender.com/send?mobile=MOB&message=MSG
```

With `API_KEY` protection enabled, add `&key=YOUR_API_KEY` to either URL.

4. Save. Then save/print an invoice with the SMS option enabled — the customer gets everything on WhatsApp.

Notes for BUSY:

- If your BUSY version shows different placeholder names (for example `##Mobile##` / `##Message##`), use exactly what it shows — this server accepts all common aliases.
- BUSY limits SMS length to 160 characters by default; increase that value in the same SMS Configuration screen (e.g. 999) so the full message goes out.
- For the QR amount and the invoice number to appear, keep the bill amount (`Rs. ...`) and, if possible, the invoice number inside the SMS text template.

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `COUNTRY_CODE` | `91` | Prefix for 10-digit customer numbers. India = `91`, Bangladesh = `880`. Numbers starting with `+` or with country code already included are used as-is. |
| `API_KEY` | *(empty)* | If set, `/send` requires `&key=...` (or `x-api-key` header). Recommended. |
| `DEFAULT_MESSAGE` | *(removed in v1.2.2)* | No longer used — the exact template is built into the code. **Delete this env var on Render if it exists.** |
| `FORCE_DEFAULT_MESSAGE` | `true` | On by default: BUSY bill text goes out in a stylish frame, then the built-in thank-you template follows. Set `false` to send only BUSY's raw text. The payment QR is independent of this switch. Dashboard test messages keep their own text. |
| `PAYMENT_UPI_ID` | `MSMAAMANASASAREEKUTHIR.eazypay@icici` | UPI ID encoded inside the payment QR (v1.4.0). |
| `PAYMENT_PAYEE_NAME` | `MA MANASHA SAREE KUTHIR` | Payee name the customer's UPI app shows after scanning (v1.4.0). |
| `PAYMENT_QR_ENABLED` | `true` | Set `false` to stop sending the payment QR after bills (v1.4.0). |
| `SHOP_ADDRESS` | `Santipur Gobindapur Sonitala nearby Samiti ghorer samne` | Shop address shown on the dashboard, bill cards, payment captions and auto-replies (v1.9.0). |
| `AUTO_REPLY_ENABLED` | `true` | Initial default for general auto-replies. The Dashboard ON/OFF switch overrides this at runtime and persists in `store.json`; exact options still return Location, Video Call Rules, Shop Time, Bill History or a custom template. STOP/START and opted-out customers are excluded. |
| `VIDEO_CALL_TIME_SLOTS` | `Today 10:00 AM,Today 6:00 PM,Tomorrow 11:00 AM` | Optional comma-separated examples shown in the free-text preferred-date/time prompt (up to 9). Customers may enter any date/time; they are not required to choose a numbered slot. |
| `VIDEO_CALL_SESSION_TIMEOUT_MS` | `600000` | Inactivity timeout for an unconfirmed video-call request, purpose selection, or preferred-time entry. |
| `AUTO_REPLY_SESSION_TIMEOUT_MS` | `120000` | Per-customer menu-session inactivity timeout in milliseconds. The production default is exactly two minutes; the override is useful for integration tests (v1.11.0). |
| `REPLY_COMPOSER_TTL_MS` | `45000` | How long a Dashboard reply-composer heartbeat keeps auto-reply paused for that one chat. It expires automatically if the browser closes (v1.11.0). |
| `KEEP_ALIVE` | `true` | Self-ping every 10 minutes to avoid Render free-tier sleep. |
| `SESSION_DIR` | `./auth` | WhatsApp session folder. |
| `LOG_LEVEL` | `warn` | Baileys log level (`info` for more detail). |

## Quick test (browser)

```
https://YOUR-APP.onrender.com/send?mobile=9876543210
```

Leave `message` empty to send only the thank-you template, or pass your own text to see the full BUSY flow (stylish frame + payment QR + template):

```
https://YOUR-APP.onrender.com/send?mobile=9876543210&message=Dear%20Rahul%20Kumar,%20Invoice%20No%20123%20dated%2014-12-2026%20for%20Rs.%201890.00%20has%20been%20generated.%20-%20MA%20MANASHA%20SAREE%20KUTHIR
```

The JSON reply shows what follows the bill: `"following": ["payment", "template"]`, the detected `amount`, `invoice` and the `upi` deep-link — useful to verify the QR before a real bill.

## Troubleshooting

**Only the thank-you template goes out (no bill details, no payment QR)?**
That means BUSY called `/send` with the customer number but **without any message text** — the bill-details frame and the payment QR are built from BUSY's own message text, so nothing extra can go out. Fix it in BUSY → Administration → Configuration → **SMS Configuration**:

1. The gateway URL must include the message parameter: `https://YOUR-APP.onrender.com/send?mobile=MOB&message=MSG` — use the exact placeholder names your BUSY version shows (some versions write `%MOB%` / `%MSG%`, others `#Mobile#` / `#Message#`).
2. The SMS body/message template inside BUSY must not be empty. Use BUSY's available customer/date/invoice/amount placeholders, for example: `Ma Manasha Saree Kuthir Bill Slip - Date: {Date}, Invoice Number: {InvoiceNo}, Total Amount: Rs. {NetAmount}`.
3. Raise the SMS length limit in the same screen (160 → 999) so the full bill text is sent.

Since **v1.4.1** every `/logs` entry also stores `raw_params` — the exact parameters BUSY sent — so you can see immediately whether the message text arrives and under which parameter name. The browser test reply also carries a `NO_MESSAGE_TEXT_FROM_BUSY` warning when the text is missing.

## Endpoints

| Path | Purpose |
|---|---|
| `/` | Modern dashboard: QR login, BUSY logs, customer replies, Auto Reply Studio, broadcast/schedules, customer management, backup/restore and Reports |
| `/send?mobile=..&message=..` | Gateway endpoint for BUSY (GET/POST). Optional `&image=URL` sends a photo; `&document=PDF_URL` sends a PDF; `&templateId=..` selects a saved custom template. BUSY `files.busy.in` links are sent automatically as PDF documents |
| `/logs` | Recent BUSY/manual send activity (JSON) |
| `/deliveries?status=read&number=..&q=..` | WhatsApp delivery receipt report with filters (v1.8.0) |
| `/analytics?days=7` | 7/30/90-day dashboard analytics and daily aggregates (v1.8.0) |
| `/templates` | GET saved templates; POST `{id?, name, body}` to create/update (v1.8.0) |
| `/templates/render` | POST `{templateId, number?, message?}` — preview per-customer variable rendering (v1.8.0) |
| `/templates/delete` | POST `{id}` (or `DELETE /templates/:id`) — delete a template (v1.8.0) |
| `/auto-reply` | GET persistent Auto Reply Studio settings: enabled state, menu, custom `menuMessage`, default options, custom templates, session timeout, video-call purpose options and free-text time input (v1.10.0/v1.12.0 and later) |
| `/auto-reply/toggle` | POST `{enabled}` (or omit it to toggle) — persist the Dashboard Auto Reply ON/OFF state; `/auto-reply/enabled` is an alias (v1.12.0) |
| `/auto-reply/menu` | POST `{menuTitle?, menuInstruction?, menuMessage?}` — edit menu settings; `custom_body`, `customBody`, and `menuBody` are legacy aliases, and an explicit empty `menuMessage` clears the custom body (v1.11.0) |
| `/auto-reply/options` | POST `{id, label, body}` — edit default options 1–4 (v1.10.0) |
| `/auto-reply/templates` | POST `{id?, option, label, body}` — create/edit a custom numeric or keyword auto-reply option (v1.10.0) |
| `/auto-reply/templates/delete` | POST `{id}` (or `DELETE /auto-reply/templates/:id`) — delete a custom option (v1.10.0) |
| `/chats` | Customer contacts + last 100 messages per chat (JSON) |
| `/chats/read` | POST `{number}` — mark that chat as read |
| `/chats/reply-activity` | POST `{number, active}` — per-chat Dashboard composer heartbeat; expiry releases auto-reply suppression automatically (v1.11.0) |
| `/reply` | POST `{mobile, message?, templateId?, templateBody?, imageBase64?, imageUrl?, documentBase64?, documentUrl?, documentName?}` — reply with text/template, photo or PDF |
| `/broadcast` | POST `{message?, templateId?, templateBody?, imageUrl?, imageBase64?, documentUrl?, documentBase64?, numbers?, tags?}` — immediate background broadcast with per-customer template variables; STOP customers are skipped |
| `/broadcast/schedule` | POST `{message?, templateId?, templateBody?, runAt, numbers?, tags?, imageUrl?, documentUrl?}` — create a persistent scheduled broadcast (v1.8.0) |
| `/broadcast/schedules` | List scheduled/completed/cancelled broadcasts (v1.8.0) |
| `/broadcast/schedule/cancel` | POST `{id}` — cancel a scheduled/running job (v1.8.0) |
| `/broadcast/status` | Broadcast progress + customer / unsubscribed counters |
| `/broadcast/list` | Broadcast customer list as CSV download (STOP column included) — edit in Excel and import back (v1.7.0) |
| `/customers/export` | Customer list as CSV download (v1.7.0) |
| `/customers/rename` | POST `{number, name}` — rename a customer (v1.7.0) |
| `/customers/delete` | POST `{number}` — delete a customer (v1.7.0) |
| `/customers/backup` | One-click full backup: customers + chats + STOP + tags/bills/schedules/deliveries + auto-reply settings as JSON download (v1.7.0/v1.10.0) |
| `/customers/restore` | POST a backup JSON / CSV file — merge-restores everything after a redeploy (v1.7.0) |
| `/customers/import` | POST a CSV file — import/merge the customer + broadcast list (v1.7.0) |
| `/customers/history?number=..` | Saved chats + parsed bill history for one customer, including `returnDate`/`returnDateISO` and shop address (v1.8.0/v1.9.0) |
| `/customers/tags` | POST `{number, tags}` to replace tags, or `{number, add, remove}` to edit them (v1.8.0) |
| `/unsub` | List of unsubscribed customers (JSON) |
| `/unsub/remove` | POST `{number}` — manually resubscribe a customer |
| `/check?mobile=..` | Check whether a number is registered on WhatsApp |
| `/status` | JSON connection status plus `active`, `current_time`, `ram`, `cpu`, `system`, `shop_address` and `auto_reply` dashboard metrics (v1.9.0) |
| `/qr` | JSON + QR image for login |
| `/media/..` | Photos and PDF documents customers sent you (downloaded by the app) |
| `/ping` | Health check |

## Important notes

- This uses WhatsApp through an unofficial library (Baileys). Automation is against WhatsApp's Terms of Service — use a dedicated business number, keep volume low, at your own risk.
- The customer's number must have WhatsApp installed.
- UPI QR opens the customer's UPI app (GPay/PhonePe/Paytm) with shop, amount and note pre-filled — the customer still confirms the payment with their PIN. Money always goes to your ICICI eazypay account.
- Never share or commit the `auth/` folder — it contains your WhatsApp session.
- **Back up before deploys (v1.7.0):** open the Customers tab → **💾 Backup download** → keep the JSON file safe. After the deploy, **♻️ Restore from file** brings back all customers, chat history and the STOP list.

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
3. Environment-এ `COUNTRY_CODE` দিন (ভারত = `91`), চাইলে `API_KEY`-ও। পুরনো `DEFAULT_MESSAGE` env var থাকলে **Delete** করুন — v1.4.0 থেকে BUSY রিকোয়েস্টে **তিনটা মেসেজ** যায়: ① বিল ডিটেইলস (স্টাইলিশ ফ্রেমে) ② **পেমেন্ট QR** (বিলের amount আগে থেকে সেট করা, UPI ID `MSMAAMANASASAREEKUTHIR.eazypay@icici`) ③ স্টাইলিশ টেমপ্লেট। `source` প্যারামিটার লাগবে না।
4. Deploy শেষে সাইট লিংক খুলুন → ফোনে WhatsApp → **Linked devices** → QR স্ক্যান করুন।
5. BUSY → **Administration → Configuration → SMS Configuration**-এ Gateway URL দিন:
   `https://আপনার-অ্যাপ.onrender.com/send?mobile=MOB&message=MSG`
6. বিল সেভ/প্রিন্ট করলেই কাস্টমারের WhatsApp-এ তিনটা স্টাইলিশ মেসেজ যাবে — আগে বিল ডিটেইলস, তারপর পেমেন্ট QR (amount সহ, লেখা থাকবে "already paid? ignore"), তার ঠিক পরেই "Thank You for Shopping" টেমপ্লেট। QR বাদ দিতে চাইলে `PAYMENT_QR_ENABLED`=`false`; টেমপ্লেট বাদ দিতে চাইলে `FORCE_DEFAULT_MESSAGE`=`false` করুন।
7. Dashboard-এর **BUSY Logs** ট্যাবে BUSY থেকে ডেটা আসছে কিনা দেখা যায় (source: `busy` → `payment` → `template`), **Replies** ট্যাবে কাস্টমারের রিপ্লাই দেখা ও উত্তর দেওয়া যায়, আর **Broadcast** ট্যাব দিয়ে সব কাস্টমারকে একসাথে মেসেজ/ছবি পাঠানো যায়।
8. কাস্টমার **STOP** রিপ্লাই দিলে সে auto-unsubscribe হবে (BUSY মেসেজ ও broadcast তার কাছে আর যাবে না), **START** রিপ্লাই দিলে আবার subscribe হবে। Broadcast ট্যাবে unsubscribed লিস্ট ও Resubscribe বাটন আছে।
9. শুধু "Thank You" টেমপ্লেট গেলে (বিল ডিটেইলস/QR না গেলে) বুঝতে হবে BUSY থেকে message টেক্সট আসছে না — BUSY-র SMS Configuration-এ Gateway URL-এ `&message=MSG` (আপনার BUSY যে placeholder দেখায়) আছে কিনা আর SMS body খালি কিনা চেক করুন। Dashboard Logs-এ এখন `raw_params` দেখায় BUSY আসলে কী কী প্যারামিটার পাঠাচ্ছে।
10. **v1.7.0 Dashboard:** হেডারে থিম বাটন (Dark → Light → System), রিপ্লাই এখন অটো রিড (নীল টিক), চ্যাটে লেখা ড্রাফট অটো-সেভ হয়। **Customers** ট্যাবে কাস্টমার খোঁজা, rename, delete ও CSV ডাউনলোড; **💾 Backup download** দিয়ে সব কাস্টমার + পুরো চ্যাট হিস্ট্রি + STOP লিস্ট এক ফাইলে সেভ; deploy-র পরে **♻️ Restore from file** দিয়ে সেই ফাইল আপলোড করলে সব ফেরত আসে (merge, কেউ delete হয় না)। **Broadcast** ট্যাবে কাস্টমার লিস্ট CSV ডাউনলোড করে Excel-এ এডিট করে আবার ইমপোর্ট করা যায়।
11. **v1.8.0:** **Broadcast** ট্যাবে Scheduled Broadcast দিয়ে date/time, numbers বা tags নির্বাচন করুন; **Reports** ট্যাবে analytics ও WhatsApp delivery report দেখুন। **Customers** ট্যাবে History/Tags এবং **Templates** ট্যাবে variable-সহ message template edit করুন; reply/broadcast/schedule-এ template ও PDF attach করুন। BUSY bill text-এ `files.busy.in` link থাকলে PDF স্বয়ংক্রিয়ভাবে document হিসেবে যায়।
12. **v1.9.0/v1.10.0:** Main dashboard-এ WhatsApp active state, live current time, RAM ও CPU cards এবং modern digital theme দেখুন। **Customers → History**-তে bill date এবং **bill date + 100 days** return date দেখাবে। Incoming customer message-এ প্রথমে শুধু **1 Location, 2 Video Call Rules, 3 Shop Time, 4 Bill History** menu যাবে; customer option/keyword reply দিলে সংশ্লিষ্ট detail পাবে। **Auto Reply Studio** tab-এ menu/default options edit এবং custom template create/edit/delete করা যাবে; settings backup/restore-এ থাকবে। STOP/START ও opted-out customer বাদ থাকবে। Address পরিবর্তন করতে `SHOP_ADDRESS` env var ব্যবহার করুন।
