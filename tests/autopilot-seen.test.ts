import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// Whole passes researched from what is seen as well as what is said (#537): a claim nobody speaks is verified against
// its note, told by the writer as seen and shown at the moment it is about; and a collection longer than one call reads
// is searched, its scenes found once and read whole. The library is the synthetic fixture and what was seen of it is
// authored; the models are the stand-in CLI.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import { textHash } from "@/lib/research/synthesis";
import { footageCandidatesFor, parseFootagePlan } from "@/lib/video/autopilot/find-footage";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { SEEN_EDITOR_ADDENDUM, SEEN_SCRIPT_ADDENDUM, SEEN_VERIFIER_ADDENDUM } from "@/lib/video/autopilot/seen";
import { ProductionService } from "@/lib/video/autopilot/service";
import type { LibraryGraphic } from "@/lib/video/motion/library-types";
import { STARTERS } from "@/lib/video/motion/starters";
import { TRANSCRIPT_VERIFIER_SYSTEM_PROMPT } from "@/lib/video/autopilot/verification";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { findablesOf, MomentIndex } from "@/lib/video/library/understanding/moment-index";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { Clip, Production } from "@/types/production";
import type { SourceLibrary } from "@/types/source-library";
import type { MediaUnderstanding } from "@/types/understanding";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";
import { crowdMoments, crowdSnapshot, longSnapshot, SECOND_FILM, STORY, storedMoment, withSecondFilm } from "./helpers/understanding-fixtures";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const CLIP = FIXTURE_MEDIA.clip;
const short = createSourceLibrary(fixtureSnapshot());
const long = createSourceLibrary(longSnapshot());
const SHOTS = short.analysis(CLIP)!.shots;
const DAWN_WORDS = short.analysis(CLIP)!.transcript.words.slice(0, 6);
const LETTER = "He puts the letter in his coat and says nothing of it.";
const STILL_US = SHOTS[1].startUs + 700_000;
const SEEN: MediaUnderstanding = {
  mediaId: CLIP,
  by: { id: "creatorbrio.understanding", version: "1" },
  transcript: short.analysis(CLIP)!.analysers.transcript,
  shots: SHOTS,
  moments: [
    storedMoment(SHOTS, 1, 0, 0, { seen: "The lamp swings over the water.", people: [{ who: "Ada", basis: "named" }], said: [{ wordIds: DAWN_WORDS.map((w) => w.id), startUs: DAWN_WORDS[0].startUs, endUs: DAWN_WORDS.at(-1)!.endUs, by: "Ada", to: "Ben", sure: true }] }),
    storedMoment(SHOTS, 2, 1, 1, { seen: LETTER, reading: "He means to keep it from them.", pictures: [{ atUs: STILL_US, shows: "a hand and a letter", use: [], means: "" }] }),
    storedMoment(SHOTS, 3, 3, 3, { seen: "Two people face a shut door." }),
  ],
  story: STORY,
};
const nameOf = (mediaId: string) => (mediaId === SECOND_FILM ? "Harbour" : "Signal");
/** What is seen of these films, as the finder gives it: it names only the films it can read. */
const moments = (...watched: MediaUnderstanding[]): PassDeps["moments"] => ({ holds: async () => ({ watched, index: new MomentIndex(watched.flatMap((u) => findablesOf(u, nameOf(u.mediaId), false))), nameOf: (id) => (watched.some((u) => u.mediaId === id) ? nameOf(id) : "") }) });
const film = (mediaId: string, from: SourceLibrary) => ({ mediaId, kind: "video" as const, durationUs: from.analysis(mediaId)!.durationUs, originalName: `${nameOf(mediaId)}.mkv` });

// A second film of the collection, in which something else goes unsaid.
const ROPE = "She unties the rope and lets the boat go.";
const SECOND_SEEN: MediaUnderstanding = { ...SEEN, mediaId: SECOND_FILM, moments: [storedMoment(SHOTS, 1, 1, 1, { seen: ROPE })] };
const longTwo = createSourceLibrary(withSecondFilm(longSnapshot()));
const DAWN = "The signal came back at dawn.";

