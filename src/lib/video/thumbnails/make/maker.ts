/**
 * Makes concepts in the background (#614): reads what the video is, thinks of
 * reasons to click, gets the pictures, designs each concept and looks at the
 * results once. Every step is kept as soon as it is done, so stopping, a
 * failure or a restart loses nothing and going on repeats nothing.
 *
 * One project works on one thing at a time, and at most two projects at once.
 */
import { imageServiceRunning, makePicture } from "@/lib/image-service";
import { claudeThumbnailCaller, ThumbnailFailure, type ThumbnailCaller } from "../claude";
import { NotInLibrary } from "../store";
import { MAKE_LIMITS, type Turn, type Wish, type Work } from "./project";
import type { Asked } from "./change";
import { alive, sourcesOf, type Sources } from "./sources";
import { changeProject, listProjects, newId, readProject, type StoredProject } from "./store";

import { Making, said } from "./making";

const AT_ONCE = 2;
const WAITING = 6;

export class TooMuchAtOnce extends Error {}
export class StillWorking extends Error {}

export interface MakerOptions {
  caller?: ThumbnailCaller;
  /** Where a project's video, its words and its moments come from; stand-ins in tests. */
  sources?: (project: StoredProject) => Promise<Sources>;
  /** Draws a new picture, or null while the image service is not there. */
  pictures?: () => Promise<((wish: Wish, signal: AbortSignal) => Promise<Buffer>) | null>;
}

const servicePictures = async () => ((await imageServiceRunning()) ? (wish: Wish, signal: AbortSignal) => makePicture({ prompt: wish.words, purpose: wish.style ?? "photorealistic", aspectRatio: wish.shape ?? "16:9" }, { signal }) : null);

export class Maker {
  private readonly live = new Map<string, AbortController>();
  private running = 0;
  private freed: (() => void)[] = [];
  readonly call: ThumbnailCaller;
  readonly sources: NonNullable<MakerOptions["sources"]>;
  readonly pictures: NonNullable<MakerOptions["pictures"]>;

  constructor({ caller = claudeThumbnailCaller(), sources = sourcesOf, pictures = servicePictures }: MakerOptions = {}) {
    this.call = caller;
    this.sources = sources;
    this.pictures = pictures;
  }

  isLive(id: string): boolean {
    return this.live.has(id);
  }

  /** Makes `count` more concepts, or goes on where it stopped. */
  async start(id: string, asked: { count: number; words: string } | null): Promise<void> {
    if (this.live.has(id)) throw new StillWorking();
    if (this.live.size >= WAITING) throw new TooMuchAtOnce();
    const controller = new AbortController();
    this.live.set(id, controller);
    try {
      await changeProject(id, (p) => {
        const was = p.work;
        if (asked && p.concepts.length + asked.count > MAKE_LIMITS.concepts) throw new TooMuchAtOnce();
        const thought = asked ? false : was?.thought;
        p.work = { state: "running", stage: "waiting", count: asked?.count ?? was?.count ?? MAKE_LIMITS.usual, words: asked?.words ?? was?.words ?? "", ...(thought === undefined ? {} : { thought }), error: null, pid: process.pid, startedAt: new Date().toISOString() };
        for (const c of p.concepts) if (c.state !== "looked") delete c.problem;
      });
    } catch (error) {
      this.live.delete(id);
      throw error;
    }
    void this.run(id, controller.signal);
  }

  /** Does one change asked for in words, in the background; answers the turn it is told in. */
  async ask(id: string, conceptId: string, asked: Asked): Promise<string> {
    if (this.live.has(id)) throw new StillWorking();
    if (this.live.size >= WAITING) throw new TooMuchAtOnce();
    const controller = new AbortController();
    this.live.set(id, controller);
    const turn: Turn = { id: newId("turn"), conceptId, words: asked.words, ...(asked.layerId ? { layerId: asked.layerId } : {}), state: "working", said: "", touched: [], at: new Date().toISOString(), pid: process.pid };
    try {
      await changeProject(id, (p) => {
        if (!p.concepts.some((c) => c.id === conceptId && c.current)) throw new NotInLibrary();
        p.talk = [...p.talk, turn].slice(-MAKE_LIMITS.talk);
      });
    } catch (error) {
      this.live.delete(id);
      throw error;
    }
    void this.answer(id, turn.id, conceptId, asked, controller.signal);
    return turn.id;
  }

