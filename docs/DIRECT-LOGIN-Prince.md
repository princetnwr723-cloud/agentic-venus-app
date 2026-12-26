# Direct login — postman beech me nahi hai

Prince ka rule (26 Dec 2026): login ke liye postman me kuch add nahi hoga,
koi key Worker me nahi jayegi, 400 lines delete/paste nahi hoga.

## Abb login kaise chalta hai
- Android app: Google/Apple/GitHub dabane par phone par usi company ki
  native sign-in sheet khulti hai (app ke andar). Token seedha Firebase ko
  jata hai, login ho jata hai. Browser nahi khulta, localhost nahi aata.
- PC app: Firebase ka portal app ki apni window me khulta hai.
- Email/password: pehle ki tarah app ke andar.
- Postman: sirf plan buy / Whop webhook / billing / coworker email inbox.
  Login se uska koi lena-dena nahi. Purana deployed postman hi sahi hai,
  use chhedne ki zaroorat nahi, koi nayi key nahi dalni.

## Keys kahan hain (postman me nahi)
1. GitHub secret `GOOGLE_SERVICES_JSON` — Firebase console se Android app
   `com.agenticvenus.app` ki `google-services.json` file ka poora text.
   Repo: Settings -> Secrets and variables -> Actions -> New repository secret.
2. Firebase console -> Project settings -> Your apps -> Android app ->
   Add fingerprint -> SHA-1:
   `B5:3F:E3:BA:EF:1E:98:F5:AF:EB:5E:1E:0E:6F:F1:18:9E:90:E8:36`
   (ye app ki fixed debug signing key hai, secret nahi hai)
   Uske baad wahi se nayi `google-services.json` download karke upar wale
   GitHub secret me daal do.
3. Firebase console -> Authentication -> Sign-in method: Google on rakho
   (Apple/GitHub use karne hain to wo bhi on).

Bas ye teen cheej ek baar. Uske baad naya APK build -> install -> Google
dabao -> sheet me account chuno -> seedha chat.
