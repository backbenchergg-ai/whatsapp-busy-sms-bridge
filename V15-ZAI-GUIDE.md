# MMSK v1.15.0 - Z AI Chatbot Guide
(AI apnar nijer reply theke train hobe)

## Ki korbe

- Customer er question **FAQ keyword rule e match NA korle** Z.ai (GLM) diye auto reply jabe.
- **AI apnar NIJER reply theke shikhe:** apni WhatsApp app ba dashboard theke je reply pathan, seta automatic bhabe "Customer question -> Owner reply" pair hisebe `v14-ai-kb.json` e save hoy (log: "learned").
- AI prottek answer korar somoy apnar latest **24 ta real reply** example hisebe dekhe, **apnar style e** answer likhe.
- Auto message gulo (menu, BUSY bill/payment, review request, FAQ answer, AI er nijer reply) filter kora - training KB te dhuke na.
- FAQ rules (dam koto / kothay / khule ...) age check hoy - oi gulo fast + deterministic. Tarpor Z AI.
- Menu option (1/2/3/4) aager moto index.js e cholbe - AI oi gulo touch kore na.

## Setup (5 minute)

1. **https://z.ai/model-api** te free account khulun (email + password, credit card lagbe na).
2. **z.ai/manage-apikey/apikey-list** e "Create API Key" -> key copy korun (GLM-4.5-Flash 100% free tier).
3. Render dashboard > apnar service > **Environment** > Add:
   - `ZAI_API_KEY` = apnar key (required)
   - `ZAI_MODEL` = `glm-4.5-flash` (optional, default; `glm-4.7-flash` o free)
   - `ZAI_BASE_URL` = `https://api.z.ai/api/paas/v4` (optional, default)
4. Save korun -> Render auto redeploy hobe.
5. Key na thakle Z AI silently inactive thake - FAQ + menu aager moto cholbe.

## /v14 tools page (dashboard er ghori button theke)

- **Z AI ON/OFF toggle** - ek sathe sob customer er AI reply bondho/r korbe.
- **AI test box** - customer er moto question likhe AI er draft reply dekhun (karo kache pathabe na).
- **KB dekhun** - kon question er jonno kon apnar reply shikheche; ekta ekta X chap e delete.
- **KB export / Import save** - `v14-ai-kb.json` Render e ephemeral (restart hole muche jay), tai shikhe jawa pairs export kore rekhe din; notun deploy er por paste kore "Import save" chapun.
- **Activity log** - kothay AI reply dilo / ki shiklo / fail holo.

## Safety limits (khoroch 0 rakhar jonno)

- Per customer **45 second** gap e ekta AI reply.
- Ghonte maximum **30 AI call** (cap reach hole menu normal jabe).
- AI fail korle customer ke normal "owner confirm kore janaben" message jabe - unanswered thake na.
- KB e maximum **400 pair** save hoy (purano muche jay).
- AI kokhono **dam/stock banabe na** - na janle bole owner confirm kore janabe.
- STOP kora customer ke AI reply kore na.

## Note

- AI er nijer reply KB te jabe na - sudhu **apnar verified reply** e sikhbe (jeno bhul gulo spread na kore).
- KB export ta mashe mashe niye rakhun - Render free tier e file ephemeral.
- Z AI OFF korle v1.14.0 er moto FAQ + menu chole.
- API key sudhu Render env e ache - repo te kono secret nai.
