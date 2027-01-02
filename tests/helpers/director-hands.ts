/** A video Claude and a person both cut (#622), with a stand-in's voices: what the tests of that share. */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { clipsOf } from "@/lib/video/director/describe";
import { knownParts, slotsOf, theirClips } from "@/lib/video/director/remember";
import type { ProductionOp } from "@/lib/video/production/changes";
import { wordsOf } from "@/lib/video/narration/transcripts";
import { playedWords } from "@/lib/video/production/narration";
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

export class Hands {
  private constructor(readonly ws: DirectorWorkspace) {}

  /** A video whose own voice speaks at another pace than the draft's, unless `rate` is 1. */
  static async begin({ rate = 1.15, ...options }: WorkspaceOptions & { rate?: number } = {}): Promise<Hands> {
    const ws = await directorWorkspace({ voices: true, ...options });
    await ws.create({ voice: { ...PAID_VOICE, defaultDirection: { rate } } });
    await ws.begin({ task: "help" });
    return new Hands(ws);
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
  async heard(): Promise<string[]> {
    const { fps } = (await this.doc()).format;
    const out: string[] = [];
    for (const take of await this.voices()) {
      const transcript = (await this.ws.options.service.readTranscript(ID, take.source.mediaId))!;
      out.push(...playedWords(take, wordsOf(transcript), fps).map((w) => w.text));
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
