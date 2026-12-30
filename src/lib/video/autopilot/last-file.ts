/**
 * What can be measured on the finished file and was only heard afterwards by
 * whoever watched it (#603): a sentence joined while the narrator still
 * speaks, a quotation whose first or last word the cut took, a moment of film
 * without the picture it was chosen for or that is a song at full level, and
 * a scene much louder or quieter than what was said before it. Each is told as a fact and
 * holds nothing. What cannot be measured here is left out.
 */
import { soundStream, type AudioFacts } from "@/lib/video/media/facts";
import type { FilmHearing } from "@/lib/video/media/film-hearing";
import { fileUrl, runTool } from "@/lib/video/media/tools";
import { draftOf, draftOps } from "@/lib/video/assistant/draft";
import type { ProductionOp } from "@/lib/video/production/changes";
import { comparableWords } from "@/lib/video/narration/alignment";
import type { Clip, Production, Scene, SourceRange } from "@/types/production";
import type { MediaUnderstanding } from "@/types/understanding";
import { ownedClips } from "./materialize";
import { momentOf } from "./scene-cut";

/** Names this measurement in what is kept of it, so a change here measures again. */
export const LAST_FILE = { id: "autopilot.last-file", version: 1 } as const;

/** How much of a take is listened to on each side of a join, in microseconds, and above what a voice is heard there, in dBFS: the pauses inside takes measured lie below -45. */
export const JOIN_US = 50_000;
const VOICED_DB = -40;
/** How far apart two scenes that follow each other are when a viewer reaches for the volume, in dB. */
export const JUMP_DB = 7;
/** Half seconds quieter than this are pauses, and a scene needs this many louder ones to have a level. */
const PAUSE_DB = -45;
const HEARD_HALVES = 3;
/** Words of a quotation that must be heard before anything is said of the one at its end. */
const WORDS_HEARD = 2;

/** The parts of a scene's plan a look can change, and that can be taken back by themselves. */
const PLANNED = ["title", "durationTargetMs", "visual", "captions", "cut"] as const;

export interface LastFact {
  code: "voiced_join" | "word_cut" | "picture_missed" | "song_played" | "level_jump";
  sceneId: string;
  message: string;
}

export interface LastFileInput {
  doc: Production;
  /** How loud the file is, in dB, one number for every `everyS` seconds; null when it could not be read. */
  levels: { db: readonly number[]; everyS: number } | null;
  /** How loud a stretch of a narration take is, in dBFS, or null when it cannot be read. */
  take(range: SourceRange): Promise<number | null>;
  /** What is said in a clip of film, heard on its own, or null when nothing here can hear it. */
  says(range: SourceRange): Promise<string[] | null>;
  /** What the library has seen of its films. */
  watched: readonly MediaUnderstanding[];
  hearing?: FilmHearing;
}

type Sounding = Extract<Clip, { kind: "audio" | "video" }>;

const clock = (frame: number, fps: number) => {
  const s = Math.floor(frame / fps);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** The word a cut took from the start or the end of a quotation, by what is heard in its clip; null when it is whole or too little of it is heard to say. */
export function wordCut(quoted: string, heard: readonly string[]): { word: string; at: "first" | "last" } | null {
  const said = comparableWords(quoted);
  const words = comparableWords(heard.join(" "));
  if (said.length <= WORDS_HEARD) return null;
  const isAt = (part: readonly string[], from: number) => part.every((w, i) => words[from + i] === w);
  // What is heard begins with the second word, or ends with the last but one: a word heard wrongly stands in the place of the right one and is no cut.
  if (words[0] !== said[0] && isAt(said.slice(1, 1 + WORDS_HEARD), 0)) return { word: said[0], at: "first" };
  if (words.at(-1) !== said.at(-1) && isAt(said.slice(-1 - WORDS_HEARD, -1), words.length - WORDS_HEARD)) return { word: said.at(-1)!, at: "last" };
  return null;
}

/** How loud a short stretch of a file's sound is on the whole, in dBFS; null when there is none in it. Fails as `runTool` does. */
export async function levelAt(file: string, audio: AudioFacts, range: Pick<SourceRange, "inUs" | "outUs">, signal?: AbortSignal): Promise<number | null> {
  const chunks: Buffer[] = [];
  const args = ["-nostdin", "-v", "error", "-ss", `${range.inUs}us`, "-i", fileUrl(file), "-t", `${range.outUs - range.inUs}us`, "-map", `0:${soundStream(audio)}`, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"];
  await runTool("ffmpeg", args, { timeoutMs: 20_000, onStdout: (chunk) => chunks.push(chunk), ...(signal ? { signal } : {}) });
  const pcm = Buffer.concat(chunks);
  const count = Math.floor(pcm.length / 2);
  if (count === 0) return null;
  let sum = 0;
  for (let i = 0; i < count; i++) sum += (pcm.readInt16LE(i * 2) / 32_768) ** 2;
  return 10 * Math.log10(sum / count + 1e-12);
}

/** The level of a stretch of the file, as its louder half seconds have it: pauses and room do not make a scene quiet. */
function levelOf({ db, everyS }: NonNullable<LastFileInput["levels"]>, from: number, to: number, fps: number): number | null {
  const heard = db.slice(Math.ceil(from / fps / everyS), Math.floor(to / fps / everyS)).filter((d) => d > PAUSE_DB).sort((a, b) => a - b);
  return heard.length < HEARD_HALVES ? null : heard[Math.floor(heard.length * 0.75)];
}

const linesOf = (doc: Production, scene: Scene) => {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines.map((l) => [l.id, l] as const)));
  return scene.scriptLineIds.flatMap((id) => lines.get(id) ?? []);
};

