# MMSK v1.14.0 - Smart FAQ Chatbot + Google Review Request + PWA

Ei version e `index.js` ekdom untouched - sob notun feature ekta chhoto
preload layer (`v14.js`) theke chole, jeta `npm start` er somoy auto-load hoy:

```
node --require ./v14.js index.js
```

Render deploy hole automatically ei layer sohuje cholbe. Kono extra
environment variable lagbe na. `REVIEW_LINK` (optional) diye default
Google review link set kora jay.

Dashboard e ghulle dan-passhe nicher floating **v1.14 Tools** button,
othoba seedha `https://YOUR-APP.onrender.com/v14` - ekhane sob notun
feature er control panel ache.

---

## #10 Smart FAQ Chatbot

- Customer jodi **"dam koto?"**, **"kothay?"**, **"koto theke khule?"**,
  **"exchange?"** type kore - menu er bodole **direct uttor** jabe.
- 6 ta built-in rule: price, location, shop time, return/exchange
  (bill date + 100 din, max exchange value = kinbar dam er 20%),
  video call rules, notun arrival WhatsApp group link.
- Tools page e sob rule editable:
  - **Keywords** comma diye alada korun (puro word match - "dam" likhle
    "damini" fire hobe na)
  - **Answer** e variable chole: `{{customer_name}}`, `{{shop_address}}`,
    `{{shop_time}}`, `{{location}}`, `{{video_call_rules}}`
  - Rule **ON/OFF** switch + delete + notun rule add
  - **Match test** box diye check kora jay kon rule kobe fire hobe
- Menu option (1/2/3/4) ar video-call flow sob somoy FAQ er age check hoy.
- FAQ uttor dashboard er **Replies tab** eo dekha jabe (karon uttor
  index.js er real `/reply` path diye jay - delivery receipt o ashe).
- FAQ activity log tools page e dekha jay.

## #5 Google Review Request

1. Tools page e apnar shop er **Google review/maps link** paste kore
   Save korun (`v14-settings.json` e save hoy; env fallback: `REVIEW_LINK`).
2. **Single send:** customer number diye "Ei customer ke pathao".
3. **Bulk send:** "Sob active customer ke pathao" - prottekta message er
   majhe 1.7 sec gap, STOP-kora customer auto-skip, progress bar + live
   count dekha jay.
4. Message format: shop header + Dear <customer name> + review link +
   5-star request.

## #12 PWA (Phone e App er moto)

- **Android/Chrome:** dashboard khulun -> browser menu -> **Add to Home
  screen** -> full-screen app er moto cholbe, icon soho.
- **iPhone:** Safari te Share -> **Add to Home Screen**.
- Serve kora hoy: `/manifest.json`, `/sw.js`, `/icon.svg` - ebong dashboard
  er HTML e PWA meta tags + service worker registration auto-inject hoy
  (v14.js GET / handler replace kore, fallback sendFile intact).

---

## API (API_KEY set thakle same key lage)

| Endpoint | Kaj |
|---|---|
| `GET /v14` | Tools page (UI) |
| `GET /v14/settings` | Review link + FAQ rules + activity log |
| `POST /v14/settings` | `{ "reviewLink": "https://..." }` |
| `POST /v14/faq` | `{ "faq": [ {id, keywords, answer, enabled} ] }` |
| `POST /v14/faq/test` | `{ "text": "dam koto?" }` -> kon rule match hobe |
| `POST /v14/review/send` | `{ "number": "9876543210" }` single send |
| `POST /v14/review/bulk` | Sob active customer ke pathano (background job) |
| `GET /v14/review/job` | Bulk job er live status |

## Notes

- Dashboard er version text ekhono **1.13.0** dekhabe (eta index.js er
  `/status` API theke ashe) - features thik-i cholbe.
- FAQ/review settings `v14-settings.json` e thake. Render redeploy hole
  `store.json` er moto ei file-o clear hoy - review link ta abar save
  korte hobe (FAQ rules tokhon built-in defaults e fire jabe).
- Kono bhole jodi v14 layer bad dite chao: package.json er start script
  `node index.js` kore Render e redeploy korun - index.js ekdom untouched,
  tai kono risk nei.
