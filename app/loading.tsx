"use client";

// The small orange buddy is the FIRST screen only (Prince, 25 Dec): it
// paints once when the app opens. Later route changes keep the app's dark
// surface with no loader replay, so moving around feels instant, like a
// real app — never a website spinner between pages.
import { useEffect } from "react";
import BuddyLoader from "@/components/BuddyLoader";

// Client-session flag only: never read or written during SSR, where the
// module would be shared across requests.
let shownThisSession = false;

export default function Loading() {
  const replay = typeof window !== "undefined" && shownThisSession;
  useEffect(() => { shownThisSession = true; }, []);
  if (replay) {
    // Never a plain black screen: the dark surface with the small working
    // dots, so a slow page still reads as "working", not "hung".
    return (
      <div className="fixed inset-0 z-[90] grid place-items-center bg-[#0e0e0e]" role="status" aria-label="Loading">
        <span className="flex gap-1.5" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <span key={i} className="h-2 w-2 animate-pulse rounded-full bg-white/70" style={{ animationDelay: `${i * 180}ms` }} />
          ))}
        </span>
      </div>
    );
  }
  return <BuddyLoader />;
}
