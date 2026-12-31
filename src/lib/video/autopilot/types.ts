/**
 * Automatic video production (#283, under #278): the durable shapes of a
 * production run, its step ledger, model attempts and reconcile reports.
 *
 * A production has at most one run record (`autopilot/run.json`). Steps are
 * recorded once per fingerprint (`autopilot/steps/<fingerprint>.json`), and a
 * succeeded step is never replaced by unfinished evidence; model attempts are recorded once per
 * attempt (`autopilot/attempts/<id>.json`), reserved before the call.
 */
import type { VoiceSettings } from "@/types/production";
import type { LineFootage } from "./footage-choice";

export const RUN_RECORD_VERSION = 1;

/** Why a run is not advancing; `running` is the only state that commits. */
export type RunState =
  | "running"
  | "idle" // reconciled: nothing left to do until something changes
  | "waiting" // not reconciled yet: an agent run is open, or the production kept changing; the next change notice tries again
  | "stopped" // the person pressed Stop
  | "paused_for_history" // the person undid, redid, restored a label or recovered; waits for Continue
  | "budget_exhausted"
  | "interrupted" // the server stopped while the run was working; waits for Resume
  | "failed"; // a step failed in a way retrying will not fix; the report says which

/** States in which an edit is followed by itself; in any other the plan waits for the person's Resume. The page asks it too. */
export const FOLLOWS_EDITS: ReadonlySet<RunState> = new Set<RunState>(["idle", "waiting", "paused_for_history", "running"]);

export interface Budget {
  /** The cap on estimated model spend, in US dollars. */
  capUsd: number;
  /** Estimated spend the CLI reported for completed calls. */
  spentUsd: number;
  /** Calls whose outcome is unknown (killed, crashed) count their whole reservation. */
  uncertainUsd: number;
  /**
   * Narration characters spent or reserved (#348): a take reserves the
   * characters it is expected to cost before the engine is called, and is
   * settled to what the engine reports it was charged (`provenance.characters`,
   * or `charactersCharged` on a failure); a take whose outcome is never known
   * moves its reservation to `narrationUncertainCharacters`.
   */
  narrationCharacters: number;
  /**
   * Narration characters that may have been charged (#366): a take whose
   * outcome is never known (it may have reached the provider and has no
   * answer, or the server stopped while it was out) is settled here, at all
   * it reserved, instead of in `narrationCharacters`, as `uncertainUsd` is
   * for model calls. It counts against the cap all the same. Absent means none.
   */
  narrationUncertainCharacters?: number;
  /** The person's cap on narration characters (#348); absent means none was set, and nothing is narrated. */
  narrationCapCharacters?: number;
  /**
   * The characters reserved for each take not yet settled, by its narrate
   * fingerprint (#348). Settling removes the entry in the same write that
   * corrects `narrationCharacters`, so a take is settled exactly once: from
   * the take kept for it, or, when none was kept, at what was reserved.
   */
  narrationReservations?: Record<string, number>;
  /** Other paid media; always zero so far. */
  otherPaidUsd: number;
}

