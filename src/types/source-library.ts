/**
 * The source library contract (C1 of #398, #403): what each imported film
 * says and when, where its shots fall, which characters each scene shows,
 * and on what basis its collection is used.
 *
 * Session B owns this file and implements it (`src/lib/video/library/`, the
 * ingestion jobs and the composition helpers); Session A's research, script
 * and realisation read it. A change to it is agreed on #403 first.
 *
 * Times are integer microseconds into the media, as `TranscriptWord` and a
 * clip's `SourceRange` count them, so a resolved range is a clip's source.
 * The library is derived files keyed by media hash and analyser version:
 * nothing here is part of the production document.
 */
import type { SourceRange, SpokenAnchor, Transcript } from "./production";

// ---------------------------------------------------------------------------
// Collections and their rights basis (F2 on #398)

/**
 * Why a collection's material may be used, recorded once per collection at
 * import and covering every clip from it; there is no per-clip approval.
 * - `open-licence`: the owner's own licence permits it (Creative Commons and
 *   the like), with the licence named and its attribution kept as credits.
 * - `third-party-exception`: third-party material used under a copyright
 *   exception, as the person decided at import. The exception is the basis:
 *   a licence the person records alongside it is information about the
 *   material, never what authorizes the use (#438).
 */
export const COLLECTION_RIGHTS_BASES = ["open-licence", "third-party-exception"] as const;
export type CollectionRightsBasis = (typeof COLLECTION_RIGHTS_BASES)[number];

/**
 * Whether a video made from the collection may be published. `internal-only`
 * is for material whose terms forbid publishing what is made from it, such as
 * a soundtrack under a no-derivatives licence; `note` says why.
 */
export const COLLECTION_USES = ["publishable", "internal-only"] as const;
export type CollectionUse = (typeof COLLECTION_USES)[number];

export interface CollectionRights {
  basis: CollectionRightsBasis;
  /**
   * The licence's name and version, such as "CC BY 3.0", or null. Under
   * `open-licence` it is the licence the use relies on, and it is required.
   * Under `third-party-exception` it is optional information, such as the
   * licence the owner offers the material under: it is not the basis of the
   * use and never implies that the licence authorizes it (#438).
   */
  licence: string | null;
  /** The lines the export package credits, in order; at least one. */
  credits: string[];
  use: CollectionUse;
  /** Why the use is restricted, or anything else the person recorded; null when there is nothing to say. */
  note: string | null;
  /** Always the person: no automatic step decides a basis. */
  decidedBy: "person";
  /** ISO 8601. */
  decidedAt: string;
}

