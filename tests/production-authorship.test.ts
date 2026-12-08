/**
 * Who wrote a caption's stored words, and who made a script line what it is,
 * read from the production's journal (#372): through the real store and the
 * engine, with records the engine before #345 wrote where only it could have
 * (a pass's move stamping a person's caption `system`). The journal is read
 * only, within its bound, and says `unknown` wherever its records run out.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lineDigest } from "@/lib/video/autopilot/script";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { readRealizedCaptions, REALIZED_CAPTIONS_RETAINED } from "@/lib/video/autopilot/realized-captions";
import { captionWordsAuthor, lineAuthor, offScriptCaptions, realizedWords } from "@/lib/video/production/authorship";
import { heldLineIds } from "@/lib/video/production/claims";
import { generationFile, ProductionStore, type JournalEntry } from "@/lib/video/production/store";
import { compile } from "@/lib/video/render/compile";
import { INSTAGRAM_PROFILE } from "@/lib/video/render/profile";
import { keepableWords } from "@/lib/video/studio/caption-words";
import { planSplit, planTrim } from "@/lib/video/studio/edits";
import type { Clip, GraphicsClip, Production } from "@/types/production";
import { commitAsEarlierEngine } from "./helpers/journal-fixtures";
import { handBuiltProduction } from "./helpers/production-fixtures";

const ID = "authored";
const T = "2026-12-08T10:00:00.000Z";
const LINE_1 = "Start the evening an hour earlier.";
const TYPED = "Words I typed for this caption myself.";

let root: string;
let store: ProductionStore;
let n = 0;

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-authorship-")));
  store = new ProductionStore({ root, capabilities: DEFAULT_CATALOG });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The hand-built production with no captions yet: scene 1 shows line 1, scene 2 line 2. */
function bare(): Production {
  const doc = handBuiltProduction(ID, T);
  doc.timeline.tracks[0].clips = [];
  return doc;
}

const caption = (id: string, texts: string[], start = 0) => ({
  kind: "graphics" as const,
  id,
  start,
  duration: 90,
  capability: { id: "captions.timed", version: "1.0.0", params: { preset: "sentence", position: "lower", cues: texts.map((text, i) => ({ start: (i * 90) / texts.length, end: ((i + 1) * 90) / texts.length, text })) } },
  layer: "front" as const,
  sceneId: "scene-1",
});
const insert = (id: string, texts: string[], start = 0) => ({ op: "insertClip", trackId: "t-captions", clip: caption(id, texts, start) });

async function current(): Promise<Production> {
  const loaded = await store.load(ID);
  if (loaded.status !== "ok") throw new Error(loaded.status);
  return loaded.state.history.current;
}

async function apply(by: "user" | "agent" | "system", ops: unknown[], runId?: string): Promise<string> {
  const doc = await current();
  const id = `cs-${++n}`;
  const result = await store.apply(ID, { id, baseRevision: doc.revision, at: T, by, ...(runId ? { runId } : {}), summary: "Test", ops });
  expect(result.status, JSON.stringify(result)).toBe("applied");
  return id;
}

/** A change set in a run of its own, kept: automatic production's (`svc-…`) or an agent's. */
async function inRun(by: "agent" | "system", ops: unknown[]): Promise<void> {
  const runId = by === "system" ? `svc-${randomUUID()}` : `run-${++n}`;
  expect((await store.beginRun(ID, { runId })).status).toBe("applied");
  await apply(by, ops, runId);
  expect((await store.endRun(ID, { runId, decision: "keep", changeSetId: `keep-${++n}`, at: T })).status).toBe("applied");
}

const person = (ops: unknown[]) => apply("user", ops);

/** A pass of the engine before #345 moving a caption: it stamped the clip with its own actor, `system`. */
async function earlierPassMoves(clipId: string): Promise<void> {
  const runId = `svc-${randomUUID()}`;
  expect((await store.beginRun(ID, { runId })).status).toBe("applied");
  const changeSetId = `cs-earlier-${++n}`;
  await commitAsEarlierEngine(root, ID, changeSetId, (doc) => {
    const clip = doc.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === clipId)!;
    clip.start += 3;
    clip.provenance = { by: "system", changeSetId };
  });
  expect((await store.endRun(ID, { runId, decision: "keep", changeSetId: `keep-${++n}`, at: T })).status).toBe("applied");
}