export interface RunRecord {
  version: typeof RUN_RECORD_VERSION;
  productionId: string;
  state: RunState;
  /** Set when state is `failed` or `budget_exhausted`, in words a person can act on. */
  reason: string | null;
  budget: Budget;
  /** The store generation at which the person last pressed Continue after a history command. */
  continuedAtGeneration: number;
  /** The generation through which the history has been checked and found not to need a pause; later checks start here. */
  historyCheckedThrough?: number;
  /**
   * The newest history command a pass has seen since Continue, with the
   * stamp-free digest of the content it left; automatic production stays
   * paused while the production still has that content. Cleared by Continue
   * or by a forward change.
   */
  historyHold?: { generation: number; content: string } | null;
  /** Reconcile passes run so far; reports are numbered by it. */
  passes: number;
  /** The service run currently committing, if any, so a restart can recognise it. */
  openRunId: string | null;
  /** Labels this service created, oldest first; only these are ever pruned. */
  labels: string[];
  /**
   * `narrated` (#274): research, then the steps that make a narrated video.
   * Absent: the walking skeleton's outline (#278); a run keeps the pipeline it
   * started with.
   */
  pipeline?: "narrated";
  /** Whether motion graphics are chosen for what the narrator says (#531). Set when the run starts: one started before has none. */
  choosesGraphics?: true;
  /**
   * Whether the finished cut is directed before it is rendered (#615): one look at the whole of it decides where a
   * transition, an effect, a graphic, a pause or nothing serves the viewer. Set when the run starts and never added
   * later, so an earlier video keeps the pictures it has.
   */
  directs?: true;
  /** What came of directing it (#615): that it is over, and whether it changed anything. Absent while it is still to come. */
  directed?: { changed: number; failed?: string };
  /**
   * The source collection a narrated run researches (#407): its transcripts,
   * read through the source library, instead of the web. Set when the run
   * starts and kept for its life, like the pipeline; the production document
   * does not hold it. Absent: research reads the web.
   */
  source?: {
    collectionId: string;
    /**
     * The media of the collection the person chose (#498), in the order the start request named them (the Studio sends the collection's order); absent means all of them, as
     * before. The run reads the collection through a view narrowed to these media (`scopeLibrary`).
     */
    mediaIds?: string[];
    /** Whether the footage under narration is chosen for what each line means (#536). Set when the run starts: one started before shows the footage near its evidence, as it did. */
    choosesFootage?: true;
    /** Whether research reads what is seen as well as what is said, and finds its scenes in a collection longer than one call reads (#537). Set when the run starts. */
    readsSeen?: true;
    /** Whether an original idea is settled and tested against the footage before research, and research and the script work from it (#585). Set when the run starts: one started before keeps the steps it had. */
    treats?: true;
    /**
     * Whether a chapter's review reads everything the viewer has met and its repair only corrects the lines that are wrong
     * or unsupported (#580), the script having been read whole before it was committed. Set when the run starts and never
     * added later, so an earlier video keeps its reviews and the repairs it has.
     */
    correctsOnly?: true;
    /**
     * Whether one steady sound of the film's place lies under each narrated scene, in place of each picture's own (#582).
     * Set when the run starts, with `choosesFootage`, whose records keep it: a run started before sounds as it did, also
     * where its creator changes it.
     */
    steadySound?: true;
    /**
     * Whether the video is told, cut, shown and reviewed by the rules of #600, #601, #602 and #603: cuts made in
     * measured silence, quotations read from the film's own subtitles, few events told in depth, shots on the words they
     * prove, one look, and a review that is given what was delivered. Set when the run starts, with every mark above, and
     * never added later: a video started before keeps everything it was made with.
     */
    craft?: true;
  };
  /**
   * The length the video is made to where its treatment found the footage to bear only a clearly shorter one than the brief
   * asks for (#585), in milliseconds, with the length asked for then: another one the person asks for since wins (`madeTo`).
   */
  shorter?: { target: { min: number; max: number }; asked: { min: number; max: number } };
  /** Whether the finished draft is watched and improved before the video is done (#584). Set when the run starts: one started before is finished once it is rendered. */
  watches?: true;
  /**
   * The draft of a run that watches it (#584). While it is open the video is
   * narrated with `voice`, one that costs nothing, when the video's own does;
   * `closed` once it is as good as a few looks make it, and then the video's
   * own voice is bought; `done` after the last look at what that made. What
   * is still wrong then is told while the video is the one it was seen in,
   * by its SHA-256, or the next one made when that look changed it (null);
   * so is why it was not looked at (`unwatched`). `last` is what the last look
   * changed and the draft it saw, until the video made of it was measured
   * (#603): what came out worse there is taken back once.
   */
  draft?: { looks: number; voice?: VoiceSettings | null; closed?: true; done?: true; open?: { video: string | null; told: string[]; unwatched?: string }; last?: { changeSetId: string; scenes: string[]; renderId: string } };
  /**
   * The person's "Try once more" presses (#366), by scene id: each names the
   * exact request (its narrate fingerprint) of a take the narration engine
   * charged for and did not deliver. The next pass that narrates sends it once
   * more, within the narration budget, after marking its record `retried`. A
   * press is cleared once a pass that narrates reaches its scene and sends that
   * request or passes it over; it stands while a pass stops before its scene,
   * at the narration cap or otherwise. A request marked `retried` is never offered,
   * granted or sent again, whatever came of it, until what it sends changes.
   */
  narrationRetries?: Record<string, string>;
  /**
   * The warning that the narration was expected to miss the brief's length
   * (#402), given before any of it was bought: the length expected and the
   * target it misses, as the finding shows them, a digest of what the narrated
   * scenes say and of the target (never the voice's rate, and never any text;
   * a record from before #451 has only it), the pass whose report gives it, and whether the person went on with Resume
   * after seeing it: Resume accepts it only while the latest report is that
   * pass's and shows it, so a warning no report has shown yet is never accepted.
   * Once accepted, a pass buys what it needs while the target is the same and
   * the miss is on the same side and no longer than accepted, within a
   * tolerance (`stillAccepted`, #451). A warning not
   * accepted is cleared when the expected length is inside the target.
   */
  lengthWarning?: { key: string; pass: number; accepted: boolean; expectedMs?: number; target?: { min: number; max: number } };
  /** The person asked for a change after being told the length it comes to and what is spoken again (#556): a length warning for those scenes saying those words (a digest of them), and nothing else, is accepted as it is found. Used once, and named so that one given meanwhile stays. */
  lengthGranted?: { id: string; words: Record<string, string> };
  /** An edit's follow-up is not finished (#556): what a later pass makes of it is undone with the edit. */
  editOpen?: true;
  /** The content of the last pause for the version history that an edit ended, so taking that edit back pauses again (#556). */
  releasedHold?: string;
  /** The finished video is out of date and waits until the person stops editing (#556). */
  renderDue?: true;
  createdAt: string;
  updatedAt: string;
}

