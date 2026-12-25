# Separate app: Firebase sync + Settings API key se AI working

Bhai, ye alag app hai. Main repo me koi commit nahi. Website nahi khulegi.

## Kya joda hai
- Firebase sync patch laga diya: chats, profile, plan same Firebase se.
  `lib/firebase-sync.ts`, firestore.rules me profile wala block, `.env.local.example`.
- Settings → API keys: login ke baad user apni key dalega, Save karega,
  **Test AI** dabayega, "AI is working" aayega, phir chat me AI jawab dega.
- **Key device AUR Firebase dono me SEALED (encrypted) save hoti hai**
  (AES-256-GCM, `lib/sealed-keys.ts`, Firebase me
  `users/{uid}/tijori/appKeys`, device par ciphertext hi). Same profile se
  kisi bhi phone/PC par login karte hi key apne aap khul jati hai —
  **dubara dalne ki zarurat nahi**. Plain key kahin save nahi hoti.
  Model hamesha user ka, trial me bhi. House key kabhi nahi.
- E2B key bhi isi sealed box me device + Firebase save hogi.
- Ek sach: jo key sirf purani website par saved hai (server vault wala
  placeholder), use app khud nahi khol sakta kyunki uski chabi website
  server par hai. Wo key **ek baar** app Settings me dal do, uske baad
  hamesha auto — har device par, bina dubara dale.

## Prince ko kya-kya karna hai
1. Vercel Environment Variables se 6 public `NEXT_PUBLIC_FIREBASE_*` value
   dashboard se seedha `.env.local` file me dalo. Chat me kabhi nahi.
2. Firebase Console → Firestore → Rules: nayi `firestore.rules` publish karo,
   screenshot bhejo. Direct link: https://console.firebase.google.com/
3. Authentication → Authorized domains me `localhost` check karo.
4. App build karke login karo, Settings me apni API key dalo, Test AI dabao.
5. Chat me "hi" bhejo. Jawab aaye to screenshot bhejo, wahi asli saboot hai.
6. Dusre phone/PC par same profile login karo — key apne aap aani chahie,
   Settings me Connected dikhe, bina key dale chat chalni chahie.
7. Website par chat/profile badlo, app me same login par wahi dikhna chahie.

## Sach saaf
- Test pass: Firebase sync 6/6, sealed keys 5/5 (seal/open, dusra account
  nahi khol sakta, device+Firebase merge, plain key doc me nahi), Test AI logic pass.
- Firestore rules me nayi line nahi chahie: `users/{uid}/tijori/**` owner
  wala rule sealed box ko pehle se cover karta hai (rules publish ho to).
- Asli device build + asli key test tumhare device par hoga, kyunki key
  chat me kabhi nahi aani chahie.
- Google/Apple/GitHub popup app ke andar atak sakta hai, email/password pakka.
