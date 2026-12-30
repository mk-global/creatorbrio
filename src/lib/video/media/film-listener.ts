/**
 * Listens to a film and reads its own subtitles (#600), on this computer and
 * on the original, a few seconds of it at a time.
 *
 * Subtitles kept as pictures, as a disc has them, are told apart by their
 * packets without decoding anything: one with a picture begins a line and a
 * nearly empty one clears it. FFmpeg then draws the lines of a stretch once
 * each and Tesseract, where it is installed, reads them; without it their
 * times are still known. Subtitles kept as text are read as they are.
 *
 * What is heard is told from how loud the centre is beside the sides: people
 * and what they do are in the centre of a film's sound, and a score or a song
 * is beside them. A film in stereo is told by how tonal it is (`tonal.ts`).
 *
 * Subtitles are untrusted input: every read is bounded and none is logged.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NOTES, tonality } from "@/lib/video/autopilot/tonal";
import type { SourceRange } from "@/types/production";
import { soundStream, type AudioFacts } from "./facts";
import { VOICE_STEP_US, type FilmCue, type FilmHearing, type FilmSoundKind, type HeardFilm } from "./film-hearing";
import type { MediaRegistry } from "./registry";
import { fileUrl, runTool, toolPath } from "./tools";

const S = 1_000_000;
/** A stretch is a few seconds of a film, so one that takes longer is on a drive that does not answer. */
const TIMEOUT_MS = 30_000;
/** How many answers are remembered. */
const MOST_KEPT = 400;
/** The longest stretch read at once: more than any scene, less than would hold the server's memory. */
const LONGEST_US = 15 * 60 * S;

// -- The film's own subtitles --------------------------------------------------

const PICTURES = "hdmv_pgs_subtitle";
const TEXTS = new Set(["subrip", "srt", "webvtt", "ass", "ssa", "mov_text", "text"]);
const ENGLISH = new Set(["en", "eng"]);
const UNSTATED = new Set(["", "und", "unk", "mis", "zxx"]);
/** A packet of a picture subtitle no larger than this, in bytes, shows nothing: it clears the line before it. */
const CLEARS_BYTES = 60;
/** How far before a stretch the line on screen at its start is looked for, and the longest a line is taken to stay, in microseconds. */
const BEFORE_US = 10 * S;
const LONGEST_CUE_US = 12 * S;
/** How many lines are drawn and read in one run: FFmpeg refuses to choose more than a hundred frames, and a run has to end in time. How many frames a second they are drawn at. */
export const CUES_AT_ONCE = 40;
const DRAWN_FPS = 10;

export interface SubtitleTrack {
  /** Its place among the file's subtitle streams. */
  index: number;
  pictures: boolean;
}

/** The subtitle track that says what is said in English, from ffprobe's JSON: not a forced or a commentary's one, and rather one whose language is stated. Null when there is none that can be read. */
export function chooseTrack(json: string): SubtitleTrack | null {
  let streams: unknown;
  try {
    streams = (JSON.parse(json) as { streams?: unknown }).streams;
  } catch {
    return null;
  }
  if (!Array.isArray(streams)) return null;
  const usable = (streams as Array<Record<string, unknown> | null>).flatMap((s, index) => {
    const codec = typeof s?.codec_name === "string" ? s.codec_name : "";
    if (!s || (codec !== PICTURES && !TEXTS.has(codec))) return [];
    const disposition = (s.disposition ?? {}) as Record<string, unknown>;
    const tags = (s.tags ?? {}) as Record<string, unknown>;
    const title = typeof tags.title === "string" ? tags.title : "";
    const language = typeof tags.language === "string" ? tags.language.toLowerCase() : "";
    if (disposition.forced === 1 || disposition.comment === 1 || /comment|forced|signs/i.test(title)) return [];
    if (!ENGLISH.has(language) && !UNSTATED.has(language)) return [];
    return [{ index, pictures: codec === PICTURES, rank: (ENGLISH.has(language) ? 0 : 2) + (codec === PICTURES ? 1 : 0) }];
  });
  const [best] = usable.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return best ? { index: best.index, pictures: best.pictures } : null;
}

