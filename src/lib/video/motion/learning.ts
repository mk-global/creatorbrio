/**
 * Everything a whole reference video can teach (#608), in three steps that are
 * each kept as soon as they are done:
 *
 * 1. `understand` looks through the video once, in all four areas, and sorts
 *    what was seen into distinct techniques. A video is never looked through
 *    again, whatever is asked of it later.
 * 2. `choose` takes from those what the person asked for.
 * 3. `learnAll` studies, designs and checks them, several in each call and
 *    `SIDE_BY_SIDE` calls at a time, what is nearly finished first. One that
 *    can be drawn becomes a graphic; one that changes the footage itself is
 *    kept as a described technique, and is never called a template.
 *
 * What can go wrong stays small: a call that fails is asked again with a quarter
 * of what was in it, `TRIES` times at most for each technique; `ROW` failures one
 * after the other, or one that every call would meet, stop the run, which goes
 * on later from what was kept.
 */
import { getBrandById } from "@/lib/brand";
import { momentsOf, MotionFailure, type MotionCaller, type MotionResult } from "./assistant";
import { chooseFrom, lookAtPart, sortNotes, type Known, type Note } from "./catalogue";
import type { contactSheet } from "./document";
import { closeSheet, readThrough } from "./film-pass";
import { WatchFailure, type Watcher } from "./gemini";
import type { LibraryGraphic, MotionJob } from "./library-types";
import { comparisonSheet, ReferenceFailure } from "./reference";
import { addAnimations, animationOf, changeAnimation, changeReference, getReference, newAnimation, ReferenceNotFound, type StoredAnimation, type StoredFilm, type StoredReference } from "./reference-store";
import { clock, isLeft, type Area, type LearnedFrom } from "./reference-types";
import { createGraphic, getGraphic, GraphicNotFound, libraryGraphics, polishContent } from "./store";
import { lookThroughWeb, stretchAround, studyWebTechnique, type Watching } from "./technique";
import { alsoSeenIn, createTechnique, listTechniques } from "./technique-store";
import { correctSeveral, designSeveral, repairOne, studySeveral, type Designed, type Order, type StudyOf } from "./workshop";

/** Sheets of moments in one part of a look: about four minutes at a picture a second. */
export const PART_SHEETS = 7;
export const SIDE_BY_SIDE = 6;
/** How many techniques go in one call. */
export const TOGETHER = { study: 8, design: 3, look: 5 } as const;
const TRIES = 3;
/** A graphic is looked at once, and once more when its parts still do not fit. */
const LOOKS = 2;
const ROW = 5;
/** How many other moments of a technique its study is told of. */
const ELSEWHERE = 6;
/** Seconds a video's pictures may end before its length without being cut short: sound often goes on a little longer. */
const ENDS_EARLY = 10;

export interface Learner {
  signal: AbortSignal;
  /** Asks Claude; what each call used is recorded by whoever gives it. */
  caller: MotionCaller;
  sheet: typeof contactSheet;
  watcher(): Watcher;
  watching(signal: AbortSignal): Watching;
  /** Failures that every further call would meet too. */
  stops(error: unknown): boolean;
  update(fields: Partial<Pick<MotionJob, "stage" | "progress">>): Promise<void>;
}

/** Runs work with at most `SIDE_BY_SIDE` going on. The first failure stops what is under way and is thrown. */
async function sideBySide<T>(items: readonly T[], signal: AbortSignal, work: (item: T, signal: AbortSignal) => Promise<void>): Promise<void> {
  const stop = new AbortController();
  const both = AbortSignal.any([signal, stop.signal]);
  let next = 0;
  let failed: { error: unknown } | null = null;
  await Promise.all(
    Array.from({ length: Math.min(SIDE_BY_SIDE, items.length) }, async () => {
      while (next < items.length && !failed && !signal.aborted) {
        try {
          await work(items[next++], both);
        } catch (error) {
          failed ??= { error };
          stop.abort();
        }
      }
    })
  );
  if (signal.aborted) throw new MotionFailure("cancelled", "Stopped.");
  if (failed) throw (failed as { error: unknown }).error;
}

// -- 1. understanding ------------------------------------------------------------------

