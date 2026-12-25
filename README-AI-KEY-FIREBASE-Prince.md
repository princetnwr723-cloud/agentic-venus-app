# Separate app: Firebase sync + Settings API key se AI working

Bhai, ye alag app hai. Main repo me koi commit nahi. Website nahi khulegi.

## Kya joda hai
- Firebase sync patch laga diya: chats, profile, plan same Firebase se.
  `lib/firebase-sync.ts`, firestore.rules me profile wala block, `.env.local.example`.
- Settings → API keys: login ke baad user apni key dalega, Save karega,
  **Test AI** dabayega, "AI is working" aayega, phir chat me AI jawab dega.
- Key sirf usi device par rehti hai, Firestore me plain kabhi nahi jati.
  Model hamesha user ka, trial me bhi. House key kabhi nahi.
- E2B key bhi Settings se device par save hogi.

## Prince ko kya-kya karna hai
1. Vercel Environment Variables se 6 public `NEXT_PUBLIC_FIREBASE_*` value
   dashboard se seedha `.env.local` file me dalo. Chat me kabhi nahi.
2. Firebase Console → Firestore → Rules: nayi `firestore.rules` publish karo,
   screenshot bhejo. Direct link: https://console.firebase.google.com/
3. Authentication → Authorized domains me `localhost` check karo.
4. App build karke login karo, Settings me apni API key dalo, Test AI dabao.
5. Chat me "hi" bhejo. Jawab aaye to screenshot bhejo, wahi asli saboot hai.
6. Website par chat/profile badlo, app me same login par wahi dikhna chahie.

## Sach saaf
- Test pass: Firebase sync 6/6, local key save + Test AI logic pass.
- Asli device build + asli key test tumhare device par hoga, kyunki key
  chat me kabhi nahi aani chahie.
- Google/Apple/GitHub popup app ke andar atak sakta hai, email/password pakka.
