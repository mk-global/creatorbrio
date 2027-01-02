// Shared setup for the director's tests (#622): a fresh work folder with the
// real store, media registry and render jobs, the synthetic film of the source
// library's fixture, a voice that costs nothing and says nothing, and a
// stand-in for Claude. No model, no network and no narration service is ever
// reached, and nothing but flat colours and tones is made.
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Served } from "@/lib/claude-session/mcp";
import type { StretchEnd, StretchRequest } from "@/lib/claude-session/stretch";
import { Toolbox, withText, type ToolAnswer } from "@/lib/claude-session/tool";
import { ProductionService } from "@/lib/video/autopilot/service";
import { DEFAULT_CATALOG } from "@/lib/video/capabilities/catalog";
import { Directors, type DirectorOptions } from "@/lib/video/director/controller";
import { Desk } from "@/lib/video/director/desk";
import { DirectorStore } from "@/lib/video/director/store";
import { TOOLS } from "@/lib/video/director/tools";
import type { DirectorBrief } from "@/lib/video/director/types";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { MediaRegistry } from "@/lib/video/media/registry";
import type { MotionCaller } from "@/lib/video/motion/assistant";
import { StandInNarrationEngine } from "@/lib/video/narration/stand-in";
import type { NarrationRequest, NarrationTake } from "@/lib/video/narration/types";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { ProductionStore } from "@/lib/video/production/store";
import { RenderJobs } from "@/lib/video/render/jobs";
import type { RenderPipeline } from "@/lib/video/render/render-record";
import type { Production, VoiceSettings } from "@/types/production";
import { registerMedia } from "./media-fixtures";
import { fakePipeline } from "./render-fixtures";
import { buildFixtureClip, FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./source-library-fixture";

export const ID = "dir-video";
export const ORIGIN = "http://127.0.0.1:3000";
export const PAID_VOICE: VoiceSettings = { voiceId: "voice-paid", engine: "elevenlabs", model: "stand-in-paid", defaultDirection: { rate: 1.15 }, lexiconId: null };

export interface DirectorWorkspace {
  dir: string;
  film: string;
  store: ProductionStore;
  media: MediaRegistry;
  files: DirectorStore;
  options: DirectorOptions;
  engine: StandInNarrationEngine;
  directors: Directors;
  /** A server restart: the same files, nothing in memory. */
  restart(more?: Partial<DirectorOptions>): Directors;
  create(more?: Partial<Parameters<typeof newAutopilotProduction>[0]>): Promise<void>;
  begin(brief?: Partial<DirectorBrief>, settings?: Partial<{ allowanceUsd: number; narrationCharacters: number }>): Promise<void>;
  doc(): Promise<Production>;
  tools(): { desk: Desk; call: (name: string, args?: unknown) => Promise<string>; answer: (name: string, args?: unknown) => Promise<ToolAnswer> };
  dispose(): Promise<void>;
}

export interface WorkspaceOptions {
  /** With FFmpeg: the film is a real file, lines are heard in a stand-in voice, and `pipeline` may be the real one. */
  real?: boolean;
  pipeline?: (media: MediaRegistry, storeRoot: string) => RenderPipeline;
  caller?: MotionCaller;
  run?: DirectorOptions["run"];
  voices?: boolean;
  more?: Partial<DirectorOptions>;
}

/** A voice sounds like itself: the stand-in's tone is marked with whose it is, or two voices would be one file. */
class Voices extends StandInNarrationEngine {
  override async narrate(request: NarrationRequest): Promise<NarrationTake> {
    const take = await super.narrate(request);
    const wav = Buffer.from(take.wav);
    wav.writeInt16LE(request.voiceId.length, wav.length - 2);
    return { ...take, wav };
  }
}

export const textOf = (a: ToolAnswer): string => (typeof a.content === "string" ? a.content : a.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n"));

/** Claude's tools on a video without a session: what somebody else changed comes with the answer, as in one. */
export const toolsFor = (desk: Desk): Toolbox<Desk> =>
  new Toolbox({
    tools: TOOLS,
    desk,
    signal: desk.signal,
    log: "director test",
    async after(_tool, answer) {
      const news = await desk.news();
      return news === null ? answer : { ...answer, content: withText(answer.content, news) };
    },
  });

export async function directorWorkspace(given: WorkspaceOptions = {}): Promise<DirectorWorkspace> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "cb-director-")));
  const dataDir = path.join(dir, "data");
  const media = new MediaRegistry({ dataDir });
  let film: string = FIXTURE_MEDIA.clip;
  let snapshot = fixtureSnapshot();
  if (given.real) {
    const clip = await buildFixtureClip(path.join(dir, "clip"));
    await media.importPath(clip.file);
    ({ mediaId: film, snapshot } = clip);
  } else await registerMedia(dataDir, [{ mediaId: film, kind: "video", durationUs: 24_000_000, originalName: "fixture-shorts.mp4" }]);
  const library = createSourceLibrary(snapshot);
  const storeRoot = path.join(dataDir, "video");
  const store = new ProductionStore({ root: storeRoot, ledger: () => media.ledger(), capabilities: DEFAULT_CATALOG });
  const renders = new RenderJobs({ root: path.join(dataDir, "video-renders"), pipeline: given.pipeline?.(media, storeRoot) ?? fakePipeline() });
  const files = new DirectorStore(dataDir);
  const engine = new Voices({ plan: "creator" });
  const voices = given.voices ?? given.real ?? false;
  const options: DirectorOptions = {
    store,
    media,
    renders,
    finder: {
      find: async () => { throw new Error("no search in this test"); },
      holds: async () => false,
      understood: async () => [],
      watched: async () => [],
    } as unknown as DirectorOptions["finder"],
    service: new ProductionService(store, media, renders),
    files,
    narration: {
      installation: () => ({ elevenlabs: { configured: voices }, local: { configured: voices } }),
      engine: () => engine,
      draftVoice: async () => (voices ? "draft-voice" : null),
    },
    hearing: { heard: async () => null, cues: async () => null },
    caller: given.caller ?? (async () => { throw new Error("no Claude in this test"); }),
    pages: async (urls) => urls.map((url) => ({ url, status: "failed", reason: "not_reachable" }) as never),
    brand: async () => null,
    library: async () => library,
    collections: async () => library.collections(),
    keepLesson: async (_brand, lesson) => ({ id: "lesson-1", at: new Date().toISOString(), ...lesson }),
    now: () => new Date().toISOString(),
    retryWaitsMs: [1, 1, 1],
    // Without a scripted one Claude is at work and does nothing: these tests call the tools themselves.
    run: given.run ?? ((r) => new Promise((resolve) => r.signal.addEventListener("abort", () => resolve({ how: "stopped", usd: null, begun: true }), { once: true }))),
    ...given.more,
  };
  const ws: DirectorWorkspace = {
    dir,
    film,
    store,
    media,
    files,
    options,
    engine,
    directors: new Directors(options).seenAt(ORIGIN),
    restart(more = {}) {
      Object.assign(options, more);
      options.files = new DirectorStore(dataDir);
      return (ws.directors = new Directors(options).seenAt(ORIGIN));
    },
    async create(more = {}) {
      const made = await store.create(newAutopilotProduction({ id: ID, name: "The signal", instruction: "Make a short video about the signal that came back at dawn.", brandId: "default", format: "youtube", at: new Date().toISOString(), fromCollection: true, durationSeconds: 60, ...more } as Parameters<typeof newAutopilotProduction>[0]));
      if (made.status !== "applied") throw new Error(JSON.stringify(made));
    },
    async begin(brief = {}, settings = {}) {
      await ws.directors.begin(
        ID,
        { task: "make", instruction: "Make a short video about the signal that came back at dawn.", format: "youtube", length: null, narrated: true, source: { collectionId: FIXTURE_COLLECTIONS.shorts, mediaIds: [film] }, rules: [], ...brief },
        { allowanceUsd: 30, narrationCharacters: 2_000, ...settings }
      );
    },
    async doc() {
      const loaded = await store.load(ID);
      if (loaded.status !== "ok") throw new Error(loaded.status);
      return loaded.state.history.current;
    },
    tools() {
      const desk = new Desk(options, ID, new AbortController().signal);
      const box = toolsFor(desk);
      const answer = (name: string, args: unknown = {}) => box.call(name, args);
      return { desk, answer, call: async (name, args) => textOf(await answer(name, args)) };
    },
    async dispose() {
      await ws.directors.stop(ID).catch(() => undefined);
      renders.stop();
      await renders.idle();
      await rm(dir, { recursive: true, force: true });
    },
  };
  return ws;
}

