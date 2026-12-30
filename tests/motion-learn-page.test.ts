/** What the page of Learn from a video works out by itself, and the look a graphic starts with in a video (#529). */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { JobList } from "@/components/studio/motion/JobList";
import { allLookedThrough, COMPARED_IF_THERE, lookedThrough, searchSends } from "@/components/studio/motion/learn/sent";
import { brandStyle, inBrandOf } from "@/lib/video/motion/brand";
import type { MotionJob } from "@/lib/video/motion/library-types";
import { lookEvery, lookEveryForAll } from "@/lib/video/motion/reference";
import { callsLeft, foundReport, mostCalls } from "@/lib/video/motion/reference-types";
import { copiedFrom, readTechnique, shownOf, stretchAround, techniqueBrief } from "@/lib/video/motion/technique";
import { againOf, clock, jobStage, momentOf, refreshed, stretchAt } from "@/lib/video/studio/motion-library";
import { STARTERS } from "@/lib/video/motion/starters";
import { DEFAULT_BRAND, type Brand } from "@/types/brand";

const S = 1e6;

describe("moments", () => {
  it("are written and read as people write them", () => {
    expect([0, 1.25 * S, 59.96 * S, 83.4 * S, 3_723 * S].map(clock)).toEqual(["0:00.0", "0:01.3", "1:00.0", "1:23.4", "1:02:03.0"]);
    expect(["12", "1:23.4", "1:02:03", " 0:05 "].map(momentOf)).toEqual([12 * S, 83.4 * S, 3_723 * S, 5 * S]);
    expect(["", "soon", "1:2:3:4", "-3", "1e9", "1:"].map(momentOf)).toEqual([null, null, null, null, null, null]);
  });

  it("become a stretch that begins before them and stays in the video", () => {
    expect(stretchAt(60 * S, 100 * S)).toEqual({ startUs: 58.5 * S, endUs: 66.5 * S });
    expect(stretchAt(0, 100 * S)).toEqual({ startUs: 0, endUs: 8 * S });
    expect(stretchAt(100 * S, 100 * S)).toEqual({ startUs: 98.5 * S, endUs: 100 * S });
    expect(stretchAt(0.4 * S, 0.5 * S)).toEqual({ startUs: 0, endUs: 0.5 * S });
  });
});

it("looks often in a short video, every two seconds in most, and less often only when there would be too many", () => {
  expect([20, 60, 180, 1_200, 2_160, 7_200].map((s) => Number(lookEvery(s * S).toFixed(2)))).toEqual([0.5, 0.5, 1.5, 2, 2, 6.67]);
  expect(mostCalls(5)).toBe(32);
});

it("tells the most calls a stopped search can still make", () => {
  expect(callsLeft({ count: 5, looked: false }, 0)).toBe(32);
  expect(callsLeft({ count: 5, looked: true }, 3)).toBe(18);
});

it("studies a graphic from before it was seen, and always has some of what was seen", () => {
  expect(stretchAround({ first: 10, last: 11 }, 2, 60 * S)).toEqual({ startUs: 8 * S, endUs: 13 * S });
  expect(stretchAround({ first: 0.5, last: 59 }, 2, 60 * S)).toEqual({ startUs: 0, endUs: 8 * S });
  // One picture every ten seconds, as in three hours of video.
  expect(stretchAround({ first: 3_000, last: 3_000 }, 10, 10_800 * S)).toEqual({ startUs: 2_996 * S, endUs: 3_004 * S });
});

it("asks once more for the same thing, and for the rest of a search rather than all of it", () => {
  const job = { id: "job-1", kind: "study", instruction: "the title", brandId: null, graphicId: null, reference: { id: "reference-1", animationId: "animation-1" }, stage: "studying", resultId: null } as unknown as MotionJob;
  expect(againOf(job)).toEqual({ kind: "study", instruction: "the title", brandId: null, referenceId: "reference-1", animationId: "animation-1" });
  expect(againOf({ ...job, kind: "search", reference: { id: "reference-1", animationId: null } })).toEqual({ kind: "search", instruction: "the title", brandId: null, referenceId: "reference-1", resume: true });
  // Its brand may be gone, and the server knows which one it was begun for.
  expect(againOf({ ...job, kind: "research", brandId: "brand-gone", researchId: "research-1", reference: undefined })).toEqual({ kind: "research", instruction: "the title", brandId: null, researchId: "research-1", resume: true });
  expect(againOf({ ...job, kind: "change", graphicId: "graphic-1", reference: undefined })).toEqual({ kind: "change", instruction: "the title", brandId: null, graphicId: "graphic-1" });
  expect(jobStage({ stage: "designing", resultId: null, progress: { done: 1, total: 5 } })).toBe("Graphic 2 of 5. Designing the animation");
});

