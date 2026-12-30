/**
 * The in-memory source library (C1 of #398, #403): the read interface of
 * `src/types/source-library.ts` over one snapshot of collections and
 * analyses. Pure and synchronous; reading the files a snapshot comes from is
 * the ingestion's work (B2).
 *
 * Every read is over the transcript's readable words (corrections applied,
 * breath words left out). Quotes are found exactly as the claim quote check
 * finds them (`locateQuote`, over those words joined by single spaces), so a
 * quote the check accepts in a transcript chunk always resolves to words and
 * times. Text search compares words as the narration check does
 * (`comparableWords`). Chunks follow scenes and overlap where a scene must be
 * cut, so research reads dialogue in its context (#398).
 *
 * `resolveQuote` over a whole media gives the first place the media says the
 * quote; evidence quoted from a research document resolves with
 * `resolveChunkQuote`, which gives the place in that document, so a line said
 * twice is anchored where the document that cites it holds it.
 */
import { createHash } from "node:crypto";

import { locateQuote } from "@/lib/video/autopilot/verification";
import { foldName } from "@/lib/video/library/names";
import { assertSnapshot, check } from "@/lib/video/library/snapshot-validation";
import { comparableWords } from "@/lib/video/narration/alignment";
import { canonicalJson } from "@/lib/video/production/changes/realization";
import type { SpokenAnchor, TranscriptWord } from "@/types/production";
import type {
  CharacterHit,
  ContextOptions,
  LibrarySnapshot,
  MediaAnalysis,
  MomentContext,
  SceneSummary,
  SourceCollection,
  SourceLibrary,
  TextHit,
  TranscriptChunk,
  WordSpan,
} from "@/types/source-library";

/** The most characters of one research document: half of what research reads of a page (`RESEARCH_PAGE_CHARS`). */
export const CHUNK_CHARS = 6_000;
export const DEFAULT_SEARCH_LIMIT = 50;
export const MAX_SEARCH_LIMIT = 500;
/** How many sentences the chunks of a scene too long for one repeat from the chunk before. */
export const CHUNK_OVERLAP_SENTENCES = 3;
export const DEFAULT_CONTEXT_SENTENCES = 3;
export const MAX_CONTEXT_SENTENCES = 20;

export { SourceLibraryError } from "@/lib/video/library/snapshot-validation";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A word as every read gives it: its correction's text, if it has one. */
interface Readable {
  id: string;
  text: string;
  startUs: number;
  endUs: number;
}

/** The words joined by single spaces, with where each word is in that text. */
interface Spelled {
  text: string;
  offsets: Array<{ start: number; end: number }>;
}

function spell(words: readonly Readable[], from = 0, to = words.length): Spelled {
  let text = "";
  const offsets: Spelled["offsets"] = [];
  for (let i = from; i < to; i++) {
    if (text) text += " ";
    offsets.push({ start: text.length, end: text.length + words[i].text.length });
    text += words[i].text;
  }
  return { text, offsets };
}

/** The first and last word a character range touches, or null when it touches none. */
function wordsAt(offsets: Spelled["offsets"], at: { start: number; end: number }): [number, number] | null {
  let first = -1;
  let last = -1;
  for (let i = 0; i < offsets.length; i++) {
    if (offsets[i].end > at.start && offsets[i].start < at.end) {
      if (first < 0) first = i;
      last = i;
    }
  }
  return first < 0 ? null : [first, last];
}

