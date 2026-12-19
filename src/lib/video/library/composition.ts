/**
 * The source library's composition helpers (B3 of #398, #461): snapping a
 * clip's range to whole sentences and shot cuts, and footage near a piece of
 * evidence to show under narration about it.
 *
 * Both are pure and synchronous over one `SourceLibrary`, and read only its
 * public interface: a sentence is what the library's own context read says it
 * is (`contextOf`), and shots and scenes are the media's analysis. So they
 * agree with search, quotes and research documents, and work over any
 * implementation of the contract.
 */
import type { SourceRange, TranscriptWord } from "@/types/production";
import type { FootageCandidate, FootageCandidates, MediaAnalysis, SceneSummary, Shot, SnapRange, SourceLibrary } from "@/types/source-library";

/** Room left before the first and after the last word by default, in microseconds: subtitle cues often end before the speech does or start after it (#487). */
export const DEFAULT_HANDLES_US = 500_000;
/** The most room a snap leaves: handles are room around words, not a way to widen a clip. */
export const MAX_HANDLES_US = 2_000_000;
export const DEFAULT_FOOTAGE_LIMIT = 5;
export const MAX_FOOTAGE_LIMIT = 50;

const RELATION_RANK: Record<FootageCandidate["relation"], number> = { "same-shot": 0, "same-scene": 1, "adjacent-scene": 2 };

function analysisOf(library: SourceLibrary, range: SourceRange, what: string): MediaAnalysis {
  const analysis = library.analysis(range.mediaId);
  if (!analysis) throw new RangeError(`${what} names a media the library has no analysis of`);
  if (!Number.isSafeInteger(range.inUs) || !Number.isSafeInteger(range.outUs) || range.inUs >= range.outUs) {
    throw new RangeError(`${what} must start before it ends, in whole microseconds`);
  }
  if (range.outUs <= 0 || range.inUs >= analysis.durationUs) throw new RangeError(`${what} lies outside its media`);
  return analysis;
}

const readable = (analysis: MediaAnalysis): TranscriptWord[] => analysis.transcript.words.filter((w) => w.kind !== "breath");
const overlaps = (a: { inUs: number; outUs: number }, b: { inUs: number; outUs: number }) => a.inUs < b.outUs && b.inUs < a.outUs;

/** Every shot boundary strictly inside the media, in order. */
function cutsOf(analysis: MediaAnalysis): number[] {
  const cuts = new Set<number>();
  for (const shot of analysis.shots) {
    for (const at of [shot.startUs, shot.endUs]) if (at > 0 && at < analysis.durationUs) cuts.add(at);
  }
  return [...cuts].sort((a, b) => a - b);
}

/** The earliest start and the latest end of some words (infinite for none): words may overlap, so neither is simply the first's or the last's. */
const earliestStart = (words: readonly TranscriptWord[]) => words.reduce((at, w) => Math.min(at, w.startUs), Number.POSITIVE_INFINITY);
const latestEnd = (words: readonly TranscriptWord[]) => words.reduce((at, w) => Math.max(at, w.endUs), Number.NEGATIVE_INFINITY);

/** Whether `at` falls strictly inside one of the words, so an edge there would cut it. */
const insideAWord = (words: readonly TranscriptWord[], at: number) => words.some((w) => w.startUs < at && at < w.endUs);

/**
 * Snaps a range so its edges fall at a sentence's start and end and, where a
 * cut lies within the handles, on that cut (see `SnapRange`).
 *
 * The words a range holds are the readable words overlapping it, and the
 * result always holds each of them whole. With sentences, the edges move to
 * the start of the first held word's sentence and the end of the last one's,
 * then out by the handles, never into the neighbouring readable word; with
 * shots as well, an edge inside the handles' room moves onto the cut nearest
 * the words. With shots alone, or with both when the range holds no word, an edge moves
 * onto the cut nearest it within the handles, never shortening a held word
 * and never inside another. No edge ever leaves the media.
 */
