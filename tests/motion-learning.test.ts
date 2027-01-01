/**
 * Learning from a whole video (#608): it is understood once, what was asked for
 * is chosen from that, and it is made several at a time. What is held here is
 * that nothing found is lost, nothing is paid for twice, a stop or a failure
 * costs only what was under way, and a description is never called a template.
 * A stand-in answers for Claude and reads the code on each sheet.
 */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MotionFailure, type MotionCall } from "@/lib/video/motion/assistant";
import { sortNotes, type Note } from "@/lib/video/motion/catalogue";
import { ChangeFinder, chosenByMovement } from "@/lib/video/motion/film-pass";
import { SIDE_BY_SIDE } from "@/lib/video/motion/learning";
import type { MotionJob } from "@/lib/video/motion/library-types";
import { ReferenceFailure, type Sheet } from "@/lib/video/motion/reference";
import type { StoredReference } from "@/lib/video/motion/reference-store";
import { foundReport, type Area } from "@/lib/video/motion/reference-types";
import { STARTERS } from "@/lib/video/motion/starters";
import type { Layer } from "@/lib/video/motion/types";
import { applyEdits, correctSeveral } from "@/lib/video/motion/workshop";
import { restartApi } from "./helpers/api-contexts";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { makeReferenceClip } from "./helpers/reference-clips";
import { codeOn } from "./helpers/sheet-code.mjs";

vi.setConfig({ testTimeout: 180_000 });

/** Reads the close pictures of a moment; a test can make that fail, or count how many are read at once. */
let closely: ((read: () => Promise<Sheet>, range: { startUs: number }) => Promise<Sheet>) | null = null;
vi.mock("@/lib/video/motion/film-pass", async (original) => {
  const real = await original<typeof import("@/lib/video/motion/film-pass")>();
  return { ...real, closeSheet: (...args: Parameters<typeof real.closeSheet>) => (closely ? closely(() => real.closeSheet(...args), args[1]) : real.closeSheet(...args)) };
});

let workdir: string;
let originalCwd: string;
let clip: string;
let long: string;

const calls: MotionCall[] = [];
type Kind = "look" | "sort" | "choose" | "study" | "design" | "repair" | "correct" | "works";
const kindOf = (c: MotionCall): Kind =>
  c.input.startsWith("TECHNIQUE 1 [") ? "works"
  : c.input.startsWith("NOTES ON THE VIDEO") ? "sort"
  : c.input.startsWith("WHAT THE PERSON WANTS") ? "choose"
  : c.input.includes("WHAT IS WRONG WITH IT:") ? "repair"
  : c.input.includes("ITS DESIGN:") ? "correct"
  : c.input.includes("===== GRAPHIC") ? "design"
  : c.input.startsWith("MOMENT 1") ? "study"
  : "look";
/** What was asked, in order; what the editor can do with what was learned is asked last, and proved in a test of its own. */
const kinds = () => calls.map(kindOf).filter((k) => k !== "works");
const made = (kind: Kind) => calls.filter((c) => kindOf(c) === kind);
const sheets = (c: MotionCall) => Promise.all([...c.files.values()].map(codeOn));
/** The numbers of the things a call is about, and what stands behind each. */
const listed = (c: MotionCall, pattern: RegExp) => [...c.input.matchAll(pattern)].map((m) => ({ n: Number(m[1]), said: m[2] }));

type Answer = (c: MotionCall) => unknown;
let answers: Record<Kind, Answer>;
/** What the stand-in sees in each part, by the second it begins at. */
let seen: Record<number, { area: Area; first: number; what: string; worth?: number; again?: number[] }[]>;
/** What it says is one technique: notes whose words are alike up to a colon. */
let have: (name: string, c: MotionCall) => string;

const DESIGN = structuredClone(STARTERS.find((s) => s.id === "starter-lower-third")!.design);
for (const input of DESIGN.inputs) if ("default" in input && typeof input.default === "string") input.default = "Sample words";
const designed = (n: number, name: string, change: Record<string, unknown> = {}) => ({
  n, name, description: `${name} appears.`, category: "title", tags: ["label"], editorial: { purpose: "p", useWhen: "u", avoidWhen: "a", mood: ["calm"], energy: "calm" }, note: "", design: structuredClone(DESIGN), ...change,
});
const technique = (n: number, change: Record<string, unknown> = {}) => ({
  n, seen: true, summary: "It comes for Maya Lindqvist and goes.", first: 0.4, last: 1.6, startsBefore: false, endsAfter: false, steps: [{ at: 0.4, what: "It comes in." }], look: "Low on the left.", over: "footage", drawn: false,
  settings: [{ name: "Length", value: "0.4 s", range: "0.2 to 1 s" }], useWhen: "Someone is seen.", avoidWhen: "Never.", mood: ["calm"], energy: "calm", notes: [], leftOut: { words: [], marks: ["Maya Lindqvist"] }, ...change,
});
const STUDIED = /^MOMENT (\d+), [\d.]+ seconds \[\w+\] (.+?)\. /gm;
const ORDERED = /^===== GRAPHIC (\d+): (.+) =====$/gm;

const jobsNow = async () => (globalThis as { __creatorbrioMotionJobs?: { idle(): Promise<void>; list(): Promise<MotionJob[]>; cancel(id: string): Promise<boolean> } }).__creatorbrioMotionJobs!;
const settled = async () => {
  const jobs = await jobsNow();
  await jobs.idle();
  return (await jobs.list())[0];
};
const store = () => import("@/lib/video/motion/reference-store");
const stored = async (id: string): Promise<StoredReference> => (await store()).getReference(id);
const graphics = async () => (await (await import("@/lib/video/motion/store")).libraryGraphics()).filter((g) => g.learnedFrom);
const techniques = async () => (await import("@/lib/video/motion/technique-store")).listTechniques();

