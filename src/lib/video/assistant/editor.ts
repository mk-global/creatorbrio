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
 * - A review of the whole video (#557) is one more message, answered with
 *   improvements instead of changes: each is worked out and tried when it is
 *   proposed, and made later, alone or with others, by the same way in. The
 *   video as it was is kept by name before any is made.
 */
import { mutateData, readDataSafe } from "@/lib/data";
import { applyChangeSet, changedSceneIds, heldBy, keptLabel, personsEditsLost, picturesKept, type HistoryStep, type ProductionOp } from "@/lib/video/production/changes";
import type { ProductionStore } from "@/lib/video/production/store";
import type { ClipAnchor } from "@/types/picture";
import type { Clip, PlannedGraphic, Production } from "@/types/production";
import type { SourceLibrary } from "@/types/source-library";
import type { TakeWords } from "@/lib/video/production/narration";
import type { FilmHearing, HeardFilm } from "@/lib/video/media/film-hearing";
import { momentOf } from "../autopilot/scene-cut";
import type { MediaUnderstanding } from "@/types/understanding";
import type { AutopilotController } from "../autopilot/controller";
import type { RunRecord } from "../autopilot/types";
import { narratedWords } from "../autopilot/narration";
import { lengthsAllowed, madeTo } from "../autopilot/narration-length";
import { speechMs } from "../autopilot/scene-length";
import { DEFAULT_NARRATION_MODELS, narrationCapabilities } from "../narration/config";
import { stepLabel } from "../studio/history-labels";
import { jsonObject, clean } from "../library/understanding/answer";
import { claudeUnderstandingCaller, type ContentBlock, type UnderstandingCaller, type UnderstandingOutcome, type UnderstandingRequest } from "../library/understanding/caller";
import { FIND_MOST_USD } from "../library/understanding/find";
import { sceneAt, sceneRanges } from "../studio/story";
import { MAX_CHANGES, narrationFor, readChange, work, type Change, type Finder, type FoundFilm, type MusicFile, type Picks, type Refs } from "./changes";
import { musicByHand } from "@/lib/video/studio/media-placement";
import { aboutOf, clipInWords, clock, digest, filmShown, neverWrittenOver, refsOf } from "./digest";
import { deliveredFacts, type Delivered } from "./delivered";
import { changesGone, oftenCorrected, type Correction } from "./lasted";
import { changedScenes, draftOf, draftOps, flat, handmade, keptByHand, linesOf, relaid, titleOf, typedLines, typedLost, typedTitles, type Draft } from "./draft";
import { measuresOf } from "./measures";
import { ASSISTANT_PROMPT, PICK_PROMPT, repairInput, DIRECT_ASK, DIRECT_PROMPT, DIRECTS_WITH, REVIEW_ASK, REVIEW_PICK_PROMPT, REVIEW_PROMPT, REVIEW_PROMPT_BEFORE, reviewRepairInput, REVIEW_PROMPT_DIRECTED, WATCHED_REVIEW_PROMPT, WATCHED_REVIEW_PROMPT_BEFORE, WATCHED_REVIEW_PROMPT_DIRECTED } from "./prompt";
import { ASSISTANT_LIMITS, ASSISTANT_MODEL, DIRECT_CAP_USD, REVIEW_CAP_USD, REVIEW_LIMITS, REVIEW_TIMEOUT_MS, WATCH_CAP_USD, type LookLimits, type AssistantContext, type DraftReview, type ReviewIdea, type AssistantTurn, type AssistantView, type WorkStage } from "./types";
import { replacedBy, unchanged } from "./unchanged";
import { creativeLibraryOf, libraryInWords, type CreativeLibrary } from "./looks";
import { findPlacesFor, placesShown, placesWanted, PLACES_PROMPT, type FrameReader, type Looked } from "./places";

export { ASSISTANT_MODEL };
export const ASSISTANT_EFFORT = "low";
/** How many of the creator's pieces of music the model is told of. */
const MUSIC_READ = 20;
const CAP_USD = 1;
const TIMEOUT_MS = 240_000;
/** A review reads the whole video and thinks longer than a request about one place (#557). */
const REVIEW_CALL = { effort: "high", capUsd: REVIEW_CAP_USD, timeoutMs: REVIEW_TIMEOUT_MS } as const;
/** What is still wrong with a draft, told in at most this many sentences. */
const OPEN_TOLD = 6;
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
  refs: { scenes: Array<[string, string]>; lines: Array<[string, string]>; clips: Array<[string, string]>; music?: Array<[string, MusicFile]>; graphics?: Array<[string, string]>; shots?: Array<[string, ClipAnchor]>; treatments?: Array<[string, string]> };
  /** The scenes edited by hand when the question was put: a yes is to these being made again, and to no others. */
  byHand: string[];
  /** What each change would replace as it was when it was thought of, so a yes never puts it over newer work. */
  was: Array<string | null>;
  /** What was already known not to be possible, told again with what is done. */
  missed: string[];
  /** The words highlighted when it was asked. */
  words?: string;
  /** The idea of a review each change belongs to (#557). */
  owners?: string[];
}
/** What a review's ideas are made of. `was` is what each change would replace as the review saw it, so none is put over newer work. */
interface ReviewWork {
  refs: Proposal["refs"];
  /** `asks`: making it alone would wait for the creator's yes, so it is never made without them. */
  ideas: Array<{ id: string; changes: Change[]; picks: Array<[number, FoundFilm]>; was: Array<string | null>; asks?: true }>;
}

/** A finished draft automatic production asks to have watched and improved (#584), or a finished cut to have directed (#615). */
export interface DraftLook {
  /** The finished video; null when there is none yet, and the cut is directed from what is written of it. */
  file: string | null;
  /** The revision of the production it was made from. */
  revision: number;
  /** Its narration costs nothing to make again. */
  free: boolean;
  /** Another voice speaks it for now; the video's own, which is paid for, is made once it is finished. */
  standIn?: boolean;
  /** Only what would lose a viewer is changed: the video is finished otherwise. */
  seriousOnly: boolean;
  /** Lines the creator brought back after a correction (#594), by id: kept as words of their own. */
  keep: ReadonlySet<string>;
  /** What automatic production's reviews corrected since the script was written, so a wording that did not last is not asked for again (#603). */
  corrections?: readonly Correction[];
  /** How long its reading of the pictures may take, for as many as this video is shown in (#603); absent, as long as for a video of the usual length. What it may cost is the same for every video. */
  limits?: LookLimits;
  /** Stores the improvements as automatic production's own; a conflict when the video changed meanwhile. `scenes` are those they change. */
  commit(change: { id: string; baseRevision: number; summary: string; ops: ProductionOp[]; scenes: string[] }): Promise<"applied" | "conflict" | "refused">;
}
type StoredTurn = AssistantTurn & {
  pid: number;
  proposal?: Proposal;
  costUsd?: number;
  work?: ReviewWork;
  /** The review and its ideas this turn makes (#557). */
  from?: { turnId: string; ideas: string[] };
  /** Which of what a look says is still open was measured on the finished file after it (#603). */
  measured?: string[];
};
/** What a look at a draft may still spend (#584): a call or a search begins only when the most it may cost is left. */
interface Allowance {
  usd: number;
  /** Every call so far said what it cost; one that did not counts as the most it may. */
  known: boolean;
  /** Claude could not be started for the last call, or the person's plan did not carry it. */
  refused: boolean;
}
interface Stored {
  turns: StoredTurn[];
}

const fileOf = (productionId: string) => `video-assistant/${productionId}.json`;
/** A turn without what only the server keeps of it. */
function viewOf(stored: StoredTurn, all: readonly StoredTurn[] = []): AssistantTurn {
  const turn: Partial<StoredTurn> = { ...stored };
  delete turn.pid;
  delete turn.proposal;
  delete turn.costUsd;
  delete turn.work;
  delete turn.from;
  delete turn.measured;
  if (turn.review) {
    const made = new Set(all.flatMap((t) => (t.from?.turnId === stored.id && t.state === "changed" && !t.undone ? t.from.ideas : [])));
    turn.review = { ...turn.review, ideas: turn.review.ideas.map((i) => ({ ...i, made: made.has(i.id) })) };
  }
  return turn as AssistantTurn;
}
const titleIn = (review: StoredTurn, ideaId: string) => review.review?.ideas.find((i) => i.id === ideaId)?.title ?? "One improvement";
const refsIn = (stored: Proposal["refs"]): Refs => ({ scenes: new Map(stored.scenes), lines: new Map(stored.lines), clips: new Map(stored.clips), music: new Map(stored.music ?? []), graphics: new Map(stored.graphics ?? []), shots: new Map(stored.shots ?? []), treatments: new Map(stored.treatments ?? []) });
const refsOut = (refs: Refs): Proposal["refs"] => ({ scenes: [...refs.scenes], lines: [...refs.lines], clips: [...refs.clips], music: [...refs.music], graphics: [...(refs.graphics ?? [])], shots: [...(refs.shots ?? [])], treatments: [...(refs.treatments ?? [])] });
const UNDO = /^(please\s+)?((undo|revert)(\s+(that|it|this))?|take(\s+(that|it|this))?\s+back)(\s+(that|it|this|the|my|your|last|change|edit|previous))*(,?\s*please)?[.!]?$/i;
/** The assistant's own change is meant, not whatever was done last. */
const YOURS = /\byour\b/i;
const NOT_LAST = "The video changed since, so this cannot be taken back by itself. Use Undo above to step back.";
/** Why a step was not taken back. */
const STEP_REFUSED = { not_last: NOT_LAST, failed: "The last change could not be taken back just now. Use Undo above." } as const;
const NOT_FOLLOWED = "Automatic production is stopped for this video, so a change would not reach the picture or the sound. Press Resume above, then";