  private async answer(id: string, turnId: string, conceptId: string, asked: Asked, signal: AbortSignal): Promise<void> {
    const began = Date.now();
    let more: { count: number; words: string } | null = null;
    try {
      more = await new Making(id, this, signal).change(turnId, conceptId, asked);
    } catch (error) {
      const stopped = signal.aborted;
      await changeProject(id, (p) => void Object.assign(p.talk.find((t) => t.id === turnId) ?? {}, { state: stopped ? "stopped" : "failed", said: stopped ? "Stopped. Nothing was changed." : said(error).message.replace(" What was done is kept.", "").replace(" Go on to try again.", " Ask for it again.") })).catch(() => undefined);
      if (!stopped) console.warn("[thumbnails] change_failed", { id, code: said(error).code });
    } finally {
      await changeProject(id, (p) => void (p.ms += Date.now() - began)).catch(() => undefined);
      this.live.delete(id);
    }
    if (more) await this.start(id, more).catch(() => undefined);
  }

  stop(id: string): void {
    this.live.get(id)?.abort();
  }

  /** A project as it is; making, and a change asked in words, that a restart left behind is told as stopped. */
  async read(id: string): Promise<StoredProject> {
    const project = await readProject(id);
    const left = (p: StoredProject) => p.talk.filter((t) => t.state === "working" && this.gone(id, t.pid));
    if (!this.lost(id, project.work) && left(project).length === 0) return project;
    await changeProject(id, (p) => {
      if (this.lost(id, p.work)) Object.assign(p.work!, { state: "stopped", stage: null, error: { code: "interrupted", message: "CreatorBrio was restarted while this was being made. What was done is kept." } });
      for (const t of left(p)) Object.assign(t, { state: "stopped", said: "CreatorBrio was restarted before this was done. Ask for it again." });
    });
    return readProject(id);
  }
  /** Whether what a process was working on is worked on by nobody: not here, and not by another process still alive. */
  private gone(id: string, pid: number | undefined): boolean {
    return !this.live.has(id) && (pid === undefined || pid === process.pid || !alive(pid));
  }
  private lost(id: string, work: Work | null): boolean {
    return work?.state === "running" && this.gone(id, work.pid);
  }
  async list() {
    const cards = await listProjects();
    return cards.map((c) => (this.lost(c.id, c.work) ? { ...c, work: { ...c.work!, state: "stopped" as const, stage: null } } : c));
  }

  /** For tests. */
  async idle(): Promise<void> {
    while (this.live.size > 0) await new Promise((resolve) => setTimeout(resolve, 10));
  }

  private async run(id: string, signal: AbortSignal): Promise<void> {
    const began = Date.now();
    let error: unknown = null;
    while (this.running >= AT_ONCE && !signal.aborted) await new Promise<void>((resolve) => (this.freed.push(resolve), signal.addEventListener("abort", () => resolve(), { once: true })));
    this.running++;
    try {
      signal.throwIfAborted();
      await new Making(id, this, signal).all();
    } catch (e) {
      error = e;
    } finally {
      this.running--;
      this.freed.splice(0).forEach((resolve) => resolve());
      const stopped = signal.aborted || (error instanceof ThumbnailFailure && error.code === "stopped");
      await changeProject(id, (p) => {
        p.ms += Date.now() - began;
        if (p.work) Object.assign(p.work, { state: stopped ? "stopped" : error ? "failed" : "done", stage: null, error: error && !stopped ? said(error) : null });
      }).catch(() => undefined);
      if (error && !stopped) console.warn("[thumbnails] making_stopped", { id, code: said(error).code });
      this.live.delete(id);
    }
  }
}

let maker: Maker = ((globalThis as { __creatorbrioThumbnailMaker?: Maker }).__creatorbrioThumbnailMaker ??= new Maker());
export const theMaker = (): Maker => maker;
/** For tests. */
export const makeWith = (stand: Maker): void => void (maker = stand);