/** When each line of a picture subtitle track is on screen, from ffprobe's `pts_time,duration_time,size` lines: until the next packet, whether that clears it or shows another. */
export function cueTimes(csv: string): Array<{ startUs: number; endUs: number }> {
  const packets = csv.split(/\r?\n/).flatMap((line) => {
    const [pts, , size] = line.split(",");
    const at = Math.round(Number(pts) * S);
    return pts && Number.isFinite(at) && at >= 0 ? [{ at, shows: Number(size) > CLEARS_BYTES }] : [];
  });
  packets.sort((a, b) => a.at - b.at);
  return packets.flatMap(({ at, shows }, i) => {
    const endUs = Math.min(packets[i + 1]?.at ?? at + LONGEST_CUE_US, at + LONGEST_CUE_US);
    return shows && endUs > at ? [{ startUs: at, endUs }] : [];
  });
}

/** What opens a line one of several people says, in brackets what is only heard, and the notes sung lines are marked with. */
const DASH = /^[\s"']*[-\u2010-\u2015~=_]+\s*/;
const BRACKETED = /\([^()]*\)|\[[^[\]]*\]/g;
const NOTE = /[\u2669-\u266f]/;
/** How text recognition sees a note at the start and the end of a line: never how a sentence begins and ends. */
const readAsNotes = (text: string) => /^\s*[#$&*£]/.test(text) && /[#$&*£]$/.test(text.trimEnd()) && text.replace(/\s+/g, "").length > 2;
/** A speaker's name before what they say, as "ANNA:" or "MAN 2:". */
const SPEAKER = /^\s*[A-Z][A-Z .'\d-]{1,24}:\s+/;

/** What one subtitle says, as its film's makers wrote it: without who says it, what is only heard, and what recognition makes of a capital I. */
export function cueText(raw: string): Pick<FilmCue, "text" | "kind"> {
  const lines = raw.slice(0, 2_000).split(/\r?\n/).map((l) => l.replace(/<[^>]{0,64}>|\{\\[^}]{0,64}\}/g, "").trim()).filter(Boolean);
  const whole = lines.join(" ");
  if (!whole) return { text: null };
  const sung = NOTE.test(whole) || readAsNotes(whole);
  const spoken = lines
    // Brackets can open on one line and close on the next.
    .join("\n").replace(BRACKETED, " ").split("\n")
    .map((l) => l.replace(DASH, "").replace(SPEAKER, "").replace(/[\u2669-\u266f]/g, " ").replace(/(^|[\s"'(])[|l](?=$|[\s,.?!'])/g, "$1I"))
    .join(" ").replace(/\s+/g, " ").trim();
  if (sung) return { text: spoken.replace(/^[#$&*£\s]+|[#$&*£\s]+$/g, "") || null, kind: "sung" };
  if (/[\p{L}\p{N}]/u.test(spoken)) return { text: spoken };
  return { text: whole.replace(/[()[\]]/g, " ").replace(/\s+/g, " ").trim(), kind: "sound" };
}

async function readPictures(file: string, track: SubtitleTrack, range: SourceRange, size: { width: number; height: number }, signal?: AbortSignal): Promise<FilmCue[]> {
  const from = Math.max(0, range.inUs - BEFORE_US);
  const options = { timeoutMs: TIMEOUT_MS, maxStdout: 4 * 1024 * 1024, ...(signal ? { signal } : {}) };
  const interval = `${from / S}%${(range.outUs + LONGEST_CUE_US) / S}`;
  const { stdout } = await runTool("ffprobe", ["-v", "error", "-select_streams", `s:${track.index}`, "-read_intervals", interval, "-show_entries", "packet=pts_time,duration_time,size", "-of", "csv=p=0", fileUrl(file)], options);
  const cues = cueTimes(stdout).filter((c) => c.startUs < range.outUs && c.endUs > range.inUs);
  const unread = cues.map((c): FilmCue => ({ ...c, text: null }));
  if (cues.length === 0 || !toolPath("tesseract")) return unread;
  const out: FilmCue[] = [];
  for (let i = 0; i < cues.length; i += CUES_AT_ONCE) {
    const some = cues.slice(i, i + CUES_AT_ONCE);
    out.push(...(await drawnAndRead(file, track, some, size, signal).catch((error: unknown) => {
      if (signal?.aborted) throw error;
      return unread.slice(i, i + CUES_AT_ONCE);
    })));
  }
  return out;
}

/** What FFmpeg's `select` keeps some frames by. */
export const choosing = (frames: readonly number[]): string => frames.map((n) => `eq(n\\,${n})`).join("+");

/**
 * Which lines have a picture of their own, in the order FFmpeg writes the pictures: by frame, which is not always the order
 * the lines begin in. Two on screen within a tenth of a second would be one picture, and nobody knows which is which.
 */
export const drawnAlone = (frames: readonly number[]): number[] => frames.map((_, i) => i).filter((i) => frames.indexOf(frames[i]) === frames.lastIndexOf(frames[i])).sort((a, b) => frames[a] - frames[b]);

/** The text of some lines: each drawn once on black, a moment after it appears, and all of them read in one run. */
async function drawnAndRead(file: string, track: SubtitleTrack, cues: ReadonlyArray<{ startUs: number; endUs: number }>, { width, height }: { width: number; height: number }, signal?: AbortSignal): Promise<FilmCue[]> {
  const dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-cues-"));
  try {
    const from = Math.max(0, cues[0].startUs - S);
    const seconds = (Math.max(...cues.map((c) => c.endUs)) - from) / S;
    const frames = cues.map((c) => Math.round(((c.startUs + Math.min(S / 2, (c.endUs - c.startUs) / 2) - from) / S) * DRAWN_FPS));
    const alone = drawnAlone(frames);
    if (alone.length === 0) return cues.map((c) => ({ ...c, text: null }));
    const graph = `color=black:s=${width}x${height}:r=${DRAWN_FPS}:d=${seconds.toFixed(3)}[b];[b][0:s:${track.index}]overlay=eof_action=pass,select='${choosing(alone.map((i) => frames[i]))}',format=gray,negate[v]`;
    const options = { timeoutMs: TIMEOUT_MS + cues.length * 500, maxStdout: 4 * 1024 * 1024, ...(signal ? { signal } : {}) };
    await runTool("ffmpeg", ["-nostdin", "-v", "error", "-ss", `${from}us`, "-i", fileUrl(file), "-filter_complex", graph, "-map", "[v]", "-fps_mode", "passthrough", path.join(dir, "%04d.png")], options);
    const list = path.join(dir, "list.txt");
    await writeFile(list, alone.map((_, i) => path.join(dir, `${String(i + 1).padStart(4, "0")}.png`)).join("\n"));
    const { stdout } = await runTool("tesseract", [list, "stdout", "--psm", "6", "-l", "eng"], options);
    const pages = stdout.split("\f");
    return cues.map((c, i) => ({ ...c, ...(alone.includes(i) ? cueText(pages[alone.indexOf(i)] ?? "") : { text: null }) }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const TIMING = /^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{3})/;

async function readTexts(file: string, track: SubtitleTrack, range: SourceRange, signal?: AbortSignal): Promise<FilmCue[]> {
  const from = Math.max(0, range.inUs - BEFORE_US);
  const { stdout } = await runTool("ffmpeg", ["-nostdin", "-v", "error", "-ss", `${from}us`, "-i", fileUrl(file), "-t", `${range.outUs - from}us`, "-map", `0:s:${track.index}`, "-f", "srt", "pipe:1"], { timeoutMs: TIMEOUT_MS, maxStdout: 4 * 1024 * 1024, ...(signal ? { signal } : {}) });
  return stdout.replace(/^\uFEFF/, "").split(/\r?\n\r?\n/).flatMap((block): FilmCue[] => {
    const lines = block.split(/\r?\n/);
    const at = lines.findIndex((l) => TIMING.test(l.trim()));
    if (at < 0) return [];
    const n = TIMING.exec(lines[at].trim())!.slice(1).map(Number);
    const us = (i: number) => from + ((n[i] * 60 + n[i + 1]) * 60 + n[i + 2]) * S + n[i + 3] * 1000;
    const cue = { startUs: us(0), endUs: us(4) };
    return cue.endUs > cue.startUs && cue.startUs < range.outUs && cue.endUs > range.inUs ? [{ ...cue, ...cueText(lines.slice(at + 1).join("\n")) }] : [];
  });
}

// -- What is heard -------------------------------------------------------------

const RATE = 16_000;
const RUMBLE_HZ = 150;
/** What a step without any sound counts as, and below what a film is silent, in dBFS. */
const NOTHING_DB = -100;
const SILENT_DB = -62;
/** How far the sides stand above the centre when nobody and nothing in the picture is heard, in dB, and how loud they must be for that to be music and not a hiss. */
const SIDES_OVER_DB = 15;
const AUDIBLE_DB = -48;
/** How tonal a stereo film's sound is on average when it is a score: real rooms measured 6.7 to 12 and scores 13.4 to 28.8 (#582). */
const SCORE_TONE = 13;
/** A sudden sound: this much louder within a tenth of a second than anything in the third of a second before, and at least this loud, in dB. */
const RISE_DB = 12;
const LOUD_DB = -34;
/** Louder than this on the whole, in dBFS, something is going on and it is no room, however evenly it goes on. */
const EVENT_DB = -30;
const ONSET_STEPS = 10;
const CALM_STEPS = 33;

interface Samples {
  centre: Float64Array;
  /** Left and right as one, without rumble, or null in a film without a centre. */
  sides: Float64Array | null;
  /** All of it as one. */
  all: Float64Array;
  lufs: number | null;
}

/** A stretch of a film's sound, decoded once, with its loudness as the finished video plays it. */
async function listen(file: string, audio: AudioFacts, range: Pick<SourceRange, "inUs" | "outUs">, loudness: boolean, signal?: AbortSignal): Promise<Samples> {
  const centred = audio.channels >= 6;
  const [split, heard] = loudness ? ["asplit=2[a][b];[a]", `;[b]aresample=48000,aformat=channel_layouts=stereo,ebur128=framelog=quiet[l]`] : ["", ""];
  const graph = `[0:${soundStream(audio)}]${split}${centred ? "pan=3.0|c0=FL|c1=FR|c2=FC," : ""}aresample=${RATE}${centred ? "" : ",aformat=channel_layouts=mono"}[s]${heard}`;
  const chunks: Buffer[] = [];
  const { stderrTail } = await runTool(
    "ffmpeg",
    ["-hide_banner", "-nostats", "-nostdin", "-ss", `${range.inUs}us`, "-t", `${range.outUs - range.inUs}us`, "-i", fileUrl(file), "-filter_complex", graph, "-map", "[s]", "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1", ...(loudness ? ["-map", "[l]", "-f", "null", "-"] : [])],
    { timeoutMs: TIMEOUT_MS, maxStdout: 128 * 1024 * 1024, onStdout: (chunk) => chunks.push(chunk), ...(signal ? { signal } : {}) }
  );
  const pcm = Buffer.concat(chunks);
  const channels = centred ? 3 : 1;
  const count = Math.floor(pcm.length / 2 / channels);
  const channel = (c: number) => Float64Array.from({ length: count }, (_, i) => pcm.readInt16LE((i * channels + c) * 2) / 32_768);
  const found = [...stderrTail.matchAll(/I:\s+(-?\d+(?:\.\d+)?) LUFS/g)].at(-1);
  const lufs = found && Number(found[1]) > -70 ? Number(found[1]) : null;
  if (!centred) {
    const all = channel(0);
    return { centre: all, sides: null, all, lufs };
  }
  const [left, right, centre] = [channel(0), channel(1), channel(2)];
  return { centre, sides: withSides(withoutRumble(left), withoutRumble(right)), all: centre.map((c, i) => c * Math.SQRT1_2 + (left[i] + right[i]) / 2), lufs };
}

/** Left and right as one that is as loud as they are, whatever they play against each other. */
const withSides = (left: Float64Array, right: Float64Array) => left.map((l, i) => Math.hypot(l, right[i]));

/** The level of each step of some samples, in dBFS. */
export function levelsOf(samples: Float64Array, step = (RATE * VOICE_STEP_US) / S): number[] {
  return Array.from({ length: Math.floor(samples.length / step) }, (_, n) => {
    let sum = 0;
    for (let i = n * step; i < (n + 1) * step; i++) sum += samples[i] ** 2;
    return Math.max(NOTHING_DB, 10 * Math.log10(sum / step + 1e-12));
  });
}

/** Some samples without what is below a voice, in which a room's rumble is louder than anyone in it. */
export function withoutRumble(samples: Float64Array): Float64Array {
  const keeps = 1 / (1 + (2 * Math.PI * RUMBLE_HZ) / RATE);
  const out = new Float64Array(samples.length);
  for (let i = 1; i < samples.length; i++) out[i] = keeps * (out[i - 1] + samples[i] - samples[i - 1]);
  return out;
}

const power = (samples: Float64Array) => 10 * Math.log10(samples.reduce((sum, x) => sum + x * x, 0) / Math.max(1, samples.length) + 1e-12);

/** The steps something sudden begins at, in some levels a VOICE_STEP_US apart. */
export function onsetsIn(levels: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = CALM_STEPS; i + 1 < levels.length; i++) {
    const before = Math.max(...levels.slice(i - CALM_STEPS, i));
    const peak = Math.max(...levels.slice(i, i + ONSET_STEPS));
    if (peak < LOUD_DB || peak - before < RISE_DB) continue;
    // Where it leaves what came before, not where it is first noticed.
    let at = i;
    while (levels[at] < before + 3) at++;
    out.push(at);
    i = at + CALM_STEPS;
  }
  return out;
}

/** What some samples sound like. */
export function soundOf({ centre, sides, all }: Pick<Samples, "centre" | "sides" | "all">): { kind: FilmSoundKind; onsets: number[] } {
  const levels = levelsOf(all);
  const onsets = onsetsIn(levels);
  const beside = sides ? power(sides) : null;
  const over = beside === null ? 0 : beside - power(withoutRumble(centre));
  if (Math.max(power(all), beside ?? NOTHING_DB) < SILENT_DB) return { kind: "silence", onsets: [] };
  if (beside !== null && beside > AUDIBLE_DB && over >= SIDES_OVER_DB) return { kind: "music", onsets };
  if (beside === null) {
    const tones = tonality(all, RATE, NOTES);
    if (tones.length > 0 && tones.reduce((a, b) => a + b, 0) / tones.length >= SCORE_TONE) return { kind: "music", onsets };
  }
  return { kind: onsets.length > 0 || Math.max(power(all), beside ?? NOTHING_DB) > EVENT_DB ? "effects" : "room", onsets };
}

/** Hears and reads the films of a registry. What was found is kept while it lives: the same few stretches are asked for by several steps. */
export function createFilmHearing(registry: Pick<MediaRegistry, "get" | "originalPath">): FilmHearing {
  const tracks = new Map<string, SubtitleTrack | null>();
  const kept = new Map<string, unknown>();
  /** Null, and not kept, when a tool or the film does not answer; a stop is passed on. */
  async function once<T>(what: string, range: SourceRange, signal: AbortSignal | undefined, read: () => Promise<T | null>): Promise<T | null> {
    const key = `${what}:${range.mediaId}:${range.inUs}:${range.outUs}`;
    if (kept.has(key)) return kept.get(key) as T | null;
    if (range.outUs <= range.inUs || range.outUs - range.inUs > LONGEST_US) return null;
    try {
      const found = await read();
      // What matters is kept by whoever asks; this only spares a pass from measuring twice.
      if (kept.size >= MOST_KEPT) kept.clear();
      kept.set(key, found);
      return found;
    } catch (error) {
      if (signal?.aborted) throw error;
      return null;
    }
  }
  const film = async (mediaId: string) => {
    const record = await registry.get(mediaId);
    return record?.kind === "video" ? { file: registry.originalPath(record), audio: record.facts.audio, size: record.facts.video } : null;
  };
  const trackOf = async (mediaId: string, file: string, signal?: AbortSignal): Promise<SubtitleTrack | null> => {
    if (!tracks.has(mediaId)) {
      const { stdout } = await runTool("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-select_streams", "s", fileUrl(file)], { timeoutMs: TIMEOUT_MS, ...(signal ? { signal } : {}) });
      tracks.set(mediaId, chooseTrack(stdout));
    }
    return tracks.get(mediaId)!;
  };
  return {
    heard: (range, signal) =>
      once("heard", range, signal, async (): Promise<HeardFilm | null> => {
        const found = await film(range.mediaId);
        if (!found) return null;
        if (!found.audio) return { kind: "silence", lufs: null };
        const samples = await listen(found.file, found.audio, range, true, signal);
        if (samples.all.length === 0) return null;
        const { kind, onsets } = soundOf(samples);
        return { kind, lufs: samples.lufs, ...(onsets.length > 0 ? { onsets: onsets.map((n) => range.inUs + n * VOICE_STEP_US) } : {}) };
      }),
    cues: (range, signal) =>
      once("cues", range, signal, async () => {
        const found = await film(range.mediaId);
        const track = found && (await trackOf(range.mediaId, found.file, signal));
        if (!found || !track) return null;
        return track.pictures ? readPictures(found.file, track, range, found.size ?? { width: 1920, height: 1080 }, signal) : readTexts(found.file, track, range, signal);
      }),
    voice: (range, signal) =>
      once("voice", range, signal, async () => {
        const found = await film(range.mediaId);
        if (!found?.audio) return null;
        return levelsOf(withoutRumble((await listen(found.file, found.audio, range, false, signal)).centre));
      }),
  };
}