async function send(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/video/motion/jobs/route");
  const response = await POST(
    new Request("http://127.0.0.1:3000/api/video/motion/jobs", { method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin", "x-creatorbrio-request": "studio", "content-type": "application/json" }, body: JSON.stringify({ kind: "search", instruction: "", ...body }) })
  );
  return { status: response.status, body: (await response.json()) as { job: MotionJob; error: { code: string } } };
}
let copies = 0;
/** A video of the test's own. */
const video = async (from = clip) => {
  const { inspectReference } = await import("@/lib/video/motion/reference");
  const { probeFile } = await import("@/lib/video/media/facts");
  const file = path.join(workdir, `Secret Channel ${++copies}.mp4`);
  await writeFile(file, await readFile(from));
  return (await (await store()).createReference({ file: await inspectReference({ inspectVideo: async (p: unknown) => ({ path: String(p), name: path.basename(String(p)), facts: await probeFile(String(p)) }) }, file) })).id;
};
const learn = async (id: string, body: Record<string, unknown> = { count: "all" }) => {
  expect((await send({ referenceId: id, ...body })).status).toBe(202);
  return settled();
};
const stops = () => {
  throw new MotionFailure("plan_limit", "Your Claude plan is at its limit. Try again when it resets.");
};
const fails = () => {
  throw new MotionFailure("assistant_failed", "Claude did not finish its answer. Try again.");
};

const fresh = async () => {
  const { MotionJobs } = await import("@/lib/video/motion/jobs");
  (globalThis as { __creatorbrioMotionJobs?: unknown }).__creatorbrioMotionJobs = new MotionJobs({
    caller: async (c) => {
      calls.push(c);
      c.used?.({ estimatedUsd: 0.1 });
      return answers[kindOf(c)](c);
    },
    sheet: async () => Buffer.from("png"),
  });
};

beforeAll(async () => {
  originalCwd = process.cwd();
  workdir = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-learning-")));
  process.chdir(workdir);
  if (FFMPEG_MISSING) return;
  clip = await makeReferenceClip(path.join(workdir, "clips"), "short.mp4", { seconds: 40, at: [6, 18, 30], rate: 24 });
  // Over eight minutes: three parts.
  long = await makeReferenceClip(path.join(workdir, "clips"), "long.mp4", { seconds: 520, at: [100, 300], rate: 2 });
}, 120_000);
afterAll(async () => {
  await restartApi();
  process.chdir(originalCwd);
  await rm(workdir, { recursive: true, force: true });
});
beforeEach(async () => {
  calls.length = 0;
  closely = null;
  seen = { 0: [
    { area: "graphic", first: 6, what: "Label: a red box low on the left", worth: 3, again: [30] },
    { area: "graphic", first: 18, what: "Label: the same in blue", worth: 4 },
    { area: "graphic", first: 12, what: "Map: a route draws itself", worth: 5 },
    { area: "transition", first: 20, what: "Zoom: the shot bursts at the viewer", worth: 4 },
    { area: "effect", first: 25, what: "Glow: warm light passes", worth: 2 },
    { area: "editing", first: 30, what: "Pause: black before a reveal", worth: 3 },
  ] };
  have = () => "";
  answers = {
    look: async (c) => {
      const from = Number(/from (\d+) to/.exec(c.input)![1]);
      return { sheets: await sheets(c), notes: (seen[from] ?? []).map((s) => ({ last: s.first + 1, again: [], worth: 3, ...s })) };
    },
    sort: (c) => {
      const groups = new Map<string, number[]>();
      const areas = new Map<string, string>();
      for (const [, n, area, name] of c.input.split("\n\n")[0].matchAll(/^(\d+)\. \[(\w+)[^\]]*\] ([^:.\n]+)/gm)) {
        groups.set(name, [...(groups.get(name) ?? []), Number(n)]);
        areas.set(name, area);
      }
      return { techniques: [...groups].map(([name, notes]) => ({ name, area: areas.get(name), notes, best: notes.at(-1), for: `For ${name}.`, worth: name === "Map" ? 5 : 3, have: have(name, c) })) };
    },
    choose: () => ({ chosen: [1] }),
    study: async (c) => ({ sheets: await sheets(c), techniques: listed(c, STUDIED).map(({ n, said }) => technique(n, { drawn: said === "Glow" })) }),
    design: (c) => ({ graphics: listed(c, ORDERED).map(({ n, said }) => designed(n, `Made ${said}`)) }),
    repair: () => ({ graphics: [{ n: 1, problems: [], edits: [] }] }),
    correct: (c) => ({ graphics: listed(c, ORDERED).map(({ n }) => ({ n, problems: [], edits: [] })) }),
    works: (c) => ({ techniques: listed(c, /^TECHNIQUE (\d+) \[\w+\] ([^,\n]+)/gm).map(({ n }) => ({ n, is: "how", how: "Leave silence after the line." })) }),
  };
  await fresh();
});

describe.skipIf(FFMPEG_MISSING)("learning everything from a video", () => {
  it("looks once, makes several in each call, and keeps apart what is a template and what is only described", async () => {
    const id = await video();
    const job = await learn(id);
    expect(job).toMatchObject({ kind: "search", all: true, status: "done", progress: { done: 5, total: 5, of: "techniques" }, usage: { calls: 6 } });
    expect(kinds()).toEqual(["look", "sort", "study", "design", "correct"]);
    // Last, what the editor can do with those that are no graphics, so that they are usable without anybody asking.
    expect(calls.at(-1)!.input).toMatch(/^TECHNIQUE 1 \[/);
    expect((await techniques()).map((t) => t.works)).toEqual([{ version: 1, how: "Leave silence after the line." }, { version: 1, how: "Leave silence after the line." }]);
    expect(job.note).toBe("5 techniques: 3 are ready to use and 2 are techniques for your footage and your cut.");
    const { animations, film, search } = await stored(id);
    // Every note is in one technique, and what was taken together can be read.
    expect(animations.map((a) => [a.found!.name, a.found!.area, a.found!.same.length])).toEqual([["Label", "graphic", 1], ["Map", "graphic", 0], ["Zoom", "transition", 0], ["Glow", "effect", 0], ["Pause", "editing", 0]]);
    expect(animations[0]).toMatchObject({ why: "Label: the same in blue", alsoUs: [6e6, 30e6], found: { same: [{ atUs: 6e6, what: "Label: a red box low on the left" }] } });
    expect(search!.found).toHaveLength(5);
    expect(film).toMatchObject({ sorted: true, rhythm: { seconds: expect.any(Number) } });
    // A study is told what was seen of the same technique elsewhere, because one moment can show only a part of it.
    expect(made("study")[0].input).toContain("Label: the same in blue\nELSEWHERE: at 0:06.0, Label: a red box low on the left");
    // An effect that only lies over the footage is a graphic in its own part of the library.
    const all = await graphics();
    expect(all.map((g) => [g.name, g.category]).sort()).toEqual([["Made Glow", "effect"], ["Made Label", "title"], ["Made Map", "title"]]);
    expect(all.every((g) => g.brandId === null && g.learnedFrom!.referenceId === id)).toBe(true);
    const described = await techniques();
    expect(described.map((t) => [t.name, t.area]).sort()).toEqual([["Pause", "editing"], ["Zoom", "transition"]]);
    expect(described[0]).toMatchObject({ purpose: expect.stringContaining("For"), use: { settings: [{ name: "Length", value: "0.4 s" }] }, seenIn: [{ referenceId: id }] });
    // Neither the words of the video nor its name or place is kept with them, or sent.
    expect(JSON.stringify([described.map((t) => [t.summary, t.steps]), all.map((g) => [g.name, g.description, g.content])])).not.toContain("Lindqvist");
    expect(calls.map((c) => c.input + c.system).join()).not.toMatch(/Secret Channel|creatorbrio-learning/);
  });

  it("reads what is only described in at most twelve calls of a search, and says what waits for the button, which has no bound (#615)", async () => {
    const { createTechnique, listTechniques, deleteTechnique } = await import("@/lib/video/motion/technique-store");
    const clear = async () => {
      for (const t of await listTechniques()) await deleteTechnique(t.id);
    };
    await clear();
    for (let i = 0; i < 80; i++) await createTechnique({ area: "editing", name: `Older ${i}`, summary: "s", purpose: "p", steps: ["0.0 s: x"], look: "", notes: [], seconds: 2, use: { settings: [], useWhen: "", avoidWhen: "", mood: [], energy: "calm" }, seenIn: [] });
    const usable = answers.works;
    // No answer is of any use, so each call is made twice, and both count.
    answers.works = () => ({ techniques: [] });
    const job = await learn(await video());
    expect(made("works")).toHaveLength(12);
    // Those it has just described are the first it asks about.
    expect(made("works")[0].input).toMatch(/TECHNIQUE 1 \[(transition\] Zoom|editing\] Pause),/);
    expect(job.note).toMatch(/^5 techniques: .* 82 techniques are not read yet for what your videos can use them for\. "Find out which can be used in your videos", in the library, does that\.$/);
    calls.length = 0;
    answers.works = usable;
    expect((await send({ kind: "techniques" })).status).toBe(202);
    await settled();
    expect(made("works")).toHaveLength(14);
    expect((await listTechniques()).filter((t) => !t.works)).toEqual([]);
    await clear();
  });

  it("answers later questions from what it knows, without looking again or making anything twice", async () => {
    const id = await video();
    await learn(id, { count: 1, areas: ["graphic"] });
    expect(made("look")).toHaveLength(1);
    expect((await graphics()).filter((g) => g.learnedFrom!.referenceId === id).map((g) => g.name)).toEqual(["Made Map"]);
    calls.length = 0;
    // A kind of technique is chosen by the server alone.
    expect((await learn(id, { count: "all", areas: ["graphic"] })).note).toBe("2 techniques: 2 are ready to use.");
    expect(kinds()).toEqual(["study", "design", "correct"]);
    calls.length = 0;
    answers.choose = (c) => ({ chosen: listed(c, /^(\d+)\. \[\w+\] (\w+)/gm).filter((t) => t.said === "Zoom" || t.said === "Map").map((t) => t.n) });
    const job = await learn(id, { count: "all", instruction: "what would suit a documentary" });
    expect(kinds()).toEqual(["choose", "study"]);
    expect(calls[0].input).toContain("what would suit a documentary");
    expect(job.note).toBe("2 techniques that fit what you asked for: 1 is ready to use and 1 is a technique for your footage or your cut.");
    // One that was found and not asked for can be made by itself.
    calls.length = 0;
    const glow = (await stored(id)).animations.find((a) => a.found!.name === "Glow")!;
    expect((await learn(id, { animationIds: [glow.id] })).note).toBe("One technique: 1 is ready to use.");
    expect(kinds()).toEqual(["study", "design", "correct"]);
    expect((await send({ referenceId: id, animationIds: ["animation-x"] })).status).toBe(400);
  });

  it("makes nothing the library has already, from this video or another, and notes where else it was seen", async () => {
    const first = await video();
    await learn(first);
    const [zoom] = (await techniques()).filter((t) => t.name === "Zoom");
    calls.length = 0;
    have = (name, c) => (name === "Pause" ? "" : new RegExp(`^(k\\d+) \\[\\w+\\] (?:Made )?${name}\\.`, "m").exec(c.input)?.[1] ?? "");
    const second = await video();
    const job = await learn(second);
    expect(kinds()).toEqual(["look", "sort", "study"]);
    expect(job.note).toBe("5 techniques: 1 is a technique for your footage or your cut and 4 are something you already have.");
    expect((await stored(second)).animations.find((a) => a.found!.name === "Zoom")!.covered).toEqual({ techniqueId: zoom.id, name: "Zoom" });
    expect((await techniques()).find((t) => t.id === zoom.id)!.seenIn.map((s) => s.referenceId)).toEqual([first, second]);
    // What was read of a graphic in a video says more of it than its own few words.
    expect(made("sort")[0].input).toContain("Made Map. Made Map appears. It comes for");
  });
});

describe.skipIf(FFMPEG_MISSING)("what the library got since a video was looked through", () => {
  it("is compared once more before anything is made, and a person can have their own all the same", async () => {
    seen = { 0: [{ area: "graphic", first: 6, what: "Label: a red box" }, { area: "graphic", first: 12, what: "Map: a route draws itself" }, { area: "transition", first: 20, what: "Zoom: the shot bursts" }] };
    const first = await video();
    await learn(first, { count: 1 });
    const second = await video();
    await learn(second);
    calls.length = 0;
    have = (name, c) => new RegExp(`^(k\\d+) \\[\\w+\\] (?:Made )?${name}\\.`, "m").exec(c.input)?.[1] ?? "";
    // Everything that is left came into the library with the second video.
    expect((await learn(first)).note).toBe("3 techniques: 1 is ready to use and 2 are something you already have.");
    expect(kinds()).toEqual(["sort"]);
    // What it made itself is not put to it again.
    const own = (await graphics()).find((g) => g.learnedFrom!.referenceId === first)!;
    expect(own.name).toBe("Made Map");
    expect(calls[0].input.split("THE LIBRARY HAS:")[1].match(/\] Made Map\./g)).toHaveLength(1);
    const zoom = (await stored(first)).animations.find((a) => a.found!.name === "Zoom")!;
    expect((await techniques()).find((t) => t.id === zoom.covered!.techniqueId)!.seenIn.map((s) => s.referenceId)).toEqual([second, first]);

    // Asked again there is nothing new to compare, and nothing to make.
    calls.length = 0;
    await learn(first);
    expect(calls).toHaveLength(0);
    // Named by the person it is made, though the library has it.
    const label = (await stored(first)).animations.find((a) => a.found!.name === "Label")!;
    expect((await learn(first, { animationIds: [label.id] })).note).toBe("One technique: 1 is ready to use.");
    expect(kinds()).toEqual(["study", "design", "correct"]);
    expect((await stored(first)).animations.find((a) => a.id === label.id)!.covered).toBeUndefined();
  });

  it("is made rather than left out when the comparison fails", async () => {
    seen = { 0: [{ area: "graphic", first: 6, what: "Label: a red box", worth: 5 }, { area: "graphic", first: 12, what: "Map: a route draws itself", worth: 4 }] };
    const first = await video();
    await learn(first, { count: 1 });
    await learn(await video());
    answers.sort = fails;
    calls.length = 0;
    expect((await learn(first)).note).toBe("2 techniques: 2 are ready to use.");
    expect(kinds()).toEqual(["sort", "sort", "study", "design", "correct"]);
  });
});

