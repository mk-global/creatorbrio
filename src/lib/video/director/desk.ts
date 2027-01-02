/**
 * Claude's working place on one video (#622): what its tools share. It names
 * and opens the film the person allowed, and it is the only way a tool changes
 * the production: one undo step at a time, in the engine's own words, never
 * over what a person made unless the person asked for that.
 */
import { randomUUID } from "node:crypto";

import { ToolRefusal } from "@/lib/claude-session/read";
import { counted } from "@/lib/claude-session/types";
import { applyChangeSet, AUTO_LABEL_PREFIX, type ProductionOp } from "@/lib/video/production/changes";
import type { JournalEntry, LoadedProduction, MutationResult, ProductionStore } from "@/lib/video/production/store";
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
import type { LessonNote, PlaybookLesson } from "@/types/playbook";
import type { SourceCollection, SourceLibrary } from "@/types/source-library";
import type { NarrationSetup } from "./voice";
import type { DirectorStore } from "./store";
import type { DirectorRecord } from "./types";
import { DIRECTOR_RUN_PREFIX, isDirectorRun } from "./run-ids";
import { changesBetween, clipsOf } from "./describe";
import { rememberTaken, theirClips, theirLines } from "./remember";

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
  /** Every collection of footage the creator has. */
  collections(): Promise<SourceCollection[]>;
  /** Keeps a lesson for a brand's next videos (`addBrandLesson`). */
  keepLesson(brandId: string, lesson: LessonNote): Promise<PlaybookLesson | "full" | null>;
  now(): string;
}

export interface EditOptions {
  /** The person's own words asking for a change of what they made. */
  asked?: string;
  /** Clips are only moved to make room, which never makes them Claude's. */
  moves?: boolean;
  /** Clips of theirs a part is laid again with, or that go with the words they were for; `build` fills it. */
  theirs?: () => ReadonlySet<string>;
  /** What they took out and asked to have back, by the clips it was; `build` fills it. */
  back?: () => ReadonlySet<string>;
  /** What went or was replaced: a clip with that id is another one from now on; `build` fills it. */
  released?: () => ReadonlySet<string>;
  /** Parts that go and have a name the person gave them; `build` fills it. */
  named?: () => ReadonlySet<string>;
  /** Keeps what has to be known of this change, before the change itself is kept: a stop in between forgets nothing. */
  record?: (before: Production, after: Production) => Promise<void>;
}

