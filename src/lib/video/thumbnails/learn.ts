/**
 * Learning from what a person named (#609), in the background.
 *
 * Looking for videos needs nothing that was learned, so several sources do it
 * at once. One source is studied at a time, because what one learns is what the
 * next can recognise. Within it the work goes in waves of `AT_ONCE` calls that each
 * study many references together (`study.ts`); the techniques of a wave are
 * placed in the library before the next one begins, so later references are
 * read against them. Patterns seen a second time are written up at the end.
 *
 * What is known costs nothing: a video in the library is not even fetched, and
 * a picture that is the same as another shares its study. Every step is kept
 * as it ends and each looks only for what is still missing, so going on after
 * a stop, a restart or a used-up plan is the same work begun again, and
 * repeats no call whose result was kept.
 *
 * What bounds it: each call has a time and a cost limit; a group that fails is
 * tried in halves, at most `HALVES` times; `ROW` failures in a row stop the
 * work; and nothing starts or goes on by itself.
 */
import path from "node:path";

import { AnswerRefused } from "@/lib/video/library/understanding/answer";
import { apiContext } from "@/lib/video/production/api/handlers";
import { ImportFailure } from "@/lib/video/media/registry";
import { geminiWatcher, WATCH_STOPS, watchConfigured, WatchFailure, type Watcher } from "@/lib/video/motion/gemini";
import { nearest, same } from "./alike";
import { claudeThumbnailCaller, STOPS, ThumbnailFailure, type ThumbnailCaller } from "./claude";
import { findOfChannel, findReferences, type Finding } from "./find";
import { chooseFrom, meantBy } from "./inside/choose";
import { lookInside, lookInsideWeb } from "./inside/inside";
import { withoutCover } from "./inside/pictures";
import { edited, inViewing, viewing, type Viewing } from "./inside/viewings";
import { showingOf, teach } from "./inside/teach";
import { LocalFailure, picturesIn, readPicture, videoPictures } from "./local";
import { forKeeping, forStudy, lookOf } from "./look";
import { isEvidence, membersOf } from "./search";
import { all, change, changeOne, daysOld, dropPicture, keepPicture, keptPicture, newId, NotInLibrary, type Candidate, type StoredSource } from "./store";
import { BATCH, groupDrafts, SHOWN, studiedBy, studyTogether, writeUp, WRITTEN_TOGETHER, type ToStudy } from "./study";
import { STUDY_TEXTS, type LeftOutItem, type Pattern, type PictureKind, type Source, type Showing, type SourceKind, type ThumbnailReference, type YouTubeFacts } from "./types";
import { channelAddress, channelSaid, channelVideos, publicVideo, videoFacts, videoPicture, WebVideoFailure, YouTubeFailure, youtubeChannel, youtubeKey, REFRESH_DAYS, SHORT_SECONDS } from "./youtube";

const AT_ONCE = 4;
const FETCHED_AT_ONCE = 6;
const HALVES = 2;
const ROW = 3;
const WAITING = 20;
/** Channels a search follows when it found fewer videos than were asked for. */
const FOLLOWED = 6;
/** Sources that look for their references at one time. */
const FINDING_AT_ONCE = 3;
const STOPPED = new Error("stopped");

export class TooManySources extends Error {}

export interface LearnRequest {
  kind: SourceKind;
  name: string;
  request: string;
  limit: number;
  /** What the person wants from the videos they named, and the kept record it is to be found in. */
  wish?: string;
  viewing?: string;
  /** What is already known to be wanted: addresses that were given, or pictures that were taken in. */
  todo?: Candidate[];
}

/** Where patterns went that the person joined to another (its id) or removed (null) while something was being studied. */
type Gone = Map<string, string | null>;

export interface LearnerOptions {
  caller?: ThumbnailCaller;
  /** What watches a public video on YouTube. */
  watcher?: Watcher;
}

