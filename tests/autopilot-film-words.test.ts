import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// What a film's own subtitles change for one video (#600): read once where its moments are and before research, so that
// what is researched, quoted, cited and captioned says the same, while the library and every other video keep the
// transcript. The library is the synthetic fixture and the subtitles are written here; the models are the stand-in CLI.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

import { Ledger } from "@/lib/video/autopilot/ledger";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { DEFAULT_ROUTES, ModelRuntime } from "@/lib/video/autopilot/runtime";
import { ProductionService } from "@/lib/video/autopilot/service";
import { keptFilmWords, libraryOf } from "@/lib/video/autopilot/film-words-read";
import type { FilmCue, FilmHearing } from "@/lib/video/media/film-hearing";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { findablesOf, MomentIndex } from "@/lib/video/library/understanding/moment-index";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { MediaUnderstanding } from "@/types/understanding";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";
import { STORY, storedMoment } from "./helpers/understanding-fixtures";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const CLIP = FIXTURE_MEDIA.clip;
const short = createSourceLibrary(fixtureSnapshot());
const SHOTS = short.analysis(CLIP)!.shots;
const LETTER = "He puts the letter in his coat and says nothing of it.";
const SEEN: MediaUnderstanding = {
  mediaId: CLIP,
  by: { id: "creatorbrio.understanding", version: "1" },
  transcript: short.analysis(CLIP)!.analysers.transcript,
  shots: SHOTS,
  moments: [storedMoment(SHOTS, 1, 0, 0, { seen: "The lamp swings over the water." }), storedMoment(SHOTS, 2, 1, 1, { seen: LETTER }), storedMoment(SHOTS, 3, 3, 3, { seen: "Two people face a shut door." })],
  story: STORY,
};
const seen: PassDeps["moments"] = { holds: async () => ({ watched: [SEEN], index: new MomentIndex(findablesOf(SEEN, "Signal", false)), nameOf: (id) => (id === CLIP ? "Signal" : "") }) };

const idea = (thesis: string) => ({ question: "Why does he say nothing?", thesis, obvious: "He forgot.", proof: [{ video: "Signal", event: "He hides a letter.", changes: "He knows." }], against: "He is asked only once.", ending: "The shut door." });
const IDEA = { everybody: "A tour of the harbour.", ideas: [idea("He is shy."), idea("His silence is the lie.")], best: 2, why: "It can be seen.", searches: [{ for: "What he hides", notes: ["He hides a letter in his coat."], words: ["letter"] }, { for: "The door", notes: ["A shut door."], words: ["door"] }] };
const event = (n: number, over: Record<string, unknown> = {}) => ({ event: `Event ${n}`, link: "cause", entries: [n], insight: `Insight ${n}`, believes: `Belief ${n}`, newcomer: null, heard: null, whyHeard: null, ...over });
const TREATMENT = { tested: "It held.", title: "The letter", question: "Why does he say nothing?", thesis: "His silence is the lie.", events: [event(1), event(2, { link: "discovery" })], withheld: "Who wrote it.", opening: { entry: 1, thought: "He has it in his coat." }, ending: { entry: 2, unsaid: "What it says." }, echo: "The coat.", spare: [], seconds: 45 };
const RESEARCH = { claims: [{ text: "He hides a letter and does not say so.", sensitive: false, evidence: [{ document: "V1", quote: LETTER }] }] };
const line = (text: string, claims: string[] = []) => ({ text, claims, tone: null, pause: null, picture: null });
const SCRIPT = {
  hooks: [{ text: "The letter", technique: "contrast", rationale: "It is never spoken of." }],
  chapters: [
    { title: "The letter", sections: [{ kind: "narrator", role: "hook", lines: [line("He puts the letter in his coat, and he says nothing about it to anyone who is standing there with him, not then and not at any point after it.", ["C1"]), line("That is the whole of the lie, and nobody in the room has said a single word of it out loud, which is exactly why it is so very easy to miss the first time.")] }] },
    { title: "The lie", sections: [{ kind: "narrator", role: "summary", lines: [line("So watch his hands and not his mouth, because everything he is going to say from here on is the truth, and it is still not what he is hiding from them.")] }] },
  ],
};
let ws: AutopilotWorkspace;
let service: ProductionService;
const answer = (role: string, value: unknown) => writeFile(path.join(ws.fakeDir, `output-${role}.json`), JSON.stringify(value));
const stdin = (role: string) => readFile(path.join(ws.fakeDir, `stdin-${role}`), "utf8");

