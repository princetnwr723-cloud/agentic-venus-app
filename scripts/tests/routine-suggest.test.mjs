import { test } from "node:test";
import assert from "node:assert/strict";
import {
  routineSuggestionForApp, routineNameFor, hasSuggestedRoutine, ROUTINE_TOKEN_NOTE,
} from "../../lib/routine-suggest-core.ts";

test("gmail connect suggests 2x (9+6) or 3x (9+1+6), never more", () => {
  const s = routineSuggestionForApp("gmail");
  assert.ok(s);
  assert.match(s.question, /2 times a day, or 3 times/);
  assert.deepEqual(s.options.map((o) => o.cron), ["0 9,18 * * *", "0 9,13,18 * * *"]);
  assert.deepEqual(s.options.map((o) => o.label), ["9 am + 6 pm", "9 am + 1 pm + 6 pm"]);
  assert.ok(s.options.every((o) => o.timesPerDay <= 3));
  assert.match(s.instructions, /without my approval/);
});

test("big tools get a card, slug spellings normalise", () => {
  for (const slug of ["google_calendar", "github", "slack", "google-sheets", "googledrive", "notion", "outlook"])
    assert.ok(routineSuggestionForApp(slug), slug);
});

test("tools with no routine sense get no card", () => {
  for (const slug of ["spotify", "youtube", "weather", "", "unknownapp"])
    assert.equal(routineSuggestionForApp(slug), null, slug);
});

test("never suggest twice for the same app", () => {
  const s = routineSuggestionForApp("gmail");
  assert.equal(hasSuggestedRoutine([routineNameFor(s)], "gmail"), true);
  assert.equal(hasSuggestedRoutine(["Morning news"], "gmail"), false);
});

test("card copy is honest: tokens counted, approval before sending", () => {
  assert.match(ROUTINE_TOKEN_NOTE, /uses a little of your plan/);
  assert.match(ROUTINE_TOKEN_NOTE, /never send anything without your okay/);
});

import { optionsForOpenHours, nextOpenHours } from "../../lib/routine-suggest-core.ts";

test("learns the user's day: check times follow usual app-open hours", () => {
  const opts = optionsForOpenHours([8, 8, 8, 13, 19, 19, 19, 8]);
  assert.deepEqual(opts.map((o) => o.cron), ["0 8,19 * * *", "0 8,13,19 * * *"]);
  // not enough opens yet: fixed friendly times stay
  assert.deepEqual(optionsForOpenHours([8, 8]).map((o) => o.cron), ["0 9,18 * * *", "0 9,13,18 * * *"]);
  assert.equal(nextOpenHours(Array(70).fill(9), 10).length, 60);
});
