/**
 * Text subtitles as a transcript (#417, B2 of #398). A media's embedded text
 * subtitle stream (SubRip, WebVTT, ASS or mov_text) is what its people say,
 * as its makers wrote it down, so it is read before speech recognition is
 * considered. FFmpeg converts the chosen stream to SubRip, which is parsed
 * here, cleaned of what is not spoken, and laid out as words timed within
 * each cue and sentences that keep the library's guarantees.
 *
 * Subtitle text is untrusted input: every read is bounded, nothing runs
 * through a shell, every path goes to FFmpeg with the `file:` protocol, and
 * no subtitle text is logged.
 */
import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Transcript, TranscriptWord } from "@/types/production";
import { fileUrl, runTool, ToolError } from "../media/tools";

/** Codecs FFmpeg reads as text; image subtitles (PGS, DVB, VobSub) need recognising their pictures and are left alone. */
const TEXT_CODECS = new Set(["subrip", "srt", "webvtt", "ass", "ssa", "mov_text", "text"]);
/** Languages read as the film's own words: English, or no language stated. Any other language is a translation. */
const ENGLISH = new Set(["en", "eng"]);
const UNSTATED = new Set(["", "und", "unk", "mis", "zxx"]);
const MAX_SRT_BYTES = 16 * 1024 * 1024;
const MAX_CUES = 50_000;
/**
 * A cue's text is cut at this many characters before it is cleaned. A real
 * subtitle cue is a line or two (a few dozen characters, a few hundred at the
 * most), so nothing spoken is lost, and the cleaning of any one cue, and so of
 * a whole document of them, stays small however hostile the file is.
 */
export const MAX_CUE_CHARS = 2000;
/**
 * A transcript holds at most this many words; the cues after them are not read.
 * It is far above any film (a ten-hour one spoken without a pause is about
 * 120,000), and keeps a hostile file of one-letter words from building millions
 * of them in the server's memory and in a transcript no reader could load.
 */
export const MAX_WORDS = 200_000;
/** Cues laid out between two turns of the event loop, so a long document never holds the server for more than a few milliseconds at a time. */
const CUES_PER_TURN = 200;
/** A sentence is closed at this many words even without its punctuation, so a transcript without any stays readable. */
const MAX_SENTENCE_WORDS = 80;
/** A silence at least this long between cues ends a sentence. */
const SENTENCE_GAP_US = 2_000_000;

export interface SubtitleStream {
  /** The stream's index in the file, as FFmpeg's `-map 0:<index>` names it. */
  index: number;
  codec: string;
  /** `en`, or `und` when the file does not say. */
  language: "en" | "und";
  isDefault: boolean;
  hearingImpaired: boolean;
}

export interface Cue {
  startUs: number;
  endUs: number;
  text: string;
}

/** The text subtitle streams of `file` that may be read as its own words, best first. */
export async function subtitleStreams(file: string, signal: AbortSignal): Promise<SubtitleStream[]> {
  const { stdout } = await runTool("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-select_streams", "s", fileUrl(file)], {
    timeoutMs: 60_000,
    maxStdout: 1024 * 1024,
    signal,
  });
  return chooseStreams(stdout);
}

