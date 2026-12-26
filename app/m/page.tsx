"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import BuddyLoader from "@/components/BuddyLoader";
import { useAuth } from "@/lib/auth-context";
import { isNativeApp } from "@/lib/native";

/**
 * The old chats-list landing. The app now opens straight into the Main
 * agent chat, so /m is only a loading screen that redirects there.
 * First launch in the phone app still shows the welcome cards once;
 * a returning user goes straight to the Main chat. The chat list itself
 * lives in the dashboard sidebar drawer.
 */
export default function MobileHome() {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (!user) { router.replace(isNativeApp() ? "/app-login" : "/"); return; }
    try {
      if (isNativeApp() && !localStorage.getItem("av:welcomed")) { router.replace("/m/welcome"); return; }
    } catch { /* storage blocked: skip the intro */ }
    router.replace("/dashboard");
  }, [user, loading, router]);

  return <BuddyLoader />;
}
