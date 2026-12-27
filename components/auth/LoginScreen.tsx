"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import {
  createUserWithEmailAndPassword, sendPasswordResetEmail,
  signInWithEmailAndPassword, type AuthError,
} from "firebase/auth";
import Logo from "@/components/Logo";
import AuthShell from "@/components/auth/AuthShell";
import { BUILD_LABEL } from "@/lib/build-version";
import SocialSignInButtons from "@/components/auth/SocialSignInButtons";
import { auth } from "@/lib/firebase";
import { useAuth, SIGNED_IN_HINT } from "@/lib/auth-context";
import BuddyLoader from "@/components/BuddyLoader";
import {
  SOCIAL_PROVIDER_LABELS, consumeSocialRedirectResult, socialRedirectPending,
  startSocialSignIn, type SocialProviderId,
} from "@/lib/auth-providers";
import { friendlySocialSignInError } from "@/lib/social-signin-core";
import { isNativeApp, nativeProviderLogin } from "@/lib/native";
import {
  desktopBrowserLoginAvailable, desktopBrowserSignIn,
  finishDesktopCallback, readDesktopCallback, type DesktopCallback,
} from "@/lib/desktop-login";


function friendly(code: string, provider = "Email") {
  switch (code) {
    case "auth/email-already-in-use": return "That email already has an account. Sign in instead.";
    case "auth/invalid-email": return "That email doesn't look right.";
    case "auth/weak-password": return "Use at least 6 characters for the password.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found": return "Email or password is incorrect.";
    case "auth/too-many-requests": return "Too many tries. Wait a few minutes and try again.";
    case "auth/network-request-failed": return "No internet connection. Check it and try again.";
    case "auth/unauthorized-domain": return "Sign-in is not set up for this address yet. Try email sign-in, or open AgenticVenus on its usual website.";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
    case "auth/popup-blocked":
    case "auth/redirect-cancelled-by-user":
    case "auth/missing-initial-state":
      return friendlySocialSignInError(code, provider);
    case "auth/operation-not-allowed": return provider === "Email"
      ? "Email sign-in is not set up yet. Try another sign-in method."
      : `${provider} sign-in is not set up yet. Try email instead.`;
    case "auth/account-exists-with-different-credential":
      return "That email already has an account with another sign-in method. Sign in with that method first.";
    default: return code
      ? `${provider} sign-in did not finish (${code}). Try again, or use email.`
      : "Something went wrong. Try again.";
  }
}

