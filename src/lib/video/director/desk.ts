/**
 * Claude's working place on one video (#622): what its tools share. It names
 * and opens the film the person allowed, and it is the only way a tool changes
 * the production: one undo step at a time, in the engine's own words, never
 * over what a person made unless the person asked for that.
 */
import { randomUUID } from "node:crypto";

import { AUTO_LABEL_PREFIX, type ProductionOp } from "@/lib/video/production/changes";
import type { LoadedProduction, ProductionStore } from "@/lib/video/production/store";
import type { MomentFinder } from "@/lib/video/library/understanding/find";
import type { FilmHearing } from "@/lib/video/media/film-hearing";
import type { MediaRecord, MediaRegistry } from "@/lib/video/media/registry";
import type { makeGraphic, MotionCaller } from "@/lib/video/motion/assistant";
import type { contactSheet } from "@/lib/video/motion/document";
import type { SourceOutcome } from "@/lib/source-retrieval";
import type { ProductionService } from "@/lib/video/autopilot/service";
import type { RenderJobs } from "@/lib/video/render/jobs";
import { displaySize } from "@/lib/video/render/placement";
import { mediaLabel } from "@/lib/video/studio/media-labels";
import type { Brand } from "@/types/brand";
import type { Clip, MediaRole, Production } from "@/types/production";
import type { SourceLibrary } from "@/types/source-library";
import type { NarrationSetup } from "./voice";
import type { DirectorStore } from "./store";
import type { DirectorRecord } from "./types";
import { ToolRefusal } from "./read";
import { DIRECTOR_RUN_PREFIX, isDirectorRun } from "./run-ids";
import { changesBetween } from "./describe";

export interface DirectorDeps {
  store: ProductionStore;
  media: MediaRegistry;
  renders: RenderJobs;
  finder: Pick<MomentFinder, "find" | "holds" | "understood" | "watched">;
  service: ProductionService;
  files: DirectorStore;
  narration: NarrationSetup;
  hearing: FilmHearing;
  /** A fresh Claude call, for a second pair of eyes. */
  caller: MotionCaller;
  /** Public web pages as text (`retrieveLinks`), with its protections. */
  pages(urls: readonly string[]): Promise<SourceOutcome[]>;
  /** Stand-ins for tests: how a graphic is designed, and drawn on a sheet. */
  makeGraphic?: typeof makeGraphic;
  sheet?: typeof contactSheet;
  brand(id: string): Promise<Brand | null>;
  library(collectionId: string): Promise<SourceLibrary>;
  now(): string;
}

const TRIES = 6;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const flat = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

export class Desk {
  private libraryRead: Promise<SourceLibrary> | null = null;
  private records: Promise<Map<string, MediaRecord>> | null = null;

  constructor(
    readonly deps: DirectorDeps,
    readonly productionId: string,
    readonly signal: AbortSignal
  ) {}

  async record(): Promise<DirectorRecord> {
    const record = await this.deps.files.read(this.productionId);
    if (!record) throw new ToolRefusal("This video is not being made here any more.");
    return record;
  }

  async loaded(): Promise<LoadedProduction> {
    const loaded = await this.deps.store.load(this.productionId);
    if (loaded.status !== "ok") throw new ToolRefusal("The video cannot be read now. Say so to the person, and stop.");
    return loaded.state;
  }

  async doc(): Promise<Production> {
    return (await this.loaded()).history.current;
  }

  // -- Film and other media --------------------------------------------------

  media(): Promise<Map<string, MediaRecord>> {
    return (this.records ??= this.deps.media.list().then((all) => new Map(all.map((r) => [r.mediaId, r]))));
  }

  /** Media may have been added since. */
  forget(): void {
    this.records = null;
  }

  /** The library of the chosen footage, or null for a video without any. */
  async library(): Promise<SourceLibrary | null> {
    const { source } = (await this.record()).brief;
    if (!source) return null;
    return (this.libraryRead ??= this.deps.library(source.collectionId));
  }

  /** The films it may use, in the order of their names: the chosen footage, and film the video holds already. */
  async films(): Promise<MediaRecord[]> {
    const { source } = (await this.record()).brief;
    const ids = new Set([...(source?.mediaIds ?? []), ...(await this.doc()).media.map((m) => m.mediaId)]);
    const all = await this.media();
    return [...ids].flatMap((id) => all.get(id) ?? []).filter((r) => r.kind === "video").sort((a, b) => a.originalName.localeCompare(b.originalName, "en", { numeric: true }));
  }

