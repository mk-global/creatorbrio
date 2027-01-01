/**
 * Looking inside a video (#613): what thumbnails it shows and what it teaches
 * about them. A video is looked through once, all of it, and its record is kept
 * (`viewings.ts`); every look is kept as it ends, so a stop or a restart
 * repeats no more than the check of what was cut out. A long video is first looked over
 * small, and only the parts that are about thumbnails are looked at closely.
 */
import { geminiWatcher, type Watcher } from "@/lib/video/motion/gemini";
import type { MediaFacts } from "@/lib/video/media/facts";
import type { Spent, ThumbnailCaller } from "../claude";
import type { LeftOutItem, Pattern } from "../types";
import { publicVideo } from "../youtube";
import { checkCuts, CHECKED_TOGETHER, type Checked, type ToCheck } from "./check";
import { cut, cutsOf } from "./pictures";
import { identityOf, readPictures, readWords, type VideoFile } from "./read";
import { findStretches, lookAt, together, WATCH_PROMPT, WATCH_SCHEMA, watched } from "./understand";
import { begun, edited, keepInViewing, momentName, viewing, viewingId, webKey, type Example, type Part, type Viewing } from "./viewings";

/** Large sheets in one look: about a hundred pictures. */
const SHEETS = 4;
/** Small sheets in one first look over a long video. */
const OVERVIEWS = 6;
const LOOKS_AT_ONCE = 3;
/** Pictures a second Gemini sees: enough for one that is shown for a second or two, and speech says the rest. */
const WATCHED = 1;

export interface Inside {
  call: ThumbnailCaller;
  patterns: readonly Pattern[];
  signal: AbortSignal;
  spent: Spent;
  /** Asks once more after an answer that could not be used. */
  twice<T>(ask: () => Promise<T>): Promise<T>;
  /** `watching` while it is looked through, `taking` while its thumbnails are cut out. */
  stage(stage: "watching" | "taking"): Promise<unknown>;
  /** The library's reference that looks most like a cut, with its picture, or null. */
  near(picture: Buffer): Promise<{ id: string; picture: Buffer } | null>;
}

/** Videos being looked through: one that is asked for again meanwhile waits for the same record. */
const under = new Map<string, Promise<unknown>>();
async function alone<T>(id: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  for (let before = under.get(id); before; before = under.get(id)) {
    await Promise.race([before.catch(() => undefined), new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }))]);
    signal.throwIfAborted();
  }
  const mine = work();
  under.set(id, mine);
  try {
    return await mine;
  } finally {
    under.delete(id);
  }
}

/** The whole record of a video on this computer; what was no thumbnail after all is told apart. */
export async function lookInside({ path, name, facts }: { path: string; name: string; facts: MediaFacts }, work: Inside): Promise<{ record: Viewing; leftOut: LeftOutItem[] }> {
  const file: VideoFile = { path, name, durationUs: facts.durationUs!, video: facts.video!, audio: facts.audio };
  const id = viewingId(await identityOf(path));
  return alone(id, work.signal, () => looked(id, file, work));
}

async function looked(id: string, file: VideoFile, work: Inside): Promise<{ record: Viewing; leftOut: LeftOutItem[] }> {
  const { signal } = work;
  let record = await begun(id, { name: file.name, videoId: null, durationUs: file.durationUs });
  if (record.complete) {
    // Its pictures were seen, but speech could not be heard then: only that is made up for.
    if (record.heard !== "not_set_up" && record.heard !== "not_heard") return { record, leftOut: [] };
    await work.stage("watching");
    const now = await readWords(file, id, signal);
    return { record: await edited(id, (v) => Object.assign(v, now, now.said.length > 0 ? { late: true } : {})), leftOut: [] };
  }
  await work.stage("watching");
  // Listening takes the longest, and needs nothing of the pictures.
  const [reading, heard] = await Promise.all([readPictures(file, SHEETS, signal), record.said ? null : readWords(file, id, signal)]);
  if (heard) record = await edited(id, (v) => Object.assign(v, heard));
  const said = record.said ?? [];
  if (reading.overview.length > 0 && !record.chosen) {
    const chosen: number[] = [];
    for (let i = 0; i < reading.overview.length; i += OVERVIEWS) {
      const these = reading.overview.slice(i, i + OVERVIEWS);
      chosen.push(...(await work.twice(() => findStretches(these, said, work.call, signal, work.spent))));
    }
    record = await edited(id, (v) => void (v.chosen = chosen));
  }
  const wanted = record.chosen && new Set(record.chosen);
  const sheets = reading.sheets.filter((s) => !wanted || s.shots.some((n) => wanted.has(n)));
  const shots = new Map(reading.shots.map((s) => [s.number, s]));
  const looks = Array.from({ length: Math.ceil(sheets.length / SHEETS) }, (_, i) => sheets.slice(i * SHEETS, (i + 1) * SHEETS));
  const keyOf = (look: typeof sheets) => `${look[0].shots[0]}-${look.at(-1)!.shots.at(-1)}`;
  const missing = looks.filter((l) => !record.parts?.[keyOf(l)]);
  for (let i = 0; i < missing.length; i += LOOKS_AT_ONCE) {
    const ended = await Promise.allSettled(missing.slice(i, i + LOOKS_AT_ONCE).map(async (look) => {
      const part = await work.twice(() => lookAt(look, shots, said, work.patterns, work.call, signal, work.spent));
      await edited(id, (v) => void (v.parts = { ...v.parts, [keyOf(look)]: part }));
    }));
    const failed = ended.find((e) => e.status === "rejected");
    if (failed) throw failed.reason;
  }
  record = (await viewing(id))!;
  const whole = together(looks.map((l) => record.parts![keyOf(l)]));
  if (whole.examples.length > 0) await work.stage("taking");
  const { examples, leftOut } = await takeOut(id, file, whole.examples, work);
  record = await edited(id, (v) => {
    Object.assign(v, withoutLost(whole, examples), { complete: true });
    delete v.parts;
    delete v.chosen;
  });
  return { record, leftOut };
}

