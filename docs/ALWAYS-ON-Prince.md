# Always-on agent — Prince setup (app band ho tab bhi chale)

Bhai, ye feature do hisso me hai:

1. **User ki marzi (opt-in):** Settings → **Always-on agent** card. User switch on kare
   tabhi uski API key encrypted (sealed) hokar server par jati hai. Switch off karte hi
   key delete + chalta kaam band. Jo opt-in na kare, uska sab pehle jaisa — routine
   app khulne par chalta hai.
2. **Runner:** wahi Supabase postman function (`/jobs` route). Kaam chhote tukdo
   (steps) me chalta hai, har tukda apni haal Firestore me save karta hai, agli call
   wahi se aage badhti hai. Isliye Edge Function ki 150-second seema ke andar rehta hai.

## Tumhe kya karna hai (poori list, ek saath)

**Koi naya secret nahi hai.** Runner wahi `ROUTINE_RUNNER_SECRET` use karta hai jo
pehle se Supabase secrets me hai.

### Step 1 — Postman redeploy (naya code live karna)
GitHub repo `agentic-venus-app` → **Actions** tab → postman deploy workflow → **Run workflow**.
(Commit ke baad hi ye hoga; commit meri taraf se nahi hoga, tumhari permission ke baad.)

Direct link: https://github.com/princetnwr723-cloud/agentic-venus-app/actions

### Step 2 — Har minute runner ko jagana (pg_cron, ek baar)
Supabase Dashboard → **SQL Editor** → New query → neeche wala SQL chalao.
`YOUR_PROJECT_REF` ki jagah apna project ref, aur `PASTE_ROUTINE_RUNNER_SECRET_HERE`
ki jagah wahi value jo Supabase secrets me `ROUTINE_RUNNER_SECRET` me hai
(dashboard se copy karo, chat me kabhi mat bhejna).

Direct link: https://supabase.com/dashboard/project/_/sql/new

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- secret ko vault me rakho (SQL history me saaf nahi dikhega baad me)
select vault.create_secret('PASTE_ROUTINE_RUNNER_SECRET_HERE', 'alwayson_runner_secret');

select cron.schedule(
  'venus-always-on-tick',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/postman/jobs',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-runner-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'alwayson_runner_secret')
    ),
    body := '{"action":"tick"}'::jsonb
  );
  $$
);
```

Check karne ke liye: `select jobname, schedule, active from cron.job;`
Band karna ho to: `select cron.unschedule('venus-always-on-tick');`

**Note:** Cron na bhi lagao to kaam chalega — job bante hi runner khud agli call
kar leta hai (self-chain), aur phone ka exact alarm bhi routine ko jagata hai.
Cron sirf safety net hai: agar koi tukda beech me mar jaye, ya routine ka time
PC/iPhone par aaye jahan alarm nahi hai, to minute wala tick use utha leta hai.
Lekin sahi always-on ke liye cron lagana zaroor — 2 minute ka kaam hai.

### Step 3 — Firestore rules deploy (job card live dikhne ke liye)
Repo ki `firestore.rules` me `alwaysJobs` / `alwaysOn` read-only rules jude hain.
Firebase Console → Firestore → Rules me nayi file paste karke Publish karo,
ya CLI se `firebase deploy --only firestore:rules`.

Direct link: https://console.firebase.google.com/project/_/firestore/rules

Rules na bhi deploy ho to result chat me text bankar aayega hi; sirf live
progress card (Stop/Approve button chat ke andar) nahi dikhega. Approve/Stop
Settings → Always-on se bhi hota hai.

### Step 4 — Apne phone par test
1. Settings → API keys me apni key saved ho.
2. Settings → **Always-on agent** → provider + model chuno → **Switch on always-on**.
3. Ek routine banao 2 minute baad ki (jaise "Aaj ki top 3 khabrein batao").
4. App poori band kar do.
5. Time par notification aana chahiye "Running in the background", phir result
   ki notification + chat me jawab.
6. Phir Settings → Always-on → **Switch off and delete my saved key** karke dekho
   ki agli routine pehle jaise app khulne par hi chalti hai.

## Hisaab (Supabase free seema)
- Free: 150s wall clock / call, 500,000 function calls / month.
- Ek aam job (5–15 steps) ≈ 2–5 calls. Cron tick = 43,200 calls/month.
- 50–60 user, har ek din me ~5 job: ≈ 45,000–90,000 calls/month + cron ≈ **1.3 lakh** —
  free ke andar aaram se.
- Pro ($25/month) tab lagega jab calls ~4 lakh/month ke paas jayein
  (lagbhag 60 user × 20 bade job roz) ya 400s wali lambi call chahiye ho.
  Usse pehle nahi.

## Sach jo nahi ban sakta
- ChatGPT/Claude **plan sign-in** background me nahi chal sakta — uske liye API key
  wala provider chahiye. Card ye saaf bolta hai.
- Agent **kabhi pay nahi karega** — pay/buy/order button block hai, handoff milega.
- Approval wala kaam (email bhejna, kuch badalna) bina tumhare Approve ke nahi hoga,
  chahe app band ho — notification aayegi, job ruk kar intezaar karega.
