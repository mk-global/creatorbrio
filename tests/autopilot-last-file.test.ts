import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// The last part of a run made by the rules of #603, in whole passes: what is looked at is a small draft, whose pictures
// were chosen first; the video itself is made once the looks are done, is measured, and gets back what its last change
// spoiled, once. The library is the synthetic fixture, the models the stand-in CLI, and who looks and measures is a stand-in.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));
vi.mock("@/lib/video/media/facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video/media/facts")>();
  const { toolPath } = await vi.importActual<typeof import("@/lib/video/media/tools")>("@/lib/video/media/tools");
  if (toolPath("ffprobe")) return actual;
  const { probePngStill } = await import("./helpers/probe-stand-in");
  return { ...actual, probeFile: (file: string) => probePngStill(file, actual.UnsupportedMedia) };
});

import type { DraftLook } from "@/lib/video/assistant/editor";
import type { DraftReview } from "@/lib/video/assistant/types";
import { fingerprint } from "@/lib/video/autopilot/fingerprint";
import type { LastFact } from "@/lib/video/autopilot/last-file";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import type { AttemptRecord } from "@/lib/video/autopilot/types";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { ProductionService } from "@/lib/video/autopilot/service";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { findablesOf, MomentIndex } from "@/lib/video/library/understanding/moment-index";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { starterOf } from "@/lib/video/picture/starters";
import type { TransitionRecipe } from "@/types/picture";
import type { ProductionOp } from "@/lib/video/production/changes";
import type { Production } from "@/types/production";
import type { LibrarySnapshot } from "@/types/source-library";
import type { MediaUnderstanding } from "@/types/understanding";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";
import { STORY, storedMoment } from "./helpers/understanding-fixtures";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const CLIP = FIXTURE_MEDIA.clip;
const S = 1_000_000;
/** The fixture's film with more shots of 4 s, inside the stretch where anyone speaks: by default ten, enough to show under a minute of narration. */
const library = createSourceLibrary(longer(fixtureSnapshot()));
function longer(snapshot: LibrarySnapshot, shots = 16): LibrarySnapshot {
  const film = snapshot.analyses.find((a) => a.mediaId === CLIP)!;
  const endS = shots * 4;
  for (let i = film.shots.length; i < shots; i++) film.shots.push({ id: `shot${String(i + 1).padStart(3, "0")}`, startUs: i * 4 * S, endUs: (i + 1) * 4 * S });
  film.scenes.push({ id: "scene004", startUs: 24 * S, endUs: endS * S, shotIds: film.shots.slice(6).map((s) => s.id), characters: [], summary: "They wait on the quay." });
  film.durationUs = endS * S;
  film.transcript.words.push({ id: "w-last", text: "Goodbye.", startUs: (endS - 2) * S, endUs: (endS - 1) * S, kind: "word" });
  film.transcript.utterances.push({ id: "s-last", wordIds: ["w-last"] });
  return snapshot;
}
const SHOTS = library.analysis(CLIP)!.shots;
/** Moments of one 4 s shot each. The second is a title, and the third is the shot the dialogue scene plays. */
const SEEN: MediaUnderstanding = {
  mediaId: CLIP,
  by: { id: "creatorbrio.understanding", version: "1" },
  transcript: { id: "creatorbrio.subtitles", version: "1" },
  shots: SHOTS,
  moments: ([["A lantern swings", 0], ["A title card", 1], ["Someone warns another", 4], ["Someone lifts a letter", 8], ["A boat leaves", 11], ["A door stays shut", 14]] as const).map(([seen, shot], i) =>
    storedMoment(SHOTS, i + 1, shot, shot, { seen, kinds: i === 1 ? ["titles"] : ["action"], pictures: [{ atUs: (shot * 4 + 2) * S, shows: `close on: ${seen.toLowerCase()}`, use: [], means: "" }] })
  ),
  story: STORY,
};
const INDEX = new MomentIndex(findablesOf(SEEN, "Signal", false));
const watchedAll: PassDeps["moments"] = { holds: async () => ({ watched: [SEEN], index: INDEX, nameOf: () => "Signal" }) };
const observation = (text: string, quote: string) => ({ text, sensitive: false, evidence: [{ document: "D1", quote }] });
const RESEARCH = { claims: [observation("Someone warns that an opened door cannot be closed again.", "If we open it, we can’t close it again."), observation("Someone says the signal came back at dawn.", "The signal came back at dawn.")] };
const says = (role: string, ...lines: string[]) => ({ kind: "narrator", role, lines: lines.map((text) => ({ text, claims: ["C1"], tone: null, picture: null })) });
const SCRIPT = {
  hooks: [{ text: "The warning", technique: "contrast", rationale: "It raises the question by itself." }],
  chapters: [
    { title: "The warning", sections: [{ kind: "dialogue", role: "hook", lines: [{ claim: "C1", quotation: "If we open it, we can’t close it again." }] }, says("context", "That is about as clear as a warning gets, and still it does not do what a warning is supposed to do to the people who hear it, which is to make them stop.", "And yet nobody in the room moves, and nobody says what every one of them must be thinking about by now.")] },
    { title: "The answer", sections: [says("summary", "So this was never really about a door, and once you notice that, the whole of the conversation sounds different to you, right from the first word.")] },
  ],
};
const SEARCH = { lines: ["L1", "L2", "L3"].map((line) => ({ line, notes: ["A lantern, a letter, a boat, a door, a title card and someone who warns another."], words: [] })) };
const shot = (moment: number) => ({ moment, picture: 1, hold: false });
const CHOICE = { lines: [{ line: "L1", shots: [shot(3)], why: "Someone leaves, warned." }, { line: "L2", shots: [shot(1)], why: "Only the light moves." }, { line: "L3", shots: [shot(2)], why: "What it was about." }] };