const RESEARCH = { claims: [{ text: "He hides a letter and does not say so.", sensitive: false, evidence: [{ document: "V1", quote: LETTER }] }] };
const SCRIPT = {
  hooks: [{ text: "The letter", technique: "contrast", rationale: "It is never spoken of." }],
  chapters: [
    {
      title: "The letter",
      sections: [
        {
          kind: "narrator",
          role: "hook",
          lines: [
            { text: "He puts the letter in his coat, and he says nothing about it to anyone who is standing there with him, not then and not at any point after it.", claims: ["C1"], tone: null, picture: { kind: "hold", claim: "C1", words: null, move: "push-in", purpose: "The letter he keeps.", text: null } },
            { text: "That is the whole of the lie, and nobody in the room has said a single word of it out loud, which is exactly why it is so very easy to miss the first time.", claims: [], tone: null, picture: null },
          ],
        },
      ],
    },
    {
      title: "The lie",
      sections: [
        {
          kind: "narrator",
          role: "summary",
          lines: [
            { text: "So watch his hands and not his mouth, because everything he is going to say from here on is the truth, and it is still not what he is hiding from them.", claims: [], tone: null, picture: null },
          ],
        },
      ],
    },
  ],
};
const PLAN = { searches: [{ for: "What he hides", notes: ["He hides a letter in his coat."], words: ["letter"] }, { for: "The door", notes: ["A shut door."], words: ["door"] }] };
const FOUND = { scenes: [{ n: 1, why: "The lie, without a word." }] };

let ws: AutopilotWorkspace;
let service: ProductionService;
let calls: ModelCall[];
const answer = (role: string, value: unknown) => writeFile(path.join(ws.fakeDir, `output-${role}.json`), JSON.stringify(value));
const stdin = (role: string) => readFile(path.join(ws.fakeDir, `stdin-${role}`), "utf8");

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  calls = [];
  await answer("researcher", RESEARCH);
  await answer("director", SCRIPT);
  await answer("find-plan", PLAN);
  await answer("find-scenes", FOUND);
  await registerMedia(ws.workdir, [film(CLIP, long)]);
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Letter", at: AT, format: "youtube", instruction: "What he hides from them", fromCollection: true }));
  if (created.status !== "applied") throw new Error(created.status);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
async function pass(library: SourceLibrary | null, { seen = moments(SEEN), reads = true, graphics }: { seen?: PassDeps["moments"]; reads?: boolean; graphics?: LibraryGraphic[] } = {}) {
  const l = ledger();
  let run = await l.readRun();
  if (!run) {
    run = l.newRun(8, AT, 100_000);
    run.pipeline = "narrated";
    run.source = { collectionId: COLLECTION, ...(reads ? { readsSeen: true as const } : {}) };
    if (graphics) run.choosesGraphics = true;
  }
  const real = new ModelRuntime(DEFAULT_ROUTES);
  const engine = new StandInNarrationEngine({ plan: "creator" });
  const deps: PassDeps = {
    service, ledger: l, ...(library ? { library } : {}), moments: seen, ...(graphics ? { graphics: async () => graphics } : {}),
    runtime: Object.assign(Object.create(null), { route: real.route.bind(real), call: (call: ModelCall) => (calls.push(call), real.call(call)) }) as ModelRuntime,
    brand: { ...BRAND, narration: { engine: "elevenlabs", voiceId: "voice-1" } },
    signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [], measureFrames: async (_, at) => at.map(() => null),
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: true, identity: "stand-in" }), transcribe: async () => "" } },
  };
  return new Pass(deps, run, ID, "test").execute();
}
async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}
const promptOf = (role: string) => calls.filter((c) => c.role === role).map((c) => c.systemPrompt);
const resumed = () => ledger().updateRun((r) => ({ ...r!, state: "running", reason: null }));
/** A pass that ends as a crash would where this role is asked, or asked with these words. */
async function stoppedAt(role: ModelCall["role"], words = "") {
  const { call } = ModelRuntime.prototype;
  const spy = vi.spyOn(ModelRuntime.prototype, "call").mockImplementation(function (this: ModelRuntime, c: ModelCall) {
    return c.role === role && c.systemPrompt.includes(words) ? Promise.reject(new Error("the server stopped")) : call.call(this, c);
  });
  await pass(short);
  spy.mockRestore();
}
const found = () => calls.filter((c) => c.role === "footage.editor").length;