async function entries(options: Parameters<ProductionStore["journal"]>[1] = {}): Promise<JournalEntry[]> {
  const journal = await store.journal(ID, options);
  if (journal.status !== "ok") throw new Error(journal.status);
  return journal.entries;
}

const author = async (clipId: string, options: Parameters<ProductionStore["journal"]>[1] = {}) => captionWordsAuthor(await entries(options), clipId);
const clipIn = (doc: Production, id: string) => doc.timeline.tracks.flatMap((t) => t.clips as Clip[]).find((c) => c.id === id) as GraphicsClip;

function offer(doc: Production, clipId: string, writtenBy: Parameters<typeof keepableWords>[4]) {
  const compiled = compile(doc, new Map(), { profile: INSTAGRAM_PROFILE, catalog: DEFAULT_CATALOG });
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.issues));
  return keepableWords(doc, clipIn(doc, clipId), compiled.plan, heldLineIds(doc), writtenBy);
}

/** Automatic production writes scene 1's caption from line 1, the person trims it (it stays automatic) and rewrites line 1. */
async function automaticWordsRewritten(): Promise<void> {
  expect((await store.create(bare())).status).toBe("applied");
  await inRun("system", [insert("scene-1-cap", [LINE_1])]);
  // The Studio's trim, as the person makes it.
  await person(planTrim(await current(), "scene-1-cap", "out", 80)!.ops);
  await person([{ op: "editScriptLine", lineId: "line-1", text: "Start the evening two hours earlier." }]);
}

