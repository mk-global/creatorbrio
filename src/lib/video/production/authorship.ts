/**
 * Who made a caption's stored words, or a script line as it is, read from the
 * production's journal (#372).
 *
 * The document records only who last changed a clip (its stamp), and a
 * caption a person typed may carry automatic production's `system` stamp from
 * a move by the engine before #345, while one automatic production wrote keeps
 * that stamp through a person's trim. Lines carry no stamp at all. The
 * journal holds each state the production went through, so these functions
 * find the change that made the current state, from the consecutive records
 * `ProductionStore.journal()` reads (newest first):
 *
 * - A `change` record is one change set, applied to the record before it. Its
 *   actor is the run open after it: automatic production's own runs
 *   (`svc-…`) are `system`, any other run an agent's, and no run the person's,
 *   since an agent and automatic production can only change a production in a
 *   run and nobody else can while one is open.
 * - Any other record that changes the content (undo, redo, a label restored,
 *   a run discarded, a recovery) brings back earlier content: the search goes
 *   on to the change that made that content.
 * - A caption's words are written by the change set that gave it words that
 *   are not a run of the words it had: a trim or a split only cuts cues away,
 *   as the engine counts it (`keepAutomaticCaptions`), and a half of a split is
 *   followed to the clip it was cut from (the clip on the same track whose
 *   earlier span holds it, words included; clips on a track never overlap).
 *   The clip's stamp after that change must name that change set and agree
 *   with its actor, or nothing is said.
 *
 * When the records run out first (history pruned, a record that cannot be
 * read, the read's bound, or words that came with the production when it was
 * created), the answer is `unknown`: nothing is ever guessed. For a caption,
 * the production view then asks what automatic production kept of the words
 * it realized (`realizedWords`), which outlasts the journal.
 *
 * Pure, and free of server code, so the Studio can import the shared caption
 * predicate below.
 */
import { captionWords } from "@/lib/video/capabilities/captions";
import { isCaptionsClip } from "@/lib/video/capabilities/catalog";
import { isServiceRunId } from "@/lib/video/autopilot/run-ids";
import type { Clip, GraphicsClip, Production, Scene, ScriptLine } from "@/types/production";
import { captionTexts, isAutomaticCaption } from "./caption-source";
import type { JournalEntry } from "./store/store";

/** Who made something: the person, an agent, automatic production, or `unknown` when the journal kept does not say. */
export type Authorship = "user" | "agent" | "system" | "unknown";

/** Who wrote an automatic caption's stored words, as the production view names it (#372). */
export interface CaptionAuthor {
  clipId: string;
  writtenBy: Authorship;
}

/** The actor of a `change` record, from the run open after it. */
export function changeActor(step: Pick<JournalEntry, "runId">): Exclude<Authorship, "unknown"> {
  if (step.runId === null) return "user";
  return isServiceRunId(step.runId) ? "system" : "agent";
}

/**
 * The newest index at or after `from` where `holds` becomes true going forward
 * in time: it holds for `entries[i]` and not for the record before it. Null
 * when the entries end first.
 */
function arrival(entries: readonly JournalEntry[], from: number, holds: (doc: Production) => boolean): number | null {
  for (let i = from; i + 1 < entries.length; i++) {
    if (entries[i + 1].generation !== entries[i].generation - 1) return null;
    if (holds(entries[i].document) && !holds(entries[i + 1].document)) return i;
  }
  return null;
}

/** A clip's cue texts, or null when it holds no cues of text (any clip but a captions one). */
const textsOf = (clip: Clip): string[] | null => (clip.kind === "graphics" ? captionTexts(clip) : null);

const same = (a: readonly string[] | null, b: readonly string[] | null) => a !== null && b !== null && a.length === b.length && a.every((text, i) => text === b[i]);

/** Whether `part` is a run of consecutive entries of `whole`. */
function runOf(whole: readonly string[], part: readonly string[]): boolean {
  for (let from = 0; from + part.length <= whole.length; from++) if (same(whole.slice(from, from + part.length), part)) return true;
  return false;
}

function located(doc: Production, clipId: string): { track: string; clip: Clip } | null {
  for (const track of doc.timeline.tracks) {
    const clip = (track.clips as Clip[]).find((c) => c.id === clipId);
    if (clip) return { track: track.id, clip };
  }
  return null;
}

/** The clip `clip` (new in `doc`) was split from: the one on its track in `before` whose span held it and whose words hold its words as a run. */
function splitFrom(before: Production, track: string, clip: Clip, texts: readonly string[]): GraphicsClip | null {
  const was = before.timeline.tracks.find((t) => t.id === track);
  for (const other of (was?.clips ?? []) as Clip[]) {
    if (other.kind !== "graphics" || other.id === clip.id || other.start > clip.start || other.start + other.duration < clip.start + clip.duration) continue;
    const words = captionTexts(other);
    if (words && runOf(words, texts)) return other;
  }
  return null;
}