const clock = (us: number) => {
  const s = Math.floor(us / 1_000_000);
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/** What is worked out once of one video, whatever library it is read in. */
interface Prepared {
  analysis: MediaAnalysis;
  /** The readable words, in time order. */
  words: Readable[];
  /** Every transcript word's id, breath words included, to its place in the transcript. */
  transcriptIndex: Map<string, number>;
  /** For each transcript word, the first readable word at or after it (`words.length` when none). */
  readableFrom: number[];
  /** For each transcript word, the last readable word at or before it (-1 when none). */
  readableTo: number[];
  /** `chars[i]` is the characters of the first `i` readable words, each with the space after it. */
  chars: number[];
  spelled: Spelled;
  /** The sentences as [first, end) readable-word ranges, in order; together they hold every readable word once. */
  sentences: Array<[number, number]>;
  /** Each readable word's sentence. */
  sentenceOf: number[];
  /** Each sentence's scene: the one its first word starts in. */
  sentenceScene: Array<SceneSummary | null>;
  /** Every comparable token of every readable word, with the word it came from. */
  tokens: Array<{ token: string; word: number }>;
}
type Indexed = Prepared & { collection: SourceCollection };

const sceneAt = (analysis: MediaAnalysis, us: number): SceneSummary | null => analysis.scenes.find((s) => s.startUs <= us && us < s.endUs) ?? null;

/**
 * What was worked out of each video, for as long as its analysis is held: a
 * library that differs in a few videos from another, as a production's own
 * does (`withFilmWords`), shares the rest with it, or two videos made at once
 * would hold a long series several times over.
 */
const prepared = new WeakMap<MediaAnalysis, Prepared>();

function index(collection: SourceCollection, analysis: MediaAnalysis): Indexed {
  let its = prepared.get(analysis);
  if (!its) prepared.set(analysis, (its = prepare(analysis)));
  return { ...its, collection };
}

function prepare(analysis: MediaAnalysis): Prepared {
  const all: readonly TranscriptWord[] = analysis.transcript.words;
  const corrections = new Map(analysis.transcript.corrections.map((c) => [c.wordId, c.text]));
  const words: Readable[] = [];
  const readableTo: number[] = [];
  for (const w of all) {
    if (w.kind !== "breath") words.push({ id: w.id, text: corrections.get(w.id) ?? w.text, startUs: w.startUs, endUs: w.endUs });
    readableTo.push(words.length - 1);
  }
  const readableFrom: number[] = new Array(all.length);
  for (let i = all.length - 1, next = words.length; i >= 0; i--) {
    if (all[i].kind !== "breath") next = readableTo[i];
    readableFrom[i] = next;
  }
  const transcriptIndex = new Map(all.map((w, i) => [w.id, i]));
  const chars = [0];
  for (const w of words) chars.push(chars[chars.length - 1] + w.text.length + 1);

  // Sentences in readable words; a sentence of breath words alone has none, and a word outside every sentence stands alone.
  const sentences: Array<[number, number]> = [];
  const inSentence = new Set<number>();
  for (const u of analysis.transcript.utterances) {
    const first = transcriptIndex.get(u.wordIds[0])!;
    const from = readableFrom[first];
    const to = readableTo[first + u.wordIds.length - 1] + 1;
    if (from >= to) continue;
    sentences.push([from, to]);
    for (let i = from; i < to; i++) inSentence.add(i);
  }
  words.forEach((_, i) => inSentence.has(i) || sentences.push([i, i + 1]));
  sentences.sort((a, b) => a[0] - b[0]);
  const sentenceOf: number[] = new Array(words.length);
  sentences.forEach(([from, to], k) => {
    for (let i = from; i < to; i++) sentenceOf[i] = k;
  });
  const tokens: Indexed["tokens"] = [];
  words.forEach((w, i) => comparableWords(w.text).forEach((token) => tokens.push({ token, word: i })));
  return {
    analysis,
    words,
    transcriptIndex,
    readableFrom,
    readableTo,
    chars,
    spelled: spell(words),
    sentences,
    sentenceOf,
    sentenceScene: sentences.map(([from]) => sceneAt(analysis, words[from].startUs)),
    tokens,
  };
}

/** A count option: its default when absent or not a number, otherwise its whole part within [0, max]. */
const bounded = (value: number | undefined, fallback: number, max: number) =>
  Math.max(0, Math.min(max, Math.floor(typeof value === "number" && Number.isFinite(value) ? value : fallback)));

/** The library over one snapshot. Throws `SourceLibraryError` when the snapshot breaks the contract. */
export function createSourceLibrary(snapshot: LibrarySnapshot): SourceLibrary {
  assertSnapshot(snapshot);
  const collections = [...snapshot.collections].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byId = new Map<string, SourceCollection>();
  const owner = new Map<string, SourceCollection>();
  for (const c of collections) {
    check(!byId.has(c.id), `collection ${c.id} is listed twice`);
    byId.set(c.id, c);
    for (const m of c.mediaIds) {
      check(owner.get(m) !== c, `collection ${c.id} lists media ${m} twice`);
      check(!owner.has(m), `media ${m} is in more than one collection`);
      owner.set(m, c);
    }
  }
  const indexed = new Map<string, Indexed>();
  for (const analysis of snapshot.analyses) {
    const collection = owner.get(analysis.mediaId);
    check(collection !== undefined, `media ${analysis.mediaId} has an analysis but is in no collection`);
    check(!indexed.has(analysis.mediaId), `media ${analysis.mediaId} has two analyses`);
    indexed.set(analysis.mediaId, index(collection, analysis));
  }
  /** Media in collection order, then each collection's own order. */
  const ordered = (collectionId?: string): Indexed[] =>
    collections
      .filter((c) => collectionId === undefined || c.id === collectionId)
      .flatMap((c) => c.mediaIds.map((m) => indexed.get(m)).filter((x): x is Indexed => x !== undefined));

  const span = (ix: Indexed, first: number, last: number): WordSpan => {
    const w = ix.words;
    const anchor: SpokenAnchor = { mediaId: ix.analysis.mediaId, fromWordId: w[first].id, toWordId: w[last].id };
    return {
      mediaId: ix.analysis.mediaId,
      text: w.slice(first, last + 1).map((x) => x.text).join(" "),
      anchor,
      range: { mediaId: ix.analysis.mediaId, inUs: w[first].startUs, outUs: w[last].endUs },
    };
  };
  const sentenceSpan = (ix: Indexed, k: number) => span(ix, ix.sentences[k][0], ix.sentences[k][1] - 1);
  /** The readable words an anchor names, as [first, last], or null. */
  const resolve = (anchor: SpokenAnchor): { ix: Indexed; first: number; last: number } | null => {
    const ix = indexed.get(anchor.mediaId);
    const from = ix?.transcriptIndex.get(anchor.fromWordId);
    const to = ix?.transcriptIndex.get(anchor.toWordId);
    if (!ix || from === undefined || to === undefined || from > to) return null;
    const first = ix.readableFrom[from];
    const last = ix.readableTo[to];
    return first <= last ? { ix, first, last } : null;
  };

  const versionOf = (cs: SourceCollection[]) =>
    sha256(canonicalJson({ collections: cs, analyses: cs.flatMap((c) => c.mediaIds.map((m) => indexed.get(m)?.analysis ?? null)) }));

  const chunks = new Map<string, TranscriptChunk[]>();
  const chunkById = new Map<string, { ix: Indexed; chunk: TranscriptChunk; from: number }>();
  const chunksOf = (collection: SourceCollection): TranscriptChunk[] => {
    const cached = chunks.get(collection.id);
    if (cached) return cached;
    const out: TranscriptChunk[] = [];
    for (const ix of ordered(collection.id)) {
      const { words, sentences } = ix;
      const size = (from: number, to: number) => ix.chars[to] - ix.chars[from];
      /** One chunk of the readable words [from, to), which lie in sentences [s0, s1). */
      const emit = (from: number, to: number, s0: number, s1: number) => {
        const { text, offsets } = spell(words, from, to);
        const sceneIds: string[] = [];
        for (let k = s0; k < s1; k++) {
          const id = ix.sentenceScene[k]?.id;
          if (id && sceneIds[sceneIds.length - 1] !== id) sceneIds.push(id);
        }
        const chunk: TranscriptChunk = {
          id: `${ix.analysis.mediaId}:${words[from].id}`,
          collectionId: collection.id,
          mediaId: ix.analysis.mediaId,
          title: `${collection.title}, ${clock(words[from].startUs)}-${clock(words[to - 1].endUs)}`,
          text,
          words: offsets.map((o, k) => ({ wordId: words[from + k].id, ...o })),
          range: { mediaId: ix.analysis.mediaId, inUs: words[from].startUs, outUs: words[to - 1].endUs },
          sha256: sha256(text),
          sceneIds,
        };
        out.push(chunk);
        chunkById.set(chunk.id, { ix, chunk, from });
      };
      /** Sentences [s0, s1) cut at sentence ends, each chunk after the first repeating up to 3 sentences of the one before. */
      const cut = (s0: number, s1: number) => {
        let i = s0;
        while (i < s1) {
          const [from, to] = sentences[i];
          if (size(from, to) > CHUNK_CHARS) {
            // Only a sentence longer than a chunk is cut between words.
            for (let start = from; start < to; ) {
              let end = start + 1;
              while (end < to && size(start, end + 1) <= CHUNK_CHARS) end++;
              emit(start, end, i, i + 1);
              start = end;
            }
            i++;
            continue;
          }
          let end = i + 1;
          while (end < s1 && size(from, sentences[end][1]) <= CHUNK_CHARS) end++;
          emit(from, sentences[end - 1][1], i, end);
          if (end >= s1) break;
          let overlap = Math.min(CHUNK_OVERLAP_SENTENCES, end - i - 1);
          while (overlap > 0 && size(sentences[end - overlap][0], sentences[end][1]) > CHUNK_CHARS) overlap--;
          i = end - overlap;
        }
      };
      if (ix.analysis.scenes.length === 0) {
        cut(0, sentences.length);
        continue;
      }
      // Whole scenes, as many as fit; a scene too long for one chunk is cut on its own.
      let pack = -1;
      let packEnd = -1;
      const flush = () => {
        if (pack >= 0) emit(sentences[pack][0], sentences[packEnd - 1][1], pack, packEnd);
        pack = -1;
      };
      for (let g0 = 0; g0 < sentences.length; ) {
        let g1 = g0 + 1;
        while (g1 < sentences.length && ix.sentenceScene[g1] === ix.sentenceScene[g0]) g1++;
        if (size(sentences[g0][0], sentences[g1 - 1][1]) > CHUNK_CHARS) {
          flush();
          cut(g0, g1);
        } else {
          if (pack >= 0 && size(sentences[pack][0], sentences[g1 - 1][1]) > CHUNK_CHARS) flush();
          if (pack < 0) pack = g0;
          packEnd = g1;
        }
        g0 = g1;
      }
      flush();
    }
    chunks.set(collection.id, out);
    return out;
  };

  return {
    version: versionOf(collections),
    collections: () => [...collections],
    collection: (id) => byId.get(id) ?? null,
    collectionOf: (mediaId) => owner.get(mediaId) ?? null,
    analysis: (mediaId) => indexed.get(mediaId)?.analysis ?? null,
    collectionVersion: (id) => {
      const c = byId.get(id);
      return c ? versionOf([c]) : null;
    },
    searchText(query, options) {
      const wanted = comparableWords(query);
      const limit = bounded(options?.limit, DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);
      const hits: TextHit[] = [];
      if (wanted.length === 0) return hits;
      for (const ix of ordered(options?.collectionId)) {
        const t = ix.tokens;
        for (let i = 0; i + wanted.length <= t.length && hits.length < limit; i++) {
          if (!wanted.every((token, k) => t[i + k].token === token)) continue;
          // A match starts at a word's first token and ends at a word's last.
          if (i > 0 && t[i - 1].word === t[i].word) continue;
          const end = i + wanted.length - 1;
          if (end + 1 < t.length && t[end + 1].word === t[end].word) continue;
          const hit = span(ix, t[i].word, t[end].word);
          hits.push({ ...hit, collectionId: ix.collection.id, sceneId: sceneAt(ix.analysis, hit.range.inUs)?.id ?? null });
        }
        if (hits.length >= limit) break;
      }
      return hits;
    },
    searchCharacter(name, options) {
      const wanted = foldName(name);
      const limit = bounded(options?.limit, DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);
      const hits: CharacterHit[] = [];
      if (!wanted) return hits;
      for (const ix of ordered(options?.collectionId)) {
        for (const scene of ix.analysis.scenes) {
          if (hits.length >= limit) return hits;
          const named = scene.characters.some((c) => {
            const folded = foldName(c);
            return folded === wanted || folded.split(" ").includes(wanted);
          });
          if (named) hits.push({ collectionId: ix.collection.id, mediaId: ix.analysis.mediaId, scene });
        }
      }
      return hits;
    },
    // Over the whole media, so a line said twice resolves to the first place it is said; a quote read from a research document resolves with `resolveChunkQuote`.
    resolveQuote(mediaId, quote) {
      const ix = indexed.get(mediaId);
      if (!ix) return null;
      const at = locateQuote(ix.spelled.text, quote);
      const words = at && wordsAt(ix.spelled.offsets, at);
      return words ? span(ix, words[0], words[1]) : null;
    },
    researchDocuments(collectionId) {
      const c = byId.get(collectionId);
      return c ? [...chunksOf(c)] : [];
    },
    resolveChunkQuote(chunkId, quote) {
      // A media id is a SHA-256 in hex, so it holds no ":" and the first one ends it, whatever the word id after it holds.
      const colon = chunkId.indexOf(":");
      const c = colon < 0 ? undefined : owner.get(chunkId.slice(0, colon));
      if (c) chunksOf(c);
      const found = chunkById.get(chunkId);
      if (!found) return null;
      const at = locateQuote(found.chunk.text, quote);
      const words = at && wordsAt(found.chunk.words, at);
      return words ? span(found.ix, found.from + words[0], found.from + words[1]) : null;
    },
    spanOf(anchor) {
      const r = resolve(anchor);
      return r ? span(r.ix, r.first, r.last) : null;
    },
    contextOf(anchor, options?: ContextOptions): MomentContext | null {
      const r = resolve(anchor);
      if (!r) return null;
      const { ix } = r;
      const n = bounded(options?.sentences, DEFAULT_CONTEXT_SENTENCES, MAX_CONTEXT_SENTENCES);
      const first = ix.sentenceOf[r.first];
      const last = ix.sentenceOf[r.last];
      const range = (from: number, to: number) => {
        const spans: WordSpan[] = [];
        for (let k = Math.max(0, from); k < Math.min(ix.sentences.length, to); k++) spans.push(sentenceSpan(ix, k));
        return spans;
      };
      const scene = sceneAt(ix.analysis, ix.words[r.first].startUs);
      const sceneSentences: WordSpan[] = [];
      if (scene) {
        ix.sentences.forEach(([from, to], k) => {
          if (ix.words.slice(from, to).some((w) => scene.startUs <= w.startUs && w.startUs < scene.endUs)) sceneSentences.push(sentenceSpan(ix, k));
        });
      }
      return {
        mediaId: ix.analysis.mediaId,
        scene,
        sceneSentences,
        at: range(first, last + 1),
        before: range(first - n, first),
        after: range(last + 1, last + 1 + n),
      };
    },
  };
}
