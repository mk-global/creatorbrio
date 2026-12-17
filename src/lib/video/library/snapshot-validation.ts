/**
 * What a library snapshot must be before the library reads it (C1 of #398,
 * #403). A snapshot is built from files that background jobs wrote, so it is
 * untrusted: every collection and analysis is checked for its shape (the
 * types it names, its enumerations, its identifiers) and for the contract's
 * guarantees (time order, tiling, scenes on their shots), and one that breaks
 * either is refused with a `SourceLibraryError` naming the collection or
 * media and what is wrong, never a bare `TypeError` and never a path.
 */
import { COLLECTION_RIGHTS_BASES, COLLECTION_USES } from "@/types/source-library";
import type { LibrarySnapshot, MediaAnalysis, SourceCollection } from "@/types/source-library";
import { isCollectionId } from "./collection-id";

/** A snapshot that breaks the contract's guarantees; the message names the collection or media, never a path. */
export class SourceLibraryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceLibraryError";
  }
}

export function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new SourceLibraryError(message);
}

/** The longest word, sentence, shot or scene id. */
const MAX_ID_CHARS = 128;
/** The media registry's media id: the SHA-256 of the file's bytes, in lowercase hex (`src/lib/video/media/registry.ts`). */
const MEDIA_ID = /^[0-9a-f]{64}$/;
/** A correction's text: words separated by single spaces. */
const CORRECTION_TEXT = /^\S+(?: \S+)*$/u;
const WORD_KINDS: readonly unknown[] = ["word", "filler", "breath"];
const TRANSCRIPT_ORIGINS: readonly unknown[] = ["subtitles", "speech-recognition"];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isInt = (value: unknown): value is number => Number.isInteger(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isId = (value: unknown): value is string => isText(value) && value.length <= MAX_ID_CHARS;
const isMediaId = (value: unknown): value is string => typeof value === "string" && MEDIA_ID.test(value);
const isIdentity = (value: unknown) => isRecord(value) && isText(value.id) && isText(value.version);
const oneOf = (list: readonly unknown[], value: unknown) => list.includes(value);
/** An untrusted value as a message names it: a string cut short, anything else by its type. */
const shown = (value: unknown) => (typeof value === "string" ? JSON.stringify(value.slice(0, 64)) : `(a value of type ${typeof value})`);

/** The snapshot's own shape, then each collection and each analysis; the links between them are the library's. */
export function assertSnapshot(snapshot: unknown): asserts snapshot is LibrarySnapshot {
  check(isRecord(snapshot) && Array.isArray(snapshot.collections) && Array.isArray(snapshot.analyses), "the snapshot is not an object holding a list of collections and a list of analyses");
  snapshot.collections.forEach(assertCollection);
  snapshot.analyses.forEach(assertAnalysis);
}

function assertCollection(value: unknown, position: number): asserts value is SourceCollection {
  check(isRecord(value), `collection #${position} is not an object`);
  const { id, title, rights, mediaIds, createdAt } = value;
  check(isCollectionId(id), `collection id ${shown(id)} is not a valid id`);
  const at = `collection ${id}`;
  check(isText(title), `${at} has no title`);
  check(isRecord(rights), `${at} has no rights`);
  check(oneOf(COLLECTION_RIGHTS_BASES, rights.basis), `${at} has a rights basis that is not ${COLLECTION_RIGHTS_BASES.join(" or ")}`);
  check(oneOf(COLLECTION_USES, rights.use), `${at} has a use that is not ${COLLECTION_USES.join(" or ")}`);
  check(rights.licence === null || isText(rights.licence), `${at} has a licence that is neither a name nor null`);
  const { credits } = rights;
  check(Array.isArray(credits) && credits.length > 0, `${at} has no credits`);
  check(credits.every(isText), `${at} has a credit that is empty or not text`);
  check(rights.note === null || typeof rights.note === "string", `${at} has a note that is neither text nor null`);
  check(rights.decidedBy === "person", `${at} has a rights decision that was not the person's`);
  check(isText(rights.decidedAt), `${at} has no time for its rights decision`);
  check(isText(createdAt), `${at} has no creation time`);
  check(Array.isArray(mediaIds), `${at} has no list of media`);
  check(mediaIds.every(isMediaId), `${at} lists a media id that is not a SHA-256 in lowercase hex`);
}

function assertAnalysis(value: unknown, position: number): asserts value is MediaAnalysis {
  check(isRecord(value), `analysis #${position} is not an object`);
  const { mediaId } = value;
  check(isMediaId(mediaId), `analysis #${position} has media id ${shown(mediaId)}, which is not a SHA-256 in lowercase hex`);
  const at = `the analysis of media ${mediaId}`;
  assertShape(value, at);
  // The shape is now known, so the relations between its parts can be read as typed.
  assertRelations(value as unknown as MediaAnalysis, at);
}

/**
 * What is wrong with a scene's own fields, as the message the library refuses
 * it with (naming `at` and the scene), or null when each is the type the
 * contract names. The one rule both the library and the reader of stored
 * scenes (`scenesFit`) apply, so the reader never passes on a scene the
 * library would refuse the whole snapshot for.
 */
export function sceneFault(s: unknown, at: string, position: number): string | null {
  if (!isRecord(s)) return `${at} has scene #${position} that is not an object`;
  if (!isId(s.id)) return `${at} has scene #${position} whose id is not text of 1 to ${MAX_ID_CHARS} characters`;
  if (!(isInt(s.startUs) && isInt(s.endUs))) return `${at} has scene ${s.id} whose times are not whole microseconds`;
  if (!(Array.isArray(s.shotIds) && s.shotIds.every((id) => typeof id === "string"))) return `${at} has scene ${s.id} without a list of shot ids`;
  if (!(Array.isArray(s.characters) && s.characters.every(isText))) return `${at} has scene ${s.id} whose characters are not a list of names`;
  if (!(typeof s.summary === "string" && s.summary.trim().length > 0)) return `${at} has scene ${s.id} without a summary`;
  return null;
}

/** Every part of an analysis is the type, enumeration and identifier the contract names. */
function assertShape(a: Record<string, unknown>, at: string): void {
  check(isInt(a.durationUs) && a.durationUs > 0, `${at} has no positive duration`);
  check(oneOf(TRANSCRIPT_ORIGINS, a.transcriptOrigin), `${at} has a transcript origin that is neither subtitles nor speech-recognition`);
  const { transcript, shots, scenes, analysers } = a;

  check(isRecord(transcript) && typeof transcript.mediaId === "string", `${at} has no transcript`);
  const { words, utterances, corrections } = transcript;
  check(Array.isArray(words) && Array.isArray(utterances) && Array.isArray(corrections), `${at} has a transcript without its words, sentences or corrections`);
  words.forEach((w, i) => {
    check(isRecord(w), `${at} has word #${i} that is not an object`);
    check(isId(w.id), `${at} has word #${i} whose id is not text of 1 to ${MAX_ID_CHARS} characters`);
    check(typeof w.text === "string" && w.text.length > 0 && !/\s/u.test(w.text), `${at} has word ${w.id} that is empty or holds white space`);
    check(oneOf(WORD_KINDS, w.kind), `${at} has word ${w.id} that is not a word, filler or breath`);
    check(isInt(w.startUs) && isInt(w.endUs), `${at} has word ${w.id} whose times are not whole microseconds`);
  });
  utterances.forEach((u, i) => {
    check(isRecord(u), `${at} has sentence #${i} that is not an object`);
    check(isId(u.id), `${at} has sentence #${i} whose id is not text of 1 to ${MAX_ID_CHARS} characters`);
    check(Array.isArray(u.wordIds) && u.wordIds.every((id) => typeof id === "string"), `${at} has sentence ${u.id} without a list of word ids`);
  });
  corrections.forEach((c, i) => {
    check(isRecord(c) && typeof c.wordId === "string" && typeof c.text === "string", `${at} has correction #${i} without a word id and text`);
  });

  check(Array.isArray(shots), `${at} has no list of shots`);
  shots.forEach((s, i) => {
    check(isRecord(s), `${at} has shot #${i} that is not an object`);
    check(isId(s.id), `${at} has shot #${i} whose id is not text of 1 to ${MAX_ID_CHARS} characters`);
    check(isInt(s.startUs) && isInt(s.endUs), `${at} has shot ${s.id} whose times are not whole microseconds`);
  });

  check(Array.isArray(scenes), `${at} has no list of scenes`);
  scenes.forEach((s, i) => {
    const fault = sceneFault(s, at, i);
    if (fault !== null) throw new SourceLibraryError(fault);
  });

  check(isRecord(analysers) && isIdentity(analysers.transcript) && isIdentity(analysers.shots), `${at} has no identity for its transcript or shot analyser`);
  check(analysers.scenes === null || isIdentity(analysers.scenes), `${at} has a scene analyser that is neither an identity nor null`);
}

/** The guarantees of the contract: time order, tiling, sentences and scenes on their words and shots. */
function assertRelations(a: MediaAnalysis, at: string): void {
  check(a.transcript.mediaId === a.mediaId, `${at} holds another media's transcript`);
  const ids = new Map<string, number>();
  let previous = 0;
  a.transcript.words.forEach((w, i) => {
    check(!ids.has(w.id), `${at} repeats word id ${w.id}`);
    check(w.startUs >= previous && w.endUs >= w.startUs && w.endUs <= a.durationUs, `${at} has word ${w.id} out of time order`);
    ids.set(w.id, i);
    previous = w.startUs;
  });
  const sentenced = new Set<number>();
  for (const u of a.transcript.utterances) {
    const positions = u.wordIds.map((id) => ids.get(id));
    check(positions.length > 0 && positions.every((p, k) => p !== undefined && (k === 0 || p === positions[k - 1]! + 1)), `${at} has sentence ${u.id} whose words are not consecutive`);
    for (const p of positions) {
      check(!sentenced.has(p!), `${at} has word ${a.transcript.words[p!].id} in more than one sentence`);
      sentenced.add(p!);
    }
  }
  const corrected = new Set<string>();
  for (const c of a.transcript.corrections) {
    check(ids.has(c.wordId), `${at} corrects unknown word ${c.wordId}`);
    check(!corrected.has(c.wordId), `${at} corrects word ${c.wordId} twice`);
    check(CORRECTION_TEXT.test(c.text), `${at} corrects word ${c.wordId} to text that is empty or not single-spaced`);
    corrected.add(c.wordId);
  }

  // The media has a positive duration, so its shots, which tile it, cannot be none.
  check(a.shots.length > 0, `${at} has no shots`);
  const shotAt = new Map<string, number>();
  let end = 0;
  a.shots.forEach((s, i) => {
    check(!shotAt.has(s.id), `${at} repeats shot id ${s.id}`);
    check(s.startUs === end && s.endUs > s.startUs, `${at} has shots that do not tile the media at ${s.id}`);
    shotAt.set(s.id, i);
    end = s.endUs;
  });
  check(end <= a.durationUs, `${at} has shots that run past the media's end`);
  check(end === a.durationUs, `${at} has shots that stop before the media ends`);

  check(a.analysers.scenes !== null || a.scenes.length === 0, `${at} has scenes but no scene analyser to name`);
  const sceneIds = new Set<string>();
  let sceneEnd = 0;
  for (const scene of a.scenes) {
    check(!sceneIds.has(scene.id), `${at} repeats scene id ${scene.id}`);
    sceneIds.add(scene.id);
    check(scene.shotIds.length > 0, `${at} has scene ${scene.id} with no shots`);
    const positions = scene.shotIds.map((id) => shotAt.get(id));
    check(positions.every((p) => p !== undefined), `${at} has scene ${scene.id} naming an unknown shot`);
    check(positions.every((p, k) => k === 0 || p === positions[k - 1]! + 1), `${at} has scene ${scene.id} whose shots are not consecutive shots of the media in order`);
    const first = a.shots[positions[0]!];
    const last = a.shots[positions[positions.length - 1]!];
    check(first.startUs === scene.startUs && last.endUs === scene.endUs, `${at} has scene ${scene.id} whose times are not its shots'`);
    check(scene.startUs >= sceneEnd, `${at} has scene ${scene.id} out of time order or overlapping the scene before it`);
    sceneEnd = scene.endUs;
  }
}