const running = (s: Pick<Source, "status">) => s.status === "running";
const viewOf = ({ pid, todo, began, taught, meant, ...source }: StoredSource): Source => (void [pid, todo, began, taught, meant], source);
const bare = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export class Learner {
  private readonly live = new Map<string, AbortController>();
  /** What was found and waits to be studied. */
  private readonly queue: { id: string; work: Work }[] = [];
  private finding = 0;
  private freed: (() => void)[] = [];
  private working = false;
  private readonly call: ThumbnailCaller;
  private readonly watcher: Watcher;
  private refreshed = 0;
  /** A study under way still knows a pattern by the id it had, and writes it later; a restart ends every study, so this need not be kept. */
  private readonly gone: Gone = new Map();

  constructor({ caller = claudeThumbnailCaller(), watcher = geminiWatcher() }: LearnerOptions = {}) {
    this.call = caller;
    this.watcher = watcher;
  }

  /** Every source, the newest first. One its server left behind is told as stopped. */
  async sources(): Promise<Source[]> {
    const lost = (s: StoredSource) => running(s) && !this.live.has(s.id) && (s.pid === process.pid || !alive(s.pid));
    if ((await all("sources")).some(lost)) {
      await change("sources", (items) => {
        for (const s of items) if (lost(s)) Object.assign(s, { status: "stopped", stage: null, error: { code: "interrupted", message: "CreatorBrio was restarted while this was being studied. What was done is kept." } });
      });
    }
    return (await all("sources")).map(viewOf).reverse();
  }

  async start(request: LearnRequest): Promise<Source> {
    if (this.live.size >= WAITING) throw new TooManySources();
    const at = new Date().toISOString();
    const { todo = null, ...asked } = request;
    const source: StoredSource = { id: newId("src"), ...asked, status: "running", stage: "waiting", found: 0, known: 0, studied: 0, newPatterns: 0, metPatterns: 0, leftOut: [], note: null, error: null, usage: { calls: 0, estimatedUsd: 0 }, ms: 0, createdAt: at, updatedAt: at, pid: process.pid, todo };
    this.live.set(source.id, new AbortController());
    try {
      await change("sources", (items) => void items.push(source));
    } catch (error) {
      this.live.delete(source.id);
      throw error;
    }
    this.enqueue(source.id);
    return viewOf(source);
  }

  /** Goes on where a source stopped, and tries what failed in it once more; with `anew` it first looks again for what is new there. */
  async resume(id: string, anew = false): Promise<Source> {
    if (this.live.size >= WAITING) throw new TooManySources();
    if (this.live.has(id)) return viewOf((await all("sources")).find((s) => s.id === id)!);
    this.live.set(id, new AbortController());
    try {
      const source = await changeOne("sources", id, (s) => Object.assign(s, { status: "running", stage: "waiting", error: null, pid: process.pid }, anew ? { todo: null, leftOut: [], note: null } : {}));
      await change("references", (items) => items.forEach((r) => r.sources.includes(id) && !r.study && (r.problem = null)));
      this.enqueue(id);
      return viewOf(source);
    } catch (error) {
      this.live.delete(id);
      throw error;
    }
  }

  async stop(id: string): Promise<void> {
    this.live.get(id)?.abort();
    const at = this.queue.findIndex((q) => q.id === id);
    if (at === -1) return;
    const [{ work }] = this.queue.splice(at, 1);
    await this.end(id, work, STOPPED);
  }

  /** Studies this one reference anew, in the collection it came with, whose other references are left as they are. */
  async again(id: string): Promise<Source> {
    if (this.live.size >= WAITING) throw new TooManySources();
    const reference = await changeOne("references", id, (r) => Object.assign(r, { again: true, problem: null }));
    const from = (await all("sources")).find((s) => reference.sources.includes(s.id) && s.todo !== null && !this.live.has(s.id));
    if (from) {
      this.live.set(from.id, new AbortController());
      try {
        const source = await changeOne("sources", from.id, (s) => Object.assign(s, { status: "running", stage: "waiting", error: null, pid: process.pid }));
        this.enqueue(from.id, { reference: id, status: from.status, error: from.error });
        return viewOf(source);
      } catch (error) {
        this.live.delete(from.id);
        throw error;
      }
    }
    return this.start({ kind: reference.videoId ? "videos" : "pictures", name: reference.title ?? reference.name ?? "One picture", request: "", limit: 1, todo: [{ referenceId: id }] });
  }

  /** Writes up one pattern now, also one seen only once. */
  async develop(id: string, signal: AbortSignal): Promise<void> {
    const pattern = (await all("patterns")).find((p) => p.id === id);
    if (!pattern) throw new NotInLibrary();
    await new Work(null, this.call, signal, this.gone).writeGroup([pattern], membersOf(await all("references")));
  }

  /** Takes a pattern away; its references go to `into`, or are left without it. */
  async removePattern(id: string, into: string | null): Promise<void> {
    await change("patterns", (items) => {
      const at = items.findIndex((p) => p.id === id);
      // Of two joined into each other at once, the second finds the first gone; so `gone` never leads in a circle.
      if (at === -1 || id === into || (into !== null && !items.some((p) => p.id === into))) throw new NotInLibrary();
      items.splice(at, 1);
      // Whatever a study writes from here on follows it, and what it wrote before is put right below.
      this.gone.set(id, into);
    });
    await change("references", (items) => items.forEach((r) => r.patterns.includes(id) && (r.patterns = there(r.patterns, this.gone))));
    await change("lessons", (items) => items.forEach((l) => l.patterns.includes(id) && (l.patterns = there(l.patterns, this.gone))));
  }

  isLive(id: string): boolean {
    return this.live.has(id);
  }

  /** Resolves when nothing is being worked on; for tests. */
  async idle(): Promise<void> {
    while (this.live.size > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  }

  /** Looks for what a source names, a few sources at a time, and then queues it to be studied. */
  private enqueue(id: string, only: Only | null = null): void {
    const { signal } = this.live.get(id)!;
    const work = new Work(id, this.call, signal, this.gone, only, this.watcher);
    const ready = async () => {
      while (this.finding >= FINDING_AT_ONCE && !signal.aborted) {
        await new Promise<void>((resolve) => {
          this.freed.push(resolve);
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      }
      signal.throwIfAborted();
      this.finding++;
      try {
        await work.prepare();
      } finally {
        this.finding--;
        this.freed.splice(0).forEach((resolve) => resolve());
      }
      this.queue.push({ id, work });
      void this.next();
    };
    ready().catch((error: unknown) => this.end(id, work, error));
  }

  private async next(): Promise<void> {
    if (this.working) return;
    this.working = true;
    for (let one = this.queue.shift(); one; one = this.queue.shift()) {
      const { id, work } = one;
      await work.run().then(() => this.end(id, work, null), (error: unknown) => this.end(id, work, error));
    }
    this.working = false;
  }

  private async end(id: string, work: Work, error: unknown): Promise<void> {
    const stopped = this.live.get(id)?.signal.aborted ?? true;
    const told = stopped || error === null ? null : saidOf(error);
    if (told?.code === "internal_error") console.error("[thumbnails] source_failed", { id, name: (error as Error)?.name });
    const status = error === null ? "done" : stopped || told?.code === "stopped" ? "stopped" : "failed";
    // With one reference studied anew, the collection is as far as it was before.
    const now = work.only && status !== "failed" ? { status: work.only.status, error: work.only.error } : { status, error: told };
    const source = await changeOne("sources", id, (s) => Object.assign(s, { ...now, stage: null, ms: s.ms + work.ms })).catch(() => null);
    this.live.delete(id);
    if (source) console.info("[thumbnails] source_ended", { id, kind: source.kind, status: source.status, code: source.error?.code, found: source.found, known: source.known, studied: source.studied, newPatterns: source.newPatterns, calls: source.usage.calls, ms: source.ms });
  }

  /**
   * Asks YouTube anew for what it said long enough ago, so it is never kept past
   * what its terms allow. At most once an hour, for the videos nobody discarded.
   */
  async refreshFacts(): Promise<void> {
    if (!youtubeKey() || Date.now() - this.refreshed < 3_600_000) return;
    this.refreshed = Date.now();
    const old = (await all("references")).filter((r) => r.videoId && r.verdict !== "discarded" && (r.facts ? daysOld(r.facts.readAt) > REFRESH_DAYS : true)).map((r) => r.videoId!);
    if (old.length === 0) return;
    const facts = await videoFacts(old, AbortSignal.timeout(120_000)).catch(() => null);
    if (facts) await change("references", (items) => items.forEach((r) => r.videoId && facts.has(r.videoId) && (r.facts = facts.get(r.videoId))));
  }
}

function saidOf(error: unknown): { code: string; message: string } {
  if (error instanceof ThumbnailFailure || error instanceof YouTubeFailure || error instanceof LocalFailure || error instanceof WebVideoFailure || error instanceof WatchFailure) return { code: error.code, message: error.message };
  if (error instanceof AnswerRefused) return { code: "unusable", message: "Claude did not give an answer that could be used. What was done is kept." };
  if (error instanceof ImportFailure) return { code: error.code, message: error.code === "tool_missing" ? "FFmpeg is not installed, so videos cannot be read." : "CreatorBrio cannot read this video. Choose another file." };
  if (error instanceof NotInLibrary) return { code: "removed", message: "It was removed while it was being studied." };
  return { code: "internal_error", message: "Something went wrong while this was being studied. What was done is kept." };
}

/** Whether one of these names, as `bare` gives them, is the channel's. */
const isOf = (channel: string | null, names: readonly string[]): boolean => {
  const its = bare(channel ?? "");
  return its !== "" && names.some((n) => n.includes(its) || its.includes(n));
};
/** YouTube gave no answer, which says nothing of the video. */
const unanswered = (error: unknown): boolean => (error instanceof WebVideoFailure && error.code === "youtube_unreachable") || (error instanceof YouTubeFailure && error.code === "unreachable");

type Fresh = { reference: ThumbnailReference } | { leftOut: LeftOutItem } | { sharedWith: string; showing?: Showing } | { later: Candidate };
/** One reference to be studied anew, and how its collection stood. */
type Only = { reference: string } & Pick<Source, "status" | "error">;

/** These patterns by what they are now: a joined one is the one it went to, a removed one is none. */
function there(ids: readonly string[], gone: Gone): string[] {
  const now = ids.map((id) => {
    let at: string | null = id;
    while (at !== null && gone.has(at)) at = gone.get(at)!;
    return at;
  });
  return [...new Set(now.filter((id) => id !== null))];
}

/** One source being worked on. */
class Work {
  /** Pictures of this source at the size they are studied, so none is fetched twice while it is worked on. */
  private readonly pictures = new Map<string, Buffer>();
  /** What YouTube's Data API said of videos still to be taken in. Never written before they are references, which forget it in time. */
  private readonly facts = new Map<string, YouTubeFacts>();
  /** Videos YouTube could not be asked about, which are still to be taken in. */
  private unreached = 0;
  private failures = 0;
  /** How long it was worked on, waiting aside. */
  ms = 0;

  constructor(private readonly id: string | null, private readonly call: ThumbnailCaller, private readonly signal: AbortSignal, private readonly gone: Gone, readonly only: Only | null = null, private readonly watcher: Watcher = geminiWatcher()) {}

  private async source(): Promise<StoredSource> {
    const source = (await all("sources")).find((s) => s.id === this.id);
    if (!source) throw new NotInLibrary();
    return source;
  }
  private edit(edit: (s: StoredSource) => void): Promise<StoredSource> {
    return changeOne("sources", this.id ?? "", edit);
  }
  private stage(stage: Source["stage"]): Promise<StoredSource> {
    this.signal.throwIfAborted();
    return this.edit((s) => void (s.stage = stage));
  }
  /** What a call used, written after it whatever came of it. */
  private readonly spends: Promise<unknown>[] = [];
  private readonly spent = (usd: number, outside = false): void => {
    if (this.id) this.spends.push(this.edit(({ usage }) => Object.assign(usage, { calls: usage.calls + 1, estimatedUsd: Math.round((usage.estimatedUsd + usd) * 1e4) / 1e4 }, outside ? { outside: (usage.outside ?? 0) + 1 } : {})).catch(() => undefined));
  };
  private leaveOut(items: LeftOutItem[]): Promise<unknown> {
    return items.length === 0 ? Promise.resolve() : this.edit((s) => (s.leftOut = [...s.leftOut, ...items]));
  }

  private async timed(work: () => Promise<void>): Promise<void> {
    const began = Date.now();
    try {
      await work();
    } finally {
      await Promise.all(this.spends);
      this.ms += Date.now() - began;
    }
  }

  /** Looks for what the source names, unless that was done before. */
  prepare(): Promise<void> {
    return this.timed(async () => {
      const source = await this.source();
      if (source.todo !== null || this.only) return;
      await this.stage("finding");
      const todo = await this.find(source);
      await this.edit((s) => Object.assign(s, { todo, stage: "waiting" }));
    });
  }

  run(): Promise<void> {
    return this.timed(async () => {
      try {
        this.signal.throwIfAborted();
        await this.edit((s) => Object.assign(s, { stage: "looking", began: s.began ?? new Date().toISOString() }));
        if (!this.only) {
          await this.takeIn(await this.source());
          await teach(await this.source());
        }
        await this.studyAll();
        await this.stage("patterns");
        await this.writeUps();
        if (this.unreached > 0) throw new YouTubeFailure("unreachable", `YouTube could not be asked about ${this.unreached === 1 ? "one video" : `${this.unreached} videos`} just now. Go on to try again; the rest is done.`);
      } finally {
        // Also of one that ended early: what it did is kept, and is said.
        await this.count().catch(() => undefined);
      }
    });
  }

  // -- finding --------------------------------------------------------------------

  private async find(source: StoredSource): Promise<Candidate[]> {
    const { kind, request, limit } = source;
    // A question about a video that was looked through needs its record and nothing else.
    const record = request === "" && source.viewing ? await viewing(source.viewing) : null;
    if (record) return this.fromRecord(record, source);
    if (kind === "folder") {
      const { paths, more, tooDeep } = await picturesIn(request, limit);
      if (tooDeep > 0) await this.leaveOut([{ what: tooDeep === 1 ? "One folder far inside" : `${tooDeep} folders far inside`, why: "Folders are read five levels deep. Choose one of them to study what it holds." }]);
      if (more > 0) await this.leaveOut([{ what: `${more} more pictures`, why: `You asked for at most ${limit}.` }]);
      return paths.map((p) => ({ path: p }));
    }
    if (kind === "video_file") return this.inside(source);
    if (kind === "videos") return this.wished(source);
    if (kind === "channel") return this.ofChannel(request, limit);
    if (kind === "research") return this.researched(request, limit);
    return [];
  }

  // -- looking inside -------------------------------------------------------------

  private async inside(source: StoredSource): Promise<Candidate[]> {
    const { path: real, name, facts } = await apiContext().media.inspectVideo(source.request);
    const references = (await all("references")).filter((r) => !r.sameAs && r.kind !== "frame");
    const { record, leftOut } = await lookInside({ path: real, name, facts }, {
      call: this.call,
      patterns: await all("patterns"),
      signal: this.signal,
      spent: this.spent,
      twice: (ask) => this.twice(ask),
      stage: (stage) => this.stage(stage),
      near: async (picture) => {
        const reference = nearest(await lookOf(picture), references);
        const its = reference && (await this.pictureOf(reference).catch((e: unknown) => (this.signal.aborted ? Promise.reject(e) : null)));
        return its ? { id: reference.id, picture: its } : null;
      },
    });
    await this.leaveOut(leftOut);
    return this.fromRecord(record, source);
  }

  /** Of the videos somebody gave with a wish: their own thumbnails, what is shown inside them, or others like them. */
  private async wished(source: StoredSource): Promise<Candidate[]> {
    const ids = source.request.split(" ");
    const wish = source.wish ?? "";
    const meant = source.meant ?? (await this.twice(() => meantBy(wish, ids.length, this.call, this.signal, this.spent)));
    await this.edit((s) => void (s.meant = meant));
    if (meant === "others") return this.researched(`${wish} (${ids.map((id) => `https://www.youtube.com/watch?v=${id}`).join(" ")})`, source.limit);
    const own: Candidate[] = meant === "inside" ? [] : ids.map((videoId) => ({ videoId }));
    if (meant === "own") return own;
    if (meant === "both" && !watchConfigured()) {
      await this.edit((s) => void (s.note = "Only their own thumbnails: looking inside a YouTube video needs a free Gemini key. See Settings."));
      return own;
    }
    const inside: Candidate[] = [];
    for (const videoId of ids) {
      try {
        const record = await lookInsideWeb(videoId, { signal: this.signal, stage: (stage) => this.stage(stage) }, this.watcher, () => void this.spends.push(this.edit(({ usage }) => void (usage.watched = (usage.watched ?? 0) + 1)).catch(() => undefined)));
        inside.push(...(await this.fromRecord(record, source)));
      } catch (error) {
        if (this.signal.aborted || ids.length === 1 || (error instanceof WatchFailure && WATCH_STOPS.includes(error.code)) || !(error instanceof WatchFailure || error instanceof WebVideoFailure || error instanceof AnswerRefused)) throw error;
        await this.leaveOut([{ what: `youtube.com/watch?v=${videoId}`, why: saidOf(error).message }]);
      }
    }
    return [...own, ...inside];
  }

  /** What of a kept record is wanted: all of it, or what answers the wish. */
  private async fromRecord(record: Viewing, { wish: asked, request }: StoredSource): Promise<Candidate[]> {
    const wish = asked ?? (record.late ? "Everything: every thumbnail and every lesson, and above all what is taught in words only." : undefined);
    let examples = record.examples.filter((e) => !e.dropped).map((e) => e.n);
    let lessons = record.lessons.filter((l) => !l.dropped).map((l) => l.n);
    const shown = examples.length;
    const notes: string[] = [];
    if (wish && (shown + lessons.length > 0 || record.late)) {
      const patterns = await all("patterns");
      const chosen = await this.twice(() => chooseFrom(record, wish, patterns, this.call, this.signal, this.spent));
      const last = Math.max(0, ...record.lessons.map((l) => l.n));
      const more = chosen.more.filter((l) => !record.lessons.some((k) => k.text === l.text)).map((l, i) => ({ ...l, n: last + 1 + i }));
      await edited(record.id, (v) => {
        v.lessons.push(...more);
        delete v.late;
        for (const l of v.lessons) if (l.patterns.length === 0) l.patterns = chosen.known.get(l.n) ?? [];
      });
      [examples, lessons] = [chosen.examples, [...chosen.lessons, ...more.map((l) => l.n)]];
      if (chosen.note) notes.push(chosen.note);
    } else if (shown > 0) notes.push(shown === 1 ? "One thumbnail is shown in this video. It was taken from its clearest moment." : `${shown} thumbnails are shown in this video, each taken once, from its clearest moment.`);
    if (shown === 0) notes.unshift(lessons.length > 0 ? "No thumbnails are shown in this video. What it teaches about them is kept as lessons." : "No thumbnails are shown in this video, and nothing about them was found in it.");
    if (record.heard === "not_set_up") notes.push("What is said could not be used, because hearing speech is not set up. See Settings.");
    if (record.heard === "not_heard") notes.push("What is said in it could not be heard.");
    if (record.videoId && shown > 0) notes.push("A video on YouTube gives lessons and moments, never pictures. For the thumbnails themselves, choose the video as a file.");
    await this.edit((s) => {
      s.viewing = record.id;
      s.taught = [...(s.taught ?? []).filter((t) => t.viewing !== record.id), { viewing: record.id, lessons }];
      s.note = [s.request.includes(" ") ? s.note : null, ...notes].filter(Boolean).join(" ");
    });
    if (record.videoId) return [];
    // As it always was for a video that shows none: its cover, or else a few of its frames.
    if (shown === 0 && request) return [{ path: request }];
    return examples.map((n) => ({ viewing: record.id, n }));
  }

  private async ofChannel(address: string, limit: number): Promise<Candidate[]> {
    const channel = youtubeChannel(address);
    if (!channel) throw new YouTubeFailure("no_channel", "This is not the address of a YouTube channel.");
    if (youtubeKey()) {
      const { name, videos, short, more } = await channelVideos(channel, limit, this.signal);
      await this.edit((s) => {
        s.name = name || s.name;
        s.note = `${videos.length} of its newest videos, from YouTube's own list${more ? "; it has older ones" : ", which is all of them"}${short > 0 ? `. ${short} of ${SHORT_SECONDS / 60} minutes or less were passed over, because Shorts are shown without a thumbnail` : ""}.`;
      });
      return this.withoutFacts(videos);
    }
    const found = await findOfChannel(`${channelSaid(channel)} (${channelAddress(channel)})`, this.call, this.signal, this.spent);
    if (!found.searched) throw new ThumbnailFailure("no_web_search", "Claude could not search the web just now. Try again later.");
    const name = found.channels[0]?.name;
    const kept = await this.putUpBy(found.videoIds, [name ?? "", channelSaid(channel)], limit);
    if (kept.length === 0) throw new ThumbnailFailure("unusable", "The web search found no videos of this channel. Paste the addresses of some of its videos instead.");
    await this.edit((s) => {
      s.name = name ?? s.name;
      s.note = `${kept.length} videos the web search found. That is not all of the channel: its whole list needs a YouTube key (see Settings).`;
    });
    return kept;
  }

  /** Of these videos, those one of the names put up, as YouTube says; one it does not answer about is asked again when it is taken in. */
  private async putUpBy(videoIds: readonly string[], names: readonly string[], limit: number): Promise<Candidate[]> {
    const of = names.map(bare).filter(Boolean);
    const checked = await inTurns(videoIds.slice(0, limit * 2), FETCHED_AT_ONCE, async (videoId): Promise<Candidate | null> => {
      try {
        return isOf((await publicVideo(videoId, this.signal)).channel, of) ? { videoId } : null;
      } catch (error) {
        if (this.signal.aborted) throw error;
        return unanswered(error) ? { videoId, of } : null;
      }
    });
    return checked.filter((c) => c !== null).slice(0, limit);
  }

  private async researched(request: string, limit: number): Promise<Candidate[]> {
    const found = await findReferences(request, this.call, this.signal, this.spent);
    if (!found.searched) throw new ThumbnailFailure("no_web_search", "Claude could not search the web just now. Try again later.");
    const groups: Candidate[][] = [found.videoIds.map((videoId) => ({ videoId }))];
    let told = found.channels;
    if (found.videoIds.length < limit && found.channels.length > 0) {
      const share = Math.max(5, Math.ceil((limit - found.videoIds.length) / Math.min(FOLLOWED, found.channels.length)));
      told = found.channels.slice(0, FOLLOWED);
      groups.push(...(await Promise.all(told.map((c) => this.follow(c, share)))));
    }
    const todo = mixed(groups, limit);
    if (todo.length === 0) throw new ThumbnailFailure("unusable", "The web search found no videos for this. Say it another way, or name a channel.");
    await this.edit((s) => (s.note = `${todo.length} videos found on the web${told.length > 0 ? `, from ${told.map((c) => c.name).slice(0, 8).join(", ")}${told.length > 8 ? " and others" : ""}` : ""}${todo.length < limit ? `; you asked for up to ${limit}` : ""}.`));
    return todo;
  }

  /** Videos as they may be written down; what the Data API said of them is held until they are references. */
  private withoutFacts(videos: readonly { videoId: string; facts: YouTubeFacts }[]): Candidate[] {
    for (const { videoId, facts } of videos) this.facts.set(videoId, facts);
    return videos.map(({ videoId }) => ({ videoId }));
  }

  /** More videos of a channel a search named. One that cannot be followed costs its videos, never the rest. */
  private async follow({ channel, name }: Finding["channels"][number], share: number): Promise<Candidate[]> {
    try {
      if (youtubeKey() && channel) return this.withoutFacts((await channelVideos(channel, share, this.signal)).videos);
      const { videoIds } = await findOfChannel(channel ? `${name} (${channelAddress(channel)})` : name, this.call, this.signal, this.spent);
      return await this.putUpBy(videoIds, [name, ...(channel ? [channelSaid(channel)] : [])], share);
    } catch (error) {
      if (this.signal.aborted || (error instanceof ThumbnailFailure && STOPS.includes(error.code))) throw error;
      return [];
    }
  }

  // -- taking in ------------------------------------------------------------------

  /** Makes references of what is still to be taken in, some at a time, each kept before the next. */
  private async takeIn({ todo, kind }: StoredSource): Promise<void> {
    const left = [...(todo ?? [])];
    const later: Candidate[] = [];
    while (left.length > 0) {
      this.signal.throwIfAborted();
      const now = left.splice(0, 24);
      const known = await all("references");
      const byVideo = new Map(known.flatMap((r) => (r.videoId ? [[r.videoId, r] as const] : [])));
      const fresh = (await inTurns(now, FETCHED_AT_ONCE, (c) => this.taken(c, kind, byVideo))).flat();
      const notNeeded = await change("references", (items) => {
        const has = new Map(items.map((r) => [r.id, r]));
        for (const f of fresh) {
          const there = "sharedWith" in f ? has.get(f.sharedWith) : "reference" in f ? place(items, f.reference) : undefined;
          if (there && !there.sources.includes(this.id!)) there.sources.push(this.id!);
          const showing = "showing" in f ? f.showing : undefined;
          if (there && showing && !there.shown?.some((s) => s.viewing === showing.viewing && s.n === showing.n)) (there.shown ??= []).push(showing);
        }
        return fresh.flatMap((f) => ("reference" in f && !items.includes(f.reference) ? [f.reference.id] : []));
      });
      for (const id of notNeeded) await dropPicture(id);
      await this.leaveOut(fresh.flatMap((f) => ("leftOut" in f ? [f.leftOut] : [])));
      const unreached = fresh.flatMap((f) => ("later" in f ? [f.later] : []));
      later.push(...unreached);
      // None could be reached: the others would only be waited for one by one.
      if (unreached.length === now.length) later.push(...left.splice(0));
      await this.edit((s) => (s.todo = [...left, ...later]));
      await this.count();
    }
    this.unreached = later.length;
  }

  private async taken(candidate: Candidate, kind: SourceKind, byVideo: ReadonlyMap<string, ThumbnailReference>): Promise<Fresh[]> {
    if ("referenceId" in candidate) return [{ sharedWith: candidate.referenceId }];
    if ("viewing" in candidate) return this.shownIn(candidate);
    if ("videoId" in candidate) {
      const there = byVideo.get(candidate.videoId);
      if (there) return !candidate.of || isOf(there.channel, candidate.of) ? [{ sharedWith: there.id }] : [];
      const fresh = await this.ofVideo(candidate);
      return fresh ? [fresh] : [];
    }
    try {
      if (kind !== "video_file") return [await this.local(await readPicture(candidate.path), "picture", path.basename(candidate.path))];
      const { path: real, name, facts } = await apiContext().media.inspectVideo(candidate.path);
      const { kind: what, pictures } = await videoPictures(real, facts.durationUs!, this.signal);
      // It taught something: a few of its frames would add nothing to that.
      if (what === "frame" && (await this.source()).taught?.some((t) => t.lessons.length > 0)) return [];
      if (pictures.length === 0) return [{ leftOut: { what: name, why: "It has no cover, and no frame of it shows enough to study." } }];
      await this.edit((s) => void (s.note = `${s.note ? `${s.note} ` : ""}${what === "cover" ? "The cover stored with this video. Whether it was ever published as its thumbnail is not known." : `${pictures.length === 1 ? "One frame" : `${pictures.length} frames`} of the video, because no cover is stored with it. A frame is not a thumbnail anyone made.`}`));
      return await Promise.all(pictures.map((p, i) => this.local(p, what, pictures.length > 1 ? `${name}, frame ${i + 1}` : name)));
    } catch (error) {
      if (this.signal.aborted || kind === "video_file") throw error;
      return [{ leftOut: { what: path.basename(candidate.path), why: error instanceof LocalFailure ? error.message : "It could not be read as a picture." } }];
    }
  }

  /** A thumbnail that was cut out of a video: the library's own when it was recognised, which is then not studied again. */
  private async shownIn({ viewing: id, n }: { viewing: string; n: number }): Promise<Fresh[]> {
    const record = await viewing(id);
    const example = record?.examples.find((e) => e.n === n && !e.dropped);
    if (!record || !example?.box) return [];
    const references = await all("references");
    const there = references.find((r) => r.shown?.some((s) => s.viewing === id && s.n === n));
    if (there) return [{ sharedWith: there.id }];
    const showing = showingOf(record, example, example.box);
    if (references.some((r) => r.id === example.known)) return [{ sharedWith: example.known!, showing }];
    const reference = await keepLocal(await inViewing(id, String(n)), "shown", example.what);
    return [{ reference: { ...reference, title: example.title, channel: example.channel, shown: [showing] } }];
  }

  /** null for a video that turns out to be another channel's. */
  private async ofVideo(candidate: { videoId: string; of?: string[] }): Promise<Fresh | null> {
    const { videoId, of } = candidate;
    try {
      const facts = this.facts.get(videoId);
      const { title, channel } = await publicVideo(videoId, this.signal);
      if (of && !isOf(channel, of)) return null;
      const picture = await videoPicture(videoId, this.signal);
      if (!picture) return { leftOut: { what: title, why: "YouTube has no thumbnail for it." } };
      const reference = { ...blank("published"), videoId, title, channel, look: await lookOf(picture), ...(facts ? { facts } : {}) };
      this.pictures.set(reference.id, await forStudy(picture));
      return { reference };
    } catch (error) {
      if (this.signal.aborted) throw error;
      if (unanswered(error)) return { later: candidate };
      return { leftOut: { what: `youtube.com/watch?v=${videoId}`, why: error instanceof WebVideoFailure || error instanceof YouTubeFailure ? error.message : "Its picture could not be read." } };
    }
  }

  private async local(bytes: Buffer, kind: PictureKind, name: string): Promise<Fresh> {
    return { reference: await keepLocal(bytes, kind, name) };
  }

  /** The counts of this source, worked out from what is kept. */
  private async count(): Promise<void> {
    const references = await all("references");
    const id = this.id!;
    const mine = references.filter((r) => r.sources.includes(id));
    const { began = "" } = await this.source();
    const patterns = new Map((await all("patterns")).map((p) => [p.id, p]));
    const used = new Set(mine.flatMap((r) => r.patterns).filter((p) => patterns.has(p)));
    const fresh = [...used].filter((p) => patterns.get(p)!.createdAt >= began).length;
    const lessons = (await all("lessons")).filter((l) => l.sources.includes(id)).length;
    await this.edit((s) => {
      if (lessons > 0) s.lessons = lessons;
      s.found = mine.length;
      s.known = mine.filter((r) => r.sameAs || (r.sources[0] !== id && r.study)).length;
      s.studied = mine.filter((r) => !r.sameAs && r.study && r.sources[0] === id).length;
      s.unstudied = mine.filter((r) => !r.sameAs && !r.study && r.problem && r.verdict !== "discarded").length;
      s.newPatterns = fresh;
      s.metPatterns = used.size - fresh;
    });
  }

  // -- studying -------------------------------------------------------------------

  /** Whether this work is about it. */
  private concerns(r: ThumbnailReference): boolean {
    return this.only ? r.id === this.only.reference : r.sources.includes(this.id!);
  }

  private async studyAll(): Promise<void> {
    for (;;) {
      const waiting = (await all("references")).filter((r) => this.concerns(r) && !r.sameAs && (!r.study || r.again) && !r.problem && r.verdict !== "discarded");
      if (waiting.length === 0) break;
      await this.stage("studying");
      const wave = waiting.slice(0, AT_ONCE * BATCH);
      const patterns = await all("patterns");
      await everyOne(evenly(wave, BATCH).map((group) => this.studyGroup(group, patterns, 0)));
      await this.count();
      await this.placeDrafts();
      await this.count();
    }
    // Drafts of a wave that was cut short.
    await this.placeDrafts();
  }

  private async pictureOf(reference: ThumbnailReference): Promise<Buffer | null> {
    const held = this.pictures.get(reference.id);
    if (held) return held;
    const whole = reference.videoId ? await videoPicture(reference.videoId, this.signal) : await keptPicture(reference.id).catch(() => null);
    const [first] = reference.kind === "shown" ? (reference.shown ?? []) : [];
    const picture = whole && (await forStudy(first?.over ? await withoutCover(whole, first.box, first.over) : whole));
    if (picture) this.pictures.set(reference.id, picture);
    return picture;
  }

  private async studyGroup(group: readonly ThumbnailReference[], patterns: readonly Pattern[], halved: number): Promise<void> {
    this.signal.throwIfAborted();
    const items = (await inTurns(group, FETCHED_AT_ONCE, async (r): Promise<ToStudy | null> => {
      const picture = await this.pictureOf(r).catch((e: unknown) => (this.signal.aborted ? Promise.reject(e) : null));
      return picture && { id: r.id, title: r.title, channel: r.channel, kind: r.kind, picture, claims: r.shown?.map((s) => s.says).filter(Boolean), ...(r.kind === "shown" && r.shown?.[0]?.covered ? { hidden: r.shown[0].covered } : {}) };
    })).filter((i) => i !== null);
    const shown = new Set(items.map((i) => i.id));
    await this.problem(group.filter((r) => !shown.has(r.id)), "Its picture could not be fetched. Study it again to try once more.");
    if (items.length === 0) return;
    let missed: readonly ThumbnailReference[];
    try {
      const { studied, drafts } = await studyTogether(items, patterns, this.call, this.signal, this.spent);
      this.failures = 0;
      const found = new Map(studied.map((s) => [s.id, s]));
      const keyed = new Map(drafts.map((d) => [d.key, { ...d, key: newId("pat") }]));
      await change("references", (all) => {
        for (const r of all) {
          const s = found.get(r.id);
          if (!s) continue;
          const own = Object.fromEntries(STUDY_TEXTS.filter((k) => r.corrected?.includes(k) && r.study).map((k) => [k, r.study![k]]));
          Object.assign(r, { study: { ...s.study, ...own }, studiedBy, problem: null, patterns: r.corrected?.includes("patterns") ? r.patterns : there(s.patterns, this.gone) });
          delete r.again;
          // A frame, or what may be no thumbnail at all, may serve a known technique, and is no evidence of a new one.
          const its = !isEvidence(r) ? [] : s.drafts.flatMap((k) => keyed.get(k) ?? []);
          if (its.length > 0 && !r.corrected?.includes("patterns")) r.drafts = its;
          else delete r.drafts;
        }
      });
      missed = group.filter((r) => shown.has(r.id) && !found.has(r.id));
    } catch (error) {
      if (this.signal.aborted || !(error instanceof ThumbnailFailure || error instanceof AnswerRefused)) throw error;
      if (error instanceof ThumbnailFailure && STOPS.includes(error.code)) throw error;
      if (++this.failures >= ROW) throw error;
      missed = group.filter((r) => shown.has(r.id));
    }
    if (missed.length === 0) return;
    if (halved === HALVES) return this.problem(missed, "Claude gave no usable description of it. Study it again to try once more.");
    for (const half of evenly(missed, Math.max(1, Math.ceil(missed.length / 2)))) await this.studyGroup(half, patterns, halved + 1);
  }

  private problem(references: readonly ThumbnailReference[], why: string): Promise<void> {
    const ids = new Set(references.map((r) => r.id));
    return ids.size === 0 ? Promise.resolve() : change("references", (items) => items.forEach((r) => ids.has(r.id) && (delete r.again, (r.problem = why))));
  }

  // -- patterns -------------------------------------------------------------------

  /** Says what the drafts of the last studies are, and keeps what is new. */
  private async placeDrafts(): Promise<void> {
    const references = await all("references");
    const drafts = new Map<string, { key: string; name: string; what: string; ideas: string[] }>();
    for (const r of references) for (const d of r.drafts ?? []) drafts.set(d.key, { ...d, ideas: [...(drafts.get(d.key)?.ideas ?? []), r.study?.idea ?? ""] });
    if (drafts.size === 0) return;
    await this.stage("patterns");
    const patterns = await all("patterns");
    const told = [...drafts.values()];
    // What a video explained in words is held against the new techniques in the same call.
    const lessons = (await all("lessons")).filter((l) => l.unplaced && l.sources.includes(this.id!));
    const { made, became, explains } = await this.twice(() => groupDrafts(told, patterns, this.call, this.signal, this.spent, lessons.map((l) => `${l.unplaced} (${l.text})`)));
    const at = new Date().toISOString();
    const fresh = made.map((p): Pattern => ({ ...p, id: newId("pat"), why: "", make: "", avoid: "", title: "", fits: [], layout: [], preference: null, createdAt: at, updatedAt: at }));
    await change("patterns", (items) => void items.push(...fresh));
    const idOf = (k: string | number) => (typeof k === "number" ? fresh[k].id : k);
    const to = new Map(told.map((d, i) => [d.key, became[i].map(idOf)]));
    const explained = new Map(lessons.map((l, i) => [l.id, explains[i].map(idOf)]));
    if (lessons.length > 0)
      await change("lessons", (items) => {
        for (const l of items) {
          const its = explained.get(l.id);
          if (!its) continue;
          delete l.unplaced;
          if (!l.corrected?.includes("patterns")) l.patterns = there([...l.patterns, ...its], this.gone);
        }
      });
    await change("references", (items) => {
      for (const r of items) {
        if (!r.drafts?.some((d) => to.has(d.key))) continue;
        // The person's own choice of patterns stands.
        if (!r.corrected?.includes("patterns")) r.patterns = there([...r.patterns, ...r.drafts.flatMap((d) => to.get(d.key) ?? [])], this.gone);
        r.drafts = r.drafts.filter((d) => !to.has(d.key));
        if (r.drafts.length === 0) delete r.drafts;
      }
    });
  }

  /** Writes up every pattern that was seen twice and has no words yet. */
  private async writeUps(): Promise<void> {
    const references = await all("references");
    const members = membersOf(references);
    const its = this.only && new Set(references.find((r) => r.id === this.only!.reference)?.patterns);
    const waiting = (await all("patterns")).filter((p) => p.make === "" && (members.get(p.id)?.length ?? 0) > 1 && (!its || its.has(p.id)));
    const groups = evenly(waiting, WRITTEN_TOGETHER);
    for (let i = 0; i < groups.length; i += AT_ONCE) await everyOne(groups.slice(i, i + AT_ONCE).map((g) => this.writeGroup(g, members)));
  }

  async writeGroup(patterns: readonly Pattern[], members: ReadonlyMap<string, ThumbnailReference[]>): Promise<void> {
    const items = await Promise.all(
      patterns.map(async (p) => {
        const seen = members.get(p.id) ?? [];
        const pictures = await Promise.all(seen.slice(0, SHOWN).map((r) => this.pictureOf(r).catch(() => null)));
        return { id: p.id, name: p.name, family: p.family, what: p.what, ideas: seen.flatMap((r) => r.study?.idea ?? []), pictures: pictures.filter((x) => x !== null) };
      })
    );
    const written = await this.twice(() => writeUp(items, this.call, this.signal, this.spent));
    await change("patterns", (all) => {
      for (const p of all) {
        const words = written.get(p.id);
        if (!words) continue;
        for (const [k, v] of Object.entries(words)) if (!p.corrected?.includes(k)) Object.assign(p, { [k]: v });
        p.updatedAt = new Date().toISOString();
      }
    });
  }

  /** Once more for an answer that could not be used. */
  private async twice<T>(ask: () => Promise<T>): Promise<T> {
    try {
      return await ask();
    } catch (error) {
      if (this.signal.aborted || !(error instanceof AnswerRefused || (error instanceof ThumbnailFailure && !STOPS.includes(error.code)))) throw error;
      return ask();
    }
  }
}

const blank = (kind: PictureKind): Omit<ThumbnailReference, "look"> => ({ id: newId("ref"), kind, videoId: null, title: null, channel: null, name: null, sources: [], study: null, patterns: [], problem: null, verdict: null, note: "", addedAt: new Date().toISOString() });

/**
 * Puts a new reference among the others, and answers the one it is: the video
 * or the file that was there already, or itself, sharing the study of a
 * reference that looks the same.
 */
export function place(items: ThumbnailReference[], reference: ThumbnailReference): ThumbnailReference {
  const known = items.find((r) => (reference.videoId ? r.videoId === reference.videoId : !r.videoId && r.look.bytes === reference.look.bytes));
  if (known) return known;
  // One that a video shows was compared by eye already: an original and its improved version look the same to a measure.
  const twin = reference.shown ? undefined : items.find((r) => !r.sameAs && same(r.look, reference.look));
  if (twin) Object.assign(reference, { sameAs: twin.id, verdict: twin.verdict === "discarded" ? "discarded" : null });
  items.push(reference);
  return reference;
}

/** A picture a person gave, kept so it can still be worked with when the file is gone. Whoever finds it known already drops it again. */
export async function keepLocal(bytes: Buffer, kind: PictureKind, name: string): Promise<ThumbnailReference> {
  const reference = { ...blank(kind), name: name.slice(0, 200), look: await lookOf(bytes) };
  await keepPicture(reference.id, await forKeeping(bytes));
  return reference;
}

/** One of each group in turn, none twice: many channels rather than much of one. */
export function mixed(groups: readonly Candidate[][], limit: number): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (let i = 0; out.length < limit && groups.some((g) => i < g.length); i++) {
    for (const g of groups) {
      const c = g[i];
      if (!c || !("videoId" in c) || seen.has(c.videoId) || out.length >= limit) continue;
      seen.add(c.videoId);
      out.push(c);
    }
  }
  return out;
}

/** Groups of nearly one size, none larger than `most`. */
export function evenly<T>(items: readonly T[], most: number): T[][] {
  const count = Math.ceil(items.length / most);
  return Array.from({ length: count }, (_, i) => items.slice(Math.round((i * items.length) / count), Math.round(((i + 1) * items.length) / count)));
}

/** All of them, each to its end, before the first failure is told: what the others finished is kept, and nothing works on after a stop. */
async function everyOne(work: readonly Promise<unknown>[]): Promise<void> {
  const failed = (await Promise.allSettled(work)).find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}

/** `work` for each item, `at` at a time, in order. */
export async function inTurns<T, R>(items: readonly T[], at: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await everyOne(Array.from({ length: Math.min(at, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await work(items[i]);
  }));
  return out;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** One for the server, kept through development reloads: what it works on belongs to it. */
export const learner = (): Learner => ((globalThis as { __creatorbrioThumbnails?: Learner }).__creatorbrioThumbnails ??= new Learner());