  static short(mediaId: string): string {
    return mediaId.slice(0, 8);
  }

  static title(record: MediaRecord): string {
    const { episode, title } = mediaLabel(record.originalName);
    return [...new Set([episode, title])].filter(Boolean).join(" ");
  }

  async film(name: string): Promise<MediaRecord> {
    const found = /^[0-9a-f]{8,64}$/.test(name) ? (await this.films()).filter((r) => r.mediaId.startsWith(name)) : [];
    if (found.length !== 1) throw new ToolRefusal(`There is no film "${name}" among those chosen for this video; list_films names them.`);
    if ((await this.deps.media.unreachable([found[0].mediaId])).size > 0) throw new ToolRefusal(`The film "${name}" is on a drive that is not connected. Use other film, or tell the person.`);
    return found[0];
  }

  /** A picture or a piece of sound the creator brought, whose use is on record, or one the video holds already. */
  async own(name: string, kind: "image" | "audio"): Promise<MediaRecord> {
    const found = /^[0-9a-f]{8,64}$/.test(name) ? (await this.ownMedia(kind)).filter((r) => r.mediaId.startsWith(name)) : [];
    if (found.length !== 1) throw new ToolRefusal(`There is no ${kind === "image" ? "picture" : "piece of music"} "${name}"; list_media names them.`);
    return found[0];
  }

  async ownMedia(kind: "image" | "audio"): Promise<MediaRecord[]> {
    const held = new Set((await this.doc()).media.map((m) => m.mediaId));
    return [...(await this.media()).values()].filter((r) => r.kind === kind && r.provenance.origin.kind === "local-file" && (held.has(r.mediaId) || r.provenance.rights.status === "usable"));
  }

  static size(record: MediaRecord): { width: number; height: number } {
    return record.facts.video ? displaySize(record.facts.video) : { width: 1920, height: 1080 };
  }

  /** The operation that lists media with the video, unless it is there. */
  listing(doc: Production, record: Pick<MediaRecord, "mediaId">, role: MediaRole, label: string): ProductionOp[] {
    return doc.media.some((m) => m.mediaId === record.mediaId) ? [] : [{ op: "addMedia", media: { mediaId: record.mediaId, role, label: [...label].slice(0, 110).join("") } }];
  }

  // -- Changing the video ----------------------------------------------------

  /**
   * Changes the video as one undo step. `build` is given the video as it is
   * and may be asked again when somebody changed it meanwhile. `moves` says
   * that clips are only moved to make room, which never makes them Claude's.
   */
  async edit(summary: string, build: (doc: Production) => Promise<ProductionOp[]> | ProductionOp[], options: { asked?: string; moves?: boolean } = {}): Promise<Production> {
    const { store } = this.deps;
    for (let attempt = 0; attempt < TRIES; attempt++) {
      if (this.signal.aborted) throw new ToolRefusal("The person stopped the work.");
      if (attempt > 0) await pause(150 * attempt);
      const state = await this.loaded();
      if (state.run) {
        if (isDirectorRun(state.run.runId) && state.run.ownerAlive === false) await this.recover(state);
        continue;
      }
      const doc = state.history.current;
      const ops = await build(doc);
      if (ops.length === 0) return doc;
      await this.protect(doc, ops, options);
      const runId = `${DIRECTOR_RUN_PREFIX}${randomUUID()}`;
      const at = this.deps.now();
      const begun = await store.beginRun(this.productionId, { runId }, { expectedGeneration: state.generation });
      if (begun.status !== "applied") continue;
      const applied = await store.apply(this.productionId, { id: `cs-${randomUUID()}`, baseRevision: doc.revision, at, by: "agent", runId, summary: summary.slice(0, 200), ops }).catch((error: unknown) => ({ status: "error" as const, error }));
      const kept = applied.status === "applied";
      const ended = await store.endRun(this.productionId, { runId, decision: kept ? "keep" : "discard", changeSetId: `${kept ? "keep" : "drop"}-${randomUUID()}`, at: this.deps.now() });
      if (applied.status === "error") throw applied.error;
      if (applied.status === "conflict") continue;
      if (applied.status !== "applied" || ended.status !== "applied") {
        const issues = "issues" in applied ? applied.issues.slice(0, 8).map((i) => `${i.path}: ${i.message}`) : [];
        throw new ToolRefusal(`Nothing was changed. ${issues.length > 0 ? issues.join("; ") : "The video could not be stored"}.`);
      }
      const { generation } = ended;
      // What others did before this edit has still to be told.
      await this.deps.files.update(this.productionId, (r) => (r.seenGeneration === state.generation ? void (r.seenGeneration = generation) : false));
      const after = await this.doc();
      await this.deps.files.note(this.productionId, "changed", summary);
      return after;
    }
    throw new ToolRefusal("Nothing was changed: the video is being changed by somebody else at this moment. Try again.");
  }