export class AssistantRefused extends Error {
  constructor(
    readonly code: "busy" | "not_found" | "nothing_to_decide" | "not_undoable" | "not_following" | "no_video",
    message: string
  ) {
    super(message);
  }
}
/**
 * Says of each turn whether its change is in the video, as the video's history has it: Undo and Redo above the player move
 * it too, and going back to the version before a turn takes away what came after it, until that step is undone. True when
 * a turn changed. A change the history no longer reaches stays as it was last known.
 */
function setUndone(turns: readonly StoredTurn[], history: { undo: ReadonlyArray<{ label: string; changeSetIds: string[] }>; redo: ReadonlyArray<{ changeSetIds: string[] }> }): boolean {
  const wentBackTo = new Map(turns.map((t) => [`Restore ${keptLabel(t.id)}`, t.changeSetId]));
  const before = new Map<string, ReadonlySet<string>>();
  let there: ReadonlySet<string> = new Set();
  for (const step of history.undo) {
    const to = wentBackTo.get(step.label);
    for (const id of step.changeSetIds) before.set(id, there);
    there = to === undefined ? new Set([...there, ...step.changeSetIds]) : (before.get(to ?? "") ?? new Set());
  }
  const back = new Set(history.redo.flatMap((s) => s.changeSetIds));
  let changed = false;
  for (const t of turns) {
    if (!t.changeSetId || (!before.has(t.changeSetId) && !back.has(t.changeSetId))) continue;
    const undone = !there.has(t.changeSetId);
    if (undone === (t.undone === true)) continue;
    if (undone) t.undone = true;
    else delete t.undone;
    changed = true;
  }
  return changed;
}

/** The change sets that are the assistant's own. */
const ownChanges = (turns: readonly StoredTurn[]): Set<string> => new Set(turns.flatMap((t) => t.changeSetId ?? []));
/** Those whose words are not the creator's: every one of them where the creator asks, and only automatic production's in a look nobody asked for (#584). */
const notTheirs = (turns: readonly StoredTurn[], turn: StoredTurn): Set<string> => ownChanges(turn.automatic ? turns.filter((t) => t.automatic) : turns);

/** A turn that came to nothing. */
const UNDONE = { state: "failed", stage: null, changeSetId: null, changes: [], missed: [], narration: null, lesson: null, proposal: undefined, kept: undefined, from: undefined } as const;

/** A review's changes without some of its ideas, and which those are: an idea is made whole or left out whole. */
type OfReview = Asked & { owners: string[] };
function without(asked: OfReview, out: (i: number) => boolean): { live: OfReview; left: string[] } {
  const left = new Set(asked.owners.filter((_, i) => out(i)));
  const at = asked.changes.flatMap((_, i) => (left.has(asked.owners[i]) ? [] : [i]));
  const picks = new Map(at.flatMap((from, to): Array<[number, FoundFilm]> => (asked.picks.has(from) ? [[to, asked.picks.get(from)!]] : [])));
  return { live: { ...asked, picks, changes: at.map((i) => asked.changes[i]), was: at.map((i) => asked.was[i]), owners: at.map((i) => asked.owners[i]) }, left: [...left] };
}

/** What a change puts something in the place of: two ideas that do so for the same thing cannot both be made. Null for one that only adds. */
function placeOf(change: Change): string | null {
  if (change.do === "add_line" || change.do === "moment" || change.do === "quote") return null;
  if (change.do === "adjust" || change.do === "remove_treatment") return `treatment ${change.treatment}`;
  if (change.do === "transition") return `transition ${change.into}`;
  if (change.do === "effect") return `effect ${change.over} ${change.look}`;
  if ("line" in change) return `${change.do === "remove_line" ? "rewrite" : change.do === "card" || change.do === "plain_picture" ? "footage" : change.do} ${change.line}`;
  return `${change.do} ${"clip" in change ? change.clip : "graphic" in change ? change.graphic : "scene" in change ? change.scene : ""}`;
}

/** The scene a motion graphic of the plan lies in. */
const graphicScene = (doc: Production, id: string | undefined): string | undefined => doc.timeline.tracks.flatMap((t): Clip[] => t.clips).find((c) => c.id === id)?.sceneId;

/** The plan's motion graphics a person gave other words, another look or another place, and that a draft would take away (#627). */
const personsGraphicsLost = (doc: Production, draft: Draft): PlannedGraphic[] =>
  (doc.storyboard?.structure?.graphics ?? []).filter((g) => g.changed && !g.removed && !draft.structure?.graphics?.some((d) => d.id === g.id && !d.removed));

/** A change as the model wrote it, short enough to point at it. */
const told = (change: Change): string => `${change.do}${"line" in change ? ` ${change.line}` : "scene" in change && change.scene ? ` ${change.scene}` : ""}`;

/** Whether two changes set the same thing, so the second leaves nothing of the first, there or in one scene of it. */
function sameThing(a: Change, b: Change): boolean {
  if (placeOf(b) !== null && placeOf(a) === placeOf(b)) return true;
  // The level of the voice and the captions are each scene's own, also when they are set for all of them.
  if ((a.do === "voice" || a.do === "captions") && a.do === b.do) return a.scene === null || b.scene === null;
  // New words may bring a tone of their own.
  return a.do === "tone" && b.do === "rewrite" && b.tone !== null && a.line === b.line;
}

/** Whether a change replaces what an earlier idea does. */
const taken = ({ changes, owners }: OfReview) => (i: number): boolean => changes.some((c, k) => k < i && owners[k] !== owners[i] && sameThing(c, changes[i]));

/** Whether the video's voice says a line in a tone; a video whose voice is not chosen yet may get one that does. */
function saysTones({ voice }: Production): boolean {
  if (!voice) return true;
  const engine = voice.engine ?? "elevenlabs";
  return narrationCapabilities(engine, voice.model ?? DEFAULT_NARRATION_MODELS[engine]).tone;
}

/** Told to the person as the answer; nothing changed. */
class Unable extends Error {}

export interface AssistantDeps {
  store: Pick<ProductionStore, "load" | "apply" | "undo" | "label" | "restoreLabel">;
  autopilot: Pick<AutopilotController, "status" | "notify" | "acceptLength">;
  /** Whether automatic production follows an edit in this state. */
  follows(state: string): boolean;
  understood(mediaIds: readonly string[]): Promise<MediaUnderstanding[]>;
  /** What looks through the video's own source, made when a change first needs it; null for a video without one. */
  finder(run: { productionId: string; collectionId: string; mediaIds: string[] | null; canvas: { width: number; height: number }; craft?: true }): Finder;
  /** The creator's own music that can be used, the newest first (#559). */
  music(): Promise<MusicFile[]>;
  /** The library a video is made from, to read what its film says (#603); null when it cannot be read. */
  library?(run: { productionId: string; collectionId: string; mediaIds: string[] | null; craft?: true }): Promise<SourceLibrary | null>;
  /** The words of the narrator's takes, by media id. */
  takes?(doc: Production): Promise<TakeWords>;
  /** What is heard in a stretch of film, where this computer can tell. */
  hearing?: Pick<FilmHearing, "heard" | "cues">;
  /** How loud a finished video is, in dB, one number for every `everyS` seconds. */
  loudness?(file: string, signal: AbortSignal): Promise<{ db: number[]; everyS: number }>;
  /** What can be put on the picture, and the editing techniques the library knows (#615). */
  creative?(): Promise<CreativeLibrary>;
  /** One picture of a film, to find something in it (#615). */
  frame?: FrameReader;
  /** A finished video as pictures and sound levels (#584). */
  watch(file: string, signal: AbortSignal): Promise<ContentBlock[]>;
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
  words?: string;
  /** The scene the creator was at, or whose clip they had selected. */
  at?: string | null;
  /** The idea of a review each change belongs to (#557). */
  owners?: string[];
}

interface Made {
  draft: Draft;
  ops: ProductionOp[];
  changes: string[];
  problems: string[];
  /** The clips placed by hand outside the scenes that have nowhere to go when the scenes move. */
  blocked: Clip[];
  failed: number[];
  idle: Array<{ at: number; said: string }>;
  undone: Array<{ by: number; of: number }>;
}

/** Which changes of a review's ideas go because they do not fit with the others: those that cannot be made, and else the first that takes away what another idea is made on. */
function misfits({ owners }: OfReview, { failed, undone }: Made): number[] {
  if (failed.length > 0) return failed;
  const over = undone.filter(({ by, of }) => owners[by] !== owners[of]).map(({ by }) => by);
  return over.length > 0 ? [Math.min(...over)] : [];
}

export class VideoAssistant {
  private readonly working = new Map<string, AbortController>();
  /** What the look being made of each video may still spend. */
  private readonly allowances = new Map<string, Allowance>();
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
    if (loaded.status !== "ok") return { turns: turns.map((t) => viewOf(t, turns)), undoable: null };
    if (setUndone(structuredClone(turns), loaded.state.history)) {
      await this.edit(productionId, (stored) => {
        setUndone(stored.turns, loaded.state.history);
        turns.splice(0, turns.length, ...stored.turns);
      });
    }
    return { turns: turns.map((t) => viewOf(t, turns)), undoable: this.undoable(loaded.state.history.undo.at(-1), turns) };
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
  ask(productionId: string, asked: string, context: AssistantContext): Promise<AssistantTurn> {
    return this.open(productionId, asked, context, (turn, signal) => this.answer(productionId, turn, context, signal));
  }

