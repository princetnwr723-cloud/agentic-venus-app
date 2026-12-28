// Removed 28 Dec (Prince): system-browser (Edge) sign-in looped on the
// login page and never finished. PC sign-in is back inside the app
// window — see components/auth/LoginScreen.tsx (popupOnly on desktop)
// and desktop/local-main.js (auth popup inside the app, never Edge).
export {};