/**
 * `search-footage` (#536) keeps the words a scene's footage is looked for with, and is part of `choose-footage` in a report.
 * `line-seen` (#345) is never reported as a step: it records what a script line said, and what the claims it cites said, when
 * automatic production last looked at a line it did not write (a person's own, or one nothing recorded).
 */
export type StepKind = "research" | "verify-claim" | "script" | "revise-line" | "line-seen" | "review-story" | "rewrite-story" | "review-chapter" | "repair-chapter" | "outline" | "find-footage" | "narrate" | "search-footage" | "choose-footage" | "choose-graphics" | "background" | "realize" | "layout" | "check-scene" | "check-narration" | "render" | "check-render" | "direct" | "watch-draft";

/** Regeneration steps produce content; verification steps produce findings and never change the production. */
export const VERIFICATION_STEPS: ReadonlySet<StepKind> = new Set(["check-scene", "check-narration", "check-render"]);

export interface Finding {
  code: string;
  /** `material` findings need a person; `info` is reported only. */
  severity: "material" | "info";
  message: string;
  sceneId?: string;
  /** The clip a finding of the finished video is about (#581), so what a person has decided of it since can be told. */
  clipId?: string;
  /** The script lines a finding is about, so the Studio can mark them (#345). */
  lineIds?: string[];
  /**
   * What each line in `lineIds` said, its text and claim links, when an editorial review judged it: the Studio tells by
   * it whether a line has changed since the finding was made (#356). Set on the editorial review's findings only.
   */
  lineContents?: Record<string, { text: string; claimIds: string[] }>;
  /**
   * On an editorial finding about a title on screen: the title as reviewed (#498). A title is never narrated or rewritten
   * automatically, and approving the script does not settle it; retitling its scenes does. Absent from reports made
   * before it was recorded.
   */
  title?: string;
  /**
   * On a `narration_take_failed` finding for a take charged and not delivered
   * that has not been tried once more: the characters sending it once more is
   * expected to cost, charged again. The Studio offers "Try once more" (#366).
   */
  retryCharacters?: number;
  /** On a `footage_not_chosen` finding: Resume makes the choice again, so the Studio offers it though the run is idle (#536). */
  resumable?: true;
}

export interface StepRecord {
  kind: StepKind;
  /** The scene for per-scene steps, else the production id. */
  unit: string;
  fingerprint: string;
  /**
   * `committing`: its change set was prepared and may or may not have been
   * committed (see `changeSetId`); `succeeded` is final, `failed` may be retried.
   */
  status: "committing" | "succeeded" | "failed";
  /** The inputs by name, as digests, so a report can say which one changed. */
  inputs: Record<string, string>;
  /** Digests of what the step produced, checked before the record is reused. */
  outputs: Record<string, string>;
  changeSetId: string | null;
  findings: Finding[];
  /** The model's validated proposal, persisted before anything is committed; on a `realize` record, the film a scene keeps (#536). */
  proposal: unknown;
  costUsd: number | null;
  model: string | null;
  failure: string | null;
  at: string;
}

export interface AttemptRecord {
  attemptId: string;
  /** The fingerprint of the step that made the call. */
  fingerprint: string;
  role: string;
  model: string;
  effort: string;
  /** Reserved before the call; an outcome that is never recorded counts this whole amount. */
  capUsd: number;
  status: "reserved" | "succeeded" | "failed" | "uncertain" | "cancelled";
  costUsd: number | null;
  startedAt: string;
  endedAt: string | null;
}

export interface ReportStep {
  kind: StepKind;
  unit: string;
  outcome: "reused" | "ran" | "skipped" | "failed";
  /** Why it ran or was skipped: the inputs that changed, or the rule that applied. */
  why: string;
  elapsedMs: number;
  costUsd: number | null;
  model: string | null;
}

/** The footage chosen for a narrator scene's lines (#536): its moments in the order they are shown, each with its picture, and why. */
export interface ChosenFootage {
  sceneId: string;
  lines: LineFootage[];
}

export interface ReconcileReport {
  /** The footage chosen for what the narration says, in a run that chooses it. */
  footage?: ChosenFootage[];
  pass: number;
  startedAt: string;
  endedAt: string;
  /** What started it: `start`, `resume`, `continue`, or `edit` (a forward change set). */
  trigger: string;
  steps: ReportStep[];
  findings: Finding[];
  /** How the run ended this pass. */
  state: RunState;
  committedChangeSets: number;
  costUsd: number;
}
