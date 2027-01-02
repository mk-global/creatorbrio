/** A video Claude and a person both cut (#622), with a stand-in's voices: what the tests of that share. */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { clipsOf } from "@/lib/video/director/describe";
import { knownParts, slotsOf, theirClips } from "@/lib/video/director/remember";
import type { ProductionOp } from "@/lib/video/production/changes";
import { wordsOf } from "@/lib/video/narration/transcripts";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import type { NarrationRequest, NarrationTake } from "@/lib/video/narration/types";
import { writeWav } from "@/lib/video/narration/wav";
import { playedWords, type TimedWord } from "@/lib/video/production/narration";
import type { MediaView } from "@/lib/video/studio/types";
import type { AudioClip, Clip, Production } from "@/types/production";
import { directorWorkspace, ID, PAID_VOICE, type DirectorWorkspace, type WorkspaceOptions } from "./director-fixtures";

export const ONE = "One two three four five six seven eight nine ten eleven twelve.";
export const TWO = "Alpha beta gamma delta epsilon zeta eta theta.";
export const THREE = "Red orange yellow green blue indigo violet.";
export const LINES = [ONE, TWO, THREE];
export type Cut = Clip & { track: string };
export const end = (c: { start: number; duration: number }) => c.start + c.duration;
export const later = () => new Promise((resolve) => setTimeout(resolve, 5));
export const silent = (film: string, from: number) => ({ film, from, sound: "silent" });
export const part = (film: string, id: string, more: object = {}) => ({ part: { id, title: id, beats: [{ say: ONE, pictures: [silent(film, 0)] }, { say: TWO, pictures: [silent(film, 8)] }], ...more } });
export const beatsOf = (film: string, lines: readonly string[]) => lines.map((line) => ({ say: line, pictures: [silent(film, Math.max(0, LINES.indexOf(line)) * 7)] }));
export const quieter = (id: string, value = -9) => ({ op: "setClipKeyframes", clipId: id, property: "gainDb", keyframes: [{ frame: 0, value }] });
export const title = (id: string, start: number, duration: number) => ({ op: "insertClip", trackId: "t-titles", clip: { id, kind: "graphics", start, duration, layer: "front", capability: { id: "title.card", version: "1.0.0", params: { title: "Mine" } } } });

/** The same numbers every time for one seed. */
export function numbers(seed: number) {
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

/** How a voice says one word: how long, against the stand-in's, and the milliseconds of quiet after it. */
export type Saying = (voiceId: string, word: number, text: string) => { length: number; quiet: number };

/** A voice with words and pauses of its own, heard in the sound as well. */
class OwnPace extends StandInNarrationEngine {
  constructor(private readonly saying: Saying) {
    super({ plan: "creator" });
  }
  override async narrate(request: NarrationRequest): Promise<NarrationTake> {
    const take = await super.narrate(request);
    let at = 30;
    const words = take.words.map((word, i) => {
      const { length, quiet } = this.saying(request.voiceId, i, request.text);
      const said = { ...word, startMs: at, endMs: at + Math.max(60, Math.round((word.endMs - word.startMs) * length)) };
      at = said.endMs + Math.round(quiet);
      return said;
    });
    const durationMs = at + 100;
    const samples = new Int16Array(Math.round((durationMs / 1000) * take.sampleRate));
    const sample = (ms: number) => Math.round((ms / 1000) * take.sampleRate);
    for (const w of words) for (let i = sample(w.startMs); i < sample(w.endMs); i++) samples[i] = Math.round(1200 * Math.sin((2 * Math.PI * 220 * i) / take.sampleRate));
    // No two voices make the same file.
    samples[samples.length - 1] = request.voiceId.length;
    return { ...take, wav: writeWav(samples, take.sampleRate), durationMs, words };
  }
}

/** Words and pauses as uneven as a real voice's, and the same for the same line. */
export const uneven: Saying = (voiceId, word, text) => {
  const any = numbers([...`${voiceId}${word}${text}`].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) | 0, 7));
  const some = () => 0.5 + any(1000) / 1000;
  return { length: some(), quiet: some() * (any(4) === 0 ? 300 : 50) };
};

export class Hands {
  private constructor(readonly ws: DirectorWorkspace) {}

  /** A video whose own voice speaks at another pace than the draft's, unless `rate` is 1. */
  static async begin({ rate = 1.15, saying, ...options }: WorkspaceOptions & { rate?: number; saying?: Saying } = {}): Promise<Hands> {
    const ws = await directorWorkspace({ voices: true, ...options });
    await ws.create({ voice: { ...PAID_VOICE, defaultDirection: { rate } } });
    await ws.begin({ task: "help" });
    const hands = new Hands(ws);
    if (saying) {
      const engine = new OwnPace(saying);
      ws.options.narration.engine = () => engine;
      Object.assign(ws, { engine });
      hands.restart();
    }
    return hands;
  }