/** Lessons keep only the examples that are left; one that was the same as an earlier is that one. */
function withoutLost(whole: Part, examples: readonly (Example & { also: number[] })[]): Part {
  const now = new Map(examples.flatMap((e) => [e.n, ...e.also].map((n) => [n, e.n] as const)));
  return { ...whole, examples: examples.map(({ also, ...e }) => (void also, e)), lessons: whole.lessons.map((l) => ({ ...l, examples: [...new Set(l.examples.flatMap((n) => now.get(n) ?? []))] })) };
}

/** Cuts every example out, has the cuts checked together, and keeps the pictures of those that are thumbnails. */
async function takeOut(id: string, file: VideoFile, examples: readonly Example[], work: Inside): Promise<{ examples: (Example & { also: number[] })[]; leftOut: LeftOutItem[] }> {
  const items: ToCheck[] = [];
  const at = new Map<number, Example[]>();
  for (const e of examples) at.set(e.atUs, [...(at.get(e.atUs) ?? []), e]);
  const leftOut: LeftOutItem[] = [];
  for (const group of at.values()) {
    work.signal.throwIfAborted();
    const cuts = await cutsOf(file, group, work.signal).catch((e: unknown) => (work.signal.aborted ? Promise.reject(e) : null));
    for (const example of group) {
      const its = cuts?.get(example.n);
      if (its) items.push({ example, cuts: its, near: await work.near(await cut(its[0].moment, its[0].box)) });
      else leftOut.push({ what: example.what, why: "This moment of the video could not be opened." });
    }
  }
  items.sort((a, b) => a.example.n - b.example.n);
  const checked: Checked[] = [];
  for (let i = 0; i < items.length; i += CHECKED_TOGETHER) {
    const these = items.slice(i, i + CHECKED_TOGETHER);
    // Each distinct one once, also past what one call holds.
    const kept = checked.filter((c) => c.thumbnail && c.sameAs === null);
    checked.push(...(await work.twice(() => checkCuts(these, work.call, work.signal, work.spent, kept))));
  }
  const kept = new Map<number, Example & { also: number[] }>();
  const best = new Map<number, Checked>();
  for (const c of checked) {
    const example = examples.find((e) => e.n === c.n)!;
    if (!c.thumbnail) {
      leftOut.push({ what: example.what, why: c.why ? `Not a thumbnail: ${c.why}` : "Not a thumbnail." });
      continue;
    }
    const first = c.sameAs === null ? undefined : kept.get(c.sameAs);
    const now = { ...example, box: c.cut.box, atUs: c.cut.moment.atUs, covered: c.covered, over: c.over, sure: c.sure, known: c.known };
    if (!first) {
      kept.set(c.n, { ...now, also: [] });
      best.set(c.n, c);
      continue;
    }
    // The one of which more can be seen stands for both; what was said of either stays.
    first.also.push(c.n);
    const says = [first.says, example.says].filter(Boolean).join(" ").slice(0, 400);
    if (first.covered && !c.covered) {
      Object.assign(first, { box: now.box, atUs: now.atUs, fromUs: now.fromUs, untilUs: now.untilUs, covered: "", over: null, sure: now.sure });
      best.set(first.n, c);
    }
    Object.assign(first, { says, known: first.known ?? c.known, set: first.set ?? example.set, as: first.as === "example" || first.as === "passing" ? example.as : first.as });
  }
  for (const example of kept.values()) {
    const { moment, box } = best.get(example.n)!.cut;
    await keepInViewing(id, String(example.n), await cut(moment, box));
    await keepInViewing(id, momentName(example.atUs), moment.picture);
  }
  return { examples: [...kept.values()], leftOut };
}

/** The record of a public video on YouTube, which Gemini watches and hears at its address. It has moments and no pictures: those are not taken. */
export function lookInsideWeb(videoId: string, work: Pick<Inside, "signal" | "stage">, watcher: Watcher = geminiWatcher(), sent?: () => void): Promise<Viewing> {
  const id = viewingId(webKey(videoId));
  return alone(id, work.signal, () => watchedOnWeb(id, videoId, work, watcher, sent));
}
async function watchedOnWeb(id: string, videoId: string, { signal, stage }: Pick<Inside, "signal" | "stage">, watcher: Watcher, sent?: () => void): Promise<Viewing> {
  const there = await viewing(id);
  if (there?.complete) return there;
  const { title } = await publicVideo(videoId, signal);
  await stage("watching");
  const { durationUs, ...part } = watched(await watcher({ system: WATCH_PROMPT, schema: WATCH_SCHEMA, input: "Tell every thumbnail this video shows and everything it teaches about thumbnails.", videoId, perSecond: WATCHED, detail: "medium", hears: true, signal, sent }));
  await begun(id, { name: title, videoId, durationUs });
  return edited(id, (v) => Object.assign(v, part, { heard: "watched", said: [], complete: true }));
}