  /** Reviews the whole video (#557), and with `improve` makes what it proposes at once. */
  review(productionId: string, improve: boolean): Promise<AssistantTurn> {
    return this.open(productionId, improve ? "Review my video and improve it" : "Review my video", {}, async (turn, signal) => {
      if (improve) await this.ready(productionId);
      await this.update(productionId, turn.id, { stage: "reviewing" });
      const ideas = await this.lookOver(productionId, turn, improve, signal);
      if (improve && ideas.length > 0) await this.makeIdeas(productionId, turn, turn, ideas, signal);
    });
  }

  /**
   * Watches a finished draft and makes what it finds worth making (#584). Automatic production waits for it and stores the
   * change as its own; the conversation shows it as any review, and the video as it was is kept by name. Never asks: what
   * would need the creator's yes stays a proposal.
   */
  async improveDraft(productionId: string, look: DraftLook, signal: AbortSignal): Promise<DraftReview> {
    const review: DraftReview = { failed: null, stopped: false, changed: [], open: [], costUsd: 0 };
    let stopped = false;
    const allowance: Allowance = { usd: look.file === null ? DIRECT_CAP_USD : WATCH_CAP_USD, known: true, refused: false };
    const changedSince = async () => (await this.read(productionId)).doc.revision !== look.revision;
    const work = async (turn: StoredTurn, own: AbortSignal) => {
      this.allowances.set(productionId, allowance);
      try {
        await this.update(productionId, turn.id, { stage: look.file === null ? "directing" : "watching" });
        const sheets = look.file === null ? null : await this.deps.watch(look.file, own);
        if (await changedSince()) {
          review.uncounted = "outdated";
          throw new Unable("The video was changed before I looked at it, so I look once it is made again.");
        }
        await this.lookOver(productionId, turn, true, own, sheets, look);
        const ideas = turn.review?.ideas ?? [];
        const waits = new Set((turn.work?.ideas ?? []).flatMap((i) => (i.asks ? [i.id] : [])));
        const chosen = ideas.filter((i) => !waits.has(i.id) && (look.free || !i.narration) && (!look.seriousOnly || i.serious));
        if (chosen.length > 0) {
          await this.makeIdeas(productionId, turn, turn, chosen.map((i) => i.id), own, look).catch(async (error: unknown) => {
            if (own.aborted || !(error instanceof Unable)) throw error;
            // What was found stands, and can still be made by the creator.
            delete turn.from;
            await this.update(productionId, turn.id, { from: undefined, kept: undefined, changeSetId: null, state: "answered", stage: null, missed: [...turn.missed, error.message] });
          });
        } else await this.update(productionId, turn.id, { state: "answered", stage: null });
        const now = (await this.stored(productionId)).find((t) => t.id === turn.id);
        review.changed = now?.state === "changed" ? now.changes : [];
        const made = new Set(now?.state === "changed" ? now.from?.ideas : []);
        review.open = [...(turn.review?.open ?? []), ...ideas.filter((i) => i.serious && !made.has(i.id)).map((i) => i.problem)].slice(0, OPEN_TOLD);
      } catch (error) {
        stopped = own.aborted;
        review.failed = error instanceof Unable ? error.message : "the finished draft could not be read";
        if (allowance.refused) review.uncounted = "refused";
        throw error;
      } finally {
        this.allowances.delete(productionId);
        review.costUsd = allowance.known ? (turn.costUsd ?? 0) : null;
      }
    };
    let made: AbortController | undefined;
    for (;;) {
      // What the creator is having done is finished first; it may change the video.
      await this.idle(productionId, () => signal.aborted);
      if (signal.aborted) return { ...review, failed: "stopped" };
      try {
        if (await changedSince()) return { ...review, failed: "the video was changed since it was made", uncounted: "outdated" };
        await this.open(productionId, look.file === null ? "Direct the finished cut" : "Watch the finished draft and improve it", {}, work, true);
        made = this.working.get(productionId);
        break;
      } catch (error) {
        // The creator asked for something in the moment between.
        if (!(error instanceof AssistantRefused) || error.code !== "busy") return { ...review, failed: "the finished draft could not be read" };
      }
    }
    // Only the look itself: a request the creator makes right after it is theirs.
    const stop = () => made?.abort();
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    await this.idle(productionId, () => this.working.get(productionId) !== made).finally(() => signal.removeEventListener("abort", stop));
    return { ...review, stopped: stopped && !signal.aborted };
  }

  /** Tells, with the last look at the finished video, what was measured on the file since (#603); what is measured on a later file takes its place. */
  async measured(productionId: string, facts: readonly string[]): Promise<void> {
    await this.edit(productionId, ({ turns }) => {
      const look = turns.findLast((t) => t.automatic && t.review?.watched);
      if (!look?.review || (facts.length === 0 && !look.measured)) return;
      const found = (look.review.open ?? []).filter((o) => !look.measured?.includes(o));
      look.measured = facts.filter((f) => !found.includes(f));
      const open = [...found, ...look.measured];
      look.review = { ...look.review, open };
      if (open.length === 0) delete look.review.open;
    });
  }

  /** Makes some of a review's ideas, as one change. */
  async apply(productionId: string, reviewId: string, ideaIds: readonly string[]): Promise<AssistantTurn> {
    // The history says first which ideas are in the video now.
    await this.view(productionId);
    const { turns } = await readDataSafe<Stored>(fileOf(productionId), { turns: [] });
    const review = turns.find((t) => t.id === reviewId);
    const shown = review ? (viewOf(review, turns).review?.ideas ?? []) : [];
    const chosen = shown.filter((i) => ideaIds.includes(i.id) && !i.made);
    if (!review || chosen.length === 0) throw new AssistantRefused("nothing_to_decide", "These improvements are not waiting to be made.");
    const asked = chosen.length === 1 ? `Make this improvement: ${chosen[0].title}` : `Make ${chosen.length} improvements`;
    return this.open(productionId, asked, {}, async (turn, signal) => {
      await this.ready(productionId);
      await this.makeIdeas(productionId, turn, review, chosen.map((i) => i.id), signal);
    });
  }

  /** Goes back to the video as it was before a turn made a review's ideas, whatever was changed since. One step, which can itself be undone. */
  async goBack(productionId: string, turnId: string): Promise<void> {
    const { turns } = await readDataSafe<Stored>(fileOf(productionId), { turns: [] });
    if (!turns.find((t) => t.id === turnId)?.kept) throw new AssistantRefused("not_undoable", "No earlier version of the video was kept for this.");
    if (this.working.has(productionId)) throw new AssistantRefused("busy", "The last request is still being worked on.");
    await this.stepped(productionId, () => this.deps.store.restoreLabel(productionId, keptLabel(turnId), { changeSetId: this.deps.newId("cs"), at: this.deps.now() }), "The earlier version could not be brought back. Use Undo above to step back.");
    await this.edit(productionId, (stored) => {
      const from = stored.turns.findIndex((t) => t.id === turnId);
      for (const t of stored.turns.slice(from)) if (t.changeSetId) t.undone = true;
    });
  }

  private async open(productionId: string, asked: string, context: AssistantContext, work: (turn: StoredTurn, signal: AbortSignal) => Promise<void>, automatic = false): Promise<AssistantTurn> {
    const controller = this.begin(productionId);
    try {
      const { doc, history } = await this.read(productionId);
      const turn: StoredTurn = { id: this.deps.newId("turn"), at: this.deps.now(), asked, about: aboutOf(doc, context), state: "working", stage: "reading", reply: null, changes: [], missed: [], narration: null, asks: null, lesson: null, changeSetId: null, error: null, ...(automatic ? { automatic: true as const } : {}), pid: process.pid };
      await this.edit(productionId, (stored) => {
        setUndone(stored.turns, history);
        // What waited for a yes is answered by whatever is said next.
        if (!automatic) for (const t of stored.turns) if (t.state === "asking") Object.assign(t, { state: "declined", proposal: undefined });
        stored.turns = [...stored.turns, turn].slice(-ASSISTANT_LIMITS.turns);
      });
      void this.run(productionId, turn, controller, () => work(turn, controller.signal));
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
      const refs = refsIn(proposal.refs);
      await this.update(productionId, turnId, { state: "working", stage: "changing", pid: process.pid });
      void this.run(productionId, turn, controller, () => this.change(productionId, turn, { changes: proposal.changes, picks: new Map(proposal.picks), refs, was: proposal.was, reply: turn.reply ?? "", lesson: turn.lesson, words: proposal.words, ...(proposal.owners ? { owners: proposal.owners } : {}) }, new Set(proposal.byHand), controller.signal, proposal.missed).then(() => undefined));
    } catch (error) {
      this.working.delete(productionId);
      throw error;
    }
  }

  /** Takes back a turn's change while it is the last step. */
  async undo(productionId: string, turnId: string): Promise<void> {
    const own = (await this.stored(productionId)).find((t) => t.id === turnId)?.changeSetId;
    const step = own ? await this.stepBack(productionId, (last) => last.changeSetIds.includes(own)) : "not_last";
    if (typeof step === "string") throw new AssistantRefused("not_undoable", STEP_REFUSED[step]);
    await this.update(productionId, turnId, { undone: true });
  }

  /** What the creator said to the lesson a turn offered, so it is not offered again. */
  async lessonAnswered(productionId: string, turnId: string, answer: "kept" | "left"): Promise<void> {
    if (!(await this.stored(productionId)).some((t) => t.id === turnId)) throw new AssistantRefused("nothing_to_decide", "This request offered no lesson.");
    await this.update(productionId, turnId, { lessonAnswer: answer });
  }

  /** Stops the request being worked on; a change already made stays. */
  stop(productionId: string): void {
    this.working.get(productionId)?.abort();
  }