/** Looks through a video and sorts what is in it, unless that was done. */
export async function understand(referenceId: string, brandId: string | null, learner: Learner): Promise<void> {
  let reference = await getReference(referenceId);
  if (reference.film?.sorted) return;
  await learner.update({ stage: "finding" });
  if (reference.file) await lookAtFile(reference, learner);
  else if (!reference.film) {
    const { seen, durationUs } = await lookThroughWeb(reference.web!, { count: null, ask: "" }, learner.watcher(), learner.watching(learner.signal));
    const notes = seen.map(({ first, last, again = [], kind, why, worth }): Note => ({ area: "graphic", first, last, again, what: why === kind ? kind : `${kind}. ${why}`, worth }));
    await changeReference(referenceId, (r) => {
      r.web!.durationUs = durationUs;
      r.film = { rhythm: null, every: 1, parts: [{ from: 0, until: durationUs / 1e6, notes }] };
    });
  }
  reference = await getReference(referenceId);
  await learner.update({ stage: "choosing", progress: undefined });
  const film = reference.film!;
  // What an earlier look found and never made (#606) is not lost: it is sorted with the rest.
  const before = reference.animations.filter((a) => a.ofAll && !a.found && isLeft(a) && a.why);
  const notes = [
    ...film.parts.flatMap((p) => p.notes ?? []),
    ...before.map((a): Note => ({ area: "graphic", first: a.startUs / 1e6 + film.every, last: Math.max(a.startUs / 1e6 + film.every, a.endUs / 1e6 - film.every), again: (a.alsoUs ?? []).map((t) => t / 1e6), what: a.why!, worth: 2 })),
  ];
  const library = await knownOf(brandId);
  const sorted = await twice(learner, () => sortNotes(notes, library, learner.caller, learner.signal));
  const durationUs = reference.file?.durationUs ?? reference.web!.durationUs!;
  const have = new Map(library.map((k) => [k.id, k]));
  const added = sorted.map((s): StoredAnimation => {
    const best = notes[s.best];
    const others = s.notes.filter((n) => n !== s.best).map((n) => notes[n]);
    const stretch = stretchAround(best, film.every, durationUs);
    const us = (t: number) => Math.round(t * 1e6);
    const alsoUs = [...new Set([...best.again, ...others.flatMap((n) => [n.first, ...n.again])].map(us))].filter((t) => t < stretch.startUs || t > stretch.endUs).sort((a, b) => a - b);
    const known = s.have ? have.get(s.have) : undefined;
    return {
      ...newAnimation({ ...stretch, alsoUs }, best.what),
      found: { area: s.area, name: s.name, purpose: s.purpose, worth: s.worth, same: others.map((n) => ({ atUs: us(n.first), what: n.what })) },
      ...(known ? { covered: { ...(known.id.startsWith("technique-") ? { techniqueId: known.id } : { graphicId: known.id }), name: known.name } } : {}),
    };
  });
  await changeReference(referenceId, (r) => {
    const gone = new Set(before.map((a) => a.id));
    r.animations = r.animations.filter((a) => !gone.has(a.id));
    addAnimations(r, added);
    r.film!.sorted = true;
    // What an earlier search chose, it chose from less than is known now.
    if (r.search) r.search = { count: r.search.count, ask: r.search.ask, ...(r.search.areas ? { areas: r.search.areas } : {}), brandId: r.search.brandId, looked: false };
    delete r.seen;
    delete r.givenBackUs;
  });
  for (const a of added) if (a.covered?.techniqueId) await alsoSeenIn(a.covered.techniqueId, placeOf(reference, a));
  console.info("[video motion] video_understood", { referenceId, notes: notes.length, techniques: added.length, known: added.filter((a) => a.covered).length });
}

