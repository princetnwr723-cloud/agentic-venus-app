> **Purana (superseded 26 Dec 2026):** postman abb Supabase Edge Function hai, Cloudflare Worker nahi. Nayi guide: `docs/SUPABASE-SETUP-Prince.md`. Neeche wala Cloudflare setup abb mat karo.

# Postman setup — Prince checklist (app se plan buy, Vercel khatam)

Bhai, postman = Cloudflare ka chhota free worker. Sirf payment/plan ki khabar
rakhta hai. Agent, chat, tumhari/user ki key isme kabhi nahi jati.
Website sirf landing rahegi. App PC/Mac/Linux/Android par chalega.

## Step 1 — Cloudflare Worker banao
Direct link: https://dash.cloudflare.com/?to=/:account/workers-and-pages
1. Create Worker, naam: `agenticvenus-postman`, Deploy.
2. Edit code me repo ki `postman/worker.mjs` poori file paste karke Deploy.
   (Ya wrangler se: `postman/wrangler.toml` ready hai.)
3. Worker ka address note karo: `https://agenticvenus-postman.<subdomain>.workers.dev`
4. Screenshot bhejo (address dikhe, secret nahi).

## Step 2 — Secrets dalo (dashboard se seedha, chat me kabhi nahi)
Worker -> Settings -> Variables and Secrets -> Add -> type **Secret**.
Ek-ek karke ye naam dalo, value purani jagah (Vercel/Whop/Firebase dashboard)
se copy karke seedha yahan paste karo:
- `WHOP_API_KEY`
- `WHOP_WEBHOOK_SECRET`
- `WHOP_PLAN_PRO`
- `WHOP_PLAN_PLUS`
- `WHOP_PLAN_MAX`
- `WHOP_COMPANY_ID` (agar hai)
- `ROUTINE_RUNNER_SECRET` (wahi purani value, taaki dono taraf signature mile)
- `FIREBASE_PROJECT_ID`
- `FIREBASE_CLIENT_EMAIL`
- `FIREBASE_PRIVATE_KEY`
- `OWNER_EMAILS` (tumhara login email)
- `RESEND_WEBHOOK_SECRET` (baad me, coworker email ke time)
- `COMPOSIO_API_KEY` (app me Connectors ke liye; ye na ho to Connectors screen setup note dikhayegi, crash nahi hogi)

Connectors ke liye worker ka naya code (`postman/worker.mjs`) dobara Deploy bhi karna hai — sirf secret dalna kaafi nahi, kyunki `/composio` wala hissa naye code me hai.
Har step par screenshot bhejo, value dikhni nahi chahie, sirf naam.

## Step 3 — Health check
Browser me kholo: `https://agenticvenus-postman.<subdomain>.workers.dev/health`
Sab naam ke aage `true` aana chahie. Screenshot bhejo.

## Step 4 — Whop webhook postman par
Direct link: https://whop.com/ -> Developer -> Webhooks.
Naya webhook address: `https://agenticvenus-postman.<subdomain>.workers.dev/whop/webhook`
Events wahi purane wale chuno. Purana Vercel webhook abhi mat hatao —
pehle $1 trial test pass, phir purana band karenge.

## Step 5 — App build me postman address
GitHub repo `agentic-venus-app` -> Settings -> Secrets and variables -> Actions
-> Variables me `NEXT_PUBLIC_POSTMAN_URL` = worker address dalo.
Phir naya build chalao. App checkout/state/portal postman se karega.

## Step 6 — $1 trial test (sabse zaroori)
1. Naya account, app login, plan card se $1 trial buy karo, apni key dalo.
2. Plan active dikhna chahie, agent "hi" ka jawab de.
3. Cancel karo, screenshot bhejo.
Pass ho jaye to: purana Whop Vercel webhook band, landing Cloudflare par,
phir Vercel delete. Usse pehle Vercel delete mat karna bhai.

## Sach saaf
- Trial variant id postman Firestore `ops/whopTrialVariants` se padhta hai
  (website ne pehle bana diye the). Na mile to normal price lagega, app
  jhootha $1 nahi dikhayega.
- Channels/voice/meeting/sites jaise public-endpoint wale kaam postman par
  nahi chalenge; wo agent machine/server wale faisle ke baad honge.
  Poori list: `docs/VERCEL-TO-POSTMAN-AUDIT-Prince.md`