async function fresh() {
  ws = await autopilotWorkspace();
  cli.path = ws.claudePath;
  service = new ProductionService(ws.store, ws.media, ws.renders);
  await answer("idea", IDEA);
  await answer("treatment", TREATMENT);
  await answer("researcher", RESEARCH);
  await answer("director", SCRIPT);
  await answer("editor", { findings: [] });
  await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video" as const, durationUs: short.analysis(CLIP)!.durationUs, originalName: "Signal.mkv" }]);
  const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Letter", at: AT, format: "youtube", instruction: "What he hides from them", fromCollection: true }));
  if (created.status !== "applied") throw new Error(created.status);
}
beforeEach(fresh);
afterEach(async () => {
  vi.restoreAllMocks();
  await ws.dispose();
});

const ledger = () => new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
const analysis = short.analysis(CLIP)!;
/** The film's own subtitles, which say "harbour" where the transcript heard "signal". */
const CUES = analysis.transcript.utterances.map((u): FilmCue => {
  const said = u.wordIds.map((id) => analysis.transcript.words.find((w) => w.id === id)!);
  return { startUs: said[0].startUs, endUs: said.at(-1)!.endUs + 200_000, text: said.map((w) => w.text).join(" ").replace("signal", "harbour") };
});
const cues = vi.fn<FilmHearing["cues"]>();
const hearing: FilmHearing = { cues, voice: async () => null, heard: async () => null };

async function pass(craft = true) {
  const l = ledger();
  if (!(await l.readRun())) {
    const run = l.newRun(20, AT, 0);
    run.pipeline = "narrated";
    run.source = { collectionId: COLLECTION, readsSeen: true, treats: true, ...(craft ? { craft: true as const } : {}) };
    await l.writeRun(run);
  }
  const deps: PassDeps = {
    service, ledger: l, library: short, moments: seen, hearing, runtime: new ModelRuntime(DEFAULT_ROUTES),
    brand: BRAND, signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
    checkRender: async () => [], search: () => [], retrieve: async () => [], measureFrames: async (_, at) => at.map(() => null),
  };
  return new Pass(deps, (await l.readRun())!, ID, "test").execute();
}

describe("a film's own subtitles in a video (#600)", { timeout: 60_000 }, () => {
  beforeEach(() => {
    cues.mockReset().mockImplementation(async (range) => CUES.filter((c) => c.startUs < range.outUs && c.endUs > range.inUs));
  });

  it("are what research reads, once, and change nothing outside this video", async () => {
    const { report } = await pass();
    const read = await stdin("researcher");
    expect(read).toContain("The harbour came back");
    expect(read).not.toContain("The signal came back");
    const times = cues.mock.calls.length;
    expect(times).toBeGreaterThan(0);
    // Whatever else is worked out later rests on the same words, also when the film is away.
    cues.mockResolvedValue(null);
    await pass();
    expect(cues).toHaveBeenCalledTimes(times);
    expect(report.findings.some((f) => f.code === "subtitles_not_read")).toBe(false);
    const said = (l: typeof short) => l.analysis(CLIP)!.transcript.corrections;
    expect(said(await libraryOf({ source: { craft: true } }, short, ledger(), ID))).not.toEqual([]);
    expect(await libraryOf({ source: {} }, short, ledger(), ID)).toBe(short);
    expect(said(short)).toEqual([]);
  });

  it("leave the transcript as it is where they cannot be read, and the video says so once", async () => {
    cues.mockImplementation(async (range) => CUES.filter((c) => c.startUs < range.outUs && c.endUs > range.inUs).map((c) => ({ ...c, text: null })));
    const { report } = await pass();
    expect(await stdin("researcher")).toContain("The signal came back");
    expect(report.findings.filter((f) => f.code === "subtitles_not_read")).toMatchObject([{ severity: "info" }]);
    expect((await pass()).report.findings.some((f) => f.code === "subtitles_not_read")).toBe(false);
    expect(await keptFilmWords(ledger(), ID)).toEqual([]);
  });

  it("are never read for a run without the mark", async () => {
    await pass(false);
    expect(await stdin("researcher")).toContain("The signal came back");
    expect(cues).not.toHaveBeenCalled();
    expect(await keptFilmWords(ledger(), ID)).toBeNull();
  });
});
