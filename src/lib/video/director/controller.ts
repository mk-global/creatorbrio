/**
 * Claude at work on videos (#622). Everything about keeping a conversation
 * going, from starting the CLI to waiting for the plan, is `Sessions`; here is
 * what is a video's own: its tools, what Claude is told of it, when it is
 * finished, and how it stands for the page. Nothing here decides anything
 * about the video.
 */
import { randomUUID } from "node:crypto";

import type { Served } from "@/lib/claude-session/mcp";
import { LEAST_CAP_USD, SessionRefused, Sessions, type Bench, type Host, type Rest, type SessionsOptions } from "@/lib/claude-session/sessions";
import { AlreadyThere } from "@/lib/claude-session/store";
import { SESSION_MODEL } from "@/lib/claude-session/stretch";
import { newSession } from "@/lib/claude-session/types";
import { WEB_SEARCH_TOOL } from "@/lib/structured-claude";
import { MAX_BUDGET_USD } from "@/lib/video/autopilot/budget-limits";
import { answerTo, unrecorded } from "./checks";
import { videoInWords } from "./describe";
import { Desk, type DirectorDeps } from "./desk";
import { briefInWords, DIRECTOR_PROMPT, GO_ON, handover, messageInWords, NOT_FINISHED, PRESSED, WAIT } from "./prompt";
import { TOOLS } from "./tools";
import type { DirectedState, DirectorBrief, DirectorRecord, DirectorView, SaidAt } from "./types";
import { Narrator } from "./voice";

/** How often Claude is told that the video is not finished, while it changes nothing. */
const NUDGES = 2;
export const DIRECTOR_MCP = "/api/video/director/mcp";
const ALL_USED = `Claude has used $${MAX_BUDGET_USD} on this video, the most one video may use. The video stays as it is, and you can go on editing and export it yourself.`;
const own = (name: string, fallback: string) => process.env[name]?.trim() || fallback;

export interface DirectorOptions extends DirectorDeps, Pick<SessionsOptions, "run" | "retryWaitsMs"> {}

function directorHost(deps: DirectorDeps): Host<DirectorRecord, Desk> {
  const { files } = deps;
  /** By video: how often it was told that the video is not finished, and the video's revision then. */
  const nudged = new Map<string, { times: number; revision: number }>();
  return {
    log: "video director",
    inWords: messageInWords,
    goOn: GO_ON,
    held: { allowance: "This video has used what it may use of your Claude plan. Everything made so far is here. Allow it more to go on." },
    async starting(id, signal) {
      nudged.delete(id);
      await new Narrator(new Desk(deps, id, signal)).settleReservations();
    },
    async bench({ id }, signal): Promise<Bench<DirectorRecord, Desk>> {
      const desk = new Desk(deps, id, signal);
      /** What others changed and Claude was told of without having answered since, by the generation. */
      const unheard = new Set<number>();
      let toldCap: number | null = null;
      return {
        spec: {
          prompt: DIRECTOR_PROMPT,
          model: own("CREATORBRIO_DIRECTOR_MODEL", SESSION_MODEL),
          effort: own("CREATORBRIO_DIRECTOR_EFFORT", "high"),
          server: { name: "studio", path: DIRECTOR_MCP },
          builtIn: [WEB_SEARCH_TOOL],
          allowed: [WEB_SEARCH_TOOL],
        },
        workDir: files.dir(id, "work"),
        tools: TOOLS,
        desk,
        async opening(record) {
          const doc = await desk.doc();
          const begun = record.notes !== "" || record.messages.some((m) => m.from === "claude" || !m.waiting) || (record.brief.task === "make" && (doc.storyboard?.scenes.length ?? 0) > 0);
          return begun ? handover(record, videoInWords(doc)) : `${briefInWords(record)}\n\nBegin with studio_overview.`;
        },
        // What others changed while nobody was at work comes with the first tool's answer.
        async news({ first }) {
          const changed = first ? null : await desk.news();
          const generation = changed ? desk.told : null;
          const { narration } = await desk.record();
          const allowed = narration.unheard && narration.cap !== toldCap ? (toldCap = narration.cap) : null;
          if (changed === null && allowed === null) return null;
          if (generation !== null) unheard.add(generation);
          return {
            text: [...(changed === null ? [] : [changed]), ...(allowed === null ? [] : [`The person now allows ${allowed} characters of paid narration for this video.`])].join("\n\n"),
            heard(r) {
              if (allowed === r.narration.cap) delete r.narration.unheard;
              if (generation === null) return;
              unheard.delete(generation);
              // Its own changes since are nothing it has to be told.
              r.seenGeneration = Math.max(r.seenGeneration, unheard.size === 0 ? (desk.told ?? generation) : generation);
            },
          };
        },
        // Another render is another thing to look at, also of a video that stayed the same.
        stamp: async () => `${(await desk.loaded()).generation} ${(await desk.record()).render?.renderId ?? ""}`,
        async close() {
          const { told } = desk;
          if (told !== null && unheard.size === 0) await files.update(id, (r) => (told > r.seenGeneration ? void (r.seenGeneration = told) : false));
        },
      };
    },
    async ended(id, text): Promise<{ said: string | null; rest: Rest }> {
      const record = (await files.read(id))!;
      const waits = text.replace(/[^A-Za-z]/g, "") === WAIT;
      const said = waits ? null : text;
      const rested: Rest = { state: record.finished ? "finished" : "waiting" };
      if (waits || record.brief.task !== "make" || record.finished || record.messages.some((m) => m.waiting)) return { said, rest: rested };
      const { revision } = await new Desk(deps, id, new AbortController().signal).doc();
      const before = nudged.get(id);
      const times = before?.revision === revision ? before.times + 1 : 1;
      nudged.set(id, { times, revision });
      return { said, rest: times > NUDGES ? rested : { tell: NOT_FINISHED } };
    },
  };
}

