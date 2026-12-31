# Blood Browser — AgenticVenus fast web reader

Prince, ye service public website padhne ke liye hai. Agent ko naye tools
nahi dikhte: agent wahi ek `web.read` door use karta hai, peeche router
decide karta hai —

- public research / prices / compare → **Blood Browser** (fast reader)
- login / click / form / checkout / payment → **cloud computer browser**
- email / calendar / docs → **Composio** connected app
- local folder / PC code → **Venus Harness** (chat box se choose karne par)

Blood fail ho, page block ho ya service band ho to kaam rukta nahi: purana
reader aur phir cloud browser fallback hai. Har result ke saath source link
aata hai.

## Chalana kaise hai — Render free, card nahi lagega (ek baar ka setup)

Poori list pehle: Render account (GitHub se sign in, card nahi), is repo
ka Blueprint, phir Supabase me 2 secret naam, phir postman workflow ek
baar. Bas. Kharcha $0. Service 15 minute khaali rahe to so jati hai,
agle kaam par khud jaag jati hai — jaagne tak agent purane reader se
jawab de deta hai, kaam rukta nahi.

1. https://dashboard.render.com/register par **GitHub** se sign in karo
   (wahi GitHub jisme agentic-venus-app repo hai). Card nahi maangega.
2. https://dashboard.render.com/blueprint/new kholo, repo
   **princetnwr723-cloud/agentic-venus-app** choose karo, Blueprint ka
   naam jo aaye wahi rehne do, **Apply** dabao. `agenticvenus-blood`
   service free plan par ban jayegi, token Render khud bana dega.
3. Service khulne par upar uska address dikhega, aisa:
   `https://agenticvenus-blood.onrender.com` — ye copy karo.
4. Usi service me **Environment** kholo, `BLOOD_BROWSER_TOKEN` ki value
   copy karo. Ye value chat/repo me kabhi mat likho.
5. https://supabase.com/dashboard/project/beeiknlluuxiohvtbsfp/functions/secrets
   par do secret add karo:
   - `BLOOD_BROWSER_URL` = step 3 wala address
   - `BLOOD_BROWSER_TOKEN` = step 4 wali value
6. Postman workflow ek baar chalao:
   https://github.com/princetnwr723-cloud/agentic-venus-app/actions/workflows/supabase-postman.yml
   phir ye kholo:
   https://beeiknlluuxiohvtbsfp.supabase.co/functions/v1/postman/health
   Jawab me `bloodBrowser.configured: true` aana chaahie.
7. App me Settings → **Check for update** se latest version lo, phir
   agent ko bolo: "Delhi ke 20 hotels compare karo" — pehla jawab
   service jaagne ki wajah se purane reader se aa sakta hai, uske baad
   wale research kaam Blood se fast honge.

Desktop/app server ke liye bhi wahi do naam env me rakhe ja sakte hain
(`.env.example` me naam diye hain, values kabhi repo me nahi).

## Band karna ho to (kill switch)

`BLOOD_BROWSER_ENABLED=false` set kar do (Supabase secret + app env).
Agent turant purane reader + cloud browser par wapas chala jayega.
Koi data loss nahi, koi user setting nahi badlegi.

## Safety

- Sirf public http(s) pages. Private/internal address code me hi blocked.
- User ki API key, login cookie ya session is service ko kabhi nahi jata.
- Blood Browser naya hai aur uska TLS audit nahi hua hai, isliye ye sirf
  public page reader hai — secrets wale kaam ke liye kabhi nahi.
- Container read-only hai, memory/CPU limit lagi hai, token zaroori hai.