describe("who wrote a caption's stored words", () => {
  it("is automatic production for words it wrote that a line rewritten since no longer says, in a scene the person trimmed, so nothing is offered", async () => {
    await automaticWordsRewritten();
    const doc = await current();
    expect(clipIn(doc, "scene-1-cap").provenance.by).toBe("system");
    expect(offScriptCaptions(doc).map((c) => c.id)).toEqual(["scene-1-cap"]);
    expect(await author("scene-1-cap")).toBe("system");
    expect(offer(doc, "scene-1-cap", "system")).toBeNull();
    // Without the journal's answer the Studio would have offered automatic production's words as the person's.
    expect(offer(doc, "scene-1-cap", "unknown")?.words).toBe(LINE_1);
  });

  it("is the person for words they typed that a pass of the earlier engine moved and stamped automatic, through an undo too", async () => {
    expect((await store.create(bare())).status).toBe("applied");
    await person([insert("scene-1-cap", [TYPED])]);
    await earlierPassMoves("scene-1-cap");
    expect(clipIn(await current(), "scene-1-cap").provenance.by).toBe("system");
    expect(await author("scene-1-cap")).toBe("user");
    expect(offer(await current(), "scene-1-cap", "user")).toMatchObject({ words: TYPED, shown: LINE_1, writtenBy: "user" });

    // The person writes other words, then undoes that: the words come back from earlier content, and are still theirs.
    await person([{ op: "setGraphicParams", clipId: "scene-1-cap", params: caption("scene-1-cap", ["Other words."]).capability.params }]);
    expect(await author("scene-1-cap")).toBe("user");
    expect((await store.undo(ID, { changeSetId: `cs-undo-${++n}`, at: T })).status).toBe("applied");
    expect(clipIn(await current(), "scene-1-cap").provenance.by).toBe("system");
    expect(await author("scene-1-cap")).toBe("user");
  });

  it("is an agent for words an agent wrote", async () => {
    expect((await store.create(bare())).status).toBe("applied");
    await inRun("agent", [insert("scene-1-cap", [TYPED])]);
    await earlierPassMoves("scene-1-cap");
    expect(await author("scene-1-cap")).toBe("agent");
  });

  it("follows a half of a split to the clip it was cut from", async () => {
    // The Studio's split, as the person makes it: each half keeps its own cues.
    const split = async (at: number) => {
      const edit = planSplit(await current(), "scene-1-cap", at)!;
      await person(edit.ops);
      return (edit.ops[0] as { newClipId: string }).newClipId;
    };
    expect((await store.create(bare())).status).toBe("applied");
    await inRun("system", [insert("scene-1-cap", ["Start the evening", "an hour earlier."])]);
    const half = await split(45);
    await person([{ op: "editScriptLine", lineId: "line-1", text: "Start the night later." }]);
    expect(clipIn(await current(), half)).toMatchObject({ provenance: { by: "system" }, capability: { params: { cues: [{ text: "an hour earlier." }] } } });
    expect(await author(half)).toBe("system");

    // The same split of words a person typed: the half is theirs.
    await rm(path.join(root, ID), { recursive: true });
    expect((await store.create(bare())).status).toBe("applied");
    await person([insert("scene-1-cap", ["Words I typed", "for this caption."])]);
    await earlierPassMoves("scene-1-cap");
    const typedHalf = await split(48);
    expect(clipIn(await current(), typedHalf).provenance.by).toBe("system");
    expect(await author(typedHalf)).toBe("user");
  });

  it("is unknown for words that came with the production when it was made", async () => {
    expect((await store.create(handBuiltProduction(ID, T))).status).toBe("applied");
    await person([{ op: "renameProduction", name: "Renamed" }]);
    expect(await author("scene-1-cap")).toBe("unknown");
  });

  it("is unknown once collection has pruned the change that wrote them, and the hedged offer stands", async () => {
    store = new ProductionStore({ root, capabilities: DEFAULT_CATALOG, gc: { interval: 4, journalRetain: 4 } });
    await automaticWordsRewritten();
    for (let i = 0; i < 6; i++) await person([{ op: "renameProduction", name: `Name ${i}` }]);
    expect((await readdir(path.join(root, ID, "journal"))).length).toBeLessThanOrEqual(8);
    expect(await author("scene-1-cap")).toBe("unknown");
    expect(offer(await current(), "scene-1-cap", "unknown")?.writtenBy).toBe("unknown");
  });

  it("is unknown when the read's bound ends before the change that wrote them", async () => {
    await automaticWordsRewritten();
    expect(await author("scene-1-cap")).toBe("system");
    expect(await author("scene-1-cap", { maxRecords: 3 })).toBe("unknown");
    expect(await entries({ maxMs: 0 })).toHaveLength(1);
    expect(await author("scene-1-cap", { maxMs: 0 })).toBe("unknown");
  });

  it("is unknown when an older record cannot be read, and the read stops there without failing", async () => {
    await automaticWordsRewritten();
    const all = (await entries()).map((e) => e.generation);
    // The record of automatic production's change set is damaged.
    const written = (await entries()).find((e) => e.event.kind === "change" && clipIn(e.document, "scene-1-cap")?.provenance.by === "system" && e.runId?.startsWith("svc-"))!.generation;
    await writeFile(path.join(root, ID, "journal", generationFile(written)), "{ not a record");
    const read = await entries();
    expect(read.map((e) => e.generation)).toEqual(all.filter((g) => g > written));
    expect(captionWordsAuthor(read, "scene-1-cap")).toBe("unknown");
  });
});

