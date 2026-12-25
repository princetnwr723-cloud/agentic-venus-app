# AgenticVenus — Same App, Separate (Prince)

Bhai, ye alag app hai lekin **bilkul main website/repo jaisa same** hai.
Reason simple hai: isme wahi main repo ka poora UI code hai —
`app/`, `components/`, `lib/`, `public/` (buddies, logos, icons) sab same.
Koi naya design nahi banaya. Sirf shell alag hai taaki website na khule.

## Kya same hai
- Login screen, dashboard/chat, coworkers, tools, routines, plans,
  settings, marketplace, connectors — sab main repo wale page/component.
- Turquoise logo, fuzzy plush buddies, real tool logos, dots pill,
  "Working on it", ek browser button, plan card copy — sab same.
- Product copy English hai, jaise main app me hai.

## Kya alag hai (sirf shell)
- **Mac / Windows / Linux:** `desktop/local-main.js` — Electron app ke andar
  bundled local server (127.0.0.1) chalta hai, window wahi same UI kholti hai.
  Website kabhi nahi khulti. Tray me band karke bhi app rehta hai.
- **iPhone / Android:** `mobile/` Capacitor, `server.url` hata diya.
  `mobile/scripts/bundle-same-ui.mjs` built UI ko app ke andar bundle karta hai.
  Website kabhi nahi khulti.
- `next.config.mjs` me sirf `output: "standalone"` joda hai (bundled server ke liye).
  UI code ek line bhi nahi badla.

## Build order
1. Root: `npm install && npm run build` (Firebase public env chahiye build ke liye)
2. PC: `cd desktop && npm install && npm run dist:win` / `dist:mac` / `dist:linux`
3. Mobile: `cd mobile && node scripts/bundle-same-ui.mjs && npx cap sync`
   phir Xcode (iPhone) / Android Studio se build.

## Sach saaf
- Real screenshot isi code ko local chala kar liye hain (login PC + mobile).
- Dashboard login ke baad dikhega; bina login ke wahi login card pehle aata hai,
  bilkul main app jaisa.
- AI working / best server baad ka kaam hai, jaise tumne kaha.
- Main repo me koi commit nahi kiya. Ye alag ZIP hai.
- Asli device build test (Mac/Windows/Linux/iPhone/Android) abhi baaki hai.
