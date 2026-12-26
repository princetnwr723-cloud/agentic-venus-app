# Supabase setup — Prince ki poori list (postman abb Supabase par)

Bhai, postman Cloudflare Worker se Supabase par aa gaya hai. Wahi kaam hai:
plan buy, billing, Whop khabar, connectors (Composio), coworker email inbox.
Agent, chat, user ki key isme kabhi nahi jati. Neeche **sab kuch ek saath**
hai — account, project, function, saare secrets, GitHub values, webhook,
test. Kuch baad me yaad karke nahi jodna padega.

**Pehle ye sach:** Supabase free signup par card nahi lagna chahiye, lekin
maine tumhare account se signup karke verify nahi kiya hai. Agar kahin card
maange to wahi ruk jana aur screenshot bhejna, card mat daalna.

---

## Step 1 — Supabase account + project banao
Direct link: https://supabase.com/dashboard
1. **Sign up** — GitHub se ya email se, jo aasan lage. Wahi email use karo
   jo tum sambhalte ho (pause ki warning email yahi aayegi).
2. **New project** dabao.
   - Name: `agenticvenus-postman`
   - Database password: **Generate a password** dabao aur use apne password
     manager / notes me save kar lo. Ye password chat me kabhi mat bhejna.
     Roz ke kaam me iski zaroorat nahi padegi.
   - Region: **Mumbai (ap-south-1)** mile to wahi, nahi to **Singapore**.
   - Plan: **Free**.
3. Project banne me 1–2 minute lagega. Ban jaye to screenshot bhejo
   (project ka naam dikhe, password nahi).

## Step 2 — Activity table banao (free project pause na ho isliye)
Free project 7 din tak database activity na mile to pause ho sakta hai.
Isliye postman har call par ek chhoti si row update karega. Uske liye ek
table chahiye, ek baar banana hai:
1. Left menu → **SQL Editor** → **New query**.
2. Neeche wala poora code paste karke **Run** dabao:

```sql
create table if not exists public.postman_activity (
  id int primary key,
  last_seen timestamptz not null default now()
);
insert into public.postman_activity (id) values (1)
on conflict (id) do nothing;
alter table public.postman_activity enable row level security;
```

3. "Success" aaye to screenshot bhejo. (Row level security on hai, matlab
   bahar wala is table ko padh/likh nahi sakta; sirf postman apni andar
   wali key se likhega.)

## Step 3 — Edge Function banao (postman ka code)
Direct link: https://supabase.com/dashboard → apna project → left menu
**Edge Functions**.
1. **Deploy a new function** → **Via Editor**.
2. Function ka naam exactly: `postman` (chhota, yahi naam URL me aayega).
3. Editor me jo sample code hai use poora hatao, aur repo ki file
   `supabase/functions/postman/index.ts` ka **poora code** paste karo.
   (Commit ke baad ye file GitHub par milegi; wahan se copy karna.)
4. **Deploy function** dabao.
5. Deploy ho jaye to function kholo → **Details / Settings** →
   **Verify JWT** ko **OFF** karo.
   Kyun: app Supabase ka token nahi, Firebase login token bhejta hai, aur
   Whop/Resend webhook koi token nahi bhejte. Postman code khud har ek ki
   jaanch karta hai — Firebase token ki signature, Whop ki signature,
   Resend ki signature. Verify JWT on raha to sab call darwaze par hi ruk
   jayegi.

## Step 4 — Saare secrets daalo (poori list, ek saath)
Direct link: project → **Edge Functions** → **Secrets**
(ya Project Settings → Edge Functions → Secrets).
Ek-ek karke **Add new secret** se ye naam daalo. Value purani jagah se
copy karke seedha yahan paste karo — **chat me kabhi mat bhejna, screenshot
me value dikhni nahi chahiye, sirf naam.**

### Zaroori (ye na hon to plan buy / connectors nahi chalenge)
| Secret ka naam | Value kahan se milegi |
|---|---|
| `WHOP_API_KEY` | Whop dashboard → Developer → API keys (wahi purani key jo Vercel/Cloudflare me thi) |
| `WHOP_WEBHOOK_SECRET` | Step 6 me naya Whop webhook banega, usi ka secret (`ws_...` se shuru) |
| `WHOP_PLAN_PRO` | Whop → Pro product ke plan/variant ki ID (purani value hi) |
| `WHOP_PLAN_PLUS` | Whop → Plus plan/variant ID |
| `WHOP_PLAN_MAX` | Whop → Max plan/variant ID |
| `ROUTINE_RUNNER_SECRET` | **Wahi purani value** jo Vercel/Cloudflare me thi — badli to purane checkout signature match nahi honge |
| `FIREBASE_PROJECT_ID` | Firebase Console → Project settings → General → Project ID |
| `FIREBASE_CLIENT_EMAIL` | Firebase service account file ke andar `client_email` wali line |
| `FIREBASE_PRIVATE_KEY` | Usi service account file ke andar `private_key` wali poori value, `-----BEGIN PRIVATE KEY-----` se `-----END PRIVATE KEY-----` tak. `\n` wale roop me paste karo to bhi chalega, asli line-break ke saath bhi |
| `COMPOSIO_API_KEY` | Composio dashboard → Settings → API Keys (project wali key) |

Firebase service account file na mile to: Firebase Console → Project
settings → **Service accounts** → **Generate new private key**. File
download hogi, usi me `client_email` aur `private_key` dono hain. File
kisi ko mat bhejna, chat me bhi nahi.