/** What of the finished video could not be measured here, in words: a tool, a model or a drive that is not there. */
export type Unmeasured = "how loud it is" | "the joins of its narration" | "the ends of its quotations";

/** What a fact is known by: where that could not be measured, its absence says nothing. */
export const MEASURED_BY: Partial<Record<LastFact["code"], Unmeasured>> = {
  level_jump: "how loud it is",
  voiced_join: "the joins of its narration",
  word_cut: "the ends of its quotations",
};

/** Every fact of the finished video, in its order, and what could not be measured. `only` limits it to some scenes. */
export async function lastFacts({ doc, levels, take, says, watched, hearing }: LastFileInput, only?: ReadonlySet<string>, signal?: AbortSignal): Promise<{ facts: LastFact[]; unmeasured: Unmeasured[] }> {
  const { fps } = doc.format;
  const facts: LastFact[] = [];
  const unmeasured = new Set<Unmeasured>(levels ? [] : ["how loud it is"]);
  const pictures = new Map(watched.map((u) => [u.mediaId, u.moments]));
  let before: number | null = null;
  for (const scene of doc.storyboard?.scenes ?? []) {
    const clips = ownedClips(doc, scene.id).map((o) => o.clip as Clip).filter((c): c is Sounding => c.kind === "audio" || c.kind === "video").sort((a, b) => a.start - b.start);
    if (clips.length === 0) continue;
    const level = levels && levelOf(levels, clips[0].start, Math.max(...clips.map((c) => c.start + c.duration)), fps);
    const jump = level !== null && before !== null ? level - before : 0;
    // Film that plays by itself may well be quiet: only where it is loud is it told of, and what comes after it is held against what was said before.
    const wordless = momentOf(scene) !== null;
    if (!wordless) before = level ?? before;
    if (only && !only.has(scene.id)) continue;
    const add = (code: LastFact["code"], frame: number, message: string) => facts.push({ code, sceneId: scene.id, message: `At ${clock(frame, fps)} ${message}.` });
    if (jump >= JUMP_DB || (jump <= -JUMP_DB && !wordless)) add("level_jump", clips[0].start, `the sound is suddenly ${Math.round(Math.abs(jump))} dB ${jump > 0 ? "louder" : "quieter"} than what was said before it`);

    const voice = clips.filter((c) => c.id.startsWith(`${scene.id}-voice`));
    for (const [i, c] of voice.entries()) {
      const next = voice[i + 1];
      if (!next || next.source.mediaId !== c.source.mediaId || next.source.inUs === c.source.outUs) continue;
      const sides = [{ ...c.source, inUs: c.source.outUs - JOIN_US }, { ...next.source, outUs: next.source.inUs + JOIN_US }];
      const heard = await Promise.all(sides.map(take));
      if (heard.includes(null)) unmeasured.add("the joins of its narration");
      if (heard.every((db) => db !== null && db > VOICED_DB)) add("voiced_join", next.start, "the narration is joined while the narrator is still speaking");
    }

    const quoted = clips.find((c) => c.id === `${scene.id}-dialogue`);
    if (quoted) {
      const heard = await says(quoted.source);
      if (!heard) unmeasured.add("the ends of its quotations");
      const cut = heard && wordCut(linesOf(doc, scene).map((l) => l.text).join(" "), heard);
      if (cut) add("word_cut", cut.at === "first" ? quoted.start : quoted.start + quoted.duration, `the ${cut.at} word of the quotation, "${cut.word}", is not heard: the cut may have taken it`);
    }

    const moment = momentOf(scene);
    const played = moment && clips.find((c) => c.id === `${scene.id}-moment`);
    if (played) {
      const { mediaId, inUs, outUs } = played.source;
      const near = (pictures.get(mediaId) ?? []).filter((m) => m.startUs < outUs && m.endUs > inUs).flatMap((m) => m.pictures);
      if (near.length > 0 && !near.some((p) => p.atUs >= inUs && p.atUs < outUs)) add("picture_missed", played.start, "a moment of film plays without the picture it was chosen for");
      const quiet = played.kind === "video" && (played.audio?.gainDb ?? []).some((k) => k.value <= -6);
      if (!quiet && (await hearing?.heard(played.source, signal).catch(() => null))?.kind === "music") add("song_played", played.start, "a moment of film plays a song or a score at full level");
    }
  }
  return { facts, unmeasured: [...unmeasured] };
}

/**
 * The operations that give some scenes back the plan they had before the last look changed them, without what was
 * changed since; none when nothing is left of what it changed there, or when it gave a scene other words.
 */
export function takenBack(doc: Production, look: { before: Production; after: Production }, scenes: ReadonlySet<string>): { ops: ProductionOp[]; scenes: string[] } {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const draft = draftOf(doc);
  const back: string[] = [];
  for (const now of draft.scenes) {
    const [was, made] = [look.before, look.after].map((d) => d.storyboard?.scenes.find((s) => s.id === now.id));
    if (!scenes.has(now.id) || !was || !made || !same(was.scriptLineIds, now.scriptLineIds)) continue;
    const changed = PLANNED.filter((k) => !same(was[k], made[k]));
    if (changed.length === 0 || changed.some((k) => !same(made[k], now[k]))) continue;
    for (const k of changed) {
      if (was[k] === undefined) delete now[k as "cut"];
      else Object.assign(now, { [k]: structuredClone(was[k]) });
    }
    back.push(now.id);
  }
  return { ops: back.length > 0 ? draftOps(draft) : [], scenes: back };
}