export class Directors {
  private readonly sessions: Sessions<DirectorRecord, Desk>;

  constructor(private readonly deps: DirectorOptions) {
    this.sessions = new Sessions(deps.files, directorHost(deps), { run: deps.run, retryWaitsMs: deps.retryWaitsMs, now: deps.now });
  }

  /** Every request says where this server answers, for Claude's tools. */
  seenAt(origin: string): this {
    this.sessions.seenAt(origin);
    return this;
  }

  /** Gives a video to Claude. For a video made by hand nothing happens until the person says something. */
  async begin(productionId: string, brief: DirectorBrief, settings: { allowanceUsd: number; narrationCharacters: number }): Promise<void> {
    const loaded = await this.deps.store.load(productionId);
    if (loaded.status !== "ok") throw new SessionRefused("not_found", "The video cannot be read.");
    const record: DirectorRecord = {
      ...newSession(productionId, randomUUID(), this.deps.now(), settings.allowanceUsd),
      brief,
      narration: { cap: settings.narrationCharacters, used: 0, uncertain: 0, reserved: {} },
      facts: [],
      findings: null,
      accepted: [],
      render: null,
      whole: null,
      watched: {},
      factsChecked: null,
      finished: null,
      seenGeneration: loaded.state.generation,
    };
    await this.sessions.create(record).catch((error: unknown) => {
      if (error instanceof AlreadyThere) throw new SessionRefused("already_there", "Claude works on this video already.");
      throw error;
    });
    if (brief.task === "make") await this.sessions.goOn(productionId, { tell: null });
  }

  /** What the person says reaches Claude with its next tool's answer, or wakes it. */
  async say(productionId: string, text: string, { frame, ...at }: SaidAt = {}): Promise<void> {
    const seconds = frame === undefined ? {} : { seconds: frame / (await new Desk(this.deps, productionId, new AbortController().signal).doc()).format.fps };
    const context = { ...seconds, ...at };
    await this.sessions.say(productionId, text, Object.keys(context).length > 0 ? { context } : {});
  }

  stop(productionId: string): Promise<void> {
    return this.sessions.stop(productionId);
  }