/**
 * Who wrote the words a captions clip holds now (`entries[0]`), as far as the
 * entries reach. Words a trim or a split cut from other words were written by
 * whoever wrote those.
 */
export function captionWordsAuthor(entries: readonly JournalEntry[], clipId: string): Authorship {
  if (entries.length === 0) return "unknown";
  let id = clipId;
  let texts = (() => {
    const found = located(entries[0].document, id);
    return found ? textsOf(found.clip) : null;
  })();
  if (texts === null) return "unknown";
  let from = 0;
  // Every turn moves to an older record, so this ends within the entries.
  while (from < entries.length) {
    const want = texts;
    const wantId = id;
    const i = arrival(entries, from, (doc) => {
      const found = located(doc, wantId);
      return found !== null && same(textsOf(found.clip), want);
    });
    if (i === null) return "unknown";
    from = i + 1;
    const step = entries[i];
    // Earlier content brought back: look for the change that made it.
    if (step.event.kind !== "change") continue;
    const now = located(step.document, id)!;
    const before = located(entries[i + 1].document, id);
    const was = before ? textsOf(before.clip) : null;
    if (was !== null && runOf(was, want)) {
      texts = was;
      continue;
    }
    if (!before) {
      const origin = splitFrom(entries[i + 1].document, now.track, now.clip, want);
      if (origin) {
        id = origin.id;
        texts = captionTexts(origin)!;
        continue;
      }
    }
    // This change set wrote the words: its stamp on the clip says who, and must be its own.
    const stamp = now.clip.provenance;
    return stamp.changeSetId === step.event.id && stamp.by === changeActor(step) ? stamp.by : "unknown";
  }
  return "unknown";
}

/**
 * Whether a caption holds words automatic production realized for it (#372): its cue texts are all of, or a run of, the
 * cue texts of one realization of this clip it kept (`realized`), as a trim or the half of a split that keeps the clip's
 * id leaves them.
 */
export function realizedWords(realized: readonly (readonly string[])[], clip: GraphicsClip): boolean {
  const texts = captionTexts(clip);
  return texts !== null && texts.length > 0 && realized.some((r) => runOf(r, texts));
}

/**
 * Who made a script line what it is now (`entries[0]`): its text and the
 * claims it links to, as `digest` sees them. A change of only its delivery or
 * timing is not a change of the line.
 */
export function lineAuthor(entries: readonly JournalEntry[], lineId: string, digest: (line: ScriptLine) => string): Authorship {
  const of = (doc: Production) => {
    for (const section of doc.script?.sections ?? []) {
      const line = section.lines.find((l) => l.id === lineId);
      if (line) return digest(line);
    }
    return null;
  };
  const now = entries.length > 0 ? of(entries[0].document) : null;
  if (now === null) return "unknown";
  for (let from = 0; ; ) {
    const i = arrival(entries, from, (doc) => of(doc) === now);
    if (i === null) return "unknown";
    if (entries[i].event.kind === "change") return changeActor(entries[i]);
    from = i + 1;
  }
}

/**
 * An automatic caption whose stored words its scene's script does not say
 * (#357): what the Studio may offer to keep, and what the production view says
 * the authorship of (#372). Null for any other clip, and for one in a locked
 * scene, which cannot change, or in a scene still as its realization made it,
 * whose words were the script's when realized.
 */
export function offScriptCaption(production: Production, clip: GraphicsClip): { scene: Scene; words: string; sceneLines: ScriptLine[] } | null {
  if (!isCaptionsClip(clip) || !isAutomaticCaption(production, clip)) return null;
  const scene = production.storyboard?.scenes.find((s) => s.id === clip.sceneId);
  if (!scene || scene.status === "locked" || scene.realization?.diverged === false) return null;
  const texts = captionTexts(clip);
  const words = texts === null ? "" : captionWords(texts.join(" "));
  const lines = new Map((production.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const sceneLines = scene.scriptLineIds.flatMap((id) => lines.get(id) ?? []);
  const script = captionWords(sceneLines.map((l) => l.text).join(" "));
  if (words === "" || ` ${script} `.includes(` ${words} `)) return null;
  return { scene, words, sceneLines };
}

/** Every caption `offScriptCaption` names, in timeline order of tracks and clips. */
export function offScriptCaptions(production: Production): GraphicsClip[] {
  return production.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c): c is GraphicsClip => c.kind === "graphics" && offScriptCaption(production, c) !== null));
}
