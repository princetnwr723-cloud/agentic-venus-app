"use client";

// Never Next's white "404 | This page could not be found." (Prince's
// laptop, 28 Dec night): inside the app a wrong page goes straight back
// to the chats when signed in, or to the app login when signed out.
// On the website it stays a calm branded page with a way home.
import { useEffect, useState } from "react";
import Link from "next/link";
import BuddyLoader from "@/components/BuddyLoader";
import { isNativeShell, isStandalonePwa } from "@/lib/app-home";
import { SIGNED_IN_HINT } from "@/lib/auth-context";

export default function NotFound() {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!isNativeShell() && !isStandalonePwa()) return;
    let signedIn = false;
    try { signedIn = localStorage.getItem(SIGNED_IN_HINT) === "1"; } catch { /* private mode */ }
    setLeaving(true);
    window.location.replace(signedIn ? "/dashboard" : isNativeShell() ? "/app-login" : "/login");
  }, []);
  if (leaving) return <BuddyLoader />;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-bg px-5 text-center text-ink">
      <h1 className="text-xl font-semibold">This page is not here</h1>
      <p className="text-sm text-muted">The page you opened does not exist. Your chats and work are safe.</p>
      <Link href="/" className="text-sm font-medium underline">Go to AgenticVenus</Link>
    </main>
  );
}