it("says beside every request that can be asked again what it sends of a video", () => {
  const job = { id: "job-1", kind: "variation", instruction: "Warmer", brandId: null, graphicId: "graphic-1", status: "failed", stage: "designing", resultId: null, error: { code: "plan", message: "No." } } as unknown as MotionJob;
  const told = (over: Partial<MotionJob>, goingOn?: string) => renderToStaticMarkup(createElement(JobList, { jobs: [{ ...job, ...over }], onCancel: () => {}, onDismiss: () => {}, onAgain: async () => {}, goingOn }));
  expect(told({ compared: true })).toContain(COMPARED_IF_THERE);
  expect(told({ kind: "change", compared: true })).toContain(COMPARED_IF_THERE);
  expect(told({ kind: "study", reference: { id: "reference-1", animationId: "animation-1" } })).toContain("it sends small pictures of the video to Claude again");
  expect(told({ kind: "search", reference: { id: "reference-1", animationId: null } }, lookedThrough(18))).toContain("in at most 18 calls");
  // In the library, where the search itself is not known, the most any can make.
  expect(told({ kind: "search", reference: { id: "reference-1", animationId: null } })).toContain("in at most 50 calls");
  // One that has nothing to do with a video says nothing of one.
  expect(told({})).not.toMatch(/pictures/);
  expect(told({ compared: true, status: "running" })).not.toMatch(/pictures/);
});

it("tells of a search for every graphic what it takes, what is left of it and what came of it (#606)", () => {
  expect(searchSends(false, null)).toMatch(/one call for every six minutes of it, and at most 7 for each graphic found.*names and descriptions of your graphics.*no total/);
  expect(allLookedThrough(false, 3)).toMatch(/^Small pictures of the seconds that hold them.*at most 21 calls/);
  expect(allLookedThrough(true, 3)).toMatch(/at most 3 requests.*at most 18 calls/);
  const one = { graphicId: null, problem: null };
  const report = foundReport({ ask: "", found: ["a", "b", "c", "d", "e"], missed: [{ startUs: 0, endUs: 360 * S }] }, [
    { ...one, id: "a", graphicId: "graphic-1", unseen: true, alsoUs: [9 * S] },
    { ...one, id: "b", covered: { graphicId: "graphic-1", name: "A label" } },
    { ...one, id: "c", problem: { code: "no_graphic", message: "Only footage." } },
    { ...one, id: "d", problem: { code: "failed", message: "It took too long." } },
    { ...one, id: "e" },
    { ...one, id: "mine", graphicId: "graphic-2" },
  ]);
  expect(report).toBe("I found 5 different graphics, used 6 times in all: 1 is ready, 1 moves like a graphic you already have, 1 was only footage on a closer look, 1 could not be made and says why and 1 is still to be made. One could not be looked at after being made, so check it yourself. I could not look through 0:00.0 to 6:00.0, so graphics there may be missing.");
  expect([20, 60, 3_600, 10_800].map((s) => lookEveryForAll(s * S))).toEqual([0.5, 0.5, 1, 1]);
  expect(jobStage({ stage: "finding", resultId: null, progress: { done: 1, total: 10, of: "parts" } })).toBe("Part 2 of 10. Looking through the whole video");
});