describe("what automatic production kept of the caption words it realized (#372)", () => {
  it("says a caption holds them when its cue texts are one realization's or a run of them, and nothing for other words", () => {
    const realized = [["Start the evening", "an hour earlier."], ["Dim the lights."]];
    expect(realizedWords(realized, caption("c", ["Start the evening", "an hour earlier."]) as never)).toBe(true);
    expect(realizedWords(realized, caption("c", ["an hour earlier."]) as never)).toBe(true);
    expect(realizedWords(realized, caption("c", ["Dim the lights."]) as never)).toBe(true);
    // Words of two realizations together, words cut inside a cue, and words never realized are not its.
    expect(realizedWords(realized, caption("c", ["an hour earlier.", "Dim the lights."]) as never)).toBe(false);
    expect(realizedWords(realized, caption("c", ["Start the"]) as never)).toBe(false);
    expect(realizedWords(realized, caption("c", [TYPED]) as never)).toBe(false);
    expect(realizedWords([], caption("c", [LINE_1]) as never)).toBe(false);
  });

  it("keeps each realization of a clip once, the newest eight, and reads nothing from a damaged or another clip's record", async () => {
    const ledger = new Ledger(root, ID, "test-instance");
    await ledger.keepRealizedCaptions("scene-1-cap", [LINE_1]);
    await ledger.keepRealizedCaptions("scene-1-cap", [LINE_1]);
    expect(await readRealizedCaptions(root, ID, "scene-1-cap")).toEqual([[LINE_1]]);
    for (let k = 1; k <= REALIZED_CAPTIONS_RETAINED; k++) await ledger.keepRealizedCaptions("scene-1-cap", [`Take ${k}.`]);
    const kept = await readRealizedCaptions(root, ID, "scene-1-cap");
    expect(kept).toHaveLength(REALIZED_CAPTIONS_RETAINED);
    expect(kept[0]).toEqual(["Take 1."]);
    expect(await readRealizedCaptions(root, ID, "scene-2-cap")).toEqual([]);
    const file = path.join(root, ID, "autopilot", "captions", "scene-1-cap.json");
    await writeFile(file, JSON.stringify({ version: 1, clipId: "scene-2-cap", realized: [[LINE_1]] }));
    expect(await readRealizedCaptions(root, ID, "scene-1-cap")).toEqual([]);
    await writeFile(file, "{ damaged");
    expect(await readRealizedCaptions(root, ID, "scene-1-cap")).toEqual([]);
    expect(await readRealizedCaptions(root, ID, "../escape")).toEqual([]);
  });
});

describe("the journal as the store reads it", () => {
  it("is every record newest first, consecutive, up to a generation, each with its event, run and document", async () => {
    await automaticWordsRewritten();
    const read = await entries();
    expect(read.map((e) => e.generation)).toEqual([...Array(read.length).keys()].map((i) => read[0].generation - i));
    expect(read.at(-1)!.event.kind).toBe("create");
    expect(read.find((e) => e.event.kind === "change" && e.runId?.startsWith("svc-"))).toBeDefined();
    const through = await entries({ through: read[1].generation });
    expect(through.map((e) => e.generation)).toEqual(read.slice(1).map((e) => e.generation));
    expect(through[0].document.revision).toBe(read[1].document.revision);
  });
});

describe("who made a script line what it is", () => {
  const AUTO = "Go to bed while the evening is still young.";
  const line1 = (doc: Production) => doc.script!.sections[0].lines[0];
  async function automaticLineThenCited(): Promise<void> {
    expect((await store.create(bare())).status).toBe("applied");
    await inRun("system", [{ op: "editScriptLine", lineId: "line-1", text: AUTO, claimIds: [] }]);
    // A person links a claim to it through the API, so it is held.
    await person([{ op: "editScriptLine", lineId: "line-1", claimIds: ["claim-1"] }]);
  }

  it("is the person who made it theirs with its words unchanged, though automatic production once wrote the same words citing nothing", async () => {
    await automaticLineThenCited();
    await person([{ op: "editScriptLine", lineId: "line-1", text: AUTO, claimIds: [] }]);
    expect(line1(await current())).toMatchObject({ text: AUTO, claimIds: [] });
    expect(lineAuthor(await entries(), "line-1", lineDigest)).toBe("user");
  });

  it("is automatic production when an undo brings back the line it wrote", async () => {
    await automaticLineThenCited();
    expect((await store.undo(ID, { changeSetId: `cs-undo-${++n}`, at: T })).status).toBe("applied");
    expect(line1(await current())).toMatchObject({ text: AUTO, claimIds: [] });
    expect(lineAuthor(await entries(), "line-1", lineDigest)).toBe("system");
  });

  it("is not changed by an edit of the line's delivery alone, and is unknown past the journal", async () => {
    await automaticLineThenCited();
    await person([{ op: "editScriptLine", lineId: "line-1", estimatedMs: 2_000 }]);
    expect(lineAuthor(await entries(), "line-1", lineDigest)).toBe("user");
    expect(lineAuthor(await entries({ maxRecords: 2 }), "line-1", lineDigest)).toBe("unknown");
  });
});