/** Parses ffprobe's streams JSON into the usable text streams, best first. Exported for tests. */
export function chooseStreams(json: string): SubtitleStream[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const streams = (parsed as { streams?: unknown }).streams;
  if (!Array.isArray(streams)) return [];
  const usable: SubtitleStream[] = [];
  for (const s of streams as Array<Record<string, unknown>>) {
    if (!s || typeof s !== "object" || s.codec_type !== "subtitle") continue;
    const codec = typeof s.codec_name === "string" ? s.codec_name : "";
    if (!TEXT_CODECS.has(codec) || !Number.isInteger(s.index) || (s.index as number) < 0) continue;
    const disposition = (s.disposition && typeof s.disposition === "object" ? s.disposition : {}) as Record<string, unknown>;
    if (disposition.forced === 1) continue;
    const tags = (s.tags && typeof s.tags === "object" ? s.tags : {}) as Record<string, unknown>;
    const language = typeof tags.language === "string" ? tags.language.toLowerCase() : "";
    if (!ENGLISH.has(language) && !UNSTATED.has(language)) continue;
    const title = typeof tags.title === "string" ? tags.title : "";
    usable.push({
      index: s.index as number,
      codec,
      language: ENGLISH.has(language) ? "en" : "und",
      isDefault: disposition.default === 1,
      hearingImpaired: disposition.hearing_impaired === 1 || /\b(sdh|hearing)\b/i.test(title),
    });
  }
  const rank = (s: SubtitleStream) => [s.language === "en" ? 0 : 1, s.hearingImpaired ? 1 : 0, s.isDefault ? 0 : 1, s.index];
  return usable.sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
  });
}

/** One subtitle stream of `file`, converted to SubRip by FFmpeg. */
export async function extractSubRip(file: string, stream: SubtitleStream, signal: AbortSignal): Promise<string> {
  const { stdout } = await runTool("ffmpeg", ["-nostdin", "-v", "error", "-i", fileUrl(file), "-map", `0:${stream.index}`, "-f", "srt", "pipe:1"], {
    timeoutMs: 10 * 60_000,
    maxStdout: MAX_SRT_BYTES,
    signal,
  });
  return stdout;
}

const TIMING = /^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})/;

function micros(h: string, m: string, s: string, ms: string): number {
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1_000_000 + Number(ms.padEnd(3, "0")) * 1000;
}

/** The cues of a SubRip document in time order; a block without a timing line is skipped. Exported for tests. */
export function parseSubRip(srt: string): Cue[] {
  const cues: Cue[] = [];
  const lines = srt.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length && cues.length < MAX_CUES; i++) {
    const timing = TIMING.exec(lines[i].trim());
    if (!timing) continue;
    const text: string[] = [];
    let kept = 0;
    // What `spokenLines` will not read is not kept either, so a cue of millions of lines, or one line of millions of characters, costs one pass and no copy.
    for (i++; i < lines.length && lines[i].trim() !== ""; i++) {
      if (kept > MAX_CUE_CHARS) continue;
      const line = boundedText(lines[i]);
      text.push(line);
      kept += line.length + 1;
    }
    const startUs = micros(timing[1], timing[2], timing[3], timing[4]);
    const endUs = micros(timing[5], timing[6], timing[7], timing[8]);
    if (endUs > startUs) cues.push({ startUs, endUs, text: text.join("\n") });
  }
  return cues.map((cue, order) => ({ cue, order })).sort((a, b) => a.cue.startUs - b.cue.startUs || a.order - b.order).map(({ cue }) => cue);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/**
 * A cue's spoken lines: markup, sound descriptions (`[door creaks]`, an
 * all-capital `(SIGHS)`), music notes and speaker labels (`MARA:`) removed.
 * A line opening with a dialogue dash keeps a leading `-` so a new speaker
 * starts a new sentence. Only the first `MAX_CUE_CHARS` characters of the text
 * are read. Exported for tests.
 */