describe("a reference's own words", () => {
  const leftOut = { words: ["It was never about money", "money"], marks: ["Deepfield", "A.B. Marlow"] };
  it("are found however they are written, and an ordinary word alone is nobody's", () => {
    expect(copiedFrom(leftOut, ["IT WAS NEVER, about money!"], "")).toEqual(["it was never about money"]);
    expect(copiedFrom(leftOut, ["The Deepfield Files", "a b marlow"], "")).toEqual(["deepfield", "a b marlow"]);
    expect(copiedFrom(leftOut, ["Where the money went", "Deepfields"], "")).toEqual([]);
    expect(copiedFrom(leftOut, ["Deepfield"], "A title saying deepfield")).toEqual([]);
  });

  it("are found when a name is spread over what a viewer sees, and not when only ordinary words of it are", () => {
    const name = { words: [], marks: ["Ada Lovelace", "Open Roads\u2122"] };
    const design = (first: string, last: string) => ({ design: { inputs: [{ type: "text", label: "First name", default: first }, { type: "text", default: "x" }], layers: [{ children: [{ text: last }] }] } });
    expect(copiedFrom(name, [], "", shownOf(design("ADA", "Lovelace")))).toEqual(["ada lovelace"]);
    expect(copiedFrom(name, [], "", shownOf(design("Ada", "Marsh")))).toEqual([]);
    expect(copiedFrom(name, [], "For Ada and for Lovelace", shownOf(design("ADA", "Lovelace")))).toEqual([]);
    // A mark's sign is no part of its name, and its words in a sentence are only words.
    expect(copiedFrom(name, ["Open roads ahead"], "")).toEqual(["open roads"]);
    expect(copiedFrom(name, [], "", ["An open door", "two roads"])).toEqual([]);
  });

  it("leave the description when a name is told in parts, and its ordinary words stay", () => {
    const told = (steps: string[], marks: string[]) => readTechnique({ summary: "A name builds up.", steps: steps.map((what, at) => ({ at, what })), leftOut: { words: [], marks } }, 9)!.technique.steps.join(" ");
    expect(told(["ADA slides in from the left.", "LOVELACE follows under it.", "Lovelace holds."], ["Ada Lovelace"])).not.toMatch(/ada|lovelace/i);
    expect(told(["Open on a thin line.", "The line draws open to the right."], ["Open Roads"])).toBe("0.0 s: Open on a thin line. 1.0 s: The line draws open to the right.");
  });

  it("spare an ordinary word that happens to be a title, in every script", () => {
    const told = (what: string, leftOut: object) => readTechnique({ summary: "s", steps: [{ at: 0, what }], leftOut }, 9)!.technique.steps[0].slice(7);
    expect(told("It slides up, over time. Time fades.", { words: [], marks: ["It", "Time"] })).toBe("It slides up, over time. \u2026 fades.");
    expect(copiedFrom({ words: [], marks: ["It", "Up"] }, ["Bring it up", "It works"], "")).toEqual([]);
    // One word with its vowel signs is one word, not a phrase.
    const word = "\u0939\u093f\u0928\u094d\u0926\u0940";
    expect(told(`A ${word} line grows.`, { words: [word], marks: [] })).toBe(`A ${word} line grows.`);
  });

  it("are never figures or small words, which would take the times out of the description", () => {
    const leftOut = { words: ["0.5", "1.5", "10 000", "in the", "the first", "of the"], marks: ["24", "5%"] };
    const what = "The bars grow over about 1.5 seconds, 0.5 seconds apart, the first in the middle of the line, 24 pixels high.";
    expect(readTechnique({ summary: "s", steps: [{ at: 0, what }], leftOut }, 9)!.technique.steps).toEqual([`0.0 s: ${what}`]);
    expect(copiedFrom(leftOut, ["24 of the first in the 0.5 to 1.5 range"], "")).toEqual([]);
    // A title that is a year still is one.
    expect(copiedFrom({ words: [], marks: ["1917"] }, ["1917"], "")).toEqual(["1917"]);
  });

  it.each([
    ["a place and a year", { words: ["Paris 1944"], marks: [] }, "The words Paris 1944 fade in.", ["Paris 1944"], []],
    ["a phrase of small words", { words: ["Up to you"], marks: [] }, "The line Up To You wipes in.", ["Up to you"], []],
    ["a title of small words", { words: [], marks: ["Up To You"] }, "The title Up To You wipes in.", ["UP TO YOU"], []],
    ["a title of figures", { words: [], marks: ["9/11"] }, "The title 9/11 falls.", ["9/11"], []],
    ["a title and its year on two lines", { words: [], marks: ["Blackout 1977"] }, "Blackout slams in, then 1977 counts up.", [], ["Blackout", "1977"]],
    ["a title and its number on two lines", { words: [], marks: ["Apollo 11"] }, "The Apollo patch turns, then 11 drops in.", [], ["APOLLO", "11"]],
  ])("are kept out when they are %s", (_, leftOut, what, held, shown) => {
    const step = readTechnique({ summary: "s", steps: [{ at: 0, what }], leftOut }, 9)!.technique.steps[0].slice(7);
    expect(step).toContain("\u2026");
    expect(step).not.toMatch(/paris|1944|up to you|9\/11|blackout|1977|apollo|11/i);
    expect(copiedFrom(leftOut, [...held, ...shown], "", shown)).toHaveLength(1);
    expect(copiedFrom(leftOut, [...held, ...shown], [...held, ...shown].join(" "), shown)).toEqual([]);
  });

  it("leave a measure alone that is also a figure in a name", () => {
    const what = "It moves about 300 pixels in 1.5 seconds, 11 pixels at a time.";
    const leftOut = { words: ["300 km", "5 km 10 km"], marks: ["Route 300", "Apollo 11"] };
    expect(readTechnique({ summary: "s", steps: [{ at: 0, what }], leftOut }, 9)!.technique.steps).toEqual([`0.0 s: ${what}`]);
    expect(copiedFrom(leftOut, ["11 of 300"], "", ["11 of 300"])).toEqual([]);
  });

  it("are said to be the person's correction only when it was one", () => {
    const { technique } = readTechnique({ summary: "s", steps: [{ at: 0, what: "It grows." }] }, 3)!;
    expect(techniqueBrief(technique)).not.toContain("put right by them");
    expect(techniqueBrief({ ...technique, corrected: [] })).toContain("put right by them");
  });

  it("are taken out of every sentence of the description", () => {
    const read = readTechnique({ name: "Title of DEEPFIELD", summary: "A.B. Marlow walks in. It was never about money.", first: 0, last: 2, steps: [{ at: 0, what: "Deepfield grows." }, { at: "x", what: "" }], look: "Under A. B. Marlow, a line.", over: "else", notes: ["Deepfield is blurred."], leftOut }, 3)!;
    expect(JSON.stringify(read.technique)).not.toMatch(/deepfield|marlow|never about/i);
    expect(read.technique).toMatchObject({ steps: ["0.0 s: \u2026 grows."], over: "footage", startsBefore: false });
    // A sentence that is too long ends at a word.
    const long = readTechnique({ summary: "s", steps: [{ at: 0, what: "It settles slowly ".repeat(30) }] }, 3)!.technique.steps[0];
    expect(long.length).toBeLessThanOrEqual(300);
    expect(long).toMatch(/ (It|settles|slowly)\u2026$/);
    expect(readTechnique({ summary: "Nothing moves.", steps: [] }, 3)).toBeNull();
  });
});