export const snapRange: SnapRange = (library, range, options = {}) => {
  const analysis = analysisOf(library, range, "the range");
  const to = options.to ?? "both";
  const handles = Math.max(0, Math.min(MAX_HANDLES_US, Math.floor(Number.isFinite(options.handlesUs) ? (options.handlesUs as number) : DEFAULT_HANDLES_US)));
  const words = readable(analysis);
  const cuts = to === "sentences" ? [] : cutsOf(analysis);
  const clamped = { inUs: Math.max(0, range.inUs), outUs: Math.min(analysis.durationUs, range.outUs) };
  const held = words.filter((w) => overlaps({ inUs: w.startUs, outUs: w.endUs }, clamped));

  if (to !== "shots" && held.length > 0) {
    const context = library.contextOf({ mediaId: range.mediaId, fromWordId: held[0].id, toWordId: held[held.length - 1].id }, { sentences: 0 });
    if (!context || context.at.length === 0) throw new RangeError("the library could not read the sentences the range holds");
    // The sentences' words are consecutive readable words; their extent is their earliest start and latest end, since words may overlap.
    const first = words.findIndex((w) => w.id === context.at[0].anchor.fromWordId);
    const last = words.findIndex((w) => w.id === context.at[context.at.length - 1].anchor.toWordId);
    if (first < 0 || last < first) throw new RangeError("the library could not read the sentences the range holds");
    const sentenceWords = words.slice(first, last + 1);
    const wordsIn = earliestStart(sentenceWords);
    const wordsOut = latestEnd(sentenceWords);
    // Never into the readable word before the first sentence or after the last.
    const before = words.slice(0, first).reduce((end, w) => Math.max(end, Math.min(w.endUs, wordsIn)), 0);
    const after = words.slice(last + 1).reduce((start, w) => Math.min(start, Math.max(w.startUs, wordsOut)), analysis.durationUs);
    let inUs = Math.max(before, wordsIn - handles);
    let outUs = Math.min(after, wordsOut + handles);
    // A cut in the room before the words starts the clip on the new shot; the one nearest the words leaves no frame of the shot before it.
    const startCut = cuts.filter((c) => inUs <= c && c <= wordsIn).at(-1);
    const endCut = cuts.find((c) => wordsOut <= c && c <= outUs);
    if (startCut !== undefined) inUs = startCut;
    if (endCut !== undefined) outUs = endCut;
    return { mediaId: range.mediaId, inUs, outUs };
  }

  // Held words stay whole; edges move only onto a nearby cut that cuts no word.
  const firstHeld = earliestStart(held);
  const lastHeld = latestEnd(held);
  let inUs = Math.min(clamped.inUs, firstHeld);
  let outUs = Math.max(clamped.outUs, lastHeld);
  const nearest = (at: number, fits: (c: number) => boolean) =>
    cuts.filter((c) => Math.abs(c - at) <= handles && fits(c) && !insideAWord(words, c)).sort((a, b) => Math.abs(a - at) - Math.abs(b - at) || a - b)[0];
  // The start's cut first, then an end's cut after it, so the two never meet or cross.
  const startCut = nearest(inUs, (c) => c <= firstHeld && c < outUs);
  if (startCut !== undefined) inUs = startCut;
  const endCut = nearest(outUs, (c) => c >= lastHeld && c > inUs);
  if (endCut !== undefined) outUs = endCut;
  return { mediaId: range.mediaId, inUs, outUs };
};

/** The shortest piece of a shot footage spanning several shots shows at an edge before it counts as a flash. */
export const MIN_SHOT_PIECE_US = 500_000;