export function spokenLines(text: string): string[] {
  const lines: string[] = [];
  // Every pattern below excludes its own opener from what it spans, so a cue of unclosed openers is scanned once, not once per opener.
  const plain = boundedText(text)
    .replace(/\{[^{}]*\}/g, "")
    .replace(/<[^<>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name: string) => ENTITIES[name])
    .replace(/\\N/gi, "\n");
  for (const raw of plain.split("\n")) {
    let line = raw
      .replace(/\[[^[\]]*\]/g, " ")
      .replace(/\(([^()]*)\)/g, (whole, inner: string) => (/\p{Ll}/u.test(inner) ? whole : " "))
      .replace(/[♪♫#]/g, " ")
      .trim();
    const dash = /^[-‐–]\s*/.exec(line);
    if (dash) line = line.slice(dash[0].length);
    line = line.replace(/^[\p{Lu}][\p{Lu}\p{N} .'-]{0,30}:\s+/u, "").trim();
    if (/[\p{L}\p{N}]/u.test(line)) lines.push(dash ? `- ${line}` : line);
  }
  return lines;
}

/** A cue's text cut at `MAX_CUE_CHARS`, never between the two halves of a character outside the Basic Multilingual Plane. */
function boundedText(text: string): string {
  if (text.length <= MAX_CUE_CHARS) return text;
  const last = text.charCodeAt(MAX_CUE_CHARS - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_CUE_CHARS - 1 : MAX_CUE_CHARS);
}

const SENTENCE_END = /[.!?…]["'”’)\]]*$/u;

/**
 * Lays cues out as a transcript: each cue's words share its time in
 * proportion to their length, start times never go back where cues overlap,
 * and sentences end at their punctuation, at a new speaker's dash, at a
 * silence of two seconds or more, and after at most `MAX_SENTENCE_WORDS`
 * words. It stops at `MAX_WORDS` words, and gives the event loop a turn every
 * `CUES_PER_TURN` cues (and stops there when `signal` has been aborted).
 * Exported for tests.
 */
export async function transcriptFromCues(mediaId: string, cues: Cue[], durationUs: number, language: string, engine: string, signal?: AbortSignal): Promise<Transcript> {
  const words: TranscriptWord[] = [];
  const utterances: Transcript["utterances"] = [];
  let sentence: string[] = [];
  const close = () => {
    if (sentence.length > 0) utterances.push({ id: `s${String(utterances.length + 1).padStart(5, "0")}`, wordIds: sentence });
    sentence = [];
  };
  let lastStart = 0;
  let lastEnd = 0;
  let sinceTurn = 0;
  for (const cue of cues) {
    if (cue.startUs >= durationUs || words.length >= MAX_WORDS) break;
    if (++sinceTurn >= CUES_PER_TURN) {
      sinceTurn = 0;
      await yieldToEventLoop();
      if (signal?.aborted) throw new ToolError("aborted", "the subtitles were not read to the end because the job runner was stopped");
    }
    const tokens: Array<{ text: string; newSpeaker: boolean }> = [];
    for (const line of spokenLines(cue.text)) {
      const newSpeaker = line.startsWith("- ");
      const parts = (newSpeaker ? line.slice(2) : line).split(/\s+/).filter(Boolean);
      parts.forEach((part, k) => {
        if (/[\p{L}\p{N}]/u.test(part)) tokens.push({ text: part, newSpeaker: newSpeaker && k === 0 });
        else if (tokens.length > 0) tokens[tokens.length - 1].text += part;
      });
    }
    if (tokens.length === 0) continue;
    if (cue.startUs - lastEnd >= SENTENCE_GAP_US) close();
    const start = Math.max(cue.startUs, lastStart);
    const end = Math.max(start, Math.min(cue.endUs, durationUs));
    const total = tokens.reduce((sum, t) => sum + t.text.length + 1, 0);
    let before = 0;
    for (const token of tokens) {
      if (words.length >= MAX_WORDS) break;
      if (token.newSpeaker) close();
      const startUs = start + Math.round(((end - start) * before) / total);
      const endUs = Math.min(end, start + Math.round(((end - start) * (before + token.text.length)) / total));
      before += token.text.length + 1;
      const id = `w${String(words.length + 1).padStart(6, "0")}`;
      words.push({ id, text: token.text, startUs, endUs: Math.max(startUs, endUs), kind: "word" });
      sentence.push(id);
      lastStart = startUs;
      if (SENTENCE_END.test(token.text) || sentence.length >= MAX_SENTENCE_WORDS) close();
    }
    lastEnd = end;
  }
  close();
  return { mediaId, engine, language, words, utterances, corrections: [] };
}