describe.skipIf(FFMPEG_MISSING)("when something goes wrong", () => {
  it("studies a technique that was not found on a closer look again as the kind it is, when the person asks", async () => {
    const study = answers.study;
    answers.study = async (c) => ({ sheets: await sheets(c), techniques: listed(c, STUDIED).map(({ n, said }) => (said === "Zoom" ? { n, seen: false, why: "Only a cut." } : technique(n))) });
    const id = await video();
    expect((await learn(id)).note).toContain("1 was not there on a closer look");
    const zoom = (await stored(id)).animations.find((a) => a.found!.name === "Zoom")!;
    expect(zoom.problem).toEqual({ code: "no_graphic", message: "Only a cut." });
    answers.study = study;
    calls.length = 0;
    expect((await learn(id, { animationIds: [zoom.id] })).note).toMatch(/^One technique: 1 is a technique for your footage or your cut/);
    expect(kinds()).toEqual(["study"]);
    expect(calls[0].input).toContain("[transition] Zoom.");
  });

  it("reads a moment again that could not be read, says so when it never can, and reads few at once", async () => {
    seen = { 0: Array.from({ length: 30 }, (_, i) => ({ area: "editing" as const, first: i + 1, what: `Kind ${i}: something` })) };
    let going = 0;
    let most = 0;
    let slips = 2;
    closely = async (read, { startUs }) => {
      most = Math.max(most, ++going);
      try {
        // The first moment never can be read; two others only the first time.
        if (startUs < 1.2e6 || (startUs > 20e6 && slips-- > 0)) throw new ReferenceFailure("unreadable_stretch", "These seconds of the video could not be read. Choose others.");
        return await read();
      } finally {
        going--;
      }
    };
    const id = await video();
    const { note } = await learn(id);
    const { animations } = await stored(id);
    const failed = animations.filter((a) => a.problem);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((a) => a.startUs < 1.2e6 && a.problem!.code === "failed" && a.problem!.message.startsWith("These seconds of the video could not be read."))).toBe(true);
    expect(animations.filter((a) => a.techniqueId)).toHaveLength(30 - failed.length);
    expect(note).not.toContain("closer look");
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
  });

  it("does not take a graphic for looked at that the answer says nothing of", async () => {
    const correct = answers.correct;
    let asked = 0;
    // The first answer leaves the second graphic out.
    answers.correct = async (c) => (asked++ === 0 ? { graphics: ((await correct(c)) as { graphics: unknown[] }).graphics.slice(0, 1) } : correct(c));
    const id = await video();
    expect((await learn(id, { count: "all", areas: ["graphic"] })).note).toBe("2 techniques: 2 are ready to use.");
    expect(made("correct")).toHaveLength(2);
    expect((await stored(id)).animations.some((a) => a.unseen)).toBe(false);

    answers.correct = () => ({ graphics: [] });
    const other = await video();
    expect((await learn(other, { count: "all", areas: ["graphic"] })).note).toMatch(/^2 techniques: 2 are ready to use\. .*could not be looked at/);
    expect((await stored(other)).animations.filter((a) => a.graphicId).map((a) => a.unseen)).toEqual([true, true]);
  });

  it("keeps a name of the video out of what a technique is for, and out of what the designer is told", async () => {
    const sort = answers.sort;
    answers.sort = async (c) => ({ techniques: ((await sort(c)) as { techniques: { for: string }[] }).techniques.map((t) => ({ ...t, for: "When Maya Lindqvist is introduced to the viewer." })) });
    answers.study = async (c) => ({ sheets: await sheets(c), techniques: listed(c, STUDIED).map(({ n }) => technique(n, { mood: ["calm", "Maya Lindqvist"], settings: [{ name: "Maya Lindqvist", value: "1", range: "" }, { name: "Length", value: "0.4 s", range: "" }] })) });
    const id = await video();
    await learn(id);
    const described = (await techniques()).filter((t) => t.seenIn[0].referenceId === id);
    expect(described).toHaveLength(3);
    expect(JSON.stringify(described.map(({ purpose, use }) => [purpose, use]))).not.toContain("Lindqvist");
    expect(described[0].purpose).toContain("introduced to the viewer");
    expect(made("design")[0].input).toContain("introduced to the viewer");
    expect(made("design")[0].input).not.toContain("Lindqvist");
  });

  it("goes on for the brand a search was begun for, whoever asks", async () => {
    const { createBrand } = await import("@/lib/brand");
    const brand = await createBrand({ name: "Northwind", colors: { primary: "#24483e", secondary: "#7fa99b", accent: "#d98e6a", background: "#f6f1e8", surface: "#e9efe6" } } as Parameters<typeof createBrand>[0]);
    const study = answers.study;
    answers.study = stops;
    const id = await video();
    await learn(id, { count: 1, areas: ["graphic"], brandId: brand.id });
    answers.study = study;
    const { job } = (await send({ referenceId: id, resume: true })).body;
    expect(job.brandId).toBe(brand.id);
    await settled();
    expect(made("design")[0].input).toContain("Northwind");
    expect((await graphics()).filter((g) => g.learnedFrom!.referenceId === id).map((g) => g.brandId)).toEqual([brand.id]);
  });

  it("says when a file ends before the length it states", async () => {
    const id = await video();
    await (await store()).changeReference(id, (r) => void (r.file!.durationUs += 60e6));
    expect((await learn(id)).note).toMatch(/I could not look through 0:40\.0 to 1:40\.0, so something there may be missing\.$/);
  });

  it("leaves a video as it was when there is no place for one more request", async () => {
    const id = await video();
    const { POST } = await import("@/app/api/video/motion/jobs/route");
    let go = () => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    // A new graphic is asked for one at a time, in words of its own.
    const caller = answers.look;
    answers.look = async () => (await held, stops());
    const create = () => POST(new Request("http://127.0.0.1:3000/api/video/motion/jobs", { method: "POST", headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin", "x-creatorbrio-request": "studio", "content-type": "application/json" }, body: JSON.stringify({ kind: "create", instruction: "Hold the line" }) }));
    let taken = 0;
    while ((await create()).status === 202) taken++;
    expect(taken).toBeGreaterThan(1);
    const before = await stored(id);
    expect((await send({ referenceId: id, count: "all" })).status).toBe(429);
    expect(await stored(id)).toEqual(before);
    go();
    await settled();
    answers.look = caller;
  });

  it("files a transition made by itself among the transitions, and makes nothing twice that the person had made meanwhile", async () => {
    const id = await video();
    await learn(id, { count: "all", areas: ["transition"] });
    const zoom = (await stored(id)).animations.find((a) => a.found!.name === "Zoom")!;
    const { MotionJobs } = await import("@/lib/video/motion/jobs");
    (globalThis as { __creatorbrioMotionJobs?: unknown }).__creatorbrioMotionJobs = new MotionJobs({ caller: async (c) => (JSON.stringify(c.schema).includes('"editorial"') ? designed(1, "By hand") : { ok: true }), sheet: async () => Buffer.from("png") });
    expect((await send({ kind: "create", instruction: "For an opening", referenceId: id, animationId: zoom.id })).status).toBe(202);
    await settled();
    expect((await graphics()).find((g) => g.name === "By hand")).toMatchObject({ category: "transition", learnedFrom: { animationId: zoom.id } });

    await fresh();
    const design = answers.design;
    const { changeAnimation } = await store();
    answers.design = async (c) => {
      const label = (await stored(id)).animations.find((a) => a.found!.name === "Label")!;
      await changeAnimation(id, label.id, (a) => void (a.graphicId = "starter-lower-third"));
      return design(c);
    };
    await learn(id, { count: "all", areas: ["graphic"] });
    expect((await graphics()).filter((g) => g.learnedFrom!.referenceId === id).map((g) => g.name).sort()).toEqual(["By hand", "Made Map"]);
  });

  it("keeps every part it looked at, and looks only at the rest when it goes on", async () => {
    seen = { 0: [{ area: "graphic", first: 100, what: "Label: one" }], 252: [{ area: "graphic", first: 300, what: "Map: two" }], 504: [] };
    const look = answers.look;
    answers.look = (c) => (c.input.includes("from 252 to") ? new Promise((resolve) => setTimeout(resolve, 1_500)).then(stops) : look(c));
    const id = await video(long);
    expect(await learn(id)).toMatchObject({ status: "failed", error: { code: "plan_limit" } });
    expect((await stored(id)).film!.parts.map((p) => p.notes?.length ?? null)).toEqual([1, null, 0]);
    answers.look = look;
    calls.length = 0;
    await fresh();
    expect((await learn(id, { resume: true })).note).toBe("2 techniques: 2 are ready to use.");
    expect(made("look")).toHaveLength(1);
    expect(made("look")[0].input).toContain("from 252 to 504 seconds");
  });

  it("asks once more for a part that failed, tells which it could not look through, and stops when it is not about the parts", async () => {
    seen = { 0: [{ area: "graphic", first: 100, what: "Label: one" }], 252: [], 504: [] };
    const look = answers.look;
    answers.look = (c) => (c.input.includes("from 252 to") ? fails() : look(c));
    const id = await video(long);
    expect((await learn(id)).note).toBe("One technique: 1 is ready to use. I could not look through 4:12.0 to 8:24.0, so something there may be missing.");
    expect(made("look")).toHaveLength(4);
    answers.look = fails;
    const other = await video(long);
    expect(await learn(other)).toMatchObject({ status: "failed", error: { code: "assistant_failed" } });
    expect((await stored(other)).film!.sorted).toBeUndefined();
  });

  it("repairs a design that was refused by its wrong values, and gives up on it alone after three tries", async () => {
    const design = answers.design;
    answers.design = async (c) => {
      const answer = (await design(c)) as { graphics: Record<string, unknown>[] };
      for (const g of answer.graphics) (g.design as { duration: unknown }).duration = "long";
      return answer;
    };
    answers.repair = (c) => ({ graphics: [{ n: 1, problems: ["length"], edits: c.input.includes("GRAPHIC 1: Label") ? [{ at: "design/duration", to: "5" }] : [] }] });
    const id = await video();
    const job = await learn(id, { count: "all", areas: ["graphic"] });
    expect(job.note).toBe("2 techniques: 1 is ready to use and 1 could not be made and says why.");
    expect(made("design")).toHaveLength(1);
    expect(made("repair")).toHaveLength(3);
    expect((await stored(id)).animations.filter((a) => a.problem).map((a) => [a.found!.name, a.problem!.code])).toEqual([["Map", "failed"]]);
  });

  it("asks again with fewer after a failed call, and tells the others apart from the one that always fails", async () => {
    const study = answers.study;
    answers.study = (c) => (c.input.includes("] Map.") ? fails() : study(c));
    const id = await video();
    const job = await learn(id);
    expect(job.status).toBe("done");
    expect(job.note).toMatch(/2 are ready to use, 2 are techniques .* and 1 could not be made and says why\.$/);
    expect((await stored(id)).animations.find((a) => a.problem)!.found!.name).toBe("Map");
  });

  it("stops at once when every call would fail, keeps what was read, and goes on from there", async () => {
    answers.design = stops;
    const id = await video();
    expect(await learn(id)).toMatchObject({ status: "failed", error: { code: "plan_limit" } });
    expect((await stored(id)).animations.map((a) => a.technique !== null)).toEqual([true, true, true, true, true]);
    expect(made("design")).toHaveLength(1);
    calls.length = 0;
    answers.design = (c) => ({ graphics: listed(c, ORDERED).map(({ n, said }) => designed(n, `Made ${said}`)) });
    await fresh();
    expect((await learn(id, { resume: true })).note).toMatch(/^5 techniques: 3 are ready to use and 2 are techniques/);
    expect(kinds()).toEqual(["design", "correct"]);
    expect((await techniques()).filter((t) => t.seenIn[0].referenceId === id)).toHaveLength(2);
  });

  it("ends when the service keeps failing, without marking anything as impossible to make", async () => {
    // Many techniques, so that failures come one after the other.
    seen = { 0: Array.from({ length: 40 }, (_, i) => ({ area: "graphic" as const, first: i, what: `Kind ${i}: something` })) };
    answers.study = fails;
    const id = await video();
    expect(await learn(id)).toMatchObject({ status: "failed", error: { code: "assistant_failed" } });
    // The fifth failure in a row ends it; the calls beside it had begun.
    expect(made("study").length).toBeGreaterThanOrEqual(5);
    expect(made("study").length).toBeLessThan(5 + SIDE_BY_SIDE);
    expect((await stored(id)).animations.every((a) => a.problem === null)).toBe(true);
  });

  it("looks at a graphic that was saved and not looked at when it goes on, and leaves one the person changed alone", async () => {
    answers.correct = stops;
    const id = await video();
    await learn(id, { count: "all", areas: ["graphic"] });
    const before = (await stored(id)).animations.filter((a) => a.graphicId);
    expect(before.map((a) => a.unseen)).toEqual([true, true]);
    const { saveContent, getGraphic } = await import("@/lib/video/motion/store");
    await saveContent(before[0].graphicId!, (await getGraphic(before[0].graphicId!)).content, { note: "Mine", by: "person" });
    calls.length = 0;
    answers.correct = (c) => ({ graphics: listed(c, ORDERED).map(({ n }) => ({ n, problems: ["too long"], edits: [{ at: "duration", to: "4" }] })) });
    await learn(id, { resume: true });
    expect(kinds()).toEqual(["correct"]);
    expect((await getGraphic(before[0].graphicId!)).content.design.duration).toBe(DESIGN.duration);
    expect((await getGraphic(before[1].graphicId!)).content.design.duration).toBe(4);
  });

  it("stops when the person says so, and goes on without repeating what was read", async () => {
    let reached = () => {};
    const designing = new Promise<void>((resolve) => (reached = resolve));
    const design = answers.design;
    answers.design = (c) => new Promise((_, reject) => (c.signal.addEventListener("abort", () => reject(new Error("aborted"))), reached()));
    const id = await video();
    const { job } = (await send({ referenceId: id, count: "all" })).body;
    await Promise.race([designing, settled().then((j) => Promise.reject(new Error(JSON.stringify(j))))]);
    expect((await send({ referenceId: id, count: "all" })).body.error.code).toBe("being_studied");
    await (await jobsNow()).cancel(job.id);
    expect((await settled()).status).toBe("cancelled");
    calls.length = 0;
    answers.design = design;
    await fresh();
    await learn(id, { resume: true });
    expect(kinds()).toEqual(["design", "correct"]);
  });
});

it.skipIf(FFMPEG_MISSING)("takes over a search from before: what it made stays, and what it only found is sorted with the rest (#606)", async () => {
  const id = await video();
  const { changeReference, newAnimation } = await store();
  const kept = { ...newAnimation({ startUs: 1e6, endUs: 3e6 }, "An old one that was made."), ofAll: true as const, graphicId: "starter-lower-third" };
  const left = { ...newAnimation({ startUs: 33e6, endUs: 36e6, alsoUs: [2e6] }, "Clock: an old one that was only found"), ofAll: true as const };
  await changeReference(id, (r) => {
    r.animations.push(kept, left);
    r.search = { count: null, ask: "", brandId: null, looked: true, found: [kept.id, left.id] };
  });
  await learn(id, { resume: true });
  const { animations } = await stored(id);
  expect(animations.some((a) => a.id === kept.id && a.graphicId === "starter-lower-third")).toBe(true);
  expect(animations.some((a) => a.id === left.id)).toBe(false);
  expect(animations.find((a) => a.found?.name === "Clock")).toMatchObject({ graphicId: expect.stringMatching(/^graphic-/), alsoUs: [2e6] });
});

it("refuses what it cannot mean, and more than eight by number or by name, before anything is asked", async () => {
  if (FFMPEG_MISSING) return;
  const id = await video();
  const { changeReference, newAnimation } = await store();
  const nine = Array.from({ length: 9 }, () => ({ ...newAnimation({ startUs: 1e6, endUs: 3e6 }, "x"), found: { area: "graphic" as const, name: "x", purpose: "", worth: 1, same: [] } }));
  await changeReference(id, (r) => void r.animations.push(...nine));
  expect((await send({ referenceId: id, animationIds: nine.map((a) => a.id) })).status).toBe(400);
  for (const body of [{ count: 0 }, { count: 9 }, { count: 100 }, { count: "every" }, { areas: [] }, { areas: ["music"] }, { areas: "graphic" }, { animationIds: [] }]) expect((await send({ referenceId: id, ...body })).status, JSON.stringify(body)).toBe(400);
  expect(calls).toHaveLength(0);
});

it("lets a person rename, star and delete a described technique, and says when it is not there", async () => {
  const { createTechnique } = await import("@/lib/video/motion/technique-store");
  const { id } = await createTechnique({ area: "editing", name: "Held breath", summary: "s", purpose: "p", steps: ["0.0 s: x"], look: "", notes: [], seconds: 2, use: { settings: [], useWhen: "", avoidWhen: "", mood: [], energy: "calm" }, seenIn: [] });
  const route = await import("@/app/api/video/motion/techniques/[id]/route");
  const to = (method: "PUT" | "DELETE", of: string, body?: unknown) =>
    route[method](new Request("http://127.0.0.1:3000/api/video/motion/techniques/x", { method, headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin", "x-creatorbrio-request": "studio", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ id: of }) });
  expect((await to("PUT", id, { name: "Silence", favourite: true })).status).toBe(200);
  expect((await techniques()).find((t) => t.id === id)).toMatchObject({ name: "Silence", favourite: true, summary: "s" });
  for (const body of [{ name: "" }, { favourite: "yes" }, { summary: "mine" }, []]) expect((await to("PUT", id, body)).status, JSON.stringify(body)).toBe(400);
  for (const of of ["technique-nobody", "../brands"]) expect((await to("PUT", of, { name: "x" })).status).toBe(404);
  expect((await to("DELETE", id)).status).toBeLessThan(300);
  expect((await techniques()).some((t) => t.id === id)).toBe(false);
});

describe("sorting notes", () => {
  const note = (what: string, worth = 3): Note => ({ area: "graphic", first: 1, last: 2, again: [], what, worth });
  const signal = new AbortController().signal;

  it("never loses a note: one that is forgotten, named twice or misnamed is still in exactly one technique", async () => {
    const notes = ["a", "b", "c", "d"].map((w) => note(w));
    const sorted = await sortNotes(notes, [{ id: "g", area: "graphic", name: "G", what: "", since: "", brandId: null }], async () => ({ techniques: [{ name: "One", area: "graphic", notes: [1, 2, 99], best: 2, for: "", worth: 9, have: "k7" }, { name: "Two", area: "other", notes: [2, 3], best: 2, for: "", worth: 3, have: "k1" }] }), signal);
    expect(sorted.map((s) => [s.name, s.notes, s.best, s.have])).toEqual([["One", [0, 1], 1, null], ["Two", [2], 2, "g"], ["d", [3], 3, null]]);
    expect(sorted[0].worth).toBe(5);
  });

  it("asks again rather than taking an answer that sorts nothing", async () => {
    await expect(sortNotes([note("a")], [], async () => ({ techniques: [] }), signal)).rejects.toMatchObject({ code: "assistant_failed" });
  });

  it("sorts a very long video in groups and then together, and keeps every note", async () => {
    const notes = Array.from({ length: 1_000 }, (_, i) => note(`kind ${i % 50}`));
    let asked = 0;
    const sorted = await sortNotes(notes, [], async (c) => {
      asked++;
      const kinds = new Map<string, number[]>();
      for (const [, n, kind] of c.input.matchAll(/^(\d+)\. \[[^\]]*\] .*?(kind \d+)$/gm)) kinds.set(kind, [...(kinds.get(kind) ?? []), Number(n)]);
      return { techniques: [...kinds].map(([name, n]) => ({ name, area: "graphic", notes: n, best: n[0], for: "", worth: 3, have: "" })) };
    }, signal);
    expect(asked).toBe(4);
    expect(sorted).toHaveLength(50);
    expect(sorted.flatMap((s) => s.notes).sort((a, b) => a - b)).toEqual(notes.map((_, i) => i));
    expect(sorted.every((s) => s.notes.every((n) => notes[n].what === notes[s.best].what))).toBe(true);
  });
});

describe("edits", () => {
  it("mean the places of the design that was looked at, also when one of them has to be left out", async () => {
    const text = (name: string): Layer => ({ type: "text", name, box: { x: 20, y: 20, w: 40 }, text: "{{name}}", font: "body", weight: 500, size: 60, color: "$text" });
    const design = { ...structuredClone(DESIGN), layers: [...structuredClone(DESIGN.layers), text("one"), text("two"), text("three")] };
    const from = DESIGN.layers.length;
    const order = { id: "a", technique: { name: "T", summary: "s", steps: ["x"] } as never, leftOut: { words: [], marks: [] }, purpose: "" };
    const edits = [{ at: `layers/${from}`, to: "" }, { at: "duration", to: '"long"' }, { at: `layers/${from + 1}/opacity`, to: "0.4" }];
    const made = await correctSeveral([{ id: "a", result: { ...designed(1, "A"), design, values: {} } as never, order }], async () => Buffer.from("png"), async () => ({ graphics: [{ n: 1, edits }] }), new AbortController().signal);
    const { layers, duration } = made.get("a")!.made!.design;
    expect(duration).toBe(DESIGN.duration);
    expect(layers.slice(from).map((l) => [l.name, l.opacity === 0.4])).toEqual([["two", true], ["three", false]]);
  });

  it("set, add and take out what they name, and nothing where there is no such place", () => {
    const whole = { design: { layers: [{ id: "a", x: 1 }, { id: "b" }, { id: "c" }] } };
    const next = applyEdits(whole, [
      { at: "design/layers/0", to: "" }, { at: "design/layers/1/x", to: "5" }, { at: "/design/layers/3", to: '{"id":"d"}' },
      { at: "design/layers/9/x", to: "1" }, { at: "design/none/x", to: "1" }, { at: "design/layers/2/id", to: "not json" }, { at: "__proto__/polluted", to: "1" }, { at: "design/constructor/prototype/polluted", to: "1" }, { at: "", to: "1" },
    ]);
    expect(next).toEqual({ design: { layers: [{ id: "b", x: 5 }, { id: "c" }, { id: "d" }] } });
    expect(whole.design.layers).toHaveLength(3);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });
});

describe("reading a video before anybody is asked", () => {
  const flat = (value: number) => new Uint8Array(32 * 18).fill(value);
  const read = (values: number[]) => {
    const finder = new ChangeFinder();
    values.forEach((v, i) => finder.add(i / 24, flat(v)));
    return finder;
  };
  const still = (value: number, count: number) => Array.from({ length: count }, () => value);

  it("tells a bare cut from a change that takes some pictures, and footage that only flickers from both", () => {
    const cut = read([...still(20, 40), ...still(200, 40)]);
    expect([cut.cuts.length, cut.changes.length]).toEqual([1, 0]);
    const fade = read([...still(20, 40), 50, 90, 140, 180, ...still(200, 40)]);
    expect(fade.changes).toHaveLength(1);
    expect(fade.changes[0].from).toBeCloseTo(39 / 24, 1);
    const flicker = read(Array.from({ length: 120 }, (_, i) => 100 + (i % 2) * 6));
    expect([flicker.cuts.length, flicker.changes.length]).toEqual([0, 0]);
  });

  it("shows a movement closely and what stands still at even times", () => {
    const steps = [...still(0, 60), ...still(10, 12), ...still(0, 60)];
    const chosen = chosenByMovement(steps, 36);
    expect(chosen.length).toBeLessThanOrEqual(36);
    expect([chosen[0], chosen.at(-1)]).toEqual([0, 131]);
    expect(chosen.filter((i) => i >= 60 && i < 72).length).toBeGreaterThanOrEqual(10);
    expect(Math.max(...chosen.slice(1).map((c, i) => c - chosen[i]))).toBeLessThan(12);
    expect(chosenByMovement([0, 1, 2], 36)).toEqual([0, 1, 2]);
  });
});

it("says what came of a request, and never calls a description ready", () => {
  const a = (id: string, more = {}) => ({ id, graphicId: null, problem: null, ...more });
  expect(foundReport({ ask: "", count: 3, found: ["a", "b"], missed: [] }, [a("a", { graphicId: "g", unseen: true }), a("b", { techniqueId: "t" })])).toBe("2 techniques: 1 is ready to use and 1 is a technique for your footage or your cut. The video holds no more of that. One could not be looked at after being made, so check it yourself.");
  expect(foundReport({ ask: "maps", found: [] }, [])).toContain("Nothing in this video answers");
  expect(foundReport({ ask: "", found: [] }, [])).toBe("There is nothing new of this kind to learn from this video.");
});
