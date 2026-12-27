// Routine suggestion after a tool connects (Prince, 27 Dec): instead of an
// always-on server at launch, the agent asks "2 times a day, or 3?" and
// creates the routine itself. Pure data + helpers: no Firebase, testable.

export type RoutineOption = { timesPerDay: 2 | 3; hours: number[]; label: string; cron: string };
export type RoutineSuggestion = {
  app: string;          // canonical slug key
  name: string;         // display name
  question: string;
  routineName: string;
  instructions: string;
  options: RoutineOption[];
};

const opt = (hours: number[]): RoutineOption => ({
  timesPerDay: hours.length as 2 | 3,
  hours,
  label: hours.map((h) => (h === 12 ? "1 pm" : h < 12 ? `${h} am` : `${h - 12} pm`)).join(" + "),
  cron: `0 ${hours.join(",")} * * *`,
});
// 2x = 9 am + 6 pm, 3x = 9 am + 1 pm + 6 pm. Never more than 3 a day.
const OPTIONS: RoutineOption[] = [opt([9, 18]), opt([9, 13, 18])];

const approval = "Read only. Never send, reply, delete or change anything without my approval first — if something needs a reply or a change, show me a draft and wait.";

const CATALOG: Record<string, Omit<RoutineSuggestion, "app" | "options">> = {
  gmail: {
    name: "Gmail",
    question: "Should I check your inbox 2 times a day, or 3 times?",
    routineName: "Gmail inbox check",
    instructions: `Check my Gmail inbox for new mail since the last check. Give a short summary in this chat: what is important, who is waiting for a reply, and anything urgent. ${approval}`,
  },
  outlook: {
    name: "Outlook",
    question: "Should I check your inbox 2 times a day, or 3 times?",
    routineName: "Outlook inbox check",
    instructions: `Check my Outlook inbox for new mail since the last check. Give a short summary in this chat: what is important, who is waiting for a reply, and anything urgent. ${approval}`,
  },
  googlecalendar: {
    name: "Google Calendar",
    question: "Should I brief you on your calendar 2 times a day, or 3 times?",
    routineName: "Calendar brief",
    instructions: `Check my Google Calendar and brief me in this chat: what is coming up next, anything I must prepare for, and any clash. ${approval}`,
  },
  github: {
    name: "GitHub",
    question: "Should I check your GitHub 2 times a day, or 3 times?",
    routineName: "GitHub check",
    instructions: `Check my GitHub for new pull requests, issues and reviews that need me. Summarise in this chat what changed and what is waiting on me. ${approval}`,
  },
  slack: {
    name: "Slack",
    question: "Should I check your Slack mentions 2 times a day, or 3 times?",
    routineName: "Slack mentions check",
    instructions: `Check Slack for new mentions and direct messages that need me. Summarise in this chat who is waiting and on what. ${approval}`,
  },
  googlesheets: {
    name: "Google Sheets",
    question: "Should I check your sheets for changes 2 times a day, or 3 times?",
    routineName: "Sheets changes check",
    instructions: `Check my recently changed Google Sheets and tell me in this chat what changed that matters. ${approval}`,
  },
  googledrive: {
    name: "Google Drive",
    question: "Should I check your Drive for new files 2 times a day, or 3 times?",
    routineName: "Drive new files check",
    instructions: `Check my Google Drive for new or changed files shared with me. Summarise in this chat what arrived and from whom. ${approval}`,
  },
  notion: {
    name: "Notion",
    question: "Should I check your Notion updates 2 times a day, or 3 times?",
    routineName: "Notion updates check",
    instructions: `Check my Notion workspace for pages changed or assigned to me since the last check. Summarise in this chat what needs my attention. ${approval}`,
  },
};

const norm = (slug: string) => slug.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Suggestion for a connected app slug, or null when a routine makes no sense. */
export function routineSuggestionForApp(slug: string): RoutineSuggestion | null {
  const key = norm(slug || "");
  const hit = CATALOG[key];
  if (!hit) return null;
  return { app: key, ...hit, options: OPTIONS };
}

export const ROUTINE_TOKEN_NOTE =
  "Each check uses a little of your plan. At the set time I will nudge you — open the app and your summary is right here, no waiting around. I never send anything without your okay.";

/** Learn when the user usually opens the app, and offer check times that
 *  match their day instead of fixed 9/1/6. Needs a few opens to learn. */
export function optionsForOpenHours(openHours: number[]): RoutineOption[] {
  const clean = openHours.filter((h) => Number.isInteger(h) && h >= 5 && h <= 23);
  if (clean.length < 5) return OPTIONS;
  const bucket = (lo: number, hi: number) => {
    const hits = clean.filter((h) => h >= lo && h <= hi);
    if (!hits.length) return null;
    const counts = new Map<number, number>();
    for (const h of hits) counts.set(h, (counts.get(h) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  };
  const morning = bucket(5, 11) ?? 9;
  const midday = bucket(12, 16) ?? 13;
  const evening = bucket(17, 23) ?? 18;
  const two = [...new Set([morning, evening])].sort((a, b) => a - b);
  const three = [...new Set([morning, midday, evening])].sort((a, b) => a - b);
  return [opt(two.length === 2 ? two : [9, 18]), opt(three.length === 3 ? three : [9, 13, 18])];
}

/** Keep the last 60 app-open hours, on the device only. */
export function nextOpenHours(prev: number[], hour: number): number[] {
  return [...prev.filter((h) => Number.isInteger(h)), hour].slice(-60);
}

/** Marker stored in the routine name so we never suggest twice for one app. */
export const suggestionMarker = (app: string) => `[auto:${norm(app)}]`;
export const routineNameFor = (s: RoutineSuggestion) => `${s.routineName} ${suggestionMarker(s.app)}`;
export const hasSuggestedRoutine = (names: string[], app: string) =>
  names.some((n) => n.includes(suggestionMarker(app)));