  /** Takes back a change a stopped server left half made. */
  private async recover(state: LoadedProduction): Promise<void> {
    await this.deps.store.resolveInterruptedRun(this.productionId, { runId: state.run!.runId, decision: "discard", changeSetId: `drop-${randomUUID()}`, at: this.deps.now() });
  }

  /** Refuses to change what a person made, unless `asked` is what they said. */
  private async protect(doc: Production, ops: readonly ProductionOp[], { asked, moves }: { asked?: string; moves?: boolean }): Promise<void> {
    const clips = new Map(doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => [c.id, c] as const)));
    const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
    const theirs = new Set<string>();
    for (const op of ops) {
      if ("clipId" in op && clips.get(op.clipId)?.provenance.by === "user" && !(moves && op.op === "moveClip")) theirs.add(`the clip "${op.clipId}"`);
      if ((op.op === "editScriptLine" || op.op === "removeScriptLine") && lines.get(op.lineId)?.author?.by === "user") theirs.add(`the line "${lines.get(op.lineId)!.text.slice(0, 80)}"`);
      if (op.op === "setPictureEdits") {
        const after = new Map(op.edits.map((e) => [e.id, JSON.stringify(e)]));
        for (const edit of doc.timeline.picture ?? []) if (edit.by === "user" && after.get(edit.id) !== JSON.stringify(edit)) theirs.add(`the treatment "${edit.recipe.name}"`);
      }
    }
    if (theirs.size === 0) return;
    if (asked && (await this.saidByPerson(asked))) return;
    throw new ToolRefusal(
      `Nothing was changed: the person made ${[...theirs].slice(0, 6).join(", ")} themselves. Leave it as it is and work around it. Only if they asked for this change, send they_asked with their own words.`
    );
  }

  /** Whether these are words the person wrote, in the brief or in the conversation. */
  async saidByPerson(quote: string): Promise<boolean> {
    const wanted = flat(quote);
    if (wanted.length < 6) return false;
    const { brief, messages } = await this.record();
    return [brief.instruction, ...messages.filter((m) => m.from === "person").map((m) => m.text)].some((text) => flat(text).includes(wanted));
  }

  /** What somebody else changed since Claude last looked, in words, once; null when nothing. */
  async news(): Promise<string | null> {
    const record = await this.record();
    const state = await this.loaded();
    if (state.generation === record.seenGeneration) return null;
    const journal = await this.deps.store.journal(this.productionId, { maxRecords: 200 });
    await this.deps.files.update(this.productionId, (r) => void (r.seenGeneration = state.generation));
    const before = journal.status === "ok" ? journal.entries.find((e) => e.generation === record.seenGeneration)?.document : undefined;
    const changes = before ? changesBetween(before, state.history.current) : ["the video was changed"];
    return changes.length > 0 ? `The person changed the video since you last looked:\n${changes.map((c) => `- ${c}`).join("\n")}\nKeep what they did and build on it.` : null;
  }

  /** Counts what a call beside the session cost: a search, a graphic, a second pair of eyes. */
  async spend(usd: number | null): Promise<void> {
    if (!usd || usd <= 0) return;
    await this.deps.files.update(this.productionId, (r) => {
      r.session.usdBefore += usd;
      r.spent.usd += usd;
    });
  }

  /** Keeps the video as it is now under a name the person can go back to. */
  async keepVersion(name: string): Promise<void> {
    const state = await this.loaded();
    await this.deps.store.label(this.productionId, `${AUTO_LABEL_PREFIX}${name}`, { expectedGeneration: state.generation });
  }
}