  /** Resolves when nothing is being worked on for the video, or no longer waited for. */
  async idle(productionId: string, given: () => boolean = () => false): Promise<void> {
    while (this.working.has(productionId) && !given()) await new Promise((resolve) => setTimeout(resolve, 5));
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

  private async stored(productionId: string): Promise<StoredTurn[]> {
    return (await readDataSafe<Stored>(fileOf(productionId), { turns: [] })).turns;
  }

  /**
   * Takes back the last step while it is the one meant, and returns it. What was read is what is undone: when something is
   * stored in between, the last step is looked at again, so an edit made meanwhile is never taken back in its place.
   */
  private async stepBack(productionId: string, meant: (last: HistoryStep) => boolean): Promise<HistoryStep | keyof typeof STEP_REFUSED> {
    for (let attempt = 0; attempt < COMMIT_TRIES; attempt++) {
      const { last, generation } = await this.read(productionId);
      if (!last || !meant(last)) return "not_last";
      const result = await this.deps.store.undo(productionId, { changeSetId: this.deps.newId("cs"), at: this.deps.now() }, { expectedGeneration: generation });
      if (result.status === "applied") {
        this.deps.autopilot.notify(productionId, "history");
        return last;
      }
      if (result.status !== "conflict" && result.status !== "generation_mismatch") break;
      await new Promise((resolve) => setTimeout(resolve, COMMIT_WAIT_MS));
    }
    return "failed";
  }

  /** A history command, tried again while automatic production is storing something. */
  private async stepped(productionId: string, command: () => ReturnType<ProductionStore["undo"]>, failed: string): Promise<void> {
    for (let attempt = 0; attempt < COMMIT_TRIES; attempt++) {
      const result = await command();
      if (result.status === "applied") return this.deps.autopilot.notify(productionId, "history");
      if (result.status !== "conflict") break;
      await new Promise((resolve) => setTimeout(resolve, COMMIT_WAIT_MS));
    }
    throw new AssistantRefused("not_undoable", failed);
  }

  private async answer(productionId: string, turn: StoredTurn, context: AssistantContext, signal: AbortSignal): Promise<void> {
    if (UNDO.test(turn.asked.trim())) return this.takeBack(productionId, turn, "Done, that is as it was before.", YOURS.test(turn.asked) ? "own" : "last");
    await this.ready(productionId);
    const { doc, refs, input } = await this.written(productionId, turn, context, false, null, signal);

    let ask = input;
    const looked: Looked = new Map();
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
      const undoes = list.some((c) => (c as { do?: unknown } | null)?.do === "undo");
      if (undoes && list.length === 1) return this.takeBack(productionId, turn, reply, "own");
      if (question || list.length === 0) return this.update(productionId, turn.id, { state: "answered", stage: null, reply: question || reply || "I did not find anything to change for that.", lesson });
      const read = list.map((c) => ((c as { do?: unknown } | null)?.do === "undo" ? ({ ok: false, message: "undo: stands alone in its list; make the other changes without it, or undo by itself" } as const) : readChange(c)));
      const problems = read.flatMap((r) => (r.ok ? [] : [r.message]));
      const changes = read.flatMap((r) => (r.ok ? [r.change] : []));
      const giveUp = attempt >= REPAIRS;
      if (problems.length === 0 || giveUp) {
        const [picked] = await Promise.all([this.pick(productionId, turn, doc, changes, reply, signal), this.findPlaces(productionId, turn, doc, changes, refs, looked, signal)]);
        problems.push(...(await this.change(productionId, turn, { changes, picks: picked.picks, refs, was: changes.map((c) => replacedBy(doc, c, refs)), reply: picked.reply, lesson, words: context.words, at: sceneOf(doc, context) }, null, signal, giveUp ? problems : null)));
      }
      if (problems.length === 0 || giveUp) return;
      ask = repairInput(input, JSON.stringify({ reply, changes: list }), problems);
    }
  }

  /** Refuses while automatic production could not follow a change. */
  private async ready(productionId: string): Promise<void> {
    const { status } = await this.read(productionId);
    if (!this.deps.follows(status.run.state)) throw new Unable(`${NOT_FOLLOWED} ask again.`);
  }

  /** The video as the model reads it, with what its labels stand for. */
  private async written(productionId: string, turn: StoredTurn, context: AssistantContext, whole = false, look: DraftLook | null = null, signal: AbortSignal = new AbortController().signal) {
    const keep = look?.keep ?? new Set<string>();
    const { doc, status, history, last: step } = await this.read(productionId);
    const turns = await this.stored(productionId);
    const own = ownChanges(turns);
    const last = step && (step.changeSetIds.some((id) => own.has(id)) ? ("yours" as const) : step.runId !== null ? ("automatic" as const) : ("by hand" as const));
    // The piece the video has comes first, however many newer ones there are.
    const playing = doc.storyboard?.structure?.music?.mediaId;
    const music = [...(await this.deps.music().catch(() => []))].sort((a, b) => Number(b.mediaId === playing) - Number(a.mediaId === playing));
    // A look at a video started before #603 reads what it always read; whoever asks in the conversation reads what is true now.
    const facts = !turn.automatic || status.run.source?.craft === true;
    // Nor does one at a video that was not directed (#615) put anything on its picture.
    const treats = !turn.automatic || status.run.directs === true;
    const refs: Refs = { ...refsOf(doc, context, music.slice(0, MUSIC_READ)), ...(facts ? {} : { graphics: new Map() }), ...(treats ? {} : { shots: undefined, treatments: undefined }) };
    const used = [...new Set(filmShown(doc).map((r) => r.mediaId))];
    const watched = await this.deps.understood(used).catch(() => []);
    const theirs = notTheirs(turns, turn);
    const delivered = facts ? await this.delivered(doc, status, watched, look, signal) : null;
    const label = (lineId: string) => [...refs.lines].find(([, id]) => id === lineId)?.[0] ?? null;
    const gone = facts ? changesGone(doc, history.undo, turns, look?.corrections ?? [], label) : [];
    if (delivered && whole) delivered.counted.push(...oftenCorrected(doc, history.undo, turns, label));
    const creative = treats ? await this.creative() : null;
    const about = [whole ? "" : turn.asked, doc.brief.objective?.value ?? "", ...(doc.storyboard?.scenes ?? []).map((s) => s.title)].join(" ");
    const library = creative ? libraryInWords(creative, about, new Set((doc.timeline.picture ?? []).flatMap((e) => e.from?.id ?? []))) : null;
    const input = digest({ ...(library ? { library } : {}), ...(delivered ? { delivered } : {}), gone, doc: madeTo(doc, status.run), askedMs: doc.brief.targetDurationMs, context, refs, watched, turns: turns.filter((t) => t.id !== turn.id).map((t) => viewOf(t, turns)), findings: status.report?.findings ?? [], asked: look?.file === null ? DIRECT_ASK : whole ? REVIEW_ASK : turn.asked, footage: status.run.source !== undefined, tones: saysTones(doc), typed: new Set([...typedLines(doc, theirs), ...typedTitles(history.undo, theirs), ...keep]), last: whole ? null : last, ...(whole ? { measured: measuresOf(doc) } : {}) });
    return { doc, refs, input };
  }

  /** What can be put on the picture; the looks every library begins with when the person's own cannot be read. */
  private creative(): Promise<CreativeLibrary> {
    return (this.deps.creative?.() ?? Promise.resolve(creativeLibraryOf([]))).catch(() => creativeLibraryOf([]));
  }

  /** Finds in their shots what effects are to lie on, and notes it on the changes; one that is not found has no place. */
  private async findPlaces(productionId: string, turn: StoredTurn, doc: Production, changes: readonly Change[], refs: Refs, looked: Looked, signal: AbortSignal): Promise<void> {
    if (!changes.some((c) => (c.do === "effect" || c.do === "adjust") && c.at !== null)) return;
    await findPlacesFor(doc, placesWanted(doc, changes, refs, (await this.creative()).looks), looked, async (things) => {
      const shown = this.deps.frame ? await placesShown(doc, things, this.deps.frame, signal).catch(() => []) : [];
      return shown.length > 0 ? this.call(productionId, turn, "Find them.", signal, PLACES_PROMPT, { shown }).then((text) => jsonObject(text, "places")).catch((error: unknown) => {
        if (signal.aborted) throw error;
        return null;
      }) : null;
    });
  }

  /** What a viewer really gets of the plan (#603); null when nothing of it could be read, which never stops an answer. */
  private async delivered(doc: Production, { run, report }: NonNullable<Awaited<ReturnType<AssistantDeps["autopilot"]["status"]>>>, watched: readonly MediaUnderstanding[], look: DraftLook | null, signal: AbortSignal): Promise<Delivered | null> {
    try {
      const none = () => null;
      const { source } = run;
      const [library, takes, levels] = await Promise.all([
        source && this.deps.library ? this.deps.library({ productionId: doc.id, ...(source.craft ? { craft: true as const } : {}), collectionId: source.collectionId, mediaIds: source.mediaIds ?? null }).catch(none) : null,
        this.deps.takes?.(doc).catch(none) ?? null,
        look?.file && this.deps.loudness ? this.deps.loudness(look.file, signal).catch(none) : null,
      ]);
      const heard = new Map<string, HeardFilm>();
      for (const scene of doc.storyboard?.scenes ?? []) {
        const moment = momentOf(scene);
        const sound = moment && (await this.deps.hearing?.heard(moment, signal).catch(none));
        if (sound) heard.set(scene.id, sound);
      }
      return deliveredFacts({ doc, library, watched, takes: takes ?? new Map(), chosen: new Map((report?.footage ?? []).map((f) => [f.sceneId, f.lines])), heard, ...(levels ? { levels } : {}) });
    } catch (error) {
      console.warn("[video assistant] what the video delivers could not be read", { productionId: doc.id, name: (error as Error)?.name });
      return null;
    }
  }

