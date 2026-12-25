/**
 * The conversation beside the editor, on the server (#556). A message is
 * worked on in the background: the video is read into words (`digest.ts`),
 * one call on the person's Claude subscription answers with changes from a
 * closed list (`changes.ts`), and the server works them into a draft of the
 * plan, tries them against the production's own rules, and commits them as
 * one change set of the person's. Automatic production then makes what the
 * plan asks for and keeps everything else, and its follow-up is part of the
 * same step to undo.
 *
 * - The model proposes and the server decides. What changed is told from the
 *   change itself, never from the model's words for it.
 * - Nothing is held open while the model thinks: the change is worked into the
 *   production as it is then, by the ids its labels stood for.
 * - It waits for the person's yes only where it would replace what they made by
 *   hand, buy much narration, or change how a whole older video is cut.
 * - One message at a time for a video. `data/video-assistant/<id>.json` keeps
 *   the latest ones; a message a stopped server left is told as that.
 */
import { mutateData, readDataSafe } from "@/lib/data";
import { applyChangeSet, type ProductionOp } from "@/lib/video/production/changes";
import type { ProductionStore } from "@/lib/video/production/store";
import type { Clip, Production } from "@/types/production";
import type { MediaUnderstanding } from "@/types/understanding";
import type { AutopilotController } from "../autopilot/controller";
import { speechMs } from "../autopilot/scene-length";
import { jsonObject, clean } from "../library/understanding/answer";
import { claudeUnderstandingCaller, type UnderstandingCaller } from "../library/understanding/caller";
import { MAX_CHANGES, narrationFor, readChange, work, type Change, type Finder, type FoundFilm, type Picks, type Refs } from "./changes";
import { aboutOf, clipInWords, clock, digest, filmShown, refsOf } from "./digest";
import { changedScenes, draftOf, draftOps, handmade, keptByHand, linesOf, relaid, type Draft } from "./draft";
import { ASSISTANT_PROMPT, PICK_PROMPT, repairInput } from "./prompt";
import { ASSISTANT_LIMITS, type AssistantContext, type AssistantTurn, type AssistantView, type WorkStage } from "./types";
import { replacedBy, unchanged } from "./unchanged";

export const ASSISTANT_MODEL = "claude-opus-5-6";
export const ASSISTANT_EFFORT = "low";
const CAP_USD = 1;
const TIMEOUT_MS = 240_000;
/** How often an answer whose changes could not be made is asked for again. */
const REPAIRS = 2;
/** What a request may have spoken again without asking first. */
const FREELY = { characters: 1_200, scenes: 3 } as const;
/** How long a change waits for automatic production to finish storing what it is storing. */
const COMMIT_TRIES = 40;
const COMMIT_WAIT_MS = 250;
/** How many searches of the footage one request makes at a time; the library takes one more, so a person can still search beside it. */
const SEARCHES_AT_ONCE = 3;
/** How far from the length asked for a video may be before it is said. */
const LENGTH_TOLERANCE = 0.05;

/** A change that waits for the person's yes: what was asked for, and what its labels stood for. */
interface Proposal {
  changes: Change[];
  picks: Array<[number, FoundFilm]>;
  refs: { scenes: Array<[string, string]>; lines: Array<[string, string]>; clips: Array<[string, string]> };
  /** The scenes edited by hand when the question was put: a yes is to these being made again, and to no others. */
  byHand: string[];
  /** What each change would replace as it was when it was thought of, so a yes never puts it over newer work. */
  was: Array<string | null>;
  /** What was already known not to be possible, told again with what is done. */
  missed: string[];
}
type StoredTurn = AssistantTurn & { pid: number; proposal?: Proposal; costUsd?: number };
interface Stored {
  turns: StoredTurn[];
}

const fileOf = (productionId: string) => `video-assistant/${productionId}.json`;
/** A turn without what only the server keeps of it. */
function viewOf(stored: StoredTurn): AssistantTurn {
  const turn: Partial<StoredTurn> = { ...stored };
  delete turn.pid;
  delete turn.proposal;
  delete turn.costUsd;
  return turn as AssistantTurn;
}
const UNDO = /^(please\s+)?((undo|revert)(\s+(that|it|this))?|take(\s+(that|it|this))?\s+back)(\s+(that|it|this|the|my|your|last|change|edit|previous))*(,?\s*please)?[.!]?$/i;
/** The assistant's own change is meant, not whatever was done last. */
const YOURS = /\byour\b/i;
const NOT_LAST = "The video changed since, so this cannot be taken back by itself. Use Undo above to step back.";
const NOT_FOLLOWED = "Automatic production is stopped for this video, so a change would not reach the picture or the sound. Press Resume above, then";