  /** Goes on after a stop, a hold or an interruption; `allowanceUsd` and `narrationCharacters` are the whole new amounts. */
  async goOn(productionId: string, { allowanceUsd, narrationCharacters }: { allowanceUsd?: number; narrationCharacters?: number } = {}): Promise<void> {
    const record = await this.deps.files.read(productionId);
    if (allowanceUsd !== undefined && !(allowanceUsd - (record?.spent.usd ?? 0) >= LEAST_CAP_USD && allowanceUsd <= MAX_BUDGET_USD)) throw new SessionRefused("invalid", `The allowance must be more than what is used and at most $${MAX_BUDGET_USD}.`);
    await this.sessions.goOn(productionId, {
      ...(record?.state === "waiting" || record?.state === "finished" ? { tell: PRESSED } : {}),
      change(r) {
        if (allowanceUsd !== undefined) r.spent.allowanceUsd = allowanceUsd;
        if (narrationCharacters === undefined || narrationCharacters === r.narration.cap) return;
        r.narration.cap = narrationCharacters;
        r.narration.unheard = true;
      },
    });
  }

  async view(productionId: string): Promise<DirectorView | null> {
    const { files, store, media } = this.deps;
    const record = await files.read(productionId);
    if (!record) return null;
    const { state, held, working } = this.sessions.standing(record);
    const desk = new Desk(this.deps, productionId, new AbortController().signal);
    const loaded = await store.load(productionId);
    const doc = loaded.status === "ok" ? loaded.state.history.current : null;
    const voice = doc ? await new Narrator(desk).ownVoice(doc) : null;
    const voices = doc ? [...new Set(doc.timeline.tracks.flatMap((t) => (t.kind === "audio" && t.role === "voice" ? t.clips.map((c) => c.source.mediaId) : [])))] : [];
    const takes = new Map((await Promise.all(voices.map((id) => media.get(id).catch(() => null)))).flatMap((r) => (r ? [[r.mediaId, r] as const] : [])));
    const { brief, narration } = record;
    return {
      revision: doc?.revision ?? null,
      state,
      held: held?.code === "allowance" && record.spent.allowanceUsd >= MAX_BUDGET_USD ? { ...held, message: ALL_USED } : held,
      working,
      brief: { task: brief.task, instruction: brief.instruction, length: brief.length, narrated: brief.narrated, source: brief.source, rules: brief.rules },
      messages: record.messages,
      activity: (await files.activity(productionId)).slice(-120),
      notes: record.notes,
      findings: (record.findings?.list ?? []).map((f) => ({ ...f, ...(answerTo(f, record.accepted) !== null ? { accepted: answerTo(f, record.accepted)! } : {}) })),
      measured: record.findings !== null,
      ownVoice: voice !== null,
      findingsCurrent: record.findings !== null && record.findings.revision === doc?.revision,
      facts: record.facts,
      spent: record.spent,
      narration: brief.narrated ? { cap: narration.cap, used: narration.used, uncertain: narration.uncertain } : null,
      draftParts: doc ? (await unrecorded(desk, doc, takes, voice)).length : 0,
      whole: record.whole,
      finished: record.finished,
    };
  }

  /** How every video stands, for the list of videos. */
  async states(): Promise<Record<string, DirectedState>> {
    const all = await Promise.all((await this.deps.files.list()).map((id) => this.deps.files.read(id).catch(() => null)));
    return Object.fromEntries(
      all.flatMap((r) => {
        if (!r) return [];
        const { state, working } = this.sessions.standing(r);
        return [[r.id, { task: r.brief.task, state, working, finished: r.finished?.revision ?? null, collectionId: r.brief.source?.collectionId ?? null }]];
      })
    );
  }

  /** The tools a token opens, while the stretch it was made for lasts. */
  servedTo(token: string): Served | null {
    return this.sessions.servedTo(token);
  }

  /** For tests and shutdown: until nothing is at work. */
  settled(productionId: string): Promise<void> {
    return this.sessions.settled(productionId);
  }

  /** Stops everything at work and waits for it. */
  shutdown(): Promise<void> {
    return this.sessions.shutdown();
  }
}