/** Looks at each part that was not looked at yet, all of them side by side, and keeps each at once. */
async function lookAtFile({ id, file, film }: StoredReference, learner: Learner): Promise<void> {
  if (film && film.parts.every((p) => p.notes || p.missed)) return;
  const pass = await readThrough(file!, PART_SHEETS, learner.signal);
  const cut = file!.durationUs / 1e6 - pass.until > ENDS_EARLY;
  await changeReference(id, (r) => {
    const parts: StoredFilm["parts"] = pass.parts.map(({ from, until }, i) => ({ from, until, notes: r.film?.parts[i]?.notes ?? null }));
    if (cut) parts.push({ from: pass.until, until: file!.durationUs / 1e6, notes: null, missed: true });
    r.film = { rhythm: pass.rhythm, every: pass.every, parts };
  });
  const left = [...pass.parts.keys()].filter((i) => !film?.parts[i]?.notes);
  let done = pass.parts.length - left.length;
  let failure: unknown = null;
  let missed = 0;
  const said = () => learner.update({ progress: { done, total: pass.parts.length, of: "parts" } });
  await said();
  await sideBySide(left, learner.signal, async (i, signal) => {
    const notes = await twice(learner, () => lookAtPart(pass.parts[i], { every: pass.every, parts: pass.parts.length }, learner.caller, signal)).catch((error: unknown) => {
      if (signal.aborted || !own(error)) throw error;
      failure = error;
      missed++;
      return null;
    });
    if (notes) await changeReference(id, (r) => void (r.film!.parts[i].notes = notes));
    done++;
    await said();
  });
  // One part that cannot be read is told; when half of them cannot, it is not about the parts.
  if (missed * 2 >= pass.parts.length) throw failure;
  if (missed > 0) await changeReference(id, (r) => r.film!.parts.forEach((p) => !p.notes && (p.missed = true)));
}

/** Failures of one answer, which the next may not have. */
const own = (error: unknown): boolean => (error instanceof MotionFailure && (error.code === "assistant_failed" || error.code === "timed_out")) || (error instanceof WatchFailure && error.code === "watch_failed");
async function twice<T>({ signal }: Learner, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (signal.aborted || !own(error)) throw error;
    return work();
  }
}

/** What the library has, as whoever sorts is told of it. What was read in a video says more of a graphic than its own few words, as long as nobody changed it. */
async function knownOf(brandId: string | null): Promise<Known[]> {
  const graphics = (await libraryGraphics()).filter((g) => g.brandId === null || g.brandId === brandId);
  const unchanged = new Set(graphics.filter((g) => g.revision === 1).map((g) => g.id));
  const read = new Map<string, string>();
  for (const video of new Set(graphics.flatMap((g) => (g.learnedFrom ? [g.learnedFrom.referenceId] : [])))) {
    const from = await getReference(video).catch((error: unknown) => {
      if (error instanceof ReferenceNotFound) return null;
      throw error;
    });
    for (const a of from?.animations ?? []) if (a.graphicId && a.technique && unchanged.has(a.graphicId)) read.set(a.graphicId, a.technique.summary);
  }
  const areaOf = (g: LibraryGraphic): Area => (g.category === "transition" || g.category === "effect" ? g.category : "graphic");
  return [
    ...graphics.map((g): Known => ({ id: g.id, area: areaOf(g), name: g.name, what: [g.description, read.get(g.id)].filter(Boolean).join(" ").slice(0, 500) })),
    ...(await listTechniques()).map((t): Known => ({ id: t.id, area: t.area, name: t.name, what: t.summary.slice(0, 500) })),
  ];
}

// -- 2. choosing -----------------------------------------------------------------------

/** What of the video answers this request, unless that was decided. Without words the most useful ones that are still to be made; with words also those that are there already. */
export async function choose(referenceId: string, learner: Learner): Promise<string[]> {
  const { search, animations } = await getReference(referenceId);
  if (!search) throw new ReferenceNotFound();
  if (search.looked) return search.found ?? [];
  const { ask, areas, count } = search;
  const offered = animations.filter((a) => a.found && (!areas || areas.includes(a.found.area)));
  let chosen: string[];
  if (ask) {
    await learner.update({ stage: "choosing", progress: undefined });
    chosen = await twice(learner, () => chooseFrom(ask, offered.map((a) => ({ id: a.id, area: a.found!.area, name: a.found!.name, what: a.why ?? "", purpose: a.found!.purpose })), count, learner.caller, learner.signal));
  } else {
    const uses = (a: StoredAnimation) => a.alsoUs?.length ?? 0;
    // Every one is part of the report on all of them; a number is of new ones.
    const those = count === null ? offered : offered.filter(isLeft);
    chosen = those.sort((a, b) => b.found!.worth - a.found!.worth || uses(b) - uses(a)).map((a) => a.id).slice(0, count ?? undefined);
  }
  await changeReference(referenceId, (r) => {
    r.search = { ...r.search!, looked: true, found: chosen, missed: r.film!.parts.filter((p) => p.missed).map((p) => ({ startUs: Math.round(p.from * 1e6), endUs: Math.round(p.until * 1e6) })) };
  });
  return chosen;
}