/** One stretch as a test writes it: what Claude does with its tools, and how it ends. `answer` is another answer of Claude's, with what the stretch has used by then. */
export type Act = (claude: { call: (name: string, args?: unknown) => Promise<string>; request: StretchRequest; answer: (usd?: number) => void }) => Promise<Partial<StretchEnd> | string | void>;

/** A Claude that does in each stretch what the next act says; a stretch without one is a failure of the test. */
export function scripted(servedTo: (token: string) => Served | null, acts: Act[]): { run: NonNullable<DirectorOptions["run"]>; requests: StretchRequest[] } {
  const requests: StretchRequest[] = [];
  let usd = 0;
  let answers = 0;
  return {
    requests,
    run: async (request) => {
      requests.push(request);
      const act = acts.shift();
      if (!act) throw new Error("nobody wrote this stretch");
      const { call } = servedTo(request.token)!;
      usd = request.resume ? usd + 1 : 1;
      // As the CLI does: an answer, then the tools it asks for, then another answer.
      let running = 0;
      const answer = (used = running) => request.onAnswer(`answer-${++answers}`, (running = used));
      try {
        const end = await act({ request, answer, call: async (name, args = {}) => (answer(), textOf(await call(name, args))) });
        if (typeof end !== "object" || end?.begun !== false) answer();
        return { how: "turn", text: typeof end === "string" ? end : "", usd, begun: true, ...(typeof end === "object" ? end : {}) } as StretchEnd;
      } catch (error) {
        // A session that is ended does not say what it used.
        if (request.signal.aborted) return { how: "stopped", usd: null, begun: true };
        throw error;
      }
    },
  };
}