### Optional (hon to daalo, na hon to kaam chalega)
| Secret ka naam | Kab chahiye |
|---|---|
| `WHOP_COMPANY_ID` | Whop company/account ID, agar pehle use ho raha tha |
| `WHOP_PLAN_PRO_TRIAL` | $1 trial variant ID; na ho to postman Firestore se padh lega |
| `WHOP_PLAN_PLUS_TRIAL` | Plus trial variant ID |
| `WHOP_PLAN_MAX_TRIAL` | Max trial variant ID |
| `OWNER_EMAILS` | Tumhara login email (owner ko full access, checkout block) |
| `RESEND_WEBHOOK_SECRET` | Coworker email ke time; abbhi chhod sakte ho |
| `APP_PUBLIC_URL` | Default `https://www.agenticvnus.xyz` hai; badalna ho tabhi daalo |
| `COMPOSIO_BASE_URL` / `COMPOSIO_TOOL_VERSION` | Default sahi hai, mat daalo |

**Ye do naam tumhe daalne hi nahi hain:** `SUPABASE_URL` aur
`SUPABASE_SERVICE_ROLE_KEY` — Supabase khud function ke andar de deta hai.

Secrets daalne ke baad function dobara deploy karne ki zaroorat nahi,
nayi value turant lag jati hai.

## Step 5 — Project URL + anon key GitHub me daalo (app ke liye)
1. Supabase project → **Project Settings** → **API Keys** (kuch dashboard
   me **Settings → API**). Wahan milega:
   - **Project URL**: `https://<project-ref>.supabase.co` jaisa
   - **anon / publishable key**: lambi si key, `eyJ...` ya `sb_publishable_...`
     se shuru hogi.
2. Ye anon key **public hai, secret nahi hai** — bilkul Firebase web key
   jaisi. Ye sirf project ka naam batati hai; isse koi data nahi padh
   sakta, paisa nahi kharch kar sakta. Asli owner keys Step 4 wale secrets
   me band hain, app me kabhi nahi jati.
3. GitHub repo `agentic-venus-app` → **Settings → Secrets and variables →
   Actions → Variables** tab → **New repository variable**, do variable:
   - `NEXT_PUBLIC_SUPABASE_URL` = Project URL
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = anon/publishable key
4. Build workflow me ye do line env me honi chahiye (jahan
   `NEXT_PUBLIC_FIREBASE_*` wali lines hain, wahi):
   ```yaml
   NEXT_PUBLIC_SUPABASE_URL: ${{ vars.NEXT_PUBLIC_SUPABASE_URL }}
   NEXT_PUBLIC_SUPABASE_ANON_KEY: ${{ vars.NEXT_PUBLIC_SUPABASE_ANON_KEY }}
   ```
   Workflow file tumhe khud GitHub par edit karni hogi (mujhe workflow
   push ki permission nahi hai). Screenshot bhej dena, main check kar dunga.
5. Phir naya app build chalao. Naya APK purane par install karo.

## Step 6 — Whop webhook Supabase par
Direct link: https://whop.com/ → Developer → Webhooks → **Add webhook**.
- Naya address (apna project-ref daalo):
  `https://<project-ref>.supabase.co/functions/v1/postman/whop/webhook`
- Events wahi purane wale chuno jo pehle wale webhook par the.
- Webhook bante hi jo secret mile (`ws_...`), wahi Step 4 ke
  `WHOP_WEBHOOK_SECRET` me daalo.
- **Purana webhook abbhi mat hatao.** Pehle $1 trial test pass, phir purana
  band karenge. Dono chalein to bhi nuksaan nahi — postman duplicate khabar
  pehchan kar dusri baar plan nahi deta.

Resend webhook (baad me, coworker email ke time) ka address hoga:
`https://<project-ref>.supabase.co/functions/v1/postman/resend/webhook`

## Step 7 — Test (isi order me)
1. **Health check:** browser me kholo
   `https://<project-ref>.supabase.co/functions/v1/postman/health`
   Jawab me `"ok":true`, `"host":"supabase"` aur har zaroori naam ke aage
   `true` aana chahiye. Screenshot bhejo (isme koi secret value nahi hoti,
   sirf naam aur true/false).
2. **Phone par connectors:** naya APK kholo → Connectors. Setup note ki
   jagah apps ki list aani chahiye. Ek app Connect karke dekho.
3. **$1 trial test:** naya account → plan card se $1 trial buy → plan
   active dikhe → cancel karo. Screenshot bhejo.
4. Teeno pass ho jayein to: purana Whop webhook band, Cloudflare worker
   delete. Usse pehle kuch delete mat karna bhai.

## Chat me kabhi mat bhejna
- Kisi bhi secret ki value (Whop, Composio, Firebase private key, webhook
  secret, database password)
- Firebase service account wali file
- Screenshot jisme value dikh rahi ho — sirf naam wala screenshot bhejo

## Sach saaf
- Free project 7 din database activity na mile to pause ho sakta hai.
  Postman har call par activity row update karega, aur app khulne par
  billing/connectors call hoti hai, isliye roz ke use me pause nahi hona
  chahiye. Phir bhi Supabase warning email bheje to dashboard khol lena,
  ya mujhe bol dena.
- Composio ki apni limit alag hai: Hobby par managed apps ki cap
  20,000 calls/month hai. Users badhne par Composio Pro sochna padega —
  ye Supabase se alag kharcha hai.
- Supabase deploy aur card-free signup maine tumhare account se verify
  nahi kiya hai; pehla asli test Step 7 wala health check hai.