  /** Only the video's own voice speaks from now on, and no free one. */
  onlyOwnVoice() {
    this.ws.options.narration.installation = () => ({ elevenlabs: { configured: true }, local: { configured: false } }) as never;
    this.restart();
  }

  get film() {
    return this.ws.film.slice(0, 8);
  }
  private open: ReturnType<DirectorWorkspace["tools"]> | null = null;
  /** Claude's tools, in one session until the server is started again. */
  get tools() {
    return (this.open ??= this.ws.tools());
  }
  restart() {
    this.ws.restart();
    this.open = null;
  }
  /** Calls a tool of Claude's. */
  call = (name: string, args: unknown = {}) => this.tools.call(name, args);
  edit = (ops: unknown[], they_asked?: string) => this.call("edit_timeline", { why: "An edit", ops, ...(they_asked ? { they_asked } : {}) });
  doc = () => this.ws.doc();
  clips = async (): Promise<Cut[]> => clipsOf(await this.doc()).map(({ track, clip }) => ({ ...clip, track: track.id }));
  clip = async (id: string) => (await this.clips()).find((c) => c.id === id);
  voices = async () => (await this.clips()).filter((c) => c.track === "t-narration").sort((a, b) => a.start - b.start) as unknown as Array<AudioClip & { track: string }>;
  lines = async () => (await this.doc()).script!.sections.flatMap((s) => s.lines);
  /** Where each clip is. */
  places = async () => new Map((await this.clips()).map((c) => [c.id, [c.start, c.duration] as const]));
  slots = async () => {
    const doc = await this.doc();
    return slotsOf(doc, await knownParts(this.tools.desk, doc));
  };
  theirs = async () => [...(await theirClips(this.tools.desk, await this.doc())).keys()].sort();

  /** The narrator's words in the order they are heard. */
  heard = async () => (await this.spoken()).map((w) => w.text);

  /** The same, with the frame each begins at. */
  async spoken(): Promise<TimedWord[]> {
    const { fps } = (await this.doc()).format;
    const out: TimedWord[] = [];
    for (const take of await this.voices()) {
      const transcript = (await this.ws.options.service.readTranscript(ID, take.source.mediaId))!;
      out.push(...playedWords(take, wordsOf(transcript), fps));
    }
    return out;
  }

  /** What a person does on the timeline; what the document has no room for is refused. */
  async byHand(...ops: unknown[]) {
    const loaded = await this.ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    return this.ws.store.apply(ID, { id: `hand-${Math.random().toString(36).slice(2)}`, baseRevision: loaded.state.history.current.revision, at: new Date().toISOString(), by: "user", summary: "By hand", ops: ops as ProductionOp[] });
  }
  async hand(...ops: unknown[]) {
    const made = await this.byHand(...ops);
    if (made.status !== "applied") throw new Error(JSON.stringify(made));
    await later();
  }
  /** An edit as the Studio makes it. */
  async studio(plan: (doc: Production) => { ops: ProductionOp[] } | null) {
    const made = plan(await this.doc());
    if (!made) throw new Error("the Studio offers no such edit");
    await this.hand(...made.ops);
  }
  async back(step: "undo" | "redo") {
    const loaded = await this.ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    return this.ws.store[step](ID, { changeSetId: `${step}-${Math.random().toString(36).slice(2)}`, at: new Date().toISOString() }, { expectedGeneration: loaded.state.generation });
  }
  async say(text: string) {
    await later();
    await this.ws.files.update(ID, (r) => void r.messages.push({ id: `m${r.messages.length}`, from: "person", text, at: new Date().toISOString() }));
    await later();
  }

  /** The fixture's film with sound, as the Studio and the registry know it: what is heard moves everything after it when it is held. */
  async heardFilm(): Promise<MediaView[]> {
    const file = path.join(this.ws.dir, "data", "video-media", "objects", this.ws.film, "record.json");
    const record = JSON.parse(await readFile(file, "utf-8"));
    record.facts = { ...record.facts, audio: { codec: "aac", channels: 2, sampleRate: 48_000 }, video: { codec: "h264", width: 1920, height: 1080, fps: 30 } };
    await writeFile(file, JSON.stringify(record));
    this.restart();
    return [{ mediaId: this.ws.film, kind: "video", facts: record.facts }] as unknown as MediaView[];
  }
}