describe("the look a graphic starts with in a video", () => {
  const content = { design: STARTERS[0].design, values: { any: "words" }, style: { palette: { accent: "#123456" } }, speed: 0.8 };
  const brand = { colors: { primary: "#24483e", secondary: "#7fa99b", accent: "#d98e6a", background: "#f6f1e8", surface: "#e9efe6" }, fonts: { heading: "Cormorant Garamond", body: "Nunito" } } as Pick<Brand, "colors" | "fonts">;

  it("is the video's brand's for a graphic of every brand, and its own for a graphic of one brand", () => {
    expect(inBrandOf({ brandId: null, content }, brand)).toEqual({ ...content, style: brandStyle(brand) });
    expect(inBrandOf({ brandId: "brand-1", content }, brand)).toBe(content);
  });

  it("is the graphic's own when the video has no brand, or one whose colours were never set", () => {
    expect(inBrandOf({ brandId: null, content }, undefined)).toBe(content);
    expect(inBrandOf({ brandId: null, content }, DEFAULT_BRAND)).toBe(content);
  });

  it("stays with the video when it takes the library's newer version", () => {
    const inVideo = { ...content, style: { palette: { accent: "#ff0000" } }, place: { x: 0, y: 0, scale: 1 } } as Parameters<typeof refreshed>[0];
    expect(refreshed(inVideo, { ...content, design: STARTERS[1].design, style: {} })).toMatchObject({ style: { palette: { accent: "#ff0000" } }, speed: 0.8, design: { layers: STARTERS[1].design.layers } });
  });
});