  /** The review itself: ideas asked for, their pictures chosen, and each tried alone, so that only what can be made is proposed. */
  private async lookOver(productionId: string, turn: StoredTurn, improve: boolean, signal: AbortSignal, watched: ContentBlock[] | null = null, look: DraftLook | null = null): Promise<string[]> {
    const { doc, refs, input } = await this.written(productionId, turn, {}, true, look, signal);
    const { status, history } = await this.read(productionId);
    const own = notTheirs(await this.stored(productionId), turn);
    const theirs = new Set([...typedLines(doc, own), ...typedTitles(history.undo, own), ...(look?.keep ?? [])]);
    const directing = look?.file === null;
    const most = directing ? REVIEW_LIMITS.directed : watched ? REVIEW_LIMITS.watched : REVIEW_LIMITS.ideas;
    /** What was called serious when it was first said: a repair may leave that out. */
    const serious = new Set<string>();
    let open: string[] = [];
    const { source } = status.run;
    const prompts = !watched || status.run.directs ? { watched: WATCHED_REVIEW_PROMPT_DIRECTED, review: REVIEW_PROMPT_DIRECTED } : source?.craft === true ? { watched: WATCHED_REVIEW_PROMPT, review: REVIEW_PROMPT } : { watched: WATCHED_REVIEW_PROMPT_BEFORE, review: REVIEW_PROMPT_BEFORE };
    const finder = source ? this.deps.finder({ productionId, ...(source.craft ? { craft: true as const } : {}), collectionId: source.collectionId, mediaIds: source.mediaIds ?? null, canvas: doc.format }) : NO_FILM;
    const ideas: ReviewIdea[] = [];
    const kept: ReviewWork["ideas"] = [];
    let works = "";
    let ask = input;
    const looked: Looked = new Map();
    /** Ideas for the picture of a scene the creator holds, by title, as they are told of. */
    const left = new Map<string, string>();
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0 && (this.allowances.get(productionId)?.usd ?? CAP_USD) < CAP_USD) break;
      let said: string;
      try {
        // The pictures are shown once: a repair is about how a change is written.
        said = await this.call(productionId, turn, ask, signal, directing ? DIRECT_PROMPT : watched && attempt === 0 ? prompts.watched : prompts.review, attempt === 0 ? { ...REVIEW_CALL, ...(look?.limits ? { timeoutMs: look.limits.callMs } : {}), ...(watched ? { shown: watched } : {}) } : {});
      } catch (error) {
        // The ideas there are already stay when the rest could not be asked for again.
        if (signal.aborted || ideas.length === 0) throw error;
        break;
      }
      let answer: Record<string, unknown>;
      try {
        answer = jsonObject(said, "works");
      } catch {
        if (attempt > 0) break;
        throw new Unable("Claude's review could not be read. Try again.");
      }
      works ||= clean(answer.works, 500);
      if (watched && attempt === 0) open = (Array.isArray(answer.open) ? answer.open : []).map((o) => clean(o, 300)).filter((o) => o !== "").slice(0, OPEN_TOLD);
      const raw = (Array.isArray(answer.ideas) ? answer.ideas : []).slice(0, most - ideas.length).filter((i): i is Record<string, unknown> => typeof i === "object" && i !== null);
      const read = raw.map((idea) => {
        const list = (Array.isArray(idea.changes) ? idea.changes : []).slice(0, REVIEW_LIMITS.changes).map(readChange);
        return { title: clean(idea.title, 90), problem: clean(idea.problem, 500), fix: clean(idea.fix, 400), scene: typeof idea.scene === "string" ? (refs.scenes.get(idea.scene.trim()) ?? null) : null, changes: list.flatMap((r) => (r.ok ? [r.change] : [])), problems: [...(Array.isArray(idea.changes) && idea.changes.length > REVIEW_LIMITS.changes ? [`an idea has at most ${REVIEW_LIMITS.changes} changes, and this one has ${idea.changes.length}`] : []), ...list.flatMap((r) => (r.ok ? [] : [r.message]))] };
      });
      await this.findPlaces(productionId, turn, doc, read.flatMap((i) => i.changes), refs, looked, signal);
      const chosen = await this.chooseForReview(productionId, turn, doc, read, signal);
      const refused: Array<{ idea: unknown; why: string[] }> = [];
      for (const [i, idea] of read.entries()) {
        const { picks, fix } = chosen[i];
        if (watched && raw[i].serious === true) serious.add(idea.title);
        const made = await this.make(doc, idea.changes, picks, refs, finder, "all", status.run, true);
        const why = [...idea.problems, ...made.problems, ...made.idle.map(({ at }) => `${told(idea.changes[at])} leaves the video as it already is: leave it out, or ask for something a viewer would notice`)];
        if (made.blocked.length > 0) why.push(`${clipInWords(made.blocked[0])}, which the creator placed by hand, would then lie on something else on its track`);
        if (idea.title === "" || idea.problem === "") why.push("an idea has a title and a problem");
        if (directing) for (const c of idea.changes) if (!DIRECTS_WITH.has(c.do)) why.push(`${c.do} is not for a direction: the words and the narration stand`);
        // What a person placed is theirs to take away; a review clears only what nobody wrote.
        for (const c of idea.changes) if (c.do === "remove_clip" && !doc.timeline.tracks.some((t) => (t.clips as Clip[]).some((clip) => clip.id === refs.clips.get(c.clip) && neverWrittenOver(clip)))) why.push(`${c.clip} was placed by the creator, so it stays`);
        // Automatic production never changes the graphics of a scene the creator holds.
        if (look) for (const c of idea.changes) if (c.do === "graphic" && doc.storyboard!.scenes.some((s) => heldBy(doc, s) !== null && s.id === graphicScene(doc, refs.graphics?.get(c.graphic)))) why.push(`${c.graphic} lies in a scene the creator made or changed by hand, so it stays`);
        if (idea.changes.some((c) => c.do === "music") && musicByHand(doc)) why.push("the creator placed or changed the music by hand, so it stays");
        // Nor what the creator put on the picture. Tried below as theirs it would pass, and the whole look would then be refused as automatic production's (#615).
        if (look) for (const op of made.ops) if (op.op === "setPictureEdits") for (const kept of personsEditsLost(doc.timeline.picture ?? [], op.edits)) why.push(`it would change or take away ${[...(refs.treatments ?? [])].find(([, editId]) => editId === kept.id)?.[0] ?? kept.recipe.name}, which the creator made, so it stays`);
        if (look) for (const g of personsGraphicsLost(doc, made.draft)) why.push(`it would take away ${[...(refs.graphics ?? [])].find(([, id]) => id === g.id)?.[0] ?? "a motion graphic"}, which the creator changed, so it stays`);
        // Nor anything on the picture of a scene the creator holds (#626). Told to them too, because such a scene is often one they would like treated.
        const untouched = look ? made.ops.flatMap((op) => (op.op === "setPictureEdits" ? picturesKept(doc, doc, op.edits, "system") : [])) : [];
        for (const { scene, why: held } of untouched) why.push(`${(scene && [...refs.scenes].find(([, id]) => id === scene.id)?.[0]) ?? "a shot outside the scenes"} ${held}, so the transitions and effects on it stay as they are, also at its cuts to the scenes beside it: treat other shots, or leave it out`);
        if (untouched.length > 0 && idea.title !== "") left.set(idea.title, `“${idea.title}”, because ${untouched[0].scene ? `“${flat(untouched[0].scene.title)}”` : "a shot there"} ${untouched[0].why}`);
        // Nobody asked for this look (#584), so what the creator set for the whole channel stays.
        if (watched && idea.changes.some((c) => c.do === "episode_labels")) why.push("whether episodes are named on screen is the creator's to decide");
        if (why.length === 0 && made.ops.length === 0) why.push("its changes leave the video exactly as it is");
        if (why.length === 0) {
          const tried = applyChangeSet(doc, { id: this.deps.newId("cs"), baseRevision: doc.revision, at: this.deps.now(), by: "user", summary: "An idea", ops: made.ops });
          if (tried.status === "rejected") why.push(...tried.issues.slice(0, 3).map((x) => x.message));
        }
        if (why.length > 0) {
          refused.push({ idea: raw[i], why: why.map((w) => `"${idea.title}": ${w}`) });
          continue;
        }
        // One already there, sent again with those it was asked to put right.
        if (kept.some((k) => JSON.stringify(k.changes) === JSON.stringify(idea.changes))) continue;
        const id = `idea-${ideas.length + 1}`;
        ideas.push({ id, title: idea.title, sceneId: idea.scene, problem: idea.problem, fix: fix || idea.fix, changes: made.changes, narration: this.narrationOf(made.draft, status.run.budget.narrationCapCharacters ?? 0, look), ...(serious.has(idea.title) ? { serious: true as const } : {}), made: false });
        const asks = askFirst(made.draft, idea.changes.some((c) => c.do === "music") && musicByHand(doc), typedLost(made.draft, theirs, {}), null, 0) !== null;
        kept.push({ id, changes: idea.changes, picks: [...picks], was: idea.changes.map((c) => replacedBy(doc, c, refs)), ...(asks ? { asks: true as const } : {}) });
      }
      if (signal.aborted) throw new Unable("Stopped.");
      if (refused.length === 0) break;
      console.info("[video assistant] ideas that could not be made", { productionId, turnId: turn.id, attempt, ideas: refused.length });
      ask = reviewRepairInput(input, JSON.stringify({ ideas: refused.map((r) => r.idea) }), refused.flatMap((r) => r.why));
    }
    const reply = works || (ideas.length === 0 ? (directing ? "This cut needs nothing more on its picture." : "I found nothing that would clearly make this video better.") : "Here is what I would change.");
    // With its ideas to be made at once, the request is still being worked on.
    const next = improve && ideas.length > 0 ? ({ state: "working", stage: "changing" } as const) : ({ state: "answered", stage: null } as const);
    const missed = [...left].flatMap(([title, told]) => (ideas.some((i) => i.title === title) ? [] : [sentence(told)]));
    const found = { ...(missed.length > 0 ? { missed } : {}), reply, review: { works, ideas, ...(watched ? { watched: true as const } : {}), ...(open.length > 0 ? { open } : {}) }, work: { refs: refsOut(refs), ideas: kept } };
    await this.update(productionId, turn.id, { ...next, ...found });
    Object.assign(turn, found);
    return ideas.map((i) => i.id);
  }

  /** The pictures the ideas of a review ask for, all looked for and chosen at once, with each idea's fix told again as it then is. */
  private async chooseForReview(productionId: string, turn: StoredTurn, doc: Production, ideas: ReadonlyArray<{ title: string; problem: string; fix: string; changes: readonly Change[] }>, signal: AbortSignal): Promise<Array<{ picks: Picks; fix: string }>> {
    const out = ideas.map(() => ({ picks: new Map<number, FoundFilm>(), fix: "" }));
    const flat = ideas.flatMap((idea, i) => idea.changes.map((change, at) => ({ i, at, change })));
    // A search that fails costs only the ideas that needed it.
    const found = await this.search(productionId, turn, doc, flat.map((f) => f.change), signal).catch((error: unknown) => {
      if (signal.aborted) throw error;
      return null;
    });
    if (!found) return out;
    const asked = ideas.map((idea, i) => `IDEA ${i + 1}: ${idea.title}\n${idea.problem} ${idea.fix}`).filter((_, i) => found.wishes.some((w) => flat[w.at].i === i));
    const input = [...asked, ...found.wishes.map((w) => `${w.text.replace(/^WISH \d+/, (m) => `${m} (idea ${flat[w.at].i + 1})`)}`)].join("\n\n");
    const answer = await this.chosen(productionId, turn, input, signal, REVIEW_PICK_PROMPT, "picks");
    const fixes = (answer?.fixes ?? null) as Record<string, unknown> | null;
    for (const [place, film] of found.take(answer)) out[flat[place].i].picks.set(flat[place].at, film);
    for (const [i, o] of out.entries()) o.fix = clean(fixes && typeof fixes === "object" ? fixes[String(i + 1)] : "", 400);
    return out;
  }

  /** Makes ideas of a review in `turn`, which may be the review itself. */
  private async makeIdeas(productionId: string, turn: StoredTurn, review: StoredTurn, ids: readonly string[], signal: AbortSignal, look: DraftLook | null = null): Promise<void> {
    const ideas = (review.work?.ideas ?? []).filter((i) => ids.includes(i.id));
    const picks = new Map<number, FoundFilm>();
    let changes = 0;
    for (const idea of ideas) {
      for (const [at, film] of idea.picks) picks.set(changes + at, film);
      changes += idea.changes.length;
    }
    turn.from = { turnId: review.id, ideas: ideas.map((i) => i.id) };
    await this.update(productionId, turn.id, { from: turn.from, state: "working", stage: "changing" });
    const asked = { changes: ideas.flatMap((i) => i.changes), was: ideas.flatMap((i) => i.was), owners: ideas.flatMap((i) => i.changes.map(() => i.id)) };
    await this.change(productionId, turn, { ...asked, picks, refs: refsIn(review.work!.refs), reply: turn === review ? (turn.reply ?? "") : "", lesson: null }, null, signal, [], look);
  }

  /** Takes back the last change to the video, whoever made it, when the creator's own words ask for that; otherwise only the assistant's own, while it is the last. */
  private async takeBack(productionId: string, asked: StoredTurn, reply: string, whose: "own" | "last"): Promise<void> {
    const turnId = asked.id;
    const own = ownChanges((await this.stored(productionId)).filter((t) => !t.undone));
    const first = (await this.read(productionId)).last;
    if (!first) return this.update(productionId, turnId, { state: "answered", stage: null, reply: "There is nothing to take back." });
    const last = await this.stepBack(productionId, whose === "own" ? (step) => step.changeSetIds.some((id) => own.has(id)) : (step) => step.changeSetIds[0] === first.changeSetIds[0]);
    if (last === "failed") throw new Unable(STEP_REFUSED.failed);
    if (last === "not_last") return this.update(productionId, turnId, { state: "answered", stage: null, reply: NOT_LAST });
    await this.edit(productionId, (stored) => {
      for (const t of stored.turns) if (t.changeSetId && last.changeSetIds.includes(t.changeSetId)) t.undone = true;
      const turn = stored.turns.find((t) => t.id === turnId);
      // A step that is automatic production's alone holds no change of theirs, so it is not told as one.
      const automatic = last.runId !== null;
      if (turn) Object.assign(turn, { state: "changed", stage: null, reply: automatic ? "That took back only what automatic production did last. Say it again to take back the change before it." : reply || "Done, that is as it was before.", changes: [automatic ? "Took back what automatic production did last" : `Took back: ${stepLabel(last)}`] });
    });
  }

  /** Looks for the film the changes ask for, all at once, and has the editor choose from what is there, so what it says of it is true. */
  private async pick(productionId: string, turn: StoredTurn, doc: Production, changes: readonly Change[], reply: string, signal: AbortSignal): Promise<{ picks: Picks; reply: string }> {
    const found = await this.search(productionId, turn, doc, changes, signal);
    if (!found) return { picks: new Map(), reply };
    const input = [`THE CREATOR ASKED: ${turn.asked}`, `YOU DECIDED: ${reply}\n${JSON.stringify(changes)}`, ...found.wishes.map((w) => w.text)].join("\n\n");
    const answer = await this.chosen(productionId, turn, input, signal, PICK_PROMPT, "reply");
    return { picks: found.take(answer), reply: clean(answer?.reply, 700) || reply };
  }

  /** The answer about pictures, or null when it could not be had: then the search's own best is taken. */
  private chosen(productionId: string, turn: StoredTurn, input: string, signal: AbortSignal, prompt: string, first: string): Promise<Record<string, unknown> | null> {
    return this.call(productionId, turn, input, signal, prompt).then((said) => jsonObject(said, first)).catch((error: unknown) => {
      if (signal.aborted) throw error;
      return null;
    });
  }

  /** Looks for the film some changes ask for; null when none does or nothing is there. */
  private async search(productionId: string, turn: StoredTurn, doc: Production, changes: readonly Change[], signal: AbortSignal): Promise<{ wishes: Array<{ at: number; text: string }>; take(answer: Record<string, unknown> | null): Map<number, FoundFilm> } | null> {
    const wishes = changes.flatMap((change, at) => ("find" in change ? [{ at, change }] : []));
    const run = (await this.read(productionId)).status.run;
    if (wishes.length === 0 || !run.source) return null;
    await this.update(productionId, turn.id, { stage: "finding" });
    const finder = this.deps.finder({ productionId, ...(run.source.craft ? { craft: true as const } : {}), collectionId: run.source.collectionId, mediaIds: run.source.mediaIds ?? null, canvas: doc.format });
    const allowance = this.allowances.get(productionId);
    const found = await filmFor(finder, wishes.map(({ change }) => change.find), signal, allowance?.usd).finally(() => {
      const { usd, known } = finder.spent?.() ?? { usd: 0, known: true };
      if (allowance) Object.assign(allowance, { usd: allowance.usd - usd, known: allowance.known && known });
      return this.spent(productionId, turn, usd);
    });
    if (signal.aborted) throw new Unable("Stopped.");
    if (found.every((f) => f.length === 0)) return null;
    const lines = linesOf(doc.script?.sections ?? []);
    const refs = refsOf(doc, {});
    const shownAt = (film: FoundFilm): string => {
      const clip = doc.timeline.tracks.flatMap((t): Clip[] => t.clips).find((c) => (c.kind === "video" && c.source.mediaId === film.source.mediaId && film.atUs >= c.source.inUs && film.atUs <= c.source.outUs) || (c.kind === "still" && c.mediaId === film.source.mediaId && c.frameUs !== undefined && Math.abs(c.frameUs - film.atUs) < 1_000_000));
      return clip ? ` [the video shows this at ${clock(clip.start, doc)}]` : "";
    };
    return {
      wishes: wishes.map(({ at, change }, i) => ({ at, text: `WISH ${i + 1}: ${change.find}\n${"line" in change ? `Under the line: ${flat(lines.get(refs.lines.get(change.line) ?? "")?.text ?? "")}` : "To play by itself, with nobody speaking"}\n${found[i].map((f, n) => `${n + 1}. ${f.shows}${shownAt(f)}${f.why ? ` (${f.why})` : ""}`).join("\n") || "Nothing was found."}` })),
      take: (answer) => {
        const picks = new Map<number, FoundFilm>();
        const chosen = (answer?.picks ?? null) as Record<string, unknown> | null;
        wishes.forEach(({ at }, i) => {
          // Without an answer about them, the search's own best is taken.
          const n = chosen && typeof chosen === "object" ? chosen[String(i + 1)] : 1;
          const film = typeof n === "number" ? found[i][n - 1] : undefined;
          if (film) picks.set(at, film);
        });
        return picks;
      },
    };
  }

  private async spent(productionId: string, turn: StoredTurn, usd: number): Promise<void> {
    turn.costUsd = (turn.costUsd ?? 0) + usd;
    await this.update(productionId, turn.id, { costUsd: turn.costUsd });
  }

  private async call(productionId: string, turn: StoredTurn, input: string, signal: AbortSignal, system = ASSISTANT_PROMPT, { shown = [], ...more }: { effort?: string; capUsd?: number; timeoutMs?: number; shown?: ContentBlock[] } = {}): Promise<string> {
    const request = { system, content: [...shown, { type: "text" as const, text: input }], capUsd: CAP_USD, model: this.deps.model ?? ASSISTANT_MODEL, effort: this.deps.effort ?? ASSISTANT_EFFORT, timeoutMs: TIMEOUT_MS, ...more };
    const allowance = this.allowances.get(productionId);
    let made = await this.callOnce(productionId, turn, request, signal, allowance);
    // Nobody is there to ask again during a look for automatic production: a call that was cut off is made once more, from what is set aside for the look (#592).
    if (made.cutOff && allowance && allowance.usd >= request.capUsd && !signal.aborted) made = await this.callOnce(productionId, turn, request, signal, allowance);
    if (made.status === "succeeded") return String(made.output);
    if (signal.aborted) throw new Unable("Stopped.");
    throw new Unable(made.account ? `Nothing changed: ${made.account}.` : "Claude did not answer, and nothing changed. Check that Claude Code is signed in, then try again.");
  }

  /** Makes one call and counts what it cost. */
  private async callOnce(productionId: string, turn: StoredTurn, request: UnderstandingRequest, signal: AbortSignal, allowance: Allowance | undefined): Promise<UnderstandingOutcome> {
    const caller = this.deps.caller ?? claudeUnderstandingCaller();
    const { usd, known } = allowance ?? { usd: Infinity, known: true };
    if (usd < request.capUsd) throw new Unable("What was set aside for looking at this video is used up.");
    // Its whole cap until it says what it cost.
    if (allowance) Object.assign(allowance, { usd: usd - request.capUsd, known: false });
    const made = await caller(request, signal);
    if (allowance) Object.assign(allowance, { refused: made.account !== undefined || made.notStarted === true, ...(made.costUsd === null ? {} : { usd: usd - made.costUsd, known }) });
    await this.spent(productionId, turn, made.costUsd ?? 0);
    return made;
  }

  /** What a change has narrated again; null when nothing, or when the video has no narration. */
  private narrationOf(draft: Draft, capCharacters: number, look: DraftLook | null): AssistantTurn["narration"] {
    const speech = narrationFor(draft);
    if (speech.characters === 0 || capCharacters <= 0) return null;
    const said = { characters: speech.characters, scenes: speech.scenes.length };
    return look?.standIn ? { ...said, paid: false, standIn: true } : { ...said, paid: (draft.doc.voice?.engine ?? "elevenlabs") !== "local" };
  }

  /** Works the changes into the plan as it is now. */
  private async make(doc: Production, changes: readonly Change[], picks: Picks, refs: Refs, finder: Finder, agreed: ReadonlySet<string> | "all" | null, run: Pick<RunRecord, "source" | "choosesGraphics">, review: boolean): Promise<Made> {
    const draft = draftOf(doc);
    const { looks } = await this.creative();
    const worked = await work(draft, changes, refs, picks, finder, { newId: this.deps.newId, usedFilm: filmShown(doc), speechMs: (text) => speechMs(text, WPM), tones: saysTones(doc), momentSound: run.source?.craft === true, review, looks, graphics: run.choosesGraphics === true });
    const replace = new Set(handmade(draft).map((h) => h.scene.id).filter((id) => agreed === "all" || agreed?.has(id)));
    const layout = relaid(draft);
    const kept = new Set(draft.scenes.map((s) => s.id));
    const over = (at: number) => (doc.storyboard?.scenes ?? []).find((s) => !kept.has(s.id) && doc.timeline.tracks.some((t) => (t.clips as Clip[]).some((c) => c.sceneId === s.id && c.start <= at && c.start + c.duration > at)));
    const notes = (layout?.apart ?? []).flatMap(({ clip, start }) => (over(clip.start) ? [`What you placed over “${flat(over(clip.start)!.title)}” by hand, ${clipInWords(clip)}, now starts at ${clock(start, doc)}`] : []));
    return { draft, ...worked, changes: [...worked.changes, ...notes], ops: [...draftOps(draft, replace), ...(layout?.ops ?? [])], blocked: layout?.blocked ?? [] };
  }

  /** Tells of a review's ideas what was not made, by their titles: what was changed since (`stale`), and what did not fit with the others. Only the `made` ones count as made. */
  private async unfit(productionId: string, turn: StoredTurn, made: readonly string[], unfitting: readonly string[], stale: readonly string[]): Promise<string[]> {
    if (turn.from) turn.from = { ...turn.from, ideas: [...new Set(made)] };
    if (unfitting.length === 0 && stale.length === 0) return [];
    const { turns } = await readDataSafe<Stored>(fileOf(productionId), { turns: [] });
    const review = turns.find((t) => t.id === turn.from?.turnId) ?? turn;
    return [
      ...stale.map((id) => `“${titleIn(review, id)}”, because that part of the video was changed since the review`),
      ...unfitting.map((id) => `“${titleIn(review, id)}”, because it no longer fits with the other changes`),
    ];
  }

  /**
   * Tries the changes and commits them, or asks first. `agreed` holds the scenes edited by hand that a yes was given for, null before one. Returns what the model must put right, nothing when it is done.
   * `giveUp` holds what could not even be read, once no other answer is asked for: what can be done is done, and the rest is told.
   */
  private async change(productionId: string, turn: StoredTurn, asked: Asked, agreed: ReadonlySet<string> | null, signal: AbortSignal, giveUp: string[] | null = null, look: DraftLook | null = null): Promise<string[]> {
    const missed = [...(giveUp ?? [])];
    const stage = (s: WorkStage) => this.update(productionId, turn.id, { stage: s });
    await stage("changing");
    const { doc: before, status } = await this.read(productionId);
    const { source } = status.run;
    const finder = source ? this.deps.finder({ productionId, ...(source.craft ? { craft: true as const } : {}), collectionId: source.collectionId, mediaIds: source.mediaIds ?? null, canvas: before.format }) : NO_FILM;
    for (let attempt = 0; attempt < COMMIT_TRIES; attempt++) {
      const { doc, status: now, history } = await this.read(productionId);
      // Stopped meanwhile: the plan would change and nothing would make its picture and sound.
      if (!this.deps.follows(now.run.state)) throw new Unable(`${NOT_FOLLOWED} ask again.`);
      const holds = asked.changes.map((c, i) => unchanged(doc, c, asked.refs, asked.was[i]));
      const meant = asked.owners ? without({ ...asked, owners: asked.owners }, (i) => !holds[i]) : { live: asked, left: [] };
      const stale = meant.left;
      let live: Asked = meant.live;
      if (stale.length > 0 && live.changes.length === 0) throw new Unable("That part of the video was changed since this review, so nothing changed. Review the video again.");
      if (!asked.owners && !holds.every(Boolean)) throw new Unable("That part of the video was changed since you asked, so nothing was put over it. Ask again.");
      // What is tried before a question is what a yes to it would do, so no yes is asked for that could not be kept.
      const make = (of: Asked) => this.make(doc, of.changes, of.picks, of.refs, finder, agreed ?? "all", now.run, turn.review !== undefined || turn.from !== undefined);
      const unfitting: string[] = [];
      if (live.owners) {
        const { live: apart, left } = without({ ...live, owners: live.owners }, taken({ ...live, owners: live.owners }));
        live = apart;
        unfitting.push(...left);
      }
      let made = await make(live);
      // An idea one change of which cannot be made beside the others, or would undo one of theirs, is left out whole, and the rest worked in anew.
      for (;;) {
        if (!live.owners) break;
        const ideas: OfReview = { ...live, owners: live.owners };
        const out = misfits(ideas, made);
        if (out.length === 0) break;
        const { live: apart, left } = without(ideas, (i) => out.includes(i));
        live = apart;
        unfitting.push(...left);
        made = await make(live);
      }
      const held = handmade(made.draft).map((h) => h.scene.id);
      if (signal.aborted) throw new Unable("Stopped.");
      const last = giveUp !== null || agreed !== null;
      if (made.problems.length > 0 && !last) return made.problems;
      const unfit = live.owners ? await this.unfit(productionId, turn, live.owners, unfitting, stale) : made.problems;
      // Beside changes that were made, one that changed nothing would otherwise be passed over in silence. An idea of a review that another one already did is there all the same.
      const already = live.owners ? [] : made.idle.map(({ said }) => `${said}: it was so already, so nothing changed there`);
      const told = [...missed, ...(look ? turn.missed : []), ...unfit, ...already, ...keptByHand(made.draft)].map((p) => sentence(p));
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
      const narration = this.narrationOf(made.draft, now.run.budget.narrationCapCharacters ?? 0, look);
      const length = lengthNote(made.draft, narration !== null, lengthsAllowed(doc, now.run));
      const result: Partial<StoredTurn> = { stage: null, reply: asked.reply || null, changes: [...made.changes, ...(length ? [length] : [])], missed: told, narration, lesson: asked.lesson };
      const byHand = held;
      const own = notTheirs(await this.stored(productionId), turn);
      const typed = typedLost(made.draft, new Set([...typedLines(doc, own), ...typedTitles(history.undo, own), ...(look?.keep ?? [])]), asked.owners ? {} : { only: pointedAt(doc, asked, turn.asked), highlighted: asked.words });
      // A yes given before something else was edited by hand is not a yes to losing that too.
      const asks = agreed && byHand.every((id) => agreed.has(id)) ? null : askFirst(made.draft, asked.changes.some((c) => c.do === "music") && musicByHand(doc), typed, look ? null : narration, (now.run.budget.narrationCapCharacters ?? 0) - now.run.budget.narrationCharacters - (now.run.budget.narrationUncertainCharacters ?? 0));
      if (asks && look) throw new Unable("It would replace what you made by hand, so it waits for you.");
      if (asks) {
        await this.update(productionId, turn.id, { ...result, state: "asking", asks, proposal: { changes: asked.changes, picks: [...asked.picks], refs: refsOut(asked.refs), byHand, was: asked.was, missed, ...(asked.words ? { words: asked.words } : {}), ...(asked.owners ? { owners: asked.owners } : {}) } });
        return [];
      }
      // The video as it was, kept by name, before a review's ideas are made (#557).
      if (turn.from && (await this.deps.store.label(productionId, keptLabel(turn.id))).status !== "applied") throw new Unable("The video as it is could not be kept first, so nothing changed. Try again.");
      // Noted before it is stored, so a server that ends in between can tell from the video's history that it was done.
      const done = { ...result, asks: null, changeSetId: id, ...(turn.from ? { kept: true as const, from: turn.from } : {}) };
      await this.update(productionId, turn.id, { ...done, stage: "changing" });
      if (look) {
        const stored = await look.commit({ id, baseRevision: doc.revision, summary: changeSet.summary, ops: made.ops, scenes: tried.status === "applied" ? changedSceneIds(doc, tried.production) : [] });
        if (stored === "refused") throw new Unable("The improvements could not be saved, so nothing changed.");
        if (stored === "applied") {
          await this.update(productionId, turn.id, { ...done, state: "changed", proposal: undefined });
          return [];
        }
        await new Promise((resolve) => setTimeout(resolve, COMMIT_WAIT_MS));
        continue;
      }
      const applied = await this.deps.store.apply(productionId, changeSet);
      if (applied.status === "applied") {
        // Told the length and what is spoken again, they accept that length for just those words; never narration held back until they decide about the length (#402).
        if (narration && length && now.run.lengthWarning?.accepted !== false) await this.deps.autopilot.acceptLength(productionId, Object.fromEntries(narrationFor(made.draft).scenes.map((sceneId) => [sceneId, narratedWords(tried.status === "applied" ? tried.production : doc, sceneId)]))).catch(() => undefined);
        this.deps.autopilot.notify(productionId, "edit", { soon: true });
        await this.update(productionId, turn.id, { ...done, state: "changed", proposal: undefined });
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

/** Finds film for every wish, a few at a time: the library answers only so many searches at once. A search that fails, or that `mostUsd` has no room for beside those under way, finds nothing, so the other changes are still made; when none is answered, the person is told. */
async function filmFor(finder: Finder, wishes: readonly string[], signal: AbortSignal, mostUsd = Infinity): Promise<FoundFilm[][]> {
  const found: FoundFilm[][] = wishes.map(() => []);
  let next = 0;
  let going = 0;
  let answered = 0;
  const room = () => mostUsd - (finder.spent?.().usd ?? 0) - going * FIND_MOST_USD >= FIND_MOST_USD;
  const search = async () => {
    while (next < wishes.length && !signal.aborted && room()) {
      const i = next++;
      going++;
      try {
        found[i] = await patient(() => finder.film(wishes[i]), signal);
        answered++;
      } catch (error) {
        console.warn("[video assistant] a search of the footage failed", { name: (error as Error)?.name, code: (error as { code?: unknown })?.code });
      } finally {
        going--;
      }
    }
  };
  await Promise.all(Array.from({ length: SEARCHES_AT_ONCE }, search));
  if (answered === 0 && !signal.aborted) throw new Unable("The footage could not be searched just now, and nothing changed. Try again in a moment.");
  return found;
}

/** The pace a new line's planned length is counted at until its narration is made. */
const WPM = 150;

const sentence = (problem: string): string => {
  const text = problem.replace(/^[a-z_]+: /, "");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Why a change waits for the person's yes, or null when it does not. */
function askFirst(draft: Draft, music: boolean, typed: readonly string[], narration: AssistantTurn["narration"], left: number): string | null {
  const byHand = handmade(draft);
  const why: string[] = [];
  if (byHand.length > 0) why.push(`${byHand.length === 1 ? (byHand[0].why.startsWith("marked ") ? `You marked “${flat(byHand[0].scene.title)}” ${byHand[0].why.replace(/^marked (.*) by the person$/, "$1")}` : `You edited “${flat(byHand[0].scene.title)}” by hand`) : `You edited ${byHand.length} of these scenes by hand`}. To do this, ${byHand.length === 1 ? "it is" : "they are"} made again${byHand.length === 1 && byHand[0].why.startsWith("marked ") ? ", and no longer marked" : " and those edits are lost"}.`);
  if (typed.length > 0) why.push(typed.length === 1 ? `You wrote “${clean(flat(typed[0]), 160)}” yourself, and this changes it or takes it away.` : `You wrote ${typed.length} of these lines and titles yourself, and this changes them or takes them away.`);
  if (music) why.push("You placed or changed the music on the timeline by hand, and this replaces it or takes it away.");
  const before = draft.doc.storyboard?.structure?.direction;
  if (!before && draft.structure?.direction) why.push("This video was made before film sound, dialogue captions and endings could be set. Doing this cuts the whole video again the newer way. The words and the voice stay, except where the changes listed say otherwise.");
  if (narration) {
    const said = `${narration.scenes === 1 ? "One scene is" : `${narration.scenes} scenes are`} spoken again, about ${narration.characters.toLocaleString("en-US")} characters${narration.paid ? " of your narration plan" : ""}`;
    if (narration.characters > left) why.push(`${said}, and ${Math.max(0, left).toLocaleString("en-US")} are left in this video's narration budget. What does not fit stays silent until you raise it.`);
    else if (narration.paid && (narration.characters > FREELY.characters || narration.scenes > FREELY.scenes)) why.push(`${said}.`);
  }
  return why.length > 0 ? why.join(" ") : null;
}

/** The line, or the scene's title, every change asked for is about; null when they are about more than one, or more than that. */
function onlyAbout({ changes, refs }: Pick<Asked, "changes" | "refs">): string | null {
  const about = new Set(changes.map((c) => ("line" in c ? (refs.lines.get(c.line) ?? null) : c.do === "title" || c.do === "remove_scene" ? titleOf(refs.scenes.get(c.scene) ?? "") : null)));
  return about.size === 1 ? [...about][0] : null;
}

/** The scene a request was made at: of the selected clip, else where the player is. */
function sceneOf(doc: Production, context: AssistantContext): string | null {
  const clip = context.clipId ? doc.timeline.tracks.flatMap((t): Clip[] => t.clips).find((c) => c.id === context.clipId) : undefined;
  return clip?.sceneId ?? (context.frame === undefined ? null : sceneAt(sceneRanges(doc), context.frame));
}

/** A request that names the whole video is not about where the player happens to be. */
const ALL_OF_IT = /\b(whole|entire|overall|throughout|everything|everywhere)\b|\b(the|my|this) (video|film)\b|\ball (of )?(the |my |these )?(scenes|lines|titles)\b/i;

/**
 * The one line or title the whole change is about, when the creator pointed at it: they were at its scene, quoted it, or
 * gave the words to put there. A request about the whole video that comes down to one line is not about that line.
 */
function pointedAt(doc: Production, asked: Asked, said: string): string | null {
  const only = onlyAbout(asked);
  if (!only) return null;
  const scene = (doc.storyboard?.scenes ?? []).find((s) => titleOf(s.id) === only || s.scriptLineIds.includes(only));
  if (scene && scene.id === asked.at && !ALL_OF_IT.test(said)) return only;
  const words = flat(linesOf(doc.script?.sections ?? []).get(only)?.text ?? scene?.title ?? "").toLowerCase();
  const request = flat(said).toLowerCase();
  const quoted = [...request.matchAll(/["“]([^"“”]{3,})["”]/g)].some((m) => words.includes(m[1].replace(/[.,;:!?]+$/, "")));
  const given = asked.changes.some((c) => "text" in c && typeof c.text === "string" && request.includes(flat(c.text).toLowerCase()));
  return quoted || given || (words.length > 0 && request.includes(words)) ? only : null;
}

/** What the change does to the video's length, said when it ends up outside what was asked for and further from it than it was, and always when it is outside and something is spoken again. */
function lengthNote(draft: Draft, speaks: boolean, { min, max }: Production["brief"]["targetDurationMs"]): string | null {
  const { doc } = draft;
  // Where its footage bears only a shorter video, the least is that one's, and nobody asked for it.
  const asked = doc.brief.targetDurationMs;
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
  const away = (ms: number) => Math.max(0, min - ms, ms - max);
  if (away(then) === 0 || (!speaks && (away(then) <= away(now) || away(then) <= (then < min ? min : max) * LENGTH_TOLERANCE))) return null;
  const time = (ms: number) => `${Math.floor(Math.round(ms / 1000) / 60)}:${String(Math.round(ms / 1000) % 60).padStart(2, "0")}`;
  if (min !== asked.min) return `The video comes to about ${time(then)}, ${then < min ? `shorter than the ${time(min)} this video is to run` : `longer than the ${time(max)} it was asked to be`}`;
  return `The video comes to about ${time(then)}, ${then < min ? "shorter" : "longer"} than the ${min === max ? time(min) : `${time(min)} to ${time(max)}`} it was asked to be`;
}