/** Sign in or create an account: website (/login), phone app (/app-login) and PC app. */
export default function LoginScreen() {
  const router = useRouter();
  const { user, loading } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"email" | "password">("email");
  const [signup, setSignup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyProvider, setBusyProvider] = useState<SocialProviderId | null>(null);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  // State alone cannot stop a double tap: both submits read busy=false in the same tick.
  const inFlight = useRef(false);
  // null = not checked yet. Until we know whether this device was signed in, show the buddy, never the form.
  const [wasSignedIn, setWasSignedIn] = useState<boolean | null>(null);
  // On touch screens the user taps the password box themselves: programmatic
  // focus on iOS can raise only the Done bar with no keyboard.
  const [touch, setTouch] = useState(false);
  // Opened in the real browser by the PC app: sign in here, then hand a
  // one-time code back to the app. Never go to the dashboard in this tab.
  const [desktopCb, setDesktopCb] = useState<DesktopCallback | null>(null);
  const [desktopDone, setDesktopDone] = useState<string | null>(null);
  const desktopStarted = useRef(false);
  useEffect(() => { try { setTouch(window.matchMedia("(pointer: coarse)").matches); } catch { /* keep desktop behaviour */ } }, []);
  const scrollIntoView = (e: React.FocusEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    // after the keyboard settles, keep the box visible above it (portrait + landscape)
    setTimeout(() => el.scrollIntoView({ block: "center", behavior: "smooth" }), 300);
  };
  useEffect(() => {
    let h = false;
    try { h = localStorage.getItem(SIGNED_IN_HINT) === "1"; } catch { /* private mode */ }
    // Back from full-page Google/Apple/GitHub sign-in (iPad/iPhone): the
    // buddy stays until it settles, the form never flashes.
    setWasSignedIn(h || isNativeApp() || socialRedirectPending());
    if (readDesktopCallback(window.location.search)) setWasSignedIn(false);
    void consumeSocialRedirectResult(auth).then((r) => {
      if (r.kind === "error") { setNote({ text: r.message, bad: true }); setWasSignedIn(false); }
      if (r.kind === "cancelled") setWasSignedIn(false);
    });
  }, []);

  useEffect(() => {
    setSignup(new URLSearchParams(window.location.search).get("mode") === "signup");
    setDesktopCb(readDesktopCallback(window.location.search));
  }, []);
  useEffect(() => {
    if (loading || !user) return;
    if (desktopCb) {
      if (desktopDone) return;
      finishDesktopCallback(user, desktopCb)
        .then((url) => { setDesktopDone(url); window.location.assign(url); })
        .catch((err) => setNote({ text: err instanceof Error ? err.message : "Sign-in did not finish. Go back to the app and try again.", bad: true }));
      return;
    }
    // Signed in: straight to the Main agent chat, in the app and on the web.
    router.replace("/dashboard");
  }, [user, loading, router, desktopCb, desktopDone]);
  // Browser opened by the PC app: start the provider sign-in by itself,
  // once. Already signed in here? The effect above hands the code back.
  useEffect(() => {
    if (!desktopCb || loading || user || desktopStarted.current) return;
    desktopStarted.current = true;
    void social(desktopCb.provider);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktopCb, loading, user]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    setNote(null);
    const cleanEmail = email.trim();
    if (step === "email") { setEmail(cleanEmail); setStep("password"); return; }
    inFlight.current = true;
    setBusy(true);
    try {
      if (signup) await createUserWithEmailAndPassword(auth, cleanEmail, password);
      else await signInWithEmailAndPassword(auth, cleanEmail, password);
      setPassword("");
    } catch (err) {
      setNote({ text: friendly((err as AuthError)?.code ?? ""), bad: true });
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function social(provider: SocialProviderId) {
    if (inFlight.current) return;
    inFlight.current = true;
    const label = SOCIAL_PROVIDER_LABELS[provider];
    setNote(null);
    try {
      // Direct login, no postman in between: the phone app shows the
      // provider's own native sign-in sheet; everywhere else (website and
      // the PC app's own window) Firebase opens its portal directly.
      if (desktopBrowserLoginAvailable()) {
        // PC app: no popup inside Electron (it kept dying and looping).
        // The real browser does the sign-in; the app waits for the code.
        setBusy(true);
        setBusyProvider(provider);
        setNote({ text: `Opening ${label} sign-in in your browser… finish there, then come back to the app.` });
        await desktopBrowserSignIn(provider);
        return; // signed in: the effect above moves to the chats
      } else if (isNativeApp()) {
        setBusy(true);
        setBusyProvider(provider);
        await nativeProviderLogin(provider);
        return; // signed in: the effect above moves to the chat
      } else {
        setBusy(true);
        setBusyProvider(provider);
        // iPad/iPhone/installed app: full-page redirect, so the provider
        // page gets the whole screen and a working keyboard (a popup sheet
        // there never shows one). Desktop: popup. Either way stay busy:
        // signed in, the effect above moves to the dashboard; redirecting,
        // the page is leaving for the provider and returns signed in.
        const result = await startSocialSignIn(auth, provider);
        if (result === "redirecting") setNote({ text: `Opening ${label} sign-in…` });
        return;
      }
    } catch (err) {
      const code = (err as AuthError)?.code ?? "";
      const plain = err instanceof Error && !code ? err.message : "";
      setNote({ text: plain || friendly(code, label), bad: true });
      inFlight.current = false;
      setBusy(false);
      setBusyProvider(null);
    }
  }

  async function reset() {
    if (inFlight.current) return;
    const cleanEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setNote({ text: "That email doesn't look right.", bad: true });
      return;
    }
    inFlight.current = true;
    setNote(null);
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      setNote({ text: "If that email has an account, a reset link is on its way." });
    } catch (err) {
      // Never reveal whether the account exists: only surface errors that are about
      // the request itself, everything else gets the same neutral message.
      const code = (err as AuthError)?.code ?? "";
      if (code === "auth/too-many-requests" || code === "auth/network-request-failed" || code === "auth/invalid-email") {
        setNote({ text: friendly(code), bad: true });
      } else {
        setNote({ text: "If that email has an account, a reset link is on its way." });
      }
    } finally {
      inFlight.current = false;
    }
  }

  // Signed in before (or signed in right now): the buddy stays until the app opens, the login form never shows.
  if (wasSignedIn === null || user || (loading && wasSignedIn)) return <BuddyLoader />;

  if (desktopDone) {
    return (
      <AuthShell>
        <div className="au-box">
          <div className="au-mark"><Logo size={44} withWordmark={false} /></div>
          <h1>You are signed in</h1>
          <p className="au-sub">Go back to the AgenticVenus app — your chats are opening there. You can close this tab.</p>
          <a className="au-btn au-primary" href={desktopDone}>Open AgenticVenus</a>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <div className="au-box">
        <div className="au-mark"><Logo size={44} withWordmark={false} /></div>
        <h1>Welcome to AgenticVenus</h1>
        <p className="au-sub">{signup ? "Create your account" : "Sign in or create your account"}</p>

        <SocialSignInButtons onSelect={social} busyProvider={busyProvider} disabled={busy && busyProvider === null} />
        <div className="au-or">or</div>

        <form onSubmit={submit}>
          <label className="au-label" htmlFor="au-email">Email</label>
          <input id="au-email" className="au-input" type="email" required autoComplete="email" inputMode="email" enterKeyHint="next" maxLength={254} placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} onFocus={scrollIntoView} />
          {step === "password" && (
            <>
              <label className="au-label" htmlFor="au-password">Password</label>
              <input id="au-password" className="au-input" type="password" required minLength={6} maxLength={1024} autoFocus={!touch} enterKeyHint="go" autoComplete={signup ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} onFocus={scrollIntoView} />
            </>
          )}
          <button type="submit" disabled={busy} className="au-btn au-primary">
            {busy && <Loader2 size={16} className="animate-spin" />}
            {step === "email" ? "Continue with email" : signup ? "Create account" : "Sign in"}
          </button>
        </form>

        <div className="au-row">
          <button type="button" className="au-link" onClick={() => { setSignup(!signup); setPassword(""); setNote(null); }}>
            {signup ? "Already have an account? Sign in" : "New here? Create an account"}
          </button>
          {step === "password" && !signup && <button type="button" className="au-link" onClick={reset}>Forgot password?</button>}
        </div>

        {note && <p role="alert" className={`au-note ${note.bad ? "bad" : ""}`}>{note.text}</p>}

        <p className="au-legal">By continuing you agree to our <Link href="/terms">Terms</Link> and <Link href="/privacy">Privacy Policy</Link>.</p>
        <p className="au-legal" style={{ opacity: 0.55 }}>{BUILD_LABEL}</p>
      </div>
    </AuthShell>
  );
}