export class AssistantRefused extends Error {
  constructor(
    readonly code: "busy" | "not_found" | "nothing_to_decide" | "not_undoable" | "not_following" | "no_video",
    message: string
  ) {
    super(message);
  }
}
/** Says of each turn whether its change is in the video, as the video's history has it: Undo and Redo above the player move it too. True when a turn changed. */
function setUndone(turns: readonly StoredTurn[], history: { undo: ReadonlyArray<{ changeSetIds: string[] }>; redo: ReadonlyArray<{ changeSetIds: string[] }> }): boolean {
  const [there, back] = [history.undo, history.redo].map((steps) => new Set(steps.flatMap((s) => s.changeSetIds)));
  let changed = false;
  for (const t of turns) {
    if (!t.changeSetId || (!there.has(t.changeSetId) && !back.has(t.changeSetId))) continue;
    const undone = !there.has(t.changeSetId);
    if (undone === (t.undone === true)) continue;
    if (undone) t.undone = true;
    else delete t.undone;
    changed = true;
  }
  return changed;
}

/** A turn that came to nothing. */
const UNDONE = { state: "failed", stage: null, changeSetId: null, changes: [], missed: [], narration: null, lesson: null, proposal: undefined } as const;

/** Told to the person as the answer; nothing changed. */
class Unable extends Error {}

export interface AssistantDeps {
  store: Pick<ProductionStore, "load" | "apply" | "undo">;
  autopilot: Pick<AutopilotController, "status" | "notify" | "acceptLength">;
  /** Whether automatic production follows an edit in this state. */
  follows(state: string): boolean;
  understood(mediaIds: readonly string[]): Promise<MediaUnderstanding[]>;
  /** What looks through the video's own source, made when a change first needs it; null for a video without one. */
  finder(run: { collectionId: string; mediaIds: string[] | null }): Finder;
  now(): string;
  newId(prefix: string): string;
  caller?: UnderstandingCaller;
  model?: string;
  effort?: string;
}

/** What a video without source footage is told by every search. */
const NO_FILM: Finder = { film: async () => [], wordless: async () => null, words: async () => null };

/** Changes to be made: what was asked for, what its labels stand for, and what each would replace as it was then. */
interface Asked {
  changes: Change[];
  picks: Picks;
  refs: Refs;
  was: Array<string | null>;
  reply: string;
  lesson: string | null;
}

interface Made {
  draft: Draft;
  ops: ProductionOp[];
  changes: string[];
  problems: string[];
  /** The clips placed by hand outside the scenes that have nowhere to go when the scenes move. */
  blocked: Clip[];
}

export class VideoAssistant {
  private readonly working = new Map<string, AbortController>();
  constructor(private readonly deps: AssistantDeps) {}

  async view(productionId: string): Promise<AssistantView> {
    const { turns } = await readDataSafe<Stored>(fileOf(productionId), { turns: [] });
    if (turns.some((t) => this.lost(productionId, t))) {
      const read = await this.deps.store.load(productionId);
      const steps = read.status === "ok" ? [...read.state.history.undo, ...read.state.history.redo].flatMap((s) => s.changeSetIds) : [];
      await this.edit(productionId, (stored) => {
        for (const t of stored.turns) {
          if (!this.lost(productionId, t)) continue;
          if (t.changeSetId && steps.includes(t.changeSetId)) Object.assign(t, { state: "changed", stage: null, asks: null, proposal: undefined });
          else Object.assign(t, { ...UNDONE, error: "CreatorBrio was restarted while this was being done, and nothing changed. Ask again." });
        }
        turns.splice(0, turns.length, ...stored.turns);
      });
    }
    if (turns.length === 0) return { turns: [], undoable: null };
    const loaded = await this.deps.store.load(productionId);
    if (loaded.status !== "ok") return { turns: turns.map(viewOf), undoable: null };
    if (setUndone(structuredClone(turns), loaded.state.history)) {
      await this.edit(productionId, (stored) => {
        setUndone(stored.turns, loaded.state.history);
        turns.splice(0, turns.length, ...stored.turns);
      });
    }
    return { turns: turns.map(viewOf), undoable: this.undoable(loaded.state.history.undo.at(-1), turns) };
  }

  private lost(productionId: string, turn: StoredTurn): boolean {
    return turn.state === "working" && !(turn.pid === process.pid && this.working.has(productionId));
  }

  /** The turn whose change is the last step of the video's history. */
  private undoable(last: { changeSetIds: string[] } | undefined, turns: readonly StoredTurn[]): string | null {
    return (last && turns.find((t) => t.changeSetId !== null && !t.undone && last.changeSetIds.includes(t.changeSetId))?.id) ?? null;
  }

  private edit<R>(productionId: string, change: (stored: Stored) => R): Promise<R> {
    return mutateData<Stored, R>(fileOf(productionId), () => ({ turns: [] }), change);
  }
  private update(productionId: string, turnId: string, patch: Partial<StoredTurn>): Promise<void> {
    return this.edit(productionId, (stored) => {
      const turn = stored.turns.find((t) => t.id === turnId);
      if (turn) Object.assign(turn, patch);
    });
  }

  private begin(productionId: string): AbortController {
    if (this.working.has(productionId)) throw new AssistantRefused("busy", "The last request is still being worked on.");
    const controller = new AbortController();
    this.working.set(productionId, controller);
    return controller;
  }

  /** Takes a message and works on it; the turn is there to follow at once. */
  async ask(productionId: string, asked: string, context: AssistantContext): Promise<AssistantTurn> {
    const controller = this.begin(productionId);
    try {
      const { doc, history } = await this.read(productionId);
      const turn: StoredTurn = { id: this.deps.newId("turn"), at: this.deps.now(), asked, about: aboutOf(doc, context), state: "working", stage: "reading", reply: null, changes: [], missed: [], narration: null, asks: null, lesson: null, changeSetId: null, error: null, pid: process.pid };
      await this.edit(productionId, (stored) => {
        setUndone(stored.turns, history);
        // What waited for a yes is answered by whatever is said next.
        for (const t of stored.turns) if (t.state === "asking") Object.assign(t, { state: "declined", proposal: undefined });
        stored.turns = [...stored.turns, turn].slice(-ASSISTANT_LIMITS.turns);
      });
      void this.run(productionId, turn, controller, () => this.answer(productionId, turn, context, controller.signal));
      return viewOf(turn);
    } catch (error) {
      this.working.delete(productionId);
      throw error;
    }
  }

  /** The person's yes or no to a change that waited for it. */
  async decide(productionId: string, turnId: string, yes: boolean): Promise<void> {
    const controller = this.begin(productionId);
    try {
      const turn = (await readDataSafe<Stored>(fileOf(productionId), { turns: [] })).turns.find((t) => t.id === turnId);
      if (!turn?.proposal || turn.state !== "asking") throw new AssistantRefused("nothing_to_decide", "This request is not waiting for an answer.");
      if (!yes) {
        await this.update(productionId, turnId, { state: "declined", proposal: undefined });
        this.working.delete(productionId);
        return;
      }
      // The question keeps waiting: agreed to now, the scenes edited by hand would be emptied and nothing would make them again.
      if (!this.deps.follows((await this.read(productionId)).status.run.state)) throw new AssistantRefused("not_following", `${NOT_FOLLOWED} answer this.`);
      const { proposal } = turn;
      const refs: Refs = { scenes: new Map(proposal.refs.scenes), lines: new Map(proposal.refs.lines), clips: new Map(proposal.refs.clips) };
      await this.update(productionId, turnId, { state: "working", stage: "changing", pid: process.pid });
      void this.run(productionId, turn, controller, () => this.change(productionId, turn, { changes: proposal.changes, picks: new Map(proposal.picks), refs, was: proposal.was, reply: turn.reply ?? "", lesson: turn.lesson }, new Set(proposal.byHand), controller.signal, proposal.missed).then(() => undefined));
    } catch (error) {
      this.working.delete(productionId);
      throw error;
    }
  }

  /** Takes back a turn's change while it is the last step. */
  async undo(productionId: string, turnId: string): Promise<void> {
    if ((await this.view(productionId)).undoable !== turnId) throw new AssistantRefused("not_undoable", NOT_LAST);
    await this.stepBack(productionId);
    await this.update(productionId, turnId, { undone: true });
  }

  /** What the creator said to the lesson a turn offered, so it is not offered again. */
  async lessonAnswered(productionId: string, turnId: string, answer: "kept" | "left"): Promise<void> {
    await this.update(productionId, turnId, { lessonAnswer: answer });
  }

  /** Stops the request being worked on; a change already made stays. */
  stop(productionId: string): void {
    this.working.get(productionId)?.abort();
  }

  /** Resolves when nothing is being worked on for the video; for tests. */
  async idle(productionId: string): Promise<void> {
    while (this.working.has(productionId)) await new Promise((resolve) => setTimeout(resolve, 5));
  }

  private async run(productionId: string, turn: StoredTurn, controller: AbortController, work: () => Promise<void>): Promise<void> {
    const started = Date.now();
    try {
      await work();
      console.info("[video assistant] answered", { productionId, turnId: turn.id, ms: Date.now() - started });
    } catch (error) {
      const told = controller.signal.aborted ? "Stopped. Nothing changed." : error instanceof Unable ? error.message : "Something went wrong and nothing changed. Try again.";
      console.warn("[video assistant] failed", { productionId, turnId: turn.id, stopped: controller.signal.aborted, name: (error as Error)?.name, ms: Date.now() - started });
      await this.update(productionId, turn.id, { ...UNDONE, changes: [], missed: [], error: told }).catch(() => undefined);
    } finally {
      this.working.delete(productionId);
    }
  }

  private async read(productionId: string) {
    const loaded = await this.deps.store.load(productionId);
    if (loaded.status !== "ok") throw new AssistantRefused("not_found", "This video could not be read.");
    const doc = loaded.state.history.current;
    const status = await this.deps.autopilot.status(productionId);
    if (!status || !doc.storyboard || doc.storyboard.scenes.length === 0 || !doc.script) throw new AssistantRefused("no_video", "The assistant edits videos CreatorBrio made, once their script is written. This one has nothing for it to change yet.");
    return { doc, status, history: loaded.state.history, last: loaded.state.history.undo.at(-1) ?? null, generation: loaded.state.generation };
  }

  private async stepBack(productionId: string): Promise<void> {
    for (let attempt = 0; attempt < COMMIT_TRIES; attempt++) {
      const result = await this.deps.store.undo(productionId, { changeSetId: this.deps.newId("cs"), at: this.deps.now() });
      if (result.status === "applied") return this.deps.autopilot.notify(productionId, "history");
      if (result.status !== "conflict") break;
      await new Promise((resolve) => setTimeout(resolve, COMMIT_WAIT_MS));
    }
    throw new Unable("The last change could not be taken back. Use Undo above.");
  }

  private async answer(productionId: string, turn: StoredTurn, context: AssistantContext, signal: AbortSignal): Promise<void> {
    if (UNDO.test(turn.asked.trim())) return this.takeBack(productionId, turn, "Done, that is as it was before.");
    const { doc, status } = await this.read(productionId);
    if (!this.deps.follows(status.run.state)) throw new Unable(`${NOT_FOLLOWED} ask again.`);
    const { turns } = await readDataSafe<Stored>(fileOf(productionId), { turns: [] });
    const refs = refsOf(doc, context);
    const used = [...new Set(filmShown(doc).map((r) => r.mediaId))];
    const input = digest({ doc, context, refs, watched: await this.deps.understood(used).catch(() => []), turns: turns.filter((t) => t.id !== turn.id), findings: status.report?.findings ?? [], asked: turn.asked, footage: status.run.source !== undefined });

    let ask = input;
    for (let attempt = 0; ; attempt++) {
      const said = await this.call(productionId, turn, ask, signal);
      let answer: Record<string, unknown>;
      try {
        answer = jsonObject(said, "reply");
      } catch {
        if (attempt >= REPAIRS) throw new Unable("Claude's answer could not be read. Try again.");
        ask = repairInput(input, said.slice(0, 4_000), ["the answer was not one JSON object in the shape asked for"]);
        continue;
      }
      const reply = clean(answer.reply, 700);
      const question = clean(answer.question, 400);
      const lesson = clean(answer.lesson, 400) || null;
      const list = Array.isArray(answer.changes) ? answer.changes.slice(0, MAX_CHANGES) : [];
      if (list.some((c) => (c as { do?: unknown } | null)?.do === "undo")) return this.takeBack(productionId, turn, reply);
      if (question || list.length === 0) return this.update(productionId, turn.id, { state: "answered", stage: null, reply: question || reply || "I did not find anything to change for that.", lesson });
      const read = list.map(readChange);
      const problems = read.flatMap((r) => (r.ok ? [] : [r.message]));
      const changes = read.flatMap((r) => (r.ok ? [r.change] : []));
      const last = attempt >= REPAIRS;
      if (problems.length === 0 || last) {
        const picked = await this.pick(productionId, turn, doc, changes, reply, signal);
        problems.push(...(await this.change(productionId, turn, { changes, picks: picked.picks, refs, was: changes.map((c) => replacedBy(doc, c, refs)), reply: picked.reply, lesson }, null, signal, last ? problems : null)));
      }
      if (problems.length === 0 || last) return;
      ask = repairInput(input, JSON.stringify({ reply, changes: list }), problems);
    }
  }

  private async takeBack(productionId: string, asked: StoredTurn, reply: string): Promise<void> {
    const turnId = asked.id;
    const { last } = await this.read(productionId);
    if (last && YOURS.test(asked.asked) && (await this.view(productionId)).undoable === null) return this.update(productionId, turnId, { state: "answered", stage: null, reply: NOT_LAST });
    if (!last) return this.update(productionId, turnId, { state: "answered", stage: null, reply: "There is nothing to take back." });
    await this.stepBack(productionId);
    await this.edit(productionId, (stored) => {
      for (const t of stored.turns) if (t.changeSetId && last.changeSetIds.includes(t.changeSetId)) t.undone = true;
      const turn = stored.turns.find((t) => t.id === turnId);
      // A step that is automatic production's alone holds no change of theirs, so it is not told as one.
      const own = last.runId !== null;
      if (turn) Object.assign(turn, { state: "changed", stage: null, reply: own ? "That took back only what automatic production did last. Say it again to take back the change before it." : reply || "Done, that is as it was before.", changes: [own ? "Took back what automatic production did last" : `Took back: ${last.label}`] });
    });
  }

  /** Looks for the film the changes ask for, all at once, and has the editor choose from what is there, so what it says of it is true. */
  private async pick(productionId: string, turn: StoredTurn, doc: Production, changes: readonly Change[], reply: string, signal: AbortSignal): Promise<{ picks: Picks; reply: string }> {
    const wishes = changes.flatMap((change, at) => ("find" in change ? [{ at, change }] : []));
    const picks = new Map<number, FoundFilm>();
    const run = (await this.read(productionId)).status.run;
    if (wishes.length === 0 || !run.source) return { picks, reply };
    await this.update(productionId, turn.id, { stage: "finding" });
    const finder = this.deps.finder({ collectionId: run.source.collectionId, mediaIds: run.source.mediaIds ?? null });
    const found = await filmFor(finder, wishes.map(({ change }) => change.find), signal);
    if (signal.aborted) throw new Unable("Stopped.");
    if (found.every((f) => f.length === 0)) return { picks, reply };
    const lines = linesOf(doc.script?.sections ?? []);
    const refs = refsOf(doc, {});
    const shownAt = (film: FoundFilm): string => {
      const clip = doc.timeline.tracks.flatMap((t): Clip[] => t.clips).find((c) => (c.kind === "video" && c.source.mediaId === film.source.mediaId && film.atUs >= c.source.inUs && film.atUs <= c.source.outUs) || (c.kind === "still" && c.mediaId === film.source.mediaId && c.frameUs !== undefined && Math.abs(c.frameUs - film.atUs) < 1_000_000));
      return clip ? ` [the video shows this at ${clock(clip.start, doc)}]` : "";
    };
    const input = [
      `THE CREATOR ASKED: ${turn.asked}`,
      `YOU DECIDED: ${reply}\n${JSON.stringify(changes)}`,
      ...wishes.map(({ change }, i) => `WISH ${i + 1}: ${change.find}\n${"line" in change ? `Under the line: ${lines.get(refs.lines.get(change.line) ?? "")?.text ?? ""}` : "To play by itself, with nobody speaking"}\n${found[i].map((f, n) => `${n + 1}. ${f.shows}${shownAt(f)}${f.why ? ` (${f.why})` : ""}`).join("\n") || "Nothing was found."}`),
    ].join("\n\n");
    const answer = await this.call(productionId, turn, input, signal, PICK_PROMPT).then((said) => jsonObject(said, "reply"), (error: unknown) => {
      if (signal.aborted) throw error;
      return null;
    });
    const chosen = (answer?.picks ?? null) as Record<string, unknown> | null;
    wishes.forEach(({ at }, i) => {
      // Without an answer about them, the search's own best is taken.
      const n = chosen && typeof chosen === "object" ? chosen[String(i + 1)] : 1;
      const film = typeof n === "number" ? found[i][n - 1] : undefined;
      if (film) picks.set(at, film);
    });
    return { picks, reply: clean(answer?.reply, 700) || reply };
  }

  private async call(productionId: string, turn: StoredTurn, input: string, signal: AbortSignal, system = ASSISTANT_PROMPT): Promise<string> {
    const caller = this.deps.caller ?? claudeUnderstandingCaller();
    const made = await caller({ system, content: [{ type: "text", text: input }], capUsd: CAP_USD, model: this.deps.model ?? ASSISTANT_MODEL, effort: this.deps.effort ?? ASSISTANT_EFFORT, timeoutMs: TIMEOUT_MS }, signal);
    turn.costUsd = (turn.costUsd ?? 0) + (made.costUsd ?? 0);
    await this.update(productionId, turn.id, { costUsd: turn.costUsd });
    if (made.status === "succeeded") return String(made.output);
    if (signal.aborted) throw new Unable("Stopped.");
    throw new Unable(made.account ? `Nothing changed: ${made.account}.` : "Claude did not answer, and nothing changed. Check that Claude Code is signed in, then try again.");
  }

  /** Works the changes into the plan as it is now. */
  private async make(doc: Production, changes: readonly Change[], picks: Picks, refs: Refs, finder: Finder, agreed: ReadonlySet<string> | null): Promise<Made> {
    const draft = draftOf(doc);
    const worked = await work(draft, changes, refs, picks, finder, { newId: this.deps.newId, usedFilm: filmShown(doc), speechMs: (text) => speechMs(text, WPM) });
    const replace = new Set(handmade(draft).map((h) => h.scene.id).filter((id) => agreed?.has(id)));
    const layout = relaid(draft, replace);
    const kept = new Set(draft.scenes.map((s) => s.id));
    const over = (at: number) => (doc.storyboard?.scenes ?? []).find((s) => !kept.has(s.id) && doc.timeline.tracks.some((t) => (t.clips as Clip[]).some((c) => c.sceneId === s.id && c.start <= at && c.start + c.duration > at)));
    const notes = (layout?.apart ?? []).flatMap(({ clip, start }) => (over(clip.start) ? [`What you placed over “${over(clip.start)!.title}” by hand, ${clipInWords(clip)}, now starts at ${clock(start, doc)}`] : []));
    return { draft, ...worked, changes: [...worked.changes, ...notes], ops: [...draftOps(draft, replace), ...(layout?.ops ?? [])], blocked: layout?.blocked ?? [] };
  }

  /**
   * Tries the changes and commits them, or asks first. `agreed` holds the scenes edited by hand that a yes was given for, null before one. Returns what the model must put right, nothing when it is done.
   * `giveUp` holds what could not even be read, once no other answer is asked for: what can be done is done, and the rest is told.
   */
  private async change(productionId: string, turn: StoredTurn, asked: Asked, agreed: ReadonlySet<string> | null, signal: AbortSignal, giveUp: string[] | null = null): Promise<string[]> {
    const missed = [...(giveUp ?? [])];
    const stage = (s: WorkStage) => this.update(productionId, turn.id, { stage: s });
    await stage("changing");
    const { status } = await this.read(productionId);
    const { source } = status.run;
    const finder = source ? this.deps.finder({ collectionId: source.collectionId, mediaIds: source.mediaIds ?? null }) : NO_FILM;
    for (let attempt = 0; attempt < COMMIT_TRIES; attempt++) {
      const { doc, status: now } = await this.read(productionId);
      // Stopped meanwhile: the plan would change and nothing would make its picture and sound.
      if (!this.deps.follows(now.run.state)) throw new Unable(`${NOT_FOLLOWED} ask again.`);
      if (!asked.changes.every((c, i) => unchanged(doc, c, asked.refs, asked.was[i]))) throw new Unable("That part of the video was changed since you asked, so nothing was put over it. Ask again.");
      const made = await this.make(doc, asked.changes, asked.picks, asked.refs, finder, agreed);
      if (signal.aborted) throw new Unable("Stopped.");
      const last = giveUp !== null || agreed !== null;
      if (made.problems.length > 0 && !last) return made.problems;
      const told = [...missed, ...made.problems, ...keptByHand(made.draft)].map((p) => sentence(p));
      if (made.ops.length === 0) {
        if (!last) return ["the changes leave the video exactly as it is"];
        await this.update(productionId, turn.id, { state: "answered", stage: null, reply: "I could not do that with this video, so nothing changed.", missed: told, proposal: undefined });
        return [];
      }
      if (made.blocked.length > 0) {
        const [clip] = made.blocked;
        const what = clipInWords(clip);
        throw new Unable(`Nothing changed: ${what}, which you placed by hand at ${clock(clip.start, doc)}, would then lie on something else on its track. Move it first, or ask me to take it away.`);
      }
      const id = this.deps.newId("cs");
      const changeSet = { id, baseRevision: doc.revision, at: this.deps.now(), by: "user" as const, summary: clean(made.changes.length === 1 ? made.changes[0] : `${made.changes[0]} and ${made.changes.length - 1} more`, 180), ops: made.ops };
      // Tried first, so that a change the rules refuse is put right by the model, and one that must be asked about is known to be possible.
      const tried = applyChangeSet(doc, changeSet);
      if (tried.status === "rejected") {
        const why = tried.issues.slice(0, 4).map((i) => i.message);
        if (!last) return why;
        throw new Unable("This change would break the video, so nothing changed. Try asking for it another way.");
      }
      const length = lengthNote(made.draft);
      const speech = narrationFor(made.draft);
      const paid = (doc.voice?.engine ?? "elevenlabs") !== "local";
      const narration = speech.characters > 0 && (now.run.budget.narrationCapCharacters ?? 0) > 0 ? { characters: speech.characters, scenes: speech.scenes.length, paid } : null;
      const result: Partial<StoredTurn> = { stage: null, reply: asked.reply || null, changes: [...made.changes, ...(length ? [length] : [])], missed: told, narration, lesson: asked.lesson };
      const byHand = handmade(made.draft).map((h) => h.scene.id);
      // A yes given before something else was edited by hand is not a yes to losing that too.
      const asks = agreed && byHand.every((id) => agreed.has(id)) ? null : askFirst(made.draft, narration, (now.run.budget.narrationCapCharacters ?? 0) - now.run.budget.narrationCharacters - (now.run.budget.narrationUncertainCharacters ?? 0));
      if (asks) {
        await this.update(productionId, turn.id, { ...result, state: "asking", asks, proposal: { changes: asked.changes, picks: [...asked.picks], refs: { scenes: [...asked.refs.scenes], lines: [...asked.refs.lines], clips: [...asked.refs.clips] }, byHand, was: asked.was, missed } });
        return [];
      }
      // Noted before it is stored, so a server that ends in between can tell from the video's history that it was done.
      await this.update(productionId, turn.id, { ...result, stage: "changing", asks: null, changeSetId: id });
      const applied = await this.deps.store.apply(productionId, changeSet);
      if (applied.status === "applied") {
        // Told what is spoken again, they accept the length that comes of it; never narration held back until they decide about the length (#402).
        if (narration && now.run.lengthWarning?.accepted !== false) await this.deps.autopilot.acceptLength(productionId).catch(() => undefined);
        this.deps.autopilot.notify(productionId, "edit", { soon: true });
        await this.update(productionId, turn.id, { ...result, state: "changed", asks: null, changeSetId: id, proposal: undefined });
        return [];
      }
      if (applied.status !== "conflict") throw new Unable("The video could not be saved, so nothing changed. Try again.");
      // Automatic production stored something meanwhile: the same changes, worked into the video as it is now.
      await new Promise((resolve) => setTimeout(resolve, COMMIT_WAIT_MS));
    }
    throw new Unable("Automatic production kept changing the video. Try again when it is done.");
  }
}

/** A search, tried again while the library is busy with others. */
async function patient<T>(search: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await search();
    } catch (error) {
      if ((error as { code?: unknown })?.code !== "busy" || attempt >= COMMIT_TRIES || signal.aborted) throw error;
      await new Promise((resolve) => setTimeout(resolve, COMMIT_WAIT_MS * 2));
    }
  }
}

/** Finds film for every wish, a few at a time: the library answers only so many searches at once. A search that fails finds nothing, so the other changes are still made; when all fail, the person is told. */
async function filmFor(finder: Finder, wishes: readonly string[], signal: AbortSignal): Promise<FoundFilm[][]> {
  const found: FoundFilm[][] = wishes.map(() => []);
  let next = 0;
  let failed = 0;
  const search = async () => {
    for (let i = next++; i < wishes.length && !signal.aborted; i = next++) {
      try {
        found[i] = await patient(() => finder.film(wishes[i]), signal);
      } catch (error) {
        failed++;
        console.warn("[video assistant] a search of the footage failed", { name: (error as Error)?.name, code: (error as { code?: unknown })?.code });
      }
    }
  };
  await Promise.all(Array.from({ length: SEARCHES_AT_ONCE }, search));
  if (failed > 0 && failed === wishes.length && !signal.aborted) throw new Unable("The footage could not be searched just now, and nothing changed. Try again in a moment.");
  return found;
}

