import { initializeApp, getApps, getApp, type FirebaseOptions } from "firebase/app";
import { browserLocalPersistence, browserPopupRedirectResolver, browserSessionPersistence, getAuth, indexedDBLocalPersistence, initializeAuth, type Auth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

// All values come from env vars so real keys never live in the repo.
// Set these in .env.local for local dev and in the app build environment →
// Settings → Environment Variables for deploys. See .env.local.example.
// Build-time guard: if the public Firebase config is missing (e.g. GitHub
// Actions secrets not added yet), prerendering every page crashed with
// auth/invalid-api-key and the whole app build failed (exit code 1).
// A placeholder config lets the build finish; login/chats only work once
// the real NEXT_PUBLIC_FIREBASE_* values are set. Never a real key here.
export const firebaseConfigured = Boolean(process.env.NEXT_PUBLIC_FIREBASE_API_KEY);
const firebaseConfig: FirebaseOptions = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY || "AIzaSyBuildPlaceholder000000000000000",
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || "placeholder.firebaseapp.com",
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "placeholder",
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET || "placeholder.appspot.com",
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || "000000000000",
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID || "1:000000000000:web:placeholder",
};

export const firebaseApp = getApps().length
  ? getApp()
  : initializeApp(firebaseConfig);

// Safari (iPad, iPhone, private tabs) can hang on IndexedDB, and then sign-in never reports back and every page stays on "Loading".
// So try IndexedDB first, then localStorage, then the tab's session storage.
function makeAuth(): Auth {
  if (typeof window === "undefined") return getAuth(firebaseApp);
  try {
    return initializeAuth(firebaseApp, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(firebaseApp); // already initialised (hot reload)
  }
}
export const auth = makeAuth();
export const db = getFirestore(firebaseApp);