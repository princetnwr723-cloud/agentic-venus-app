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

## Chalana kaise hai (ek baar ka setup)

1. Ek chhote Linux server/container host par is folder me:
   `BLOOD_BROWSER_TOKEN=<lamba-random-token> docker compose up -d`
   Token khud banao, chat/repo me kabhi mat likho.
2. Service ko TLS reverse proxy ke peeche rakho (https). Seedha public
   internet par bina token/TLS ke mat kholo.
3. Supabase Dashboard → Edge Functions → Secrets me do naam add karo:
   `BLOOD_BROWSER_URL` = service ka https address,
   `BLOOD_BROWSER_TOKEN` = wahi token.
4. Postman workflow ek baar chalao, phir health dekho:
   `https://beeiknlluuxiohvtbsfp.supabase.co/functions/v1/postman/health`
   Jawab me `bloodBrowser.configured: true` aana chaahie.
5. Desktop/app server ke liye bhi wahi do naam env me rakho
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