/** The pace a new line's planned length is counted at until its narration is made. */
const WPM = 150;

const sentence = (problem: string): string => {
  const text = problem.replace(/^[a-z_]+: /, "");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Why a change waits for the person's yes, or null when it does not. */
function askFirst(draft: Draft, narration: AssistantTurn["narration"], left: number): string | null {
  const byHand = handmade(draft);
  const why: string[] = [];
  if (byHand.length > 0) why.push(`${byHand.length === 1 ? `You edited “${byHand[0].scene.title}” by hand` : `You edited ${byHand.length} of these scenes by hand`}. To do this, ${byHand.length === 1 ? "it is" : "they are"} made again and those edits are lost.`);
  const before = draft.doc.storyboard?.structure?.direction;
  if (!before && draft.structure?.direction) why.push("This video was made before film sound, dialogue captions and endings could be set. Doing this cuts the whole video again the newer way. The words and the voice stay, except where the changes listed say otherwise.");
  if (narration) {
    const said = `${narration.scenes === 1 ? "One scene is" : `${narration.scenes} scenes are`} spoken again, about ${narration.characters.toLocaleString("en-US")} characters${narration.paid ? " of your narration plan" : ""}`;
    if (narration.characters > left) why.push(`${said}, and ${Math.max(0, left).toLocaleString("en-US")} are left in this video's narration budget. What does not fit stays silent until you raise it.`);
    else if (narration.paid && (narration.characters > FREELY.characters || narration.scenes > FREELY.scenes)) why.push(`${said}.`);
  }
  return why.length > 0 ? why.join(" ") : null;
}

/** What the change does to the video's length, said only when it ends up outside what was asked for and further from it than it was. */
function lengthNote(draft: Draft): string | null {
  const { doc } = draft;
  const { fps } = doc.format;
  const clips = doc.timeline.tracks.flatMap((t): Clip[] => t.clips);
  const now = (Math.max(0, ...clips.map((c) => c.start + c.duration)) / fps) * 1000;
  if (now === 0) return null;
  const changed = changedScenes(draft);
  const planned = (scenes: Production["storyboard"], sections: Draft["sections"], only: (id: string) => boolean) => {
    const lines = linesOf(sections);
    return (scenes?.scenes ?? []).filter((s) => only(s.id)).reduce((sum, s) => {
      const said = s.scriptLineIds.reduce((n, id) => n + (lines.get(id) ? (lines.get(id)!.estimatedMs ?? speechMs(lines.get(id)!.text, WPM)) : 0), 0);
      const room = s.scriptLineIds.some((id) => lines.get(id)?.spoken) ? (s.cut?.room?.beforeMs ?? 500) + (s.cut?.room?.afterMs ?? 1_100) : 0;
      return sum + (s.cut?.moment && s.scriptLineIds.length === 0 ? (s.cut.moment.outUs - s.cut.moment.inUs) / 1000 : said + room + (s.cut?.pauses ?? []).reduce((n, p) => n + p.ms, 0));
    }, 0);
  };
  const stored = new Set((doc.storyboard?.scenes ?? []).map((s) => s.id));
  const before = planned(doc.storyboard, doc.script?.sections ?? [], (id) => changed.has(id)) + (doc.storyboard?.structure?.direction?.ending?.holdMs ?? 0);
  const after = planned({ ...doc.storyboard!, scenes: draft.scenes }, draft.sections, (id) => changed.has(id) || !stored.has(id)) + (draft.structure?.direction?.ending?.holdMs ?? 0);
  const then = now + after - before;
  const { min, max } = doc.brief.targetDurationMs;
  const away = (ms: number) => Math.max(0, min - ms, ms - max);
  if (away(then) <= away(now) || away(then) <= (then < min ? min : max) * LENGTH_TOLERANCE) return null;
  const time = (ms: number) => `${Math.floor(Math.round(ms / 1000) / 60)}:${String(Math.round(ms / 1000) % 60).padStart(2, "0")}`;
  return `The video comes to about ${time(then)}, ${then < min ? "shorter" : "longer"} than the ${min === max ? time(min) : `${time(min)} to ${time(max)}`} it was asked to be`;
}

