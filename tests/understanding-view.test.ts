/** What Media Library says about videos being watched (#534). */
import { describe, expect, it } from "vitest";

import type { CollectionUnderstandingView } from "@/lib/video/studio/types";
import { kindsIn, momentsShown, saidShown, speakers, understandingMoving, understandingStatus, understandingTrouble } from "@/lib/video/studio/understanding-view";
import type { Moment } from "@/types/understanding";

type Media = CollectionUnderstandingView["media"][number];
const video = (mediaId: string, state: Media["state"], more: Partial<Media> = {}): Media => ({ mediaId, state, moments: null, watched: null, message: null, ...more });
const view = (media: Media[], more: Partial<CollectionUnderstandingView> = {}): CollectionUnderstandingView => ({ collectionId: "c", enabled: true, ready: true, paused: false, trouble: null, spentUsd: 0, media, ...more });
const say = (v: CollectionUnderstandingView, held = false) => understandingStatus(v, (id) => id.toUpperCase(), held);
const trouble = { message: "Claude did not answer", nextAttemptAt: "2026-12-24T10:00:00.000Z" };

describe("what it says", () => {
  it.each([
    [view([], { ready: false }), "Checking which videos were watched."],
    [view([video("a", "waiting")]), "Each video is watched once it is ready."],
    [view([video("a", "running", { watched: 0.42 }), video("b", "running")]), "Watching A (42%) and B."],
    [view([video("a", "running")], { paused: true }), "Pausing. The part of A in hand is finished first."],
    [view([video("a", "pending")], { paused: true }), "Paused. What was watched is kept."],
    [view([video("a", "pending")], { enabled: false }), "Watching is turned off on this server."],
    [view([video("a", "pending")], { trouble }), "Waiting to go on."],
    [view([video("a", "pending")]), "Waiting for its turn."],
    [view([video("a", "understood"), video("b", "attention")]), "Finished, except the videos listed below."],
    [view([video("a", "understood")]), "Every ready video was watched."],
  ])("%#", (v, text) => expect(say(v)).toBe(text));

  it("says it waits for its folder, and when it goes on after trouble", () => {
    expect(say(view([video("a", "pending")]), true)).toBe("Paused with the folder.");
    expect(understandingTrouble(view([video("a", "pending")], { trouble }), Date.parse("2026-12-24T11:00:00.000Z"))).toBe("Claude did not answer. CreatorBrio tries again by itself now.");
    expect(understandingTrouble(view([video("a", "pending")], { trouble, paused: true }))).toBeNull();
  });

  it("goes on saying so, and is read again, while a video that needs attention is still tried", () => {
    const tried = view([video("a", "understood"), video("b", "attention", { retrying: true })]);
    expect([say(tried), say({ ...tried, paused: true }), say({ ...tried, enabled: false }), say(tried, true), say({ ...tried, trouble })]).toEqual([
      "Finished for now, except the videos listed below.",
      "Paused. What was watched is kept.",
      "Watching is turned off on this server.",
      "Paused with the folder.",
      "Waiting to go on.",
    ]);
    expect([tried, { ...tried, paused: true }].map(understandingMoving)).toEqual([true, false]);
    expect(understandingTrouble({ ...tried, trouble }, Date.parse("2026-12-24T11:00:00.000Z"))).toContain("tries again by itself");
  });

  it("is read again only while it changes by itself", () => {
    expect([view([video("a", "pending")]), view([video("a", "running")], { paused: true }), view([video("a", "pending")], { paused: true }), view([video("a", "understood")])].map(understandingMoving)).toEqual([true, true, false, false]);
  });
});

it("shows who says what only where it is sure, neighbouring lines of one speaker together", () => {
  const line = (by: string | null, to: string | null, words: string, sure = true) => ({ startUs: 0, by, to, sure, words });
  const said = [line("Thom", "all", "Wait."), line("Thom", "all", "Not yet."), line("Celia", "Thom", "Why?"), line("Thom", "Celia", "Hush.", false), line("Celia", "Thom", "Tell me."), line(null, null, "What?"), line("Celia", "Thom", "")];
  expect(saidShown(said).map((s) => `${s.who}: ${s.words}`)).toEqual(["Thom to everyone: Wait. Not yet.", "Celia to Thom: Why?", "Celia to Thom: Tell me."]);
  expect([speakers("viewer", "Celia"), speakers("Celia", "viewer"), speakers("Celia", null)]).toEqual(["An interviewer to Celia", "Celia to the camera", "Celia"]);
});

it("shows the moments that weigh most, or those of a kind", () => {
  const moments = [{ id: "m1", worth: 3, kinds: ["silence"] }, { id: "m2", worth: 1, kinds: ["silence", "action"] }, { id: "m3", worth: 3, kinds: ["titles"] }] as unknown as Moment[];
  expect(momentsShown(moments, { strongest: true, kind: "silence" }).map((m) => m.id)).toEqual(["m1"]);
  expect(momentsShown(moments, { strongest: false, kind: "" })).toHaveLength(3);
  expect(kindsIn(moments)).toEqual(["action", "silence", "titles"]);
});
