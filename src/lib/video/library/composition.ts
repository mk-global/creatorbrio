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

/** Room left before the first and after the last word by default, in microseconds. */
export const DEFAULT_HANDLES_US = 120_000;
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
 * the words. With shots alone, or when the range holds no word, an edge moves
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
    const wordsIn = context.at[0].range.inUs;
    const wordsOut = context.at[context.at.length - 1].range.outUs;
    // Never into the readable word before the first sentence or after the last.
    const before = words.filter((w) => w.startUs < wordsIn).reduce((end, w) => Math.max(end, Math.min(w.endUs, wordsIn)), 0);
    const after = words.filter((w) => w.endUs > wordsOut).reduce((start, w) => Math.min(start, Math.max(w.startUs, wordsOut)), analysis.durationUs);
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
  let inUs = Math.min(clamped.inUs, held[0]?.startUs ?? clamped.inUs);
  let outUs = Math.max(clamped.outUs, held.at(-1)?.endUs ?? clamped.outUs);
  const firstHeld = held[0]?.startUs ?? Number.POSITIVE_INFINITY;
  const lastHeld = held.at(-1)?.endUs ?? Number.NEGATIVE_INFINITY;
  const nearest = (at: number, fits: (c: number) => boolean) =>
    cuts.filter((c) => Math.abs(c - at) <= handles && fits(c) && !insideAWord(words, c)).sort((a, b) => Math.abs(a - at) - Math.abs(b - at) || a - b)[0];
  const startCut = nearest(inUs, (c) => c <= firstHeld);
  const endCut = nearest(outUs, (c) => c >= lastHeld);
  if (startCut !== undefined && startCut < (endCut ?? outUs)) inUs = startCut;
  if (endCut !== undefined && endCut > inUs) outUs = endCut;
  return { mediaId: range.mediaId, inUs, outUs };
};

/**
 * Footage near a piece of evidence to show under narration about it (see
 * `FootageCandidates`).
 *
 * Each candidate runs exactly `durationUs`, starts or ends at a shot cut (or,
 * inside a shot of the evidence long enough to hold it, sits nearest the
 * evidence), lies inside the media and, where the media has scenes, inside
 * one scene. It shares a shot with the evidence (`same-shot`), lies in the
 * evidence's scene (`same-scene`) or in the scene before or after it
 * (`adjacent-scene`); without scene summaries only `same-shot` footage is
 * offered. Footage overlapping an excluded range is left out, and the rest
 * comes nearest first (then by relation, then by time), no candidate
 * overlapping one offered before it.
 */
export const footageCandidates: FootageCandidates = (library, evidence, options) => {
  const analysis = analysisOf(library, evidence, "the evidence");
  const duration = options.durationUs;
  if (!Number.isSafeInteger(duration) || duration <= 0) throw new RangeError("the footage's duration must be a positive whole number of microseconds");
  const limit = Math.max(0, Math.min(MAX_FOOTAGE_LIMIT, Math.floor(Number.isFinite(options.limit) ? (options.limit as number) : DEFAULT_FOOTAGE_LIMIT)));
  const shots = [...analysis.shots].sort((a, b) => a.startUs - b.startUs);
  if (limit === 0 || duration > analysis.durationUs || shots.length === 0) return [];

  const scenes = [...analysis.scenes].sort((a, b) => a.startUs - b.startUs);
  const sceneAt = (us: number): SceneSummary | null => scenes.find((s) => s.startUs <= us && us < s.endUs) ?? null;
  const ev = { inUs: evidence.inUs, outUs: evidence.outUs };
  const shotSpan = (s: Shot) => ({ inUs: s.startUs, outUs: s.endUs });
  let evidenceShots = shots.filter((s) => overlaps(shotSpan(s), ev));
  if (evidenceShots.length === 0) evidenceShots = shots.filter((s) => s.startUs <= ev.inUs && ev.inUs < s.endUs);
  const evidenceShotIds = new Set(evidenceShots.map((s) => s.id));
  const evidenceScene = sceneAt(ev.inUs);
  const evidenceSceneIndex = evidenceScene ? scenes.indexOf(evidenceScene) : -1;
  const exclude = (options.exclude ?? []).filter((r) => r.mediaId === evidence.mediaId);

  // Windows that start or end at a cut, and the one nearest the evidence inside each of its shots that can hold it.
  const starts = new Set<number>();
  for (const s of shots) {
    starts.add(s.startUs);
    starts.add(s.endUs - duration);
  }
  const middle = Math.round((ev.inUs + ev.outUs) / 2 - duration / 2);
  for (const s of evidenceShots) if (s.endUs - s.startUs >= duration) starts.add(Math.max(s.startUs, Math.min(s.endUs - duration, middle)));

  const found: FootageCandidate[] = [];
  for (const inUs of starts) {
    const window = { inUs, outUs: inUs + duration };
    if (window.inUs < 0 || window.outUs > analysis.durationUs) continue;
    if (exclude.some((r) => overlaps(window, r))) continue;
    const shotIds = shots.filter((s) => overlaps(shotSpan(s), window)).map((s) => s.id);
    if (shotIds.length === 0) continue;
    let scene: SceneSummary | null = null;
    if (scenes.length > 0) {
      scene = sceneAt(window.inUs);
      if (!scene || window.outUs > scene.endUs) continue;
    }
    let relation: FootageCandidate["relation"] | null = null;
    if (shotIds.some((id) => evidenceShotIds.has(id))) relation = "same-shot";
    else if (scene && evidenceScene && scene === evidenceScene) relation = "same-scene";
    else if (scene && evidenceSceneIndex >= 0 && Math.abs(scenes.indexOf(scene) - evidenceSceneIndex) === 1) relation = "adjacent-scene";
    if (!relation) continue;
    const distanceUs = Math.max(0, ev.inUs - window.outUs, window.inUs - ev.outUs);
    found.push({ range: { mediaId: evidence.mediaId, ...window }, shotIds, sceneId: scene?.id ?? null, relation, distanceUs });
  }

  found.sort((a, b) => a.distanceUs - b.distanceUs || RELATION_RANK[a.relation] - RELATION_RANK[b.relation] || a.range.inUs - b.range.inUs);
  const offered: FootageCandidate[] = [];
  for (const candidate of found) {
    if (offered.length === limit) break;
    if (offered.some((o) => overlaps(o.range, candidate.range))) continue;
    offered.push(candidate);
  }
  return offered;
};