describe("a video researched from what is seen", { timeout: 120_000 }, () => {
  it("verifies, writes and shows something nobody says, and buys nothing again", async () => {
    const { run, report } = await pass(short);
    expect(run.state, run.reason ?? "").toBe("idle");
    const d = await doc();
    const [claim] = d.research!.claims;
    expect(claim).toMatchObject({ status: "supported", evidence: [{ quote: LETTER }], verification: { verdict: "supported" } });
    expect(d.research!.sources).toMatchObject([{ kind: "document", retrievedBy: "footage-notes", title: "What is seen in Signal" }]);
    // The verifier reads the whole note, and is told what in it is an interpretation.
    expect(promptOf("verifier")[0]).toContain(SEEN_VERIFIER_ADDENDUM);
    expect(await stdin("verifier")).toContain("Reading (an interpretation): He means to keep it from them.");
    expect(promptOf("director.script")[0]).toContain(SEEN_SCRIPT_ADDENDUM);
    expect(await stdin("director")).toContain("Seen in footage F1");
    // The chapter that cites it is judged knowing that nobody has to say it; the other one and the whole-draft review are as before.
    expect(promptOf("critic.editorial").map((p) => p.includes(SEEN_EDITOR_ADDENDUM)).sort()).toEqual([false, false, true]);
    // Its line holds a picture of the moment, from a muted film.
    const clips = d.timeline.tracks.find((t) => t.id === "t-images")!.clips as Clip[];
    expect(clips.some((c) => c.kind === "still" && c.mediaId === CLIP && c.frameUs === STILL_US)).toBe(true);
    expect(report.steps.some((s) => s.kind === "find-footage")).toBe(false);

    const before = calls.length;
    const again = await pass(short);
    expect([calls.length, again.report.committedChangeSets]).toEqual([before, 0]);
    // More of the collection watched since is said, never researched again.
    const more = await pass(short, { seen: moments({ ...SEEN, moments: SEEN.moments.slice(0, 2) }) });
    expect(calls.slice(before).map((c) => [c.role, c.systemPrompt.slice(0, 60)])).toEqual([]);
    expect(more.report.findings.some((f) => f.code === "source_collection_changed")).toBe(true);
  });

  it("never lets a motion graphic quote what was only seen, though it may say it (#531)", async () => {
    const { design, category, ...starter } = STARTERS.find((s) => s.id === "starter-quote")!;
    const graphics: LibraryGraphic[] = [{ ...starter, category: category as LibraryGraphic["category"], format: 1, collection: null, favourite: false, brandId: null, parentId: null, origin: "starter", revision: 1, content: { design, values: {}, style: {}, speed: 1 }, versions: [], createdAt: AT, updatedAt: AT }];
    await answer("graphics-editor", { graphics: [{ graphic: 1, from: "L1", to: "L1", lands: "", values: { quote: LETTER, speaker: "" }, why: "Read it." }] });
    await answer("graphics-check", { checks: [{ graphic: 1, ok: true, problem: "" }] });
    const { report } = await pass(short, { graphics });
    expect(report.steps.find((s) => s.kind === "choose-graphics")!.why).toBe("0 graphics chosen for 2 scenes from 1 read; 1 refused by rule: R10 1");
    const editor = await stdin("graphics-editor");
    expect(editor).toContain(`Seen in the footage: ${LETTER}`);
    expect(editor).not.toContain(`quote: "${LETTER}"`);
  });

  it("shows the silent ending a claim was seen in, which film near what is said keeps clear of", async () => {
    const snapshot = fixtureSnapshot();
    const signal = snapshot.analyses.find((a) => a.mediaId === CLIP)!;
    const spoken = signal.transcript.words.at(-1)!.endUs;
    for (let i = signal.shots.length; i < 16; i++) signal.shots.push({ id: `shot${String(i + 1).padStart(3, "0")}`, startUs: i * 4_000_000, endUs: (i + 1) * 4_000_000 });
    signal.scenes.push({ id: "scene004", startUs: 24_000_000, endUs: 64_000_000, shotIds: signal.shots.slice(6).map((s) => s.id), characters: [], summary: "Nobody speaks on the quay." });
    signal.durationUs = 64_000_000;
    const ending = storedMoment(signal.shots, 2, 12, 15, { seen: LETTER });
    const section = (at: number) => SCRIPT.chapters[at].sections[0];
    await answer("director", { ...SCRIPT, chapters: SCRIPT.chapters.map((c, i) => ({ ...c, sections: [{ ...section(i), lines: section(i).lines.map((l) => ({ ...l, picture: null })) }] })) });
    const library = createSourceLibrary(snapshot);
    await registerMedia(ws.workdir, [film(CLIP, library)]);
    const { run } = await pass(library, { seen: moments({ ...SEEN, shots: signal.shots, moments: [SEEN.moments[0], ending] }) });
    expect(run.state, run.reason ?? "").toBe("idle");
    const shown = (await doc()).timeline.tracks.flatMap((t) => t.clips as Clip[]).flatMap((c) => (c.kind === "video" && c.source.mediaId === CLIP ? [c.source.inUs] : []));
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((at) => at > spoken)).toBe(true);
  });

  it("finds the scenes to read in a collection too long to read whole, once", async () => {
    const { run, report } = await pass(long);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(report.steps.find((s) => s.kind === "find-footage")).toMatchObject({ outcome: "ran", costUsd: 0.08 });
    expect(await stdin("find-plan")).toContain("Two people part.");
    const read = await stdin("researcher");
    expect(read).toContain(LETTER);
    expect(read).not.toContain("murmuring");
    expect((await doc()).research!.claims[0]).toMatchObject({ status: "supported" });

    const before = calls.length;
    const again = await pass(long);
    expect([calls.length, again.report.committedChangeSets, again.report.findings.some((f) => f.code === "source_collection_changed")]).toEqual([before, 0, false]);
  });

  it("stops when nothing usable was chosen, and Resume asks only for the choice again", async () => {
    await answer("find-scenes", { scenes: [] });
    const { run } = await pass(long);
    expect([run.state, run.reason]).toEqual(["failed", expect.stringContaining("no scene was chosen")]);
    expect(found()).toBe(2);
    await answer("find-scenes", FOUND);
    await resumed();
    const next = await pass(long);
    expect(next.run.state, next.run.reason ?? "").toBe("idle");
    expect(found()).toBe(3);
  });

  it("plans again, and pays for no choice, when nothing watched answers the plan", async () => {
    await answer("find-plan", { searches: [{ for: "A storm", notes: ["Zebras."], words: ["zebra"] }] });
    const { run } = await pass(long);
    expect([run.state, run.reason]).toEqual(["failed", expect.stringContaining("nothing in its watched videos answers the plan's searches")]);
    expect((await ledger().listSteps()).filter((s) => s.kind === "find-footage")).toEqual([]);
    await expect(stdin("find-scenes")).rejects.toThrow();
    await answer("find-plan", PLAN);
    await resumed();
    const next = await pass(long);
    expect(next.run.state, next.run.reason ?? "").toBe("idle");
    expect(found()).toBe(3);
  });

  it("reads and cites scenes found in two videos, and counts the videos watched when they were searched", async () => {
    const two = moments(SEEN, SECOND_SEEN);
    const plan = { searches: [...PLAN.searches, { for: "The boat", notes: [ROPE], words: ["rope"] }] };
    const { index } = await two!.holds([CLIP, SECOND_FILM]);
    const items = footageCandidatesFor(parseFootagePlan(plan)!, index, nameOf);
    const at = (mediaId: string, id: string) => ({ n: items.findIndex((c) => c.mediaId === mediaId && c.moments[0].id === id) + 1, why: "Nobody says it." });
    await answer("find-plan", plan);
    await answer("find-scenes", { scenes: [at(CLIP, "m0002"), at(SECOND_FILM, "m0001")] });
    const [letter] = RESEARCH.claims;
    await answer("researcher", { claims: [letter, { text: "She lets the boat go.", sensitive: false, evidence: [{ document: "V2", quote: ROPE }] }] });
    await registerMedia(ws.workdir, [film(SECOND_FILM, longTwo)]);
    const { run, report } = await pass(longTwo, { seen: two });
    expect(run.state, run.reason ?? "").toBe("idle");
    const read = await stdin("researcher");
    for (const text of [LETTER, ROPE]) expect(read).toContain(text);
    expect(read).not.toContain("murmuring");
    const { sources, claims } = (await doc()).research!;
    expect(sources.map((s) => s.title)).toEqual(["What is seen in Signal", "What is seen in Harbour"]);
    expect(claims.map((c) => [c.status, c.evidence![0].sourceId])).toEqual(sources.map((s) => ["supported", s.id]));
    expect(report.findings.some((f) => f.code === "footage_partly_searched")).toBe(false);
  });

  it("says how many videos were searched, not how many are watched now", async () => {
    await writeFile(path.join(ws.fakeDir, "output-researcher.1.json"), JSON.stringify({ claims: "none" }));
    expect((await pass(longTwo)).run.state).toBe("failed");
    await resumed();
    const { run, report } = await pass(longTwo, { seen: moments(SEEN, SECOND_SEEN) });
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(report.findings.find((f) => f.code === "footage_partly_searched")?.message).toMatch(/^1 of the 2 videos .* when they were searched/);
  });

  // Ten scenes, more than one call reads (#579), and what is seen in each of their shots.
  const crowd = createSourceLibrary(crowdSnapshot(10));
  const crowded = (more = ""): MediaUnderstanding => ({ ...SEEN, shots: crowd.analysis(CLIP)!.shots, moments: crowdMoments(crowd.analysis(CLIP)!.shots, more) });
  /** Has the choice made of these moments of the crowd, in this order, and one of them cited. */
  async function chooses(watched: MediaUnderstanding, numbers: readonly number[]) {
    const plan = { searches: [0, 1, 2].map((i) => ({ for: `The crowd, part ${i}`, notes: ["The crowd turns for the time numbered."], words: numbers.filter((_, k) => k % 3 === i).map(String) })) };
    const { index } = await moments(watched)!.holds([CLIP]);
    const items = footageCandidatesFor(parseFootagePlan(plan)!, index, nameOf);
    await answer("find-plan", plan);
    await answer("find-scenes", { scenes: numbers.map((n) => ({ n: items.findIndex((c) => c.moments[0].id === `m${String(n).padStart(4, "0")}`) + 1, why: "It turns." })) });
    await answer("researcher", { claims: [{ text: "The crowd turns.", sensitive: false, evidence: [{ document: "V1", quote: `The crowd turns for the time numbered ${numbers[0]}.` }] }] });
  }
  const TEN = [95, 5, 85, 15, 75, 25, 65, 35, 55, 45];
  /** Leaves the records of this run as the version before #579 wrote them. */
  async function asBefore() {
    for (const step of (await ledger().listSteps()).filter((r) => r.kind === "find-footage" || r.kind === "research")) {
      const outputs = Object.fromEntries(Object.entries(step.outputs).filter(([name]) => !["reads", "left", "gone"].includes(name)));
      await ledger().writeStep({ ...step, outputs, findings: [] });
    }
  }

  const unread = (findings: ReadonlyArray<{ code: string; severity: string; message: string }>) => findings.filter((f) => f.code === "moments_not_read").map((f) => [f.severity, f.message]);
  const researched = async () => (await ledger().listSteps()).find((s) => s.kind === "research")!;
  const id = (n: number) => `${CLIP}/m${String(n).padStart(4, "0")}`;

  it("reads every moment chosen where their scenes are more than one call reads, and has nothing to say of it", async () => {
    const watched = crowded();
    await chooses(watched, TEN);
    const { run, report } = await pass(crowd, { seen: moments(watched) });
    expect(run.state, run.reason ?? "").toBe("idle");
    const read = await stdin("researcher");
    for (const n of TEN) expect(read).toContain(`The crowd turns for the time numbered ${n}.`);
    expect([unread(report.findings), Object.keys((await researched()).outputs)]).toEqual([[], ["sources"]]);
    expect((await doc()).research!.claims[0]).toMatchObject({ status: "supported" });
    const asked = calls.length;
    const again = await pass(crowd, { seen: moments(watched) });
    expect([calls.length, again.report.findings.some((f) => f.code === "source_collection_changed")]).toEqual([asked, false]);
  });

  it("names the moments chosen that did not fit, on every pass, and goes on without asking anyone", async () => {
    const watched = crowded("It turns again. ".repeat(500));
    const many = [...TEN, ...TEN.map((n) => n + 1)];
    await chooses(watched, many);
    // The server stops once research is paid for, and before it is committed.
    vi.spyOn(service, "apply").mockRejectedValueOnce(new Error("the server stopped"));
    expect((await pass(crowd, { seen: moments(watched) })).run.state).toBe("failed");
    const left = (await researched()).outputs.left.split(",");
    expect(left.length).toBeGreaterThan(3);
    // The least important, as the choice has them.
    expect(left).toEqual(many.slice(-left.length).map(id));
    await resumed();
    const said = [["info", expect.stringMatching(new RegExp(`^${left.length} of the 20 moments chosen for this video were not read by its research, because it reads a limited amount at once: Signal at 0:`))]];
    const { run, report } = await pass(crowd, { seen: moments(watched) });
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(unread(report.findings)).toEqual(said);
    expect((await researched()).outputs).toEqual({ left: left.join(","), sources: expect.any(String) });
    const asked = calls.length;
    const again = await pass(crowd, { seen: moments(watched) });
    expect([unread(again.report.findings), calls.length, again.report.committedChangeSets]).toEqual([said, asked, 0]);
    expect(calls.filter((c) => c.role === "researcher")).toHaveLength(1);
  });

  it("reads a choice made before #579 as it was read then, and buys neither the plan nor the choice again", async () => {
    const watched = crowded();
    await chooses(watched, TEN);
    await writeFile(path.join(ws.fakeDir, "output-researcher.1.json"), JSON.stringify({ claims: "none" }));
    expect((await pass(crowd, { seen: moments(watched) })).run.state).toBe("failed");
    await asBefore();
    await resumed();
    const { run, report } = await pass(crowd, { seen: moments(watched) });
    expect(run.state, run.reason ?? "").toBe("idle");
    // Both fixed at the commit before #579.
    expect([textHash(await stdin("researcher")), textHash(promptOf("researcher").at(-1)!), found()]).toEqual(["1f77a92ec1a804c2d5f96161db0bf9f877fbb9a666923d811e14757b1b1119da", "01604827e0fe8265e20912d9c7a92b6960fad19a6b19b5292de05901841ac943", 2]);
    // It left out as many as ever, and now says so.
    expect([unread(report.findings), (await researched()).outputs.left]).toEqual([[["info", expect.stringMatching(/^4 of the 10 moments chosen/)]], [65, 35, 55, 45].map(id).join(",")]);
  });

  it("changes nothing of a production researched before #579, and buys nothing for it", async () => {
    const watched = crowded();
    await chooses(watched, TEN);
    // Chosen, and then researched, as it was before.
    await writeFile(path.join(ws.fakeDir, "output-researcher.1.json"), JSON.stringify({ claims: "none" }));
    expect((await pass(crowd, { seen: moments(watched) })).run.state).toBe("failed");
    await asBefore();
    await resumed();
    expect((await pass(crowd, { seen: moments(watched) })).run.state).toBe("idle");
    await asBefore();
    const [before, records, asked] = [await doc(), await ledger().listSteps(), calls.length];
    const { report } = await pass(crowd, { seen: moments(watched) });
    expect([calls.length, report.committedChangeSets, await doc()]).toEqual([asked, 0, before]);
    expect(await ledger().listSteps()).toEqual(records);
    expect(report.findings.filter((f) => ["moments_not_read", "source_collection_changed", "instruction_changed"].includes(f.code))).toEqual([]);
  });

  it("waits for a collection still being transcribed, whatever was watched of it", async () => {
    const part = createSourceLibrary(withSecondFilm(longSnapshot(), false));
    const { run } = await pass(part);
    expect([run.state, run.reason]).toEqual(["failed", expect.stringContaining("1 of the 2 media")]);
    expect(calls).toEqual([]);
  });

  it("commits research already paid for when more videos were watched since, while what it cites is still read", async () => {
    const both = createSourceLibrary(withSecondFilm(fixtureSnapshot()));
    vi.spyOn(service, "apply").mockRejectedValueOnce(new Error("the server stopped"));
    expect((await pass(both)).run.state).toBe("failed");
    await resumed();
    const researched = () => calls.filter((c) => c.role === "researcher").length;
    // One more video watched: the record is used. Its own note gone: it is not.
    const { run } = await pass(both, { seen: moments(SEEN, SECOND_SEEN) });
    expect(run.state, run.reason ?? "").toBe("idle");
    expect([researched(), (await doc()).research!.claims[0].status]).toEqual([1, "supported"]);
  });

  it.each([["a note", "V1", LETTER], ["only words", "D1", DAWN]])("commits paid research that cites %s, and searches for nothing, when what was watched since makes the collection too long to read", async (_, document, quote) => {
    const both = createSourceLibrary(withSecondFilm(fixtureSnapshot()));
    await answer("researcher", { claims: [{ ...RESEARCH.claims[0], evidence: [{ document, quote }] }] });
    vi.spyOn(service, "apply").mockRejectedValueOnce(new Error("the server stopped"));
    expect((await pass(both)).run.state).toBe("failed");
    await resumed();
    const wordy = { ...SECOND_SEEN, moments: [storedMoment(SHOTS, 1, 1, 1, { seen: "She waits by the rope. ".repeat(6_000) })] };
    const { run, report } = await pass(both, { seen: moments(SEEN, wordy) });
    expect(run.state, run.reason ?? "").toBe("idle");
    expect([calls.filter((c) => c.role === "researcher").length, found(), report.steps.some((s) => s.kind === "find-footage")]).toEqual([1, 0, false]);
    expect((await doc()).research!.claims[0].status).toBe("supported");
  });

  it("commits paid research of scenes that were found, and says they were found earlier", async () => {
    vi.spyOn(service, "apply").mockRejectedValueOnce(new Error("the server stopped"));
    expect((await pass(long)).run.state).toBe("failed");
    await resumed();
    const { run, report } = await pass(long);
    expect(run.state, run.reason ?? "").toBe("idle");
    expect([calls.filter((c) => c.role === "researcher").length, found()]).toEqual([1, 2]);
    expect(report.steps.filter((s) => s.kind === "find-footage")).toMatchObject([{ outcome: "reused" }]);
  });

  it("buys research again when a document that paid research cites is no longer read", async () => {
    vi.spyOn(service, "apply").mockRejectedValueOnce(new Error("the server stopped"));
    await pass(short);
    await resumed();
    await pass(short, { seen: moments({ ...SEEN, moments: SEEN.moments.slice(0, 2) }) });
    expect(calls.filter((c) => c.role === "researcher")).toHaveLength(2);
  });

  it("keeps what rests on notes as it is while none can be read, and judges nothing without them", async () => {
    // Without a verdict there is nothing to keep, so the pass waits, before anything is bought.
    await stoppedAt("verifier");
    expect((await doc()).research!.claims[0].verification ?? null).toBeNull();
    const start = calls.length;
    for (const [library, reason] of [[short, /rests on what is seen .* cannot be read now/], [null, /no source library is available/]] as const) {
      await resumed();
      const { run } = await pass(library, { seen: moments() });
      expect([run.state, run.reason]).toEqual(["failed", expect.stringMatching(reason)]);
    }
    expect(calls).toHaveLength(start);

    await resumed();
    expect((await pass(short)).run.state).toBe("idle");
    const bought = calls.length;
    const before = await doc();
    for (const [library, reason] of [[short, /rests on what is seen .* cannot be read now/], [null, /no source library is available/]] as const) {
      await resumed();
      const { run, report } = await pass(library, { seen: moments() });
      expect([run.state, run.reason, report.committedChangeSets]).toEqual(["failed", expect.stringMatching(reason), 0]);
      const after = await doc();
      expect([calls.length, after.research, after.script, after.timeline]).toEqual([bought, before.research, before.script, before.timeline]);
    }
    await resumed();
    const back = await pass(short);
    expect([back.run.state, back.report.committedChangeSets, calls.length]).toEqual(["idle", 0, bought]);
  });

  it("waits for the one film a told claim was seen in, not for another or for one no longer in the collection", async () => {
    const both = createSourceLibrary(withSecondFilm(fixtureSnapshot()));
    await registerMedia(ws.workdir, [film(SECOND_FILM, both)]);
    await answer("researcher", { claims: [...RESEARCH.claims, { text: "She lets the boat go.", sensitive: false, evidence: [{ document: "V2", quote: ROPE }] }] });
    const first = await pass(both, { seen: moments(SEEN, SECOND_SEEN) });
    expect(first.run.state, first.run.reason ?? "").toBe("idle");
    const before = await doc();
    const [letter, rope] = before.research!.claims;
    expect([letter, rope].map((c) => c.verification?.verdict)).toEqual(["supported", "supported"]);
    const bought = calls.length;

    // The script tells only the letter: without the other film its claim keeps its verdict and the run goes on.
    const other = await pass(both, { seen: moments(SEEN) });
    expect(other.run.state, other.run.reason ?? "").toBe("idle");
    expect(other.report.steps.find((s) => s.kind === "verify-claim" && s.unit === rope.id)).toMatchObject({ outcome: "reused", why: expect.stringContaining("kept as it is") });
    const { run, report } = await pass(both, { seen: moments(SECOND_SEEN) });
    expect([run.state, run.reason, report.committedChangeSets]).toEqual(["failed", expect.stringMatching(/rests on what is seen .* cannot be read now/), 0]);
    const after = await doc();
    expect([calls.length, after.research, after.script, after.timeline]).toEqual([bought, before.research, before.script, before.timeline]);

    // Taken out of the collection, it is not waited for: what it showed is missing.
    const snapshot = withSecondFilm(fixtureSnapshot());
    const collection = snapshot.collections.find((c) => c.id === COLLECTION)!;
    collection.mediaIds = collection.mediaIds.filter((id) => id !== CLIP);
    snapshot.analyses = snapshot.analyses.filter((analysis) => analysis.mediaId !== CLIP);
    await resumed();
    const without = await pass(createSourceLibrary(snapshot), { seen: moments(SECOND_SEEN) });
    expect(without.run.reason ?? "").not.toMatch(/cannot be read now/);
    expect((await doc()).research!.claims.map((c) => c.verification?.verdict)).toEqual(["unsupported", "supported"]);
  });

  it.each([["director.script", SEEN_SCRIPT_ADDENDUM], ["critic.editorial", SEEN_EDITOR_ADDENDUM]] as const)("asks the %s nothing about notes it cannot be shown", async (role, words) => {
    await stoppedAt(role, words);
    const before = calls.length;
    await resumed();
    const { run } = await pass(short, { seen: moments() });
    expect([run.state, run.reason, calls.length]).toEqual(["failed", expect.stringMatching(/rests on what is seen .* cannot be read now/), before]);
  });

  it("tells the verifier when words and notes cited together are, and shows words cited alone as before", async () => {
    await answer("researcher", {
      claims: [
        { text: "He says the signal came back while he keeps the letter.", sensitive: false, evidence: [{ document: "D1", quote: DAWN }, { document: "V1", quote: LETTER }] },
        { text: "Someone says the signal came back at dawn.", sensitive: false, evidence: [{ document: "D1", quote: DAWN }] },
        { text: "Ada tells Ben that the signal came back at dawn.", sensitive: false, evidence: [{ document: "D1", quote: DAWN }, { document: "V1", quote: "The lamp swings over the water." }] },
      ],
    });
    await pass(short);
    const [both, alone, named] = ["He says the signal", "Someone says the signal", "Ada tells Ben"].map((text) => calls.find((c) => c.role === "verifier" && c.input.includes(text))!);
    expect(both.input).toMatch(/The cited words are said from \d+\.\d s to \d+\.\d s of their film\./);
    expect(both.input).toMatch(/Its moment lasts from \d+\.\d s to \d+\.\d s of its film\./);
    // The note is of a later moment than the words, so it does not say who says them; the note of their own moment does.
    expect(both.input).toContain("Who says them: (not shown");
    expect(named.input).toContain("Who says them: Ada to Ben");
    // The critic is told the film of each too.
    const judged = calls.filter((c) => c.role === "critic.editorial" && c.input.includes("Its moment lasts"));
    expect(judged.length).toBeGreaterThan(0);
    for (const { input } of judged) expect(input).toMatch(/Source: Signal: [^\n]*\nCited passage: "The signal came back at dawn\."[\s\S]*Source: What is seen in Signal\nCited passage: "He puts/);
    expect(alone.systemPrompt).toBe(TRANSCRIPT_VERIFIER_SYSTEM_PROMPT);
    expect(alone.input).not.toMatch(/are said from|moment lasts|Who says them/);
    // Research read who speaks before the words, and nothing of it is part of what it quotes.
    expect(await stdin("researcher")).toContain(`[1: Ada to Ben] ${DAWN}\n[speaker not known]`);
  });

  it("does not take a new layout of the notes for a changed instruction", async () => {
    await pass(short);
    const l = ledger();
    const last = (await l.listSteps()).find((r) => r.kind === "research")!;
    vi.spyOn(Ledger.prototype, "listSteps").mockImplementation(async function (this: Ledger) {
      return [{ ...last, fingerprint: "0".repeat(last.fingerprint.length), inputs: { ...last.inputs, seen: "an earlier layout" } }];
    });
    const { report } = await pass(short);
    expect(report.findings.filter((f) => ["instruction_changed", "source_collection_changed"].includes(f.code))).toEqual([]);
  });

  it("refuses a collection too long to read while none of it is watched, and for a run started before", async () => {
    const watched = [{ seen: moments() }, { reads: false }];
    for (const [i, options] of watched.entries()) {
      if (i > 0) await ledger().updateRun((r) => ({ ...r!, state: "running", source: { collectionId: COLLECTION } }));
      const { run } = await pass(long, options);
      expect(run.state).toBe("failed");
      expect(calls).toEqual([]);
    }
  });
});