// -- 3. making -------------------------------------------------------------------------

interface Unit {
  id: string;
  /** Calls that failed with it, and designs of it that could not be used. */
  tries: number;
}
interface ToDesign extends Unit {
  order: Order;
  failed?: Extract<Designed, { ok: false }>;
}
interface ToLook extends Unit {
  order: Order;
  result: MotionResult;
  graphicId: string;
  looks: number;
}

/** Studies, designs and checks what was chosen. What is done already is not done again. */
export async function learnAll(referenceId: string, ids: readonly string[], brandId: string | null, learner: Learner): Promise<void> {
  const reference = await getReference(referenceId);
  const brand = brandId ? await getBrandById(brandId) : null;
  const stopping = new AbortController();
  const signal = AbortSignal.any([learner.signal, stopping.signal]);
  const queues = { study: [] as Unit[], design: [] as ToDesign[], look: [] as ToLook[] };
  const active = { study: 0, design: 0, look: 0 };
  const finished = new Set<string>();
  /** Those that went on to the next step: a failure later in the same call is not theirs. */
  const handedOn = new Set<Unit>();
  let stopped: { error: unknown } | null = null;
  /** Why a public video is not watched any further: what was watched is still made. */
  let unwatched: { error: unknown } | null = null;
  let row = 0;
  let wake: () => void = () => undefined;
  let changed = new Promise<void>((resolve) => (wake = resolve));
  const tell = () => {
    wake();
    changed = new Promise<void>((resolve) => (wake = resolve));
  };
  const stop = (error: unknown) => {
    stopped ??= { error };
    stopping.abort();
  };

  /** A technique that was read goes to be designed, or is kept as what it is. */
  const route = async (animation: StoredAnimation): Promise<void> => {
    const { id, technique, leftOut, found, use } = animation;
    const area = found?.area ?? "graphic";
    if (area === "graphic" || (area !== "editing" && use?.drawn)) {
      queues.design.push({ id, tries: 0, order: { id, technique: technique!, leftOut, purpose: found?.purpose ?? "" } });
      return;
    }
    const { name, summary, steps, look, notes, fromUs, toUs } = technique!;
    const { settings = [], useWhen = "", avoidWhen = "", mood = [], energy = "medium" as const } = use ?? {};
    const kept = await createTechnique({ area, name, summary, purpose: found?.purpose ?? "", steps, look, notes, seconds: Math.round((toUs - fromUs) / 1e5) / 10, use: { settings, useWhen, avoidWhen, mood, energy }, seenIn: [placeOf(reference, animation)] });
    await changeAnimation(referenceId, id, (a) => void (a.techniqueId = kept.id));
    finished.add(id);
  };
  const fail = async ({ id }: Unit, error: unknown) => {
    const said = error instanceof MotionFailure || error instanceof WatchFailure || error instanceof ReferenceFailure ? error.message : "Something went wrong while this was being made. Try again.";
    await changeAnimation(referenceId, id, (a) => void (a.problem = { code: "failed", message: said }));
    finished.add(id);
  };

  for (const id of ids) {
    const a = reference.animations.find((x) => x.id === id);
    if (!a) continue;
    if (a.graphicId && a.unseen && a.technique) {
      const graphic = await getGraphic(a.graphicId).catch((error: unknown) => {
        if (error instanceof GraphicNotFound) return null;
        throw error;
      });
      // Stopped before it was looked at; one the person has changed since is theirs.
      if (graphic?.revision === 1 && !graphic.polished) {
        const { name, description, category, tags, editorial, content } = graphic;
        queues.look.push({ id, tries: 0, looks: 0, graphicId: graphic.id, order: { id, technique: a.technique, leftOut: a.leftOut, purpose: "" }, result: { name, description, category, tags, editorial, note: "", design: content.design, values: content.values } });
        continue;
      }
    }
    if (!isLeft(a)) finished.add(id);
    else if (a.technique) await route(a);
    else queues.study.push({ id, tries: 0 });
  }

  const study = async (units: Unit[]) => {
    const animations = units.map((u) => animationOf(reference, u.id));
    const read = new Map<string, StudyOf>();
    if (reference.file) {
      const moments = await Promise.all(
        animations.map(async (a) => {
          try {
            return [{ id: a.id, area: a.found?.area ?? ("graphic" as const), name: a.found?.name ?? "The main graphic", seen: a.why ?? "", elsewhere: (a.found?.same ?? []).slice(0, ELSEWHERE).map((s) => `at ${clock(s.atUs)}, ${s.what}`), seconds: (a.endUs - a.startUs) / 1e6, sheet: await closeSheet(reference.file!, a, signal) }];
          } catch (error) {
            // One stretch that cannot be read says nothing of the others.
            if (!(error instanceof ReferenceFailure && error.code === "unreadable_stretch")) throw error;
            read.set(a.id, { ok: false, message: error.message });
            return [];
          }
        })
      );
      if (moments.flat().length > 0) for (const [id, s] of await studySeveral(moments.flat(), "", learner.caller, signal)) read.set(id, s);
    } else {
      const [a] = animations;
      const s = await studyWebTechnique(reference.web!, a, { ask: "", seen: a.why, only: true }, learner.watcher(), learner.watching(signal));
      read.set(a.id, s.ok ? { ...s, use: { drawn: true, settings: [], useWhen: "", avoidWhen: "", mood: [], energy: "medium" } } : { ok: false, message: s.message });
    }
    for (const unit of units) {
      const s = read.get(unit.id);
      if (!s) {
        await again(queues.study, unit, new MotionFailure("assistant_failed", "Claude did not describe this one. Try again."));
        continue;
      }
      const kept = await changeAnimation(referenceId, unit.id, (a) => {
        // What the person had read or wrote meanwhile stays.
        if (a.technique) return;
        a.revision += 1;
        a.problem = s.ok ? null : { code: "no_graphic", message: s.message };
        if (s.ok) Object.assign(a, { technique: s.technique, leftOut: s.leftOut, use: s.use });
      });
      if (kept.technique) await route(kept);
      else finished.add(unit.id);
      handedOn.add(unit);
    }
  };

  const design = async (units: ToDesign[]) => {
    // One that was refused comes back alone, and only what was wrong in it is written again.
    const [{ id, order, failed }] = units;
    const made = failed ? new Map([[id, await repairOne(order, failed, brand, learner.caller, signal)]]) : await designSeveral(units.map((u) => u.order), brand, learner.caller, signal);
    for (const unit of units) {
      const d = made.get(unit.id);
      if (!d?.ok) {
        if (d) unit.failed = d;
        await again(queues.design, unit, new MotionFailure("design_refused", "Claude could not turn this into a graphic that can be drawn. Try again, or describe it another way."));
        continue;
      }
      const animation = animationOf(await getReference(referenceId), unit.id);
      const area = animation.found?.area;
      const result: MotionResult = area === "transition" || area === "effect" ? { ...d.result, category: area } : d.result;
      const { name, description, category, tags, editorial } = result;
      const graphic = await createGraphic({ name, description, category, tags, editorial, brandId, parentId: null, origin: "created", learnedFrom: placeOf(reference, animation), content: { design: result.design, values: result.values, style: {}, speed: 1 } });
      await changeAnimation(referenceId, unit.id, (a) => void Object.assign(a, { graphicId: graphic.id, problem: null, unseen: true }));
      queues.look.push({ id: unit.id, tries: 0, looks: 0, order: unit.order, result, graphicId: graphic.id });
      handedOn.add(unit);
    }
  };

  const look = async (units: ToLook[]) => {
    const drawn = await Promise.all(
      units.map(async ({ id, result, order }) => ({
        id, result, order,
        // The original costs the comparison when it cannot be read, never the look.
        reference: reference.file
          ? await comparisonSheet(reference.file, animationOf(reference, id).startUs, order.technique, result.design, momentsOf(result.design), signal).catch((error: unknown) => {
              if (signal.aborted) throw error;
              return null;
            })
          : null,
      }))
    );
    const seen = await correctSeveral(drawn, learner.sheet, learner.caller, signal);
    for (const unit of units) {
      const { made, warned } = seen.get(unit.id)!;
      if (made) {
        unit.result = { ...unit.result, ...made };
        await polishContent(unit.graphicId, 1, { design: made.design, values: made.values, style: {}, speed: 1 });
      }
      unit.looks++;
      if (made && warned && unit.looks < LOOKS) {
        queues.look.push(unit);
        continue;
      }
      await changeAnimation(referenceId, unit.id, (a) => void delete a.unseen);
      finished.add(unit.id);
    }
  };

  /** Puts one back to be asked for once more, by itself or among fewer; after `TRIES` it is told as failed. */
  const again = async <T extends Unit>(queue: T[], unit: T, error: unknown): Promise<void> => {
    unit.tries++;
    if (unit.tries < TRIES) queue.push(unit);
    // Its graphic is there; only the look is missing, and that is told.
    else if (queue === (queues.look as unknown)) finished.add(unit.id);
    else await fail(unit, error);
  };

  const take = <T extends Unit>(queue: T[], most: number): T[] => {
    const { tries } = queue[0];
    const some = queue.filter((u) => u.tries === tries).slice(0, Math.max(1, most >> (2 * tries)));
    for (const u of some) queue.splice(queue.indexOf(u), 1);
    return some;
  };
  type Step = { kind: keyof typeof queues; units: Unit[]; work: () => Promise<void> };
  const step = <T extends Unit>(kind: Step["kind"], queue: T[], most: number, work: (units: T[]) => Promise<void>): Step & { queue: Unit[] } => {
    const units = take(queue, most);
    return { kind, units, queue, work: () => work(units) };
  };
  /** The next call worth making: a full one of what is furthest, or a smaller one when nothing more will join it. */
  const next = () => {
    const { study: s, design: d, look: l } = queues;
    const studied = s.length === 0 && active.study === 0;
    if (l.length >= TOGETHER.look || (l.length > 0 && studied && d.length === 0 && active.design === 0)) return step("look", l, TOGETHER.look, look);
    if (d.length >= TOGETHER.design || (d.length > 0 && studied)) return step("design", d, TOGETHER.design, design);
    if (s.length > 0 && (reference.file || active.study === 0)) return step("study", s, reference.file ? TOGETHER.study : 1, study);
    return null;
  };
  const progress = (stage: MotionJob["stage"]) => learner.update({ stage, progress: { done: finished.size, total: ids.length, of: "techniques" } });
  const STAGE = { study: "studying", design: "designing", look: "looking" } as const;

  const worker = async (): Promise<void> => {
    while (!stopped && !learner.signal.aborted) {
      const now = next();
      if (!now) {
        if (active.study + active.design + active.look === 0) return;
        await changed;
        continue;
      }
      active[now.kind]++;
      try {
        await progress(STAGE[now.kind]);
        await now.work();
        row = 0;
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof WatchFailure && learner.stops(error)) {
          unwatched ??= { error };
          queues.study.length = 0;
        } else if (error instanceof ReferenceNotFound || learner.stops(error) || (error instanceof ReferenceFailure && error.code !== "unreadable_stretch") || ++row >= ROW) stop(error);
        else {
          console.warn("[video motion] step_failed", { step: now.kind, techniques: now.units.length, code: (error as { code?: string }).code ?? (error as Error)?.name });
          for (const unit of now.units) if (!finished.has(unit.id) && !handedOn.has(unit) && !now.queue.includes(unit)) await again(now.queue, unit, error);
        }
      } finally {
        active[now.kind]--;
        tell();
      }
    }
  };
  await Promise.all(Array.from({ length: SIDE_BY_SIDE }, () => worker().catch(stop)));
  if (learner.signal.aborted) throw new MotionFailure("cancelled", "Stopped.");
  const ended = (stopped ?? unwatched) as { error: unknown } | null;
  if (ended) throw ended.error;
  await learner.update({ progress: { done: ids.length, total: ids.length, of: "techniques" } });
}

/** Where a technique was seen, as the library remembers it. */
export function placeOf(reference: StoredReference, { id, startUs, endUs, technique, found }: StoredAnimation): LearnedFrom {
  return { referenceId: reference.id, animationId: id, ...(reference.file ? { name: reference.file.name } : { name: reference.web!.title, web: { videoId: reference.web!.videoId, channel: reference.web!.channel } }), startUs, endUs, technique: technique?.name ?? found?.name ?? "" };
}