const TRIES = 6;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Words without case, and without the marks around a sentence. */
const flat = (text: string) => text.toLowerCase().replace(/\s+/g, " ").replace(/^[\s"'“”‘’.,;:!?…-]+|[\s"'“”‘’.,;:!?…-]+$/g, "");
const sentences = (text: string) => text.split(/(?<=[.!?…])\s+|\n+/).map(flat).filter(Boolean);
/** Shorter than this it says nothing by itself ("yes", "do it"), so it must be their latest word. */
const STANDS_ALONE = 16;

/** A step of Claude's own in the store's journal; keeping a name for a version changes nothing. */
const ownStep = (e: JournalEntry) => isDirectorRun(e.runId ?? "") || isDirectorRun(e.event.id) || e.event.kind === "label";
/** Runs of this server's that could not be ended when their change was done, for example on a full disk. */
const unended = new Set<string>();

/** Whether the video's name is one the person gave it, and not Claude's or the beginning of what they asked for. */
const namedByPerson = (doc: Production, { named, brief }: DirectorRecord) => doc.name !== named && (brief.task === "help" || !flat(brief.instruction).startsWith(flat(doc.name)));

export class Desk {
  private libraryRead: Promise<SourceLibrary> | null = null;
  private records: Promise<Map<string, MediaRecord>> | null = null;
  /** The store's generation Claude was told of or made itself; the record follows once that is known to have reached it. */
  told: number | null = null;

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

  /** Media may have been added since, or other footage chosen. */
  forget(): void {
    this.records = null;
    this.libraryRead = null;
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
    const found = await this.named(name, () => this.films());
    if (found.length !== 1) throw new ToolRefusal(`There is no film "${name}" among those chosen for this video; list_films names them.`);
    if ((await this.deps.media.unreachable([found[0].mediaId])).size > 0) throw new ToolRefusal(`The film "${name}" is on a drive that is not connected. Use other film, or tell the person.`);
    return found[0];
  }

  /** The media with this name; looked for again when it is not there, because the person may have added it since. */
  private async named(name: string, all: () => Promise<MediaRecord[]>): Promise<MediaRecord[]> {
    if (!/^[0-9a-f]{8,64}$/.test(name)) return [];
    const find = async () => (await all()).filter((r) => r.mediaId.startsWith(name));
    const found = await find();
    if (found.length > 0) return found;
    this.forget();
    return find();
  }

  /** A picture or a piece of sound the creator brought, whose use is on record, or one the video holds already. */
  async own(name: string, kind: "image" | "audio"): Promise<MediaRecord> {
    const found = await this.named(name, () => this.ownMedia(kind));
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
   * and may be asked again when somebody changed it meanwhile.
   */
  async edit(summary: string, build: (doc: Production) => Promise<ProductionOp[]> | ProductionOp[], options: EditOptions = {}): Promise<Production> {
    const { store } = this.deps;
    for (let attempt = 0; attempt < TRIES; attempt++) {
      if (this.signal.aborted) throw new ToolRefusal("The person stopped the work.");
      if (attempt > 0) await pause(150 * attempt);
      const state = await this.loaded();
      if (state.run) {
        // An owner nobody can ask after counts as gone: this server holds the video's claim.
        if (isDirectorRun(state.run.runId) && state.run.ownerAlive !== true) await this.recover(state);
        else if (unended.has(state.run.runId)) await this.end(state.run.runId, "discard");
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
      const id = `cs-${randomUUID()}`;
      const applied = await store
        .apply(this.productionId, { id, baseRevision: doc.revision, at, by: "agent", runId, summary: summary.slice(0, 200), ops })
        .then(async (made) => {
          // Before the change is kept: what was theirs is never forgotten to a stop in between.
          if (made.status === "applied") {
            await rememberTaken(this, doc, made.production, ops, id, options.released?.() ?? new Set());
            await options.record?.(doc, made.production);
          }
          return made;
        })
        .catch((error: unknown) => ({ status: "error" as const, error }));
      const kept = applied.status === "applied";
      const ended = await this.end(runId, kept ? "keep" : "discard");
      if (applied.status === "error") throw applied.error;
      if (applied.status === "conflict") continue;
      if (applied.status !== "applied" || ended.status !== "applied") {
        const issues = "issues" in applied ? applied.issues.slice(0, 8).map((i) => `${i.path}: ${i.message}`) : [];
        throw new ToolRefusal(`Nothing was changed. ${issues.length > 0 ? issues.join("; ") : "The video could not be stored"}.`);
      }
      const { generation, production: after } = ended;
      // What others did before this edit has still to be told, and is told without this edit.
      const { seenGeneration } = await this.record();
      if (this.told === state.generation || (this.told === null && seenGeneration === state.generation)) this.told = generation;
      if (seenGeneration === state.generation) await this.deps.files.update(this.productionId, (r) => void (r.seenGeneration = Math.max(r.seenGeneration, generation)));
      if (after.name !== doc.name) await this.deps.files.update(this.productionId, (r) => void (r.named = after.name));
      await this.deps.files.note(this.productionId, "changed", summary);
      return after;
    }
    throw new ToolRefusal("Nothing was changed: the video is being changed by somebody else at this moment. Try again.");
  }

  /** Refuses what `edit` would refuse, and changes nothing. */
  async rehearse(summary: string, build: (doc: Production) => Promise<ProductionOp[]>, options: EditOptions = {}): Promise<void> {
    const doc = await this.doc();
    const ops = await build(doc);
    if (ops.length === 0) return;
    await this.protect(doc, ops, options);
    const runId = `${DIRECTOR_RUN_PREFIX}rehearsal`;
    const tried = applyChangeSet(doc, { id: `cs-${randomUUID()}`, baseRevision: doc.revision, at: this.deps.now(), by: "agent", runId, summary: summary.slice(0, 200), ops }, { run: { runId, scope: null } });
    if (tried.status !== "applied") throw new ToolRefusal(`Nothing was changed. ${"issues" in tried ? tried.issues.slice(0, 8).map((i) => `${i.path}: ${i.message}`).join("; ") : tried.message}.`);
  }

  /** Ends a run, which nobody else can change the video before; one that cannot be ended now is ended by the next change. */
  private async end(runId: string, decision: "keep" | "discard"): Promise<MutationResult> {
    unended.add(runId);
    for (let attempt = 1; ; attempt++) {
      try {
        const ended = await this.deps.store.endRun(this.productionId, { runId, decision, changeSetId: `${DIRECTOR_RUN_PREFIX}${decision}-${randomUUID()}`, at: this.deps.now() });
        if (ended.status === "applied") unended.delete(runId);
        if (ended.status !== "io_error" || attempt === TRIES) return ended;
      } catch (error) {
        if (attempt === TRIES) throw error;
      }
      await pause(150 * attempt);
    }
  }

  /** Takes back a change a stopped server left half made. */
  private async recover(state: LoadedProduction): Promise<void> {
    await this.deps.store.resolveInterruptedRun(this.productionId, { runId: state.run!.runId, decision: "discard", changeSetId: `drop-${randomUUID()}`, at: this.deps.now() });
  }

  /** Refuses to change what a person made, unless `asked` is what they said. A change that moves the clips after it changes those too. */
  private async protect(doc: Production, ops: readonly ProductionOp[], { asked, moves, theirs: allowed, back, named }: EditOptions): Promise<void> {
    const clips = new Map(doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).map((c) => [c.id, c] as const)));
    const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
    const theirs = new Set<string>();
    /** The change sets those have from the person, and how to find what carries none. */
    const made = new Set<string>();
    const standing: Array<(d: Production) => unknown> = [];
    const [held, written] = [await theirClips(this, doc), await theirLines(this, doc)];
    const again = allowed?.() ?? new Set<string>();
    const clipOf = (id: string, more = "") => {
      made.add(held.get(id)!);
      standing.push((d) => clipsOf(d).filter(({ clip }) => clip.id === id).map(({ clip: { provenance: _by, ...clip } }) => (void _by, clip)));
      theirs.add(`the clip "${id}"${more}`);
    };
    for (const op of ops) {
      if (op.op === "removeClip" && op.ripple) {
        const track = doc.timeline.tracks.find((t) => t.clips.some((c) => c.id === op.clipId));
        const from = clips.get(op.clipId)?.start ?? 0;
        for (const c of (track?.clips ?? []) as Clip[]) if (held.has(c.id) && c.start > from) clipOf(c.id, ", which would move");
      }
      if (op.op === "renameProduction" && op.name !== doc.name && namedByPerson(doc, await this.record())) {
        theirs.add(`the video's name "${doc.name}"`);
        standing.push((d) => d.name);
      }
      if (op.op === "removeMarker" && doc.timeline.markers.find((m) => m.id === op.markerId)?.by === "user") {
        theirs.add(`the marker "${op.markerId}"`);
        standing.push((d) => d.timeline.markers.find((m) => m.id === op.markerId));
      }
      if ("clipId" in op && held.has(op.clipId) && !(moves && op.op === "moveClip") && !again.has(op.clipId)) clipOf(op.clipId);
      if ((op.op === "editScriptLine" || op.op === "removeScriptLine") && written.has(op.lineId)) {
        made.add(written.get(op.lineId)!);
        standing.push((d) => (d.script?.sections ?? []).flatMap((s) => s.lines).find((l) => l.id === op.lineId)?.text);
        theirs.add(`the line "${lines.get(op.lineId)!.text.slice(0, 80)}"`);
      }
      if (op.op === "setPictureEdits") {
        const after = new Map(op.edits.map((e) => [e.id, JSON.stringify(e)]));
        for (const edit of doc.timeline.picture ?? []) if (edit.by === "user" && after.get(edit.id) !== JSON.stringify(edit)) {
          theirs.add(`the treatment "${edit.recipe.name}"`);
          standing.push((d) => d.timeline.picture?.find((e) => e.id === edit.id));
        }
      }
    }
    for (const id of back?.() ?? []) {
      theirs.add(`the cut that took out "${id}"`);
      standing.push((d) => clipsOf(d).some(({ clip }) => clip.id === id));
    }
    for (const id of named?.() ?? []) {
      const titleOf = (d: Production) => d.storyboard?.scenes.find((s) => s.id === id)?.title;
      theirs.add(`the name of the part "${titleOf(doc)}"`);
      standing.push(titleOf);
    }
    if (theirs.size === 0) return;
    const when = asked ? await this.saidAt(asked) : null;
    if (when !== null && (await this.changedAt(made, standing)) <= when) return;
    if (when !== null) throw new ToolRefusal("Nothing was changed: the person said that before they changed this themselves, so it is not about what they made since. Leave theirs, or ask them.");
    throw new ToolRefusal(
      `Nothing was changed: the person made ${[...theirs].slice(0, 6).join(", ")} themselves. Leave it as it is and work around it. Only if they asked for this change, send they_asked with their own words.`
    );
  }

  /**
   * Whether this is what the person said in the conversation: a whole message
   * of theirs or whole sentences of one, so that no few words out of another
   * meaning allow anything. What they wrote before there was a video does not.
   */
  async saidByPerson(quote: string): Promise<boolean> {
    return (await this.saidAt(quote)) !== null;
  }

  /** When they last said it, in milliseconds; null when they did not. */
  async saidAt(quote: string): Promise<number | null> {
    const wanted = sentences(quote).join(" ");
    if (wanted === "") return null;
    const said = (await this.record()).messages.filter((m) => m.from === "person").map((m) => ({ at: Date.parse(m.at), all: sentences(m.text) }));
    return (wanted.length < STANDS_ALONE ? said.slice(-1) : said).findLast(({ all }) => all.some((_, i) => all.slice(i).some((_, n) => all.slice(i, i + n + 1).join(" ") === wanted)))?.at ?? null;
  }

  /** When the last of these change sets was made, or somebody else than Claude last changed one of these things, also by an undo, in milliseconds. What is longer ago than is kept counts as the oldest step that is, so that older words do not reach over it. */
  private async changedAt(changeSetIds: ReadonlySet<string>, things: ReadonlyArray<(d: Production) => unknown>): Promise<number> {
    const journal = await this.deps.store.journal(this.productionId, { maxRecords: 1_000 });
    if (journal.status !== "ok") return 0;
    const at = (e: JournalEntry) => Date.parse(e.document.updatedAt);
    const last = journal.entries.at(-1);
    const oldest = last && last.event.kind !== "create" ? at(last) : 0;
    const since = things.map((of) => {
      const values = journal.entries.map((e) => JSON.stringify(of(e.document)));
      const theirs = journal.entries.find((e, i) => i + 1 < values.length && values[i] !== values[i + 1] && !ownStep(e));
      return theirs ? at(theirs) : oldest;
    });
    const steps = [...changeSetIds].map((id) => journal.entries.find((e) => e.event.id === id));
    return Math.max(0, ...since, ...steps.map((e) => (e ? at(e) : oldest)));
  }

  /** What somebody else changed since Claude last looked, in words, once; null when nothing. Claude's own changes among them are left out. */
  async news(): Promise<string | null> {
    const since = this.told ?? (await this.record()).seenGeneration;
    const state = await this.loaded();
    if (state.generation <= since) return null;
    this.told = state.generation;
    const journal = await this.deps.store.journal(this.productionId, { maxRecords: 200 });
    const entries = journal.status === "ok" ? journal.entries.filter((e) => e.generation >= since).reverse() : [];
    const changes: string[] = [];
    if (entries[0]?.generation !== since) changes.push("the video was changed");
    let before = entries[0];
    for (const [i, entry] of entries.entries()) {
      if (i === 0) continue;
      // Steps of others that follow one another are told as one, from before the first to after the last.
      if (!ownStep(entry) && entries[i + 1] && !ownStep(entries[i + 1])) continue;
      if (!ownStep(entry)) changes.push(...changesBetween(before.document, entry.document));
      before = entry;
    }
    return changes.length > 0 ? `The person changed the video since you last looked:\n${changes.map((c) => `- ${c}`).join("\n")}\nKeep what they did and build on it.` : null;
  }

  /** Counts what a call beside the session cost: a search, a graphic, a second pair of eyes. */
  async spend(usd: number | null): Promise<void> {
    if (!usd || usd <= 0) return;
    await this.deps.files.update(this.productionId, (r) => {
      r.session.usdBefore += usd;
      counted(r);
    });
  }

  /** When somebody else last changed the video after this revision, in milliseconds; null when everything since was Claude's own work, 0 when that cannot be known. */
  async othersSince(revision: number): Promise<number | null> {
    const journal = await this.deps.store.journal(this.productionId, { maxRecords: 1_000 });
    if (journal.status !== "ok") return 0;
    const last = journal.entries.find((e) => e.document.revision > revision && !ownStep(e));
    if (last) return Date.parse(last.document.updatedAt);
    return journal.entries.some((e) => e.document.revision <= revision) ? null : 0;
  }

  /** Makes the video what it was under a name, as one step, unless somebody changed it since it was `state`. */
  async restore(label: string, changeSetId: string, state: LoadedProduction): Promise<void> {
    await this.news();
    const done = await this.deps.store.restoreLabel(this.productionId, label, { changeSetId, at: this.deps.now() }, { expectedGeneration: state.generation });
    if (done.status !== "applied") throw new ToolRefusal("Nothing was changed: somebody else is changing the video at this moment. Try again.");
    if (this.told === state.generation) this.told = done.generation;
    await this.deps.files.note(this.productionId, "changed", `Went back to an earlier version`);
  }

  /** Keeps the video as it is now under a name one can go back to, in small letters, digits and dashes; false when it could not be kept. */
  async keepVersion(name: string): Promise<boolean> {
    for (let attempt = 0; attempt < TRIES; attempt++) {
      if (attempt > 0) await pause(150 * attempt);
      const state = await this.loaded();
      const kept = await this.deps.store.label(this.productionId, `${AUTO_LABEL_PREFIX}${name}`, { expectedGeneration: state.generation });
      if (kept.status === "applied") {
        if (this.told === state.generation) this.told = kept.generation;
        return true;
      }
      // Somebody changed the video in between: it is kept as it is now.
      if (kept.status !== "generation_mismatch" && kept.status !== "contended") return false;
    }
    return false;
  }
}