/** The first index whose item does not satisfy `before`, in an array ordered so that `before` holds for a prefix. */
function partition<T>(items: readonly T[], before: (item: T) => boolean): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (before(items[mid])) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Footage near a piece of evidence to show under narration about it (see
 * `FootageCandidates`).
 *
 * Each candidate runs exactly `durationUs`, lies inside the media and, where
 * the media has scenes, inside one scene. It starts or ends at a shot cut, or
 * lies inside a shot of the evidence, nearest the evidence or right beside
 * an excluded range (such as the evidence's own clip, already placed). It shares a shot with the evidence
 * (`same-shot`), lies in the evidence's scene (`same-scene`) or in the scene
 * before or after it (`adjacent-scene`); without scene summaries only
 * `same-shot` footage is offered. Footage overlapping an excluded range is
 * left out. The rest comes nearest first (then by relation, then by time),
 * except that footage showing less than MIN_SHOT_PIECE_US of a shot at an
 * edge, a flash of it, comes after all footage that does not; no candidate
 * overlaps one offered before it.
 *
 * Shots tile the media in order and scenes are runs of them, so only the
 * shots within reach of the evidence are looked at, each found by search.
 */
export const footageCandidates: FootageCandidates = (library, evidence, options) => {
  const analysis = analysisOf(library, evidence, "the evidence");
  const duration = options.durationUs;
  if (!Number.isSafeInteger(duration) || duration <= 0) throw new RangeError("the footage's duration must be a positive whole number of microseconds");
  const limit = Math.max(0, Math.min(MAX_FOOTAGE_LIMIT, Math.floor(Number.isFinite(options.limit) ? (options.limit as number) : DEFAULT_FOOTAGE_LIMIT)));
  const { shots, scenes } = analysis;
  if (limit === 0 || duration > analysis.durationUs || shots.length === 0) return [];

  /** The shots overlapping a span, in order. */
  const shotsIn = (span: { inUs: number; outUs: number }): Shot[] => {
    const out: Shot[] = [];
    for (let i = partition(shots, (s) => s.endUs <= span.inUs); i < shots.length && shots[i].startUs < span.outUs; i++) out.push(shots[i]);
    return out;
  };
  /** The index of the scene holding a moment, or -1. */
  const sceneIndexAt = (us: number): number => {
    const i = partition(scenes, (s) => s.startUs <= us) - 1;
    return i >= 0 && us < scenes[i].endUs ? i : -1;
  };
  const ev = { inUs: Math.max(0, evidence.inUs), outUs: Math.min(analysis.durationUs, evidence.outUs) };
  const evidenceShots = shotsIn(ev);
  const evidenceShotIds = new Set(evidenceShots.map((s) => s.id));
  const evidenceScene = sceneIndexAt(ev.inUs);
  const exclude = (options.exclude ?? []).filter((r) => r.mediaId === evidence.mediaId);

  // Only footage in the evidence's scene and its neighbours, or overlapping one of its shots (however many scenes they span), can qualify.
  const nearShots = { inUs: evidenceShots[0].startUs - duration, outUs: evidenceShots[evidenceShots.length - 1].endUs + duration };
  const reach =
    evidenceScene >= 0
      ? {
          inUs: Math.min(nearShots.inUs, scenes[Math.max(0, evidenceScene - 1)].startUs),
          outUs: Math.max(nearShots.outUs, scenes[Math.min(scenes.length - 1, evidenceScene + 1)].endUs),
        }
      : nearShots;
  const starts = new Set<number>();
  for (const s of shotsIn(reach)) {
    starts.add(s.startUs);
    starts.add(s.endUs - duration);
  }
  // Inside a shot of the evidence long enough to hold it: nearest the evidence, and right beside each excluded range there.
  const middle = Math.round((ev.inUs + ev.outUs) / 2 - duration / 2);
  for (const s of evidenceShots) {
    if (s.endUs - s.startUs < duration) continue;
    const beside = [middle, ...exclude.filter((r) => overlaps(r, { inUs: s.startUs, outUs: s.endUs })).flatMap((r) => [r.inUs - duration, r.outUs])];
    for (const at of beside) starts.add(Math.max(s.startUs, Math.min(s.endUs - duration, at)));
  }

  const found: Array<{ candidate: FootageCandidate; flash: boolean }> = [];
  for (const inUs of starts) {
    const window = { inUs, outUs: inUs + duration };
    if (window.inUs < 0 || window.outUs > analysis.durationUs) continue;
    if (exclude.some((r) => overlaps(window, r))) continue;
    const covered = shotsIn(window);
    let scene: SceneSummary | null = null;
    let sceneIndex = -1;
    if (scenes.length > 0) {
      sceneIndex = sceneIndexAt(window.inUs);
      if (sceneIndex < 0 || window.outUs > scenes[sceneIndex].endUs) continue;
      scene = scenes[sceneIndex];
    }
    let relation: FootageCandidate["relation"] | null = null;
    if (covered.some((s) => evidenceShotIds.has(s.id))) relation = "same-shot";
    else if (sceneIndex >= 0 && sceneIndex === evidenceScene) relation = "same-scene";
    else if (sceneIndex >= 0 && evidenceScene >= 0 && Math.abs(sceneIndex - evidenceScene) === 1) relation = "adjacent-scene";
    if (!relation) continue;
    const flash =
      covered.length > 1 && (covered[0].endUs - window.inUs < MIN_SHOT_PIECE_US || window.outUs - covered[covered.length - 1].startUs < MIN_SHOT_PIECE_US);
    const distanceUs = Math.max(0, ev.inUs - window.outUs, window.inUs - ev.outUs);
    found.push({ candidate: { range: { mediaId: evidence.mediaId, ...window }, shotIds: covered.map((s) => s.id), sceneId: scene?.id ?? null, relation, distanceUs }, flash });
  }

  found.sort(
    (a, b) =>
      Number(a.flash) - Number(b.flash) ||
      a.candidate.distanceUs - b.candidate.distanceUs ||
      RELATION_RANK[a.candidate.relation] - RELATION_RANK[b.candidate.relation] ||
      a.candidate.range.inUs - b.candidate.range.inUs
  );
  const offered: FootageCandidate[] = [];
  for (const { candidate } of found) {
    if (offered.length === limit) break;
    if (offered.some((o) => overlaps(o.range, candidate.range))) continue;
    offered.push(candidate);
  }
  return offered;
};