/** A set of media used under one basis: one film's files, or a series' episodes. */
export interface SourceCollection {
  /** Lowercase letters, digits and single hyphens, at most 64 characters. */
  id: string;
  title: string;
  rights: CollectionRights;
  /** Its media, in the collection's own order (episodes in order); each media is in at most one collection. */
  mediaIds: string[];
  /** ISO 8601. */
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Per-media analysis

/** What produced one part of an analysis; a new version writes new files beside the old ones. */
export interface AnalyserIdentity {
  /** Such as "creatorbrio.subtitles", "whisper.cpp:ggml-medium.en", "creatorbrio.shots". */
  id: string;
  version: string;
}

/** A continuous run of frames between two cuts. Shots tile the media without gaps or overlap. */
export interface Shot {
  id: string;
  startUs: number;
  endUs: number;
}

/**
 * A scene: consecutive shots that belong together, written once per media
 * and analyser version from the transcript. It names the characters present
 * as written (a character name, not an identity: there is no character
 * registry and no face recognition).
 */
export interface SceneSummary {
  id: string;
  startUs: number;
  endUs: number;
  /** Its shots, in order: a scene starts at its first shot's start and ends at its last shot's end. */
  shotIds: string[];
  /** Character names as they appear in the source, in order of first appearance; may be empty. */
  characters: string[];
  /** What happens, in one or a few sentences. */
  summary: string;
}

/**
 * Everything the library knows about one media.
 *
 * `transcript` is the production's `Transcript`, unchanged, with two
 * guarantees: its words are in time order with ids unique within the media
 * (so a `spoken` anchor can name them), and each utterance is one sentence,
 * its words consecutive, so an utterance's last word is a sentence end.
 * A media with no speech has a transcript with no words.
 *
 * Every read gives the transcript's readable words: each word as its
 * correction says (at most one correction per word, its text non-empty
 * words separated by single spaces), `filler` words kept as they are heard
 * and `breath` words left out. Span and chunk text, search and quote
 * resolution all read these words, so the claim quote check and
 * `resolveChunkQuote` see the same text. A word outside every utterance
 * reads as a sentence of its own.
 */
export interface MediaAnalysis {
  mediaId: string;
  durationUs: number;
  transcript: Transcript;
  /** Where the words came from: the media's own text subtitles, or speech recognition. */
  transcriptOrigin: "subtitles" | "speech-recognition";
  shots: Shot[];
  scenes: SceneSummary[];
  analysers: {
    transcript: AnalyserIdentity;
    shots: AnalyserIdentity;
    /** Null while no summaries are written: `scenes` is then empty. */
    scenes: AnalyserIdentity | null;
  };
}

/** The library's whole content as read at one moment: what an implementation is built from. */
export interface LibrarySnapshot {
  collections: SourceCollection[];
  /** One analysis per media of every collection; a media with none yet is simply absent. */
  analyses: MediaAnalysis[];
}

// ---------------------------------------------------------------------------
// Reading: search, quotes and research documents

/** A run of readable transcript words, with the anchor and the clip source it maps to. */
export interface WordSpan {
  mediaId: string;
  /** The readable words' text joined by single spaces. */
  text: string;
  /** A `spoken` anchor naming the first and last readable word. */
  anchor: SpokenAnchor;
  /** From the first word's start to the last word's end. */
  range: SourceRange;
}

export interface TextHit extends WordSpan {
  collectionId: string;
  /** The scene the span starts in, when the media has summaries. */
  sceneId: string | null;
}

export interface CharacterHit {
  collectionId: string;
  mediaId: string;
  scene: SceneSummary;
}

export interface SearchOptions {
  /** Only this collection's media. */
  collectionId?: string;
  /** At most this many hits, in collection, media and time order; defaults to 50, at most 500. */
  limit?: number;
}

/**
 * A stretch of one media's transcript given to research as one document
 * source. Its `text` is its readable words joined by single spaces, so the
 * claim quote check reads it as stored, and `words` maps each word back to
 * where it is in that text, so a quote found there resolves to words and
 * times.
 *
 * Chunks keep dialogue in its context. With scene summaries, a chunk holds
 * whole scenes (a sentence belongs to the scene its first word starts in),
 * as many as fit in 6,000 characters; a scene longer than that is cut at
 * sentence ends, and each of its chunks after the first repeats the last
 * sentences of the one before, up to 3 (fewer when the next sentence would
 * not fit beside them). Without summaries the whole transcript is cut the
 * same way. Only a single sentence longer than a chunk is cut between words.
 */
export interface TranscriptChunk {
  /** Stable for a given analysis: "<mediaId>:<first word id>". */
  id: string;
  collectionId: string;
  mediaId: string;
  /** "<collection title>, <start>-<end>", the times as h:mm:ss. */
  title: string;
  text: string;
  /** Each word's id and its [start, end) character offsets in `text`, in order. */
  words: Array<{ wordId: string; start: number; end: number }>;
  range: SourceRange;
  /** SHA-256 of `text`, the research source's `blob`. */
  sha256: string;
  /** The scenes its sentences belong to, in order; empty when the media has no summaries. */
  sceneIds: string[];
}

/** The transcript around a moment, for reading dialogue in its context. */
export interface MomentContext {
  mediaId: string;
  /** The scene the moment's first word starts in; null without summaries. */
  scene: SceneSummary | null;
  /** Every sentence with a word starting in that scene, in order; empty without a scene. */
  sceneSentences: WordSpan[];
  /** The sentences that hold the moment's words, in order. */
  at: WordSpan[];
  /** The sentences just before and just after `at`, crossing scene boundaries, in order. */
  before: WordSpan[];
  after: WordSpan[];
}

export interface ContextOptions {
  /** How many sentences before and after; defaults to 3, at most 20. */
  sentences?: number;
}

/** The read interface every consumer uses. Pure and synchronous: it reads one snapshot. */
export interface SourceLibrary {
  /**
   * SHA-256 of everything this library reads: every collection record and,
   * for every analysis, its analysers and content. A fingerprint that names it
   * reruns only when the library it read has changed.
   */
  readonly version: string;
  collections(): SourceCollection[];
  collection(id: string): SourceCollection | null;
  /** The collection a media belongs to, or null. */
  collectionOf(mediaId: string): SourceCollection | null;
  analysis(mediaId: string): MediaAnalysis | null;
  /** The version of one collection alone: its record and its media's analyses. Null for an unknown collection. */
  collectionVersion(collectionId: string): string | null;
  /**
   * Spans whose words are the query's words, consecutive and in order,
   * compared by their letters and digits as the narration check compares
   * words (case, punctuation and apostrophes ignored); a query with no such
   * word finds nothing.
   */
  searchText(query: string, options?: SearchOptions): TextHit[];
  /** Scenes naming a character, compared without regard to case or accents. */
  searchCharacter(name: string, options?: SearchOptions): CharacterHit[];
  /** The words of a media that say the quote, as the quote check finds it; null when none do. */
  resolveQuote(mediaId: string, quote: string): WordSpan | null;
  /** A collection's transcripts as research documents, in order; empty for an unknown collection. */
  researchDocuments(collectionId: string): TranscriptChunk[];
  /** The words of one chunk that say the quote, as the quote check finds it in the chunk's text; null when it does not. */
  resolveChunkQuote(chunkId: string, quote: string): WordSpan | null;
  /**
   * The readable words a `spoken` anchor names, or null when the media or a
   * word is unknown, the order is reversed, or it names only breath words.
   * An anchor starting or ending at a breath word reads from or to the
   * nearest readable word inside it.
   */
  spanOf(anchor: SpokenAnchor): WordSpan | null;
  /** The transcript around the words an anchor names: its `at` always holds them. Null when `spanOf` is. */
  contextOf(anchor: SpokenAnchor, options?: ContextOptions): MomentContext | null;
}

// ---------------------------------------------------------------------------
// Composition helpers (declared here, implemented by B3)

export interface SnapOptions {
  /** Snap the edges to sentence ends, shot cuts, or both (the default). */
  to?: "sentences" | "shots" | "both";
  /** Room left before the first and after the last word, in microseconds; defaults to 120,000. */
  handlesUs?: number;
}

/**
 * Snaps a range so its edges fall at a sentence's start and end and, where a
 * cut lies within the handles, on that cut; never shortening the words the
 * range holds, and never beyond the media.
 */
export type SnapRange = (library: SourceLibrary, range: SourceRange, options?: SnapOptions) => SourceRange;

export interface FootageCandidate {
  range: SourceRange;
  shotIds: string[];
  sceneId: string | null;
  /** How the footage relates to the evidence: in the same shots, the same scene, or a neighbouring scene. */
  relation: "same-shot" | "same-scene" | "adjacent-scene";
  /** From the evidence's nearest edge to the candidate's nearest edge, in microseconds. */
  distanceUs: number;
}

export interface FootageOptions {
  /** How long the footage must run, in microseconds. */
  durationUs: number;
  /** At most this many candidates, nearest first; defaults to 5. */
  limit?: number;
  /** Ranges not to offer again, such as footage already placed. */
  exclude?: SourceRange[];
}

/** Footage near a piece of evidence (a quote's range) to show under narration about it, made of whole shots where it can be. */
export type FootageCandidates = (library: SourceLibrary, evidence: SourceRange, options: FootageOptions) => FootageCandidate[];

/**
 * Whether a placed dialogue clip says its words: the clip's source range is
 * transcribed again and compared with the anchored words by the narration
 * check's word difference. A check this environment cannot run is `not-run`
 * with its reason, never `passed`.
 */
export type DialogueCheck =
  | { status: "passed" | "failed"; expected: string; heard: string; difference: number; threshold: number; transcriber: string }
  | { status: "not-run"; reason: string };

export type VerifyDialogue = (library: SourceLibrary, clip: { source: SourceRange; anchor: SpokenAnchor }, signal?: AbortSignal) => Promise<DialogueCheck>;