let ws: AutopilotWorkspace;
let looks: DraftLook[];
let told: string[][];
let measured: number;
/** The report of every pass of the run, in order. */
let reports: Array<Awaited<ReturnType<Pass["execute"]>>["report"]>;
const answer = (role: string, value: unknown) => writeFile(path.join(ws.fakeDir, `output-${role}.json`), JSON.stringify(value));
const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
async function doc(): Promise<Production> {
  const loaded = await ws.store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}
/** The renders asked for, oldest first: a draft or the video itself. */
const rendered = async () => (await ws.renders.list(ID)).reverse().map((j) => (j.draft ? "draft" : "video"));

beforeEach(async () => {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  [looks, told, measured, reports] = [[], [], 0, []];
  await answer("researcher", RESEARCH);
  await answer("director", SCRIPT);
  await answer("footage-search", SEARCH);
  await answer("footage-editor", CHOICE);
  await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video", durationUs: 64 * S }]);
  await writeFile(path.join(ws.media.objectDir(CLIP), "proxy.mp4"), "a preview");
  // A film with a picture, so the video can be rendered.
  const record = path.join(ws.media.objectDir(CLIP), "record.json");
  const stored = JSON.parse(await readFile(record, "utf8")) as { facts: object };
  await writeFile(record, JSON.stringify({ ...stored, facts: { ...stored.facts, video: { width: 1920, height: 1080, rotation: 0, dynamicRange: "sdr", frameRate: { mode: "constant", fps: 30 } } } }));
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Signal", at: AT, format: "youtube", instruction: "Why they open the door", fromCollection: true }));
  if (created.status !== "applied") throw new Error(created.status);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const nothing: DraftReview = { failed: null, stopped: false, changed: [], open: [], costUsd: 0.2 };
let n = 0;
/** A look that changes how long the second scene waits after its first line, `ms`, as automatic production's own. */
const pauses = (ms: number) => async (look: DraftLook): Promise<DraftReview> => {
  const at = await doc();
  const scene = at.storyboard!.scenes[1];
  expect(await look.commit({ id: `cs-look-${++n}`, baseRevision: at.revision, summary: "A pause", scenes: [scene.id], ops: [{ op: "editScene", sceneId: scene.id, patch: { cut: { pauses: [{ lineId: scene.scriptLineIds[0], ms }] } } }] })).toBe("applied");
  return { ...nothing, changed: ["A pause"] };
};
/** Runs until the run says it is done, as the controller does. */
async function made({ said = [], facts = () => [], craft = true, directs = false, spent, capUsd = 40 }: { capUsd?: number; directs?: boolean; /** The cut was sent to be directed as often as it may be. */ spent?: true; said?: Array<(look: DraftLook) => Promise<DraftReview>>; facts?: (doc: Production) => LastFact[]; craft?: boolean } = {}) {
  const l = ledger();
  const first = l.newRun(capUsd, AT, 100_000);
  first.pipeline = "narrated";
  first.watches = true;
  if (directs) first.directs = true;
  first.source = { collectionId: COLLECTION, choosesFootage: true, ...(craft ? { craft: true as const } : {}) };
  if (spent) {
    const list = l.listAttempts.bind(l);
    l.listAttempts = async () => {
      const fp = fingerprint({ kind: "direct", unit: ID, inputs: { cut: String((await doc()).revision) } });
      return [...(await list()), ...[1, 2, 3].map((i): AttemptRecord => ({ attemptId: `cut-short-${i}`, role: "director", model: "stand-in", effort: "high", capUsd: 0, costUsd: null, status: "uncertain", fingerprint: fp.fingerprint, startedAt: AT, endedAt: AT }) as AttemptRecord)];
    };
  }
  const real = new ModelRuntime(DEFAULT_ROUTES);
  const engine = new StandInNarrationEngine({ plan: "creator" });
  const deps: PassDeps = {
    service: new ProductionService(ws.store, ws.media, ws.renders), ledger: l, library, moments: watchedAll, runtime: real,
    brand: { ...BRAND, narration: { engine: "elevenlabs", voiceId: "voice-1" } },
    signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [], measureFrames: async (_, at) => at.map(() => null), measureFilm: async () => [],
    narration: { installation: { elevenlabs: { configured: true }, local: { configured: false } }, engine: () => engine, transcriber: { ready: async () => ({ ok: false as const, reason: "no check in this test" }), transcribe: async () => "" } },
    watchDraft: async (look) => (looks.push(look), (said.shift() ?? (async () => nothing))(look)),
    measureLast: async ({ doc: d }, only) => (measured++, { facts: facts(d).filter((f) => !only || only.has(f.sceneId)), unmeasured: [] }),
    tellMeasured: async (all) => void told.push([...all]),
  };
  for (let i = 0, run = first; ; i++) {
    if (i > 8) throw new Error("it never ends");
    const done = await new Pass(deps, run, ID, "test").execute();
    reports.push(done.report);
    if (!done.again) return done;
    run = done.run;
  }
}

describe("the end of a run that is watched (#603)", { timeout: 120_000 }, () => {
  it("looks at a small draft, then makes the video itself, measures it and tells what it found", async () => {
    const fact: LastFact = { code: "voiced_join", sceneId: "scene-2", message: "At 0:09 the narration is joined while the narrator is still speaking." };
    const { run, report } = await made({ facts: () => [fact] });
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(await rendered()).toEqual(["draft", "video"]);
    expect(looks).toHaveLength(1);
    const [draft, video] = (await ws.renders.list(ID)).reverse();
    expect(looks[0].file).toBe(ws.renders.filePath(ID, draft.renderId, "video.mp4"));
    expect([looks[0].file!.includes(video.renderId), looks[0].limits]).toEqual([false, { callMs: 600_000 }]);
    expect(report.findings.filter((f) => f.code === "watched_open").map((f) => [f.severity, f.sceneId, f.message])).toEqual([["info", "scene-2", fact.message]]);
    expect(told).toEqual([[fact.message]]);
    // It holds nothing: the video is finished.
    expect((await doc()).stage).toBe("review");
  });

  it("makes the video without a look its budget does not reach, and never leaves only a draft", async () => {
    const { run } = await made({ capUsd: 4 });
    expect(run.state, run.reason ?? "").toBe("idle");
    expect([looks.length, await rendered()]).toEqual([0, ["draft", "video"]]);
  });

  it("renders and measures a video started before as it always did", async () => {
    const { run } = await made({ craft: false });
    expect(run.draft).toMatchObject({ done: true });
    expect([await rendered(), measured, looks[0].limits]).toEqual([["video"], 0, undefined]);
  });

  it("chooses the pictures again before anything is rendered when the first try failed", async () => {
    await answer("footage-editor.1", { nothing: true });
    const { report } = await made({
      said: [async () => {
        // What is looked at shows what was chosen for the lines.
        const clips = (await doc()).timeline.tracks.flatMap((t) => t.clips.filter((c) => c.sceneId === "scene-2" && c.kind === "video"));
        expect(clips.some((c) => c.kind === "video" && c.source.inUs <= 46 * S && 46 * S < c.source.outUs)).toBe(true);
        return nothing;
      }],
    });
    expect(looks).toHaveLength(1);
    expect(report.findings.map((f) => f.code)).not.toContain("footage_not_chosen");
  });

  it("finishes the video all the same when it cannot be measured", async () => {
    const { run, report } = await made({ facts: () => { throw new Error("no such tool"); } });
    expect([run.state, (await doc()).stage]).toEqual(["idle", "review"]);
    expect(report.findings.filter((f) => f.code === "last_file_not_measured")).toHaveLength(1);
  });

  const joined = (d: Production, over: number): LastFact[] => ((d.storyboard!.scenes[1].cut?.pauses?.[0]?.ms ?? 0) > over ? [{ code: "level_jump", sceneId: "scene-2", message: "At 0:09 the sound is suddenly 9 dB louder than what was said before it." }] : []);
  const lasts = async () => (await doc()).storyboard!.scenes[1].cut?.pauses?.[0]?.ms;

  it("takes back the last look's own change where it came out worse, once, and says so", async () => {
    const { run, report } = await made({ said: [pauses(500), pauses(900), pauses(1_600)], facts: (d) => joined(d, 1_000) });
    expect(looks.map((l) => l.seriousOnly)).toEqual([false, false, true]);
    expect(await rendered()).toEqual(["draft", "draft", "draft", "video", "video"]);
    expect(await lasts()).toBe(900);
    expect(run.draft!.last).toBeUndefined();
    expect(report.findings.filter((f) => f.code === "watched_open").map((f) => f.message)).toEqual([expect.stringMatching(/^The last change to one scene was taken back, because it came out worse than it was: At 0:09 the sound/)]);
    expect(told.at(-1)).toEqual([expect.stringMatching(/^The last change to one scene was taken back/)]);
    expect((await doc()).stage).toBe("review");
  });

  it("leaves a change alone that found the fault there, and one that could not be bettered is not tried twice", async () => {
    const { run } = await made({ said: [pauses(500), pauses(900), pauses(1_600)], facts: (d) => joined(d, 0) });
    expect([await rendered(), await lasts(), run.draft!.last]).toEqual([["draft", "draft", "draft", "video"], 1_600, undefined]);
  });
});

describe("a run that directs its cut (#615)", { timeout: 120_000 }, () => {
  const dissolve = starterOf("starter-dissolve")!;
  const directed = async (look: DraftLook): Promise<DraftReview> => {
    const at = await doc();
    const into = at.storyboard!.scenes[1].id;
    expect(await look.commit({ id: "cs-direct", baseRevision: at.revision, summary: "A dissolve", scenes: [], ops: [{ op: "setPictureEdits", edits: [{ id: "look-1", kind: "transition", into: { scene: into }, recipe: dissolve.recipe as TransitionRecipe, by: "system", why: "Time passes" }] }] })).toBe("applied");
    return { ...nothing, changed: ["Dissolve"] };
  };

  it("has it directed once, whole and before anything is rendered, and everything after sees what was decided", async () => {
    const { run, report } = await made({ directs: true, said: [directed] });
    expect(run.state, run.reason ?? "").toBe("idle");
    // The cut first, from what is written of it; then the draft, with the transition in it.
    expect(looks.map((l) => l.file === null)).toEqual([true, false]);
    expect(run.directed).toEqual({ changed: 1 });
    expect(await rendered()).toEqual(["draft", "video"]);
    expect((await doc()).timeline.picture).toMatchObject([{ id: "look-1", by: "system", why: "Time passes" }]);
    expect(report.findings.filter((f) => f.code === "not_directed")).toEqual([]);
  });

  it("makes the video as it is cut when it could not be directed, and says so", async () => {
    const { run, report } = await made({ directs: true, said: [async () => ({ ...nothing, failed: "Claude did not answer." })] });
    expect([run.state, run.directed]).toEqual(["idle", { changed: 0, failed: "Claude did not answer" }]);
    expect(await rendered()).toEqual(["draft", "video"]);
    expect((await doc()).timeline.picture ?? []).toEqual([]);
    expect(report.steps.some((s) => s.kind === "direct")).toBe(false);
    // The report the person reads is a later pass's than the one that tried: it says so too, once.
    expect(report.findings.filter((f) => f.code === "not_directed").map((f) => f.message)).toEqual([expect.stringContaining("Claude did not answer")]);
    expect(reports.length).toBeGreaterThan(1);
    expect(reports.map((r) => r.findings.filter((f) => f.code === "not_directed").length)).toEqual(reports.map(() => 1));
  });

  it("says that a direction was not stored where the engine refused it, and never that the cut stands", async () => {
    const refused = async (look: DraftLook): Promise<DraftReview> => {
      const at = await doc();
      // Something automatic production may not do, as changing what the creator made would be.
      expect(await look.commit({ id: "cs-direct", baseRevision: at.revision, summary: "A lock", scenes: [], ops: [{ op: "setSceneStatus", sceneId: at.storyboard!.scenes[1].id, status: "locked" }] })).toBe("refused");
      return nothing;
    };
    const { run, report } = await made({ directs: true, said: [refused] });
    expect([run.state, run.directed]).toEqual(["idle", { changed: 0, failed: "what was chosen could not be stored" }]);
    expect(await rendered()).toEqual(["draft", "video"]);
    expect(report.findings.filter((f) => f.code === "not_directed").map((f) => f.message)).toEqual([expect.stringContaining("could not be stored")]);
    const steps = reports.flatMap((r) => r.steps);
    expect(steps.filter((s) => s.kind === "direct").map((s) => [s.outcome, s.why])).toEqual([["failed", "what was chosen could not be stored"]]);
    // The look at the draft that follows in the same pass is not told the refusal as its own.
    expect(steps.filter((s) => s.kind === "watch-draft").map((s) => s.why)).toEqual(["nothing to change"]);
  });

  it("leaves a scene the person marked final since as it is, and stores nothing of a change that would treat it (#626)", async () => {
    await made();
    const before = await doc();
    const [first, theirs] = before.storyboard!.scenes;
    const marked = await ws.store.apply(ID, { id: "cs-final", baseRevision: before.revision, at: AT, by: "user", summary: "Final", ops: [{ op: "setSceneStatus", sceneId: theirs.id, status: "final" }] });
    expect(marked).toMatchObject({ status: "applied" });
    const treating = async (look: DraftLook): Promise<DraftReview> => {
      const at = await doc();
      const into = (scene: string): ProductionOp => ({ op: "setPictureEdits", edits: [{ id: "look-theirs", kind: "transition", into: { scene }, recipe: dissolve.recipe as TransitionRecipe, by: "system" }] });
      expect(await look.commit({ id: "cs-theirs", baseRevision: at.revision, summary: "A dissolve", scenes: [first.id], ops: [into(theirs.id)] })).toBe("refused");
      // Not even the scene it would have made again beside it was opened.
      expect((await doc()).revision).toBe(at.revision);
      return nothing;
    };
    const { run } = await made({ directs: true, said: [treating] });
    expect(looks.some((l) => l.file === null)).toBe(true);
    expect(run.directed).toMatchObject({ changed: 0 });
    const after = await doc();
    expect(after.timeline.picture ?? []).toEqual([]);
    expect(after.storyboard!.scenes[1].status).toBe("final");
  });

  it("is not held up for ever by a direction that was cut short every time", async () => {
    // A server that ends in the middle leaves its call counted: three of them, and the video is made without one.
    const { run } = await made({ directs: true, spent: true });
    expect([run.state, run.reason, run.directed]).toEqual(["idle", null, { changed: 0, failed: "it could not be done, after several tries" }]);
    expect(looks.every((l) => l.file !== null)).toBe(true);
  });

  it("never directs a video started before", async () => {
    const { run } = await made();
    expect([run.directed, looks.every((l) => l.file !== null)]).toEqual([undefined, true]);
  });
});
