/**
 * The work on one project (#614), from what it still lacks: `maker.ts` runs
 * it. Whoever changes a step keeps this: what is done is stored at once, and a
 * step that finds it done does nothing.
 */
import { getBrandById } from "@/lib/brand";
import { ImageGenerationError } from "@/lib/image-service";
import { AnswerRefused } from "@/lib/video/library/understanding/answer";
import { visionReady } from "@/lib/vision/vision";
import { STOPS, ThumbnailFailure, type ThumbnailCaller } from "../claude";
import { all, NotInLibrary } from "../store";
import type { Pattern } from "../types";
import { brandSaid } from "./brand";
import { changed, compose, review, Unusable, type Pictured } from "./compose";
import { DESIGN_LIMITS, newLayerId, picturesIn, type Design, type DesignChange } from "./design";
import { factsOf } from "./facts";
import { fitWords, paint, PaintFailure, type ReadPicture } from "./paint";
import { keepAsset, momentAt, momentsOf, PictureFailure, takeFrom, type Film } from "./pictures";
import { addVersion, currentOf, MAKE_LIMITS, type Asset, type Concept, type Project, type Wish, type Work } from "./project";
import { askForChange, type Asked, type Desk } from "./change";
import { givenSheet, type Sources } from "./sources";
import { changeProject, listTemplates, keepBytes, newId, readBytes, readProject, type StoredProject } from "./store";
import { think, type AtHand } from "./think";

import type { Maker, MakerOptions } from "./maker";

/** A failure in words for the person; nothing of the system's own. */
export function said(error: unknown): { code: string; message: string } {
  if (error instanceof ThumbnailFailure || error instanceof PictureFailure || error instanceof PaintFailure) return { code: error.code, message: error.message };
  if (error instanceof ImageGenerationError) return { code: error.code, message: error.message };
  if (error instanceof AnswerRefused || error instanceof Unusable) return { code: "unusable", message: "Claude did not give an answer that could be used. Go on to try again." };
  return { code: "failed", message: "Something went wrong here. Go on to try again; what was done is kept." };
}

/** Pictures of a project, by id. */
export const reader = (): ReadPicture => {
  const held = new Map<string, ReturnType<typeof readBytes>>();
  return (id) => {
    const one = held.get(id) ?? readBytes(id);
    held.set(id, one);
    return one;
  };
};

/** One project's work, from what it still lacks. */
export class Making {
  private project!: StoredProject;
  private from!: Sources;
  private patterns: Pattern[] = [];
  private brand: string | null = null;
  private readonly read = reader();

  constructor(private readonly id: string, private readonly maker: Maker, private readonly signal: AbortSignal) {}

  private readonly spent = (usd: number, outside?: boolean): void => {
    void changeProject(this.id, (p) => {
      p.usage.calls++;
      p.usage.estimatedUsd = Math.round((p.usage.estimatedUsd + usd) * 1e4) / 1e4;
      if (outside) p.usage.outside = (p.usage.outside ?? 0) + 1;
    }).catch(() => undefined);
  };
  private async stage(stage: Work["stage"]): Promise<void> {
    this.signal.throwIfAborted();
    this.project = await changeProject(this.id, (p) => {
      if (p.work) p.work.stage = stage;
      return structuredClone(p);
    });
  }
  private note(...notes: string[]): Promise<void> {
    return changeProject(this.id, (p) => void (p.notes = [...new Set([...p.notes, ...notes.filter(Boolean)])].slice(-20)));
  }

  async all(): Promise<void> {
    await this.stage("reading");
    await this.about();
    // Ideas that were asked for and never stored are still owed, whatever else is waiting.
    const thought = this.project.work?.thought ?? this.project.concepts.some((c) => c.state !== "looked");
    if (!thought) await this.ideas();
    await this.stage("pictures");
    await this.getPictures();
    await this.stage("designing");
    await this.design();
    await this.stage("looking");
    await this.look();
  }

  /** What every step needs: the brand in words, and the library's techniques, the preferred ones first. */
  private async about(): Promise<void> {
    const brand = this.project.brandId ? await getBrandById(this.project.brandId) : null;
    this.brand = brand && brandSaid(brand);
    const avoided = new Set(brand?.thumbnails?.avoid?.map((p) => p.id));
    const liked = new Set([...(brand?.thumbnails?.prefer?.map((p) => p.id) ?? []), ...this.project.brief.patternIds]);
    this.patterns = (await all("patterns")).filter((p) => p.preference !== "avoided" && !avoided.has(p.id)).map((p) => (liked.has(p.id) ? { ...p, preference: "preferred" as const } : p)).sort((a, b) => Number(b.preference === "preferred") - Number(a.preference === "preferred"));
    this.from = await this.maker.sources(this.project);
    await this.note(...this.from.notes);
  }

  /* ---------------- a change asked for ---------------- */

  /** Answers how many wholly new concepts were asked for as well, if any. */
  async change(turnId: string, conceptId: string, asked: Asked): Promise<{ count: number; words: string } | null> {
    this.project = await readProject(this.id);
    await this.about();
    const draw = (design: Design) => paint(design, { read: this.read, width: 1280, format: "jpeg", signal: this.signal });
    const numbered = this.project.concepts.map((concept, i) => ({ concept, n: i + 1, design: currentOf(concept)?.design })).filter((c): c is typeof c & { design: Design } => c.design !== undefined);
    const here = numbered.find((c) => c.concept.id === conceptId);
    if (!here) throw new NotInLibrary();
    // The nearest others: a project may have two dozen by now.
    const beside = numbered.filter((c) => c !== here).sort((a, b) => Math.abs(a.n - here.n) - Math.abs(b.n - here.n)).slice(0, 5).sort((a, b) => a.n - b.n);
    const desk: Desk = {
      ...here,
      drawn: await draw(here.design),
      story: this.project.story,
      brand: this.brand,
      beside: await Promise.all(beside.map(async (b) => ({ ...b, drawn: await draw(b.design) }))),
      assets: this.project.assets.slice(-24),
      sheets: await Promise.all((this.project.sheets ?? []).map(async (s) => (await this.read(s)).bytes)),
      talk: this.project.talk,
      hand: { finds: this.from.finds, frames: this.project.frames.length, cuts: await visionReady(), makes: (await this.maker.pictures()) !== null },
      lessons: await this.from.lessons(here.concept.patterns.map((p) => p.id), asked.words),
    };
    let answer = await askForChange(asked, desk, [], [], this.maker.call, this.signal, this.spent);
    if (answer.wishes.length > 0) {
      const got: Pictured[] = [];
      const problems: string[] = [];
      for (const wish of answer.wishes) {
        const result = await grant(wish, this.project, this.from, this.maker.pictures, this.signal, this.spent);
        if ("problem" in result) {
          problems.push(`${wish.words || wish.key}: ${result.problem}`);
          continue;
        }
        this.project = await changeProject(this.id, (p) => (keepResult(p, undefined, result), structuredClone(p)));
        got.push({ asset: result.asset, what: wish.words, bytes: (await this.read(result.asset.id)).bytes });
      }
      answer = await askForChange(asked, desk, got, problems, this.maker.call, this.signal, this.spent);
    }
    const { assets } = this.project;
    const base = answer.beginFrom === null ? null : (desk.beside.find((b) => b.n === answer.beginFrom)?.design ?? null);
    // What is locked here stays locked there, whichever design the change begins from.
    const start = base ? withHeld(base, here.design) : { design: here.design, held: [] };
    const known = new Set((await factsOf(here.design, this.read, this.signal)).map((f) => f.key));
    const done = async (from: Design, change: DesignChange) => {
      const next = changed(from, change, assets);
      const fitted = (await fitWords(next.design, "fill", { read: this.read, only: resized(from, next.design), signal: this.signal })).design;
      return { ...next, design: fitted };
    };
    let next = await done(start.design, answer.change);
    // Only what the change itself brought about is put right, once.
    const wrong = next.touched.length > 0 ? (await factsOf(next.design, this.read, this.signal)).filter((f) => !known.has(f.key)) : [];
    if (wrong.length > 0) {
      const [fixed] = await review([{ concept: here.concept, design: next.design, drawn: await draw(next.design), facts: [...wrong.map((f) => f.says), `The person just asked: "${asked.words}". Put right only what was measured, and keep what they asked for.`], pictures: assets.filter((a) => next.design.layers.some((l) => l.kind === "picture" && l.picture === a.id)) }], this.maker.call, this.signal, this.spent).catch((error: unknown) => {
        if (this.signal.aborted) throw error;
        return [null];
      });
      if (fixed) {
        const better = await done(next.design, fixed.change);
        next = { design: better.design, touched: [...new Set([...next.touched, ...better.touched])], held: next.held };
      }
    }
    const variations = await Promise.all(answer.variations.map(async (v) => ({ ...v, ...(await done(start.design, v.change)) })));
    const at = new Date().toISOString();
    return changeProject(this.id, (p) => {
      const concept = p.concepts.find((c) => c.id === conceptId);
      const turn = p.talk.find((t) => t.id === turnId);
      if (!concept || !turn) return null;
      const now = currentOf(concept)!.design;
      const design = next.touched.length === 0 && !base ? null : JSON.stringify(now) === JSON.stringify(here.design) ? next.design : merged(here.design, next.design, now);
      const held = [...new Set([...start.held, ...next.held])];
      const heldSaid = held.length > 0 ? ` ${held.map((n) => `"${n}"`).join(" and ")} ${held.length === 1 ? "is" : "are"} locked and stayed as ${held.length === 1 ? "it was" : "they were"}.` : "";
      if (design) {
        const id = newId("ver");
        addVersion(concept, { id, design, said: asked.words.slice(0, 160), by: "asked", at });
        turn.version = id;
      }
      const titled = JSON.stringify([concept.title, concept.titles]);
      if (answer.titles.length > 0 || answer.title) concept.titles = [...new Set([...(answer.title ? [answer.title] : []), ...concept.titles, ...answer.titles])].slice(0, 16);
      // A decided title stays, and the reply must not say otherwise: what it wanted is offered among the others.
      const decided = Boolean(p.brief.titleLocked && answer.title && answer.title !== concept.title);
      if (answer.title && !p.brief.titleLocked) concept.title = answer.title;
      const after = p.concepts.indexOf(concept) + 1;
      const made = variations
        .filter((v) => v.touched.length > 0)
        .slice(0, MAKE_LIMITS.concepts - p.concepts.length)
        .map((v): Concept => {
          const c: Concept = { ...structuredClone(concept), id: newId("con"), name: v.name, idea: v.idea || concept.idea, versions: [], current: null, of: concept.id, state: "looked", createdAt: at };
          addVersion(c, { id: newId("ver"), design: v.design, said: v.idea || asked.words.slice(0, 160), by: "asked", at });
          return c;
        });
      p.concepts.splice(after, 0, ...made);
      // Its own words may say it made a change that could not be made: then they are not passed on.
      const failed = answer.named && !design && held.length === 0 && made.length === 0 && !answer.concepts && JSON.stringify([concept.title, concept.titles]) === titled;
      const reply = decided ? `${design ? "Done." : "Nothing on the picture was changed."} The title is decided and stayed as it was; the other wording is listed under Title.` : failed ? "That could not be done as asked, so nothing was changed." : answer.said || (design ? "Done." : "Nothing was changed.");
      Object.assign(turn, { state: "done", said: `${reply}${heldSaid}`, touched: next.touched, ...(made.length > 0 ? { made: made.map((c) => c.id) } : {}), ...(answer.keep && p.brandId ? { keep: answer.keep } : {}) });
      return answer.concepts;
    });
  }

  /* ---------------- ideas ---------------- */

  private async ideas(): Promise<void> {
    const work = this.project.work!;
    const film = this.from.film;
    const nothing: Awaited<ReturnType<typeof momentsOf>> = { moments: [], sheets: [] };
    // Side by side: looking and listening each take most of a minute for a long video.
    const [looked, script] = await Promise.all([
      film
        ? momentsOf(film, this.signal).catch(async (error: unknown) => {
            // A video that cannot be read costs its pictures, not the thumbnail.
            if (this.signal.aborted || !(error instanceof PictureFailure)) throw error;
            await this.note(error.message);
            return nothing;
          })
        : nothing,
      this.from.words(this.signal),
    ]);
    if (film) {
      const sheets = await Promise.all(looked.sheets.map((bytes) => keepBytes({ bytes, type: "image/jpeg" })));
      await changeProject(this.id, (p) => void Object.assign(p, { frames: looked.moments, sheets }));
    }
    if (this.from.notes.length > 0) await this.note(...this.from.notes);
    if (script && !this.project.brief.script) await changeProject(this.id, (p) => void (p.brief.script = script.slice(0, MAKE_LIMITS.script)));
    const makes = await this.maker.pictures();
    // A template's pictures are not ones the person gave for this video.
    const given = this.project.assets.filter((a) => (a.kind === "given" || a.kind === "logo") && !a.template);
    const hand: AtHand = {
      sheets: looked.sheets,
      frames: looked.moments.length,
      given: given.length > 0 ? { sheet: await givenSheet(given), ids: given.map((a) => a.id) } : null,
      finds: this.from.finds,
      makes: makes !== null,
      cuts: await visionReady(),
      script,
      patterns: this.patterns,
      lessons: await this.from.lessons(this.patterns.flatMap((p) => (p.preference === "preferred" ? [p.id] : [])), `${this.project.brief.title} ${this.project.brief.words}`),
      brand: this.brand,
    };
    await this.stage("thinking");
    const thought = await think(this.project, work, hand, this.maker.call, this.signal, this.spent);
    if (thought.concepts.length === 0) throw new Unusable();
    const at = new Date().toISOString();
    await changeProject(this.id, (p) => {
      p.story ??= thought.story;
      if (thought.note) p.notes = [...new Set([...p.notes, thought.note])].slice(-20);
      if (p.name === "") p.name = (p.brief.title || thought.concepts[0].titles[0] || thought.concepts[0].name).slice(0, MAKE_LIMITS.name);
      for (const c of thought.concepts) p.concepts.push({ id: newId("con"), ...c, title: c.titles[0], versions: [], current: null, state: "planned", createdAt: at });
      if (p.work) p.work.thought = true;
    });
  }

  /* ---------------- pictures ---------------- */

  private async getPictures(): Promise<void> {
    for (const concept of this.project.concepts.filter((c) => c.state === "planned")) {
      for (const wish of concept.wishes.filter((w) => !w.got)) {
        const result = await grant(wish, this.project, this.from, this.maker.pictures, this.signal, this.spent);
        this.project = await changeProject(this.id, (p) => {
          const w = p.concepts.find((c) => c.id === concept.id)?.wishes.find((x) => x.key === wish.key);
          keepResult(p, w, result);
          return structuredClone(p);
        });
      }
      await changeProject(this.id, (p) => void Object.assign(p.concepts.find((c) => c.id === concept.id) ?? {}, { state: "pictured" }));
    }
  }

  /* ---------------- designs ---------------- */

  private async design(): Promise<void> {
    const base = this.project.brief.templateId ? ((await listTemplates()).find((t) => t.id === this.project.brief.templateId)?.design ?? null) : null;
    const todo = this.project.concepts.filter((c) => c.state === "pictured");
    const failures: unknown[] = [];
    // At the same time: each is a call of its own, and a person waits for the first one.
    await Promise.all(
      todo.map(async (concept) => {
        try {
          const made = await designOne(concept, this.project, { brand: this.brand, patterns: this.patterns, base, words: [this.project.brief.words, this.project.work?.words].filter(Boolean).join(" ") }, this.maker.call, this.read, this.signal, this.spent);
          await changeProject(this.id, (p) => {
            const c = p.concepts.find((x) => x.id === concept.id);
            if (!c) return;
            addVersion(c, { id: newId("ver"), design: made.design, said: made.said || "The first design", by: "made", at: new Date().toISOString() });
            c.state = "designed";
          });
        } catch (error) {
          if (this.signal.aborted) throw error;
          failures.push(error);
          await changeProject(this.id, (p) => void Object.assign(p.concepts.find((c) => c.id === concept.id) ?? {}, { problem: said(error).message }));
        }
      })
    );
    // One that failed can be gone on with; the others are shown. What would stop every call stops the work.
    const stop = failures.find((f) => f instanceof ThumbnailFailure && STOPS.includes(f.code)) ?? (failures.length === todo.length ? failures[0] : undefined);
    if (stop) throw stop;
    if (failures.length > 0) await this.note(`${failures.length === 1 ? "One concept" : `${failures.length} concepts`} could not be designed. Go on to try again.`);
  }

  private async look(): Promise<void> {
    // Nothing the person has changed by now is touched: what they took in hand needs no second look from here.
    const designed = this.project.concepts.filter((c) => c.state === "designed");
    const theirs = new Set(designed.filter((c) => c.versions.length > 1).map((c) => c.id));
    if (theirs.size > 0) await changeProject(this.id, (p) => void p.concepts.forEach((c) => theirs.has(c.id) && (c.state = "looked")));
    const todo = designed.filter((c) => !theirs.has(c.id));
    if (todo.length === 0) return;
    const items = [];
    for (const concept of todo) {
      const design = currentOf(concept)!.design;
      const assets = usedBy(concept, this.project.assets);
      items.push({ concept, design, drawn: await paint(design, { read: this.read, width: 1280, format: "jpeg", signal: this.signal }), facts: (await factsOf(design, this.read, this.signal)).map((f) => f.says), pictures: assets });
    }
    let seen: Awaited<ReturnType<typeof review>>;
    try {
      seen = await review(items, this.maker.call, this.signal, this.spent);
    } catch (error) {
      if (this.signal.aborted || (error instanceof ThumbnailFailure && STOPS.includes(error.code))) throw error;
      // The designs are there; only their second look is not.
      seen = items.map(() => null);
    }
    for (const [i, item] of items.entries()) {
      const answer = seen[i];
      const next = answer && changed(item.design, answer.change, item.pictures);
      const design = next && next.touched.length > 0 ? (await fitWords(next.design, "fill", { read: this.read, only: resized(item.design, next.design), signal: this.signal })).design : null;
      await changeProject(this.id, (p) => {
        const c = p.concepts.find((x) => x.id === item.concept.id);
        if (!c) return;
        c.state = "looked";
        if (design && c.versions.length === 1) addVersion(c, { id: newId("ver"), design, said: "Looked at once more and improved", by: "made", at: new Date().toISOString() });
      });
    }
  }
}

/** The pictures a concept has: what its wishes became, and what its design shows. */
export function usedBy(concept: Concept, assets: readonly Asset[]): Asset[] {
  const ids = new Set([...concept.wishes.flatMap((w) => w.got ?? []), ...(currentOf(concept)?.design.layers.flatMap((l) => (l.kind === "picture" && l.picture ? [l.picture] : [])) ?? [])]);
  return assets.filter((a) => ids.has(a.id));
}

/** The text layers whose words, font or place are not what they were, and so need their size worked out. */
export function resized(was: Design, is: Design): Set<string> {
  const key = (d: Design) => new Map(d.layers.flatMap((l) => (l.kind === "text" ? [[l.id, JSON.stringify([l.text, l.font, l.weight, l.w, l.h, l.line, l.spacing, l.caps, l.italic])] as const] : [])));
  const old = key(was);
  return new Set([...key(is)].filter(([id, k]) => old.get(id) !== k).map(([id]) => id));
}

/** What was changed from `was` to `made`, done to a design the person has changed by hand meanwhile: their changes stay. */
export function merged(was: Design, made: Design, now: Design): Design {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const layers = made.layers.flatMap((l) => {
    const [before, mine] = [was.layers.find((x) => x.id === l.id), now.layers.find((x) => x.id === l.id)];
    if (!before) return [l];
    if (!mine) return [];
    return [same(before, mine) ? l : mine];
  });
  for (const mine of now.layers) if (!was.layers.some((l) => l.id === mine.id)) layers.push(mine);
  return { ground: same(was.ground, now.ground) ? made.ground : now.ground, layers };
}

/** A design to begin from with the locked parts of another carried into it: where they were, on top in their own order, in place of the same part there. */
export function withHeld(base: Design, from: Design): { design: Design; held: string[] } {
  const locked = from.layers.filter((l) => l.held);
  if (locked.length === 0) return { design: base, held: [] };
  const taken = new Set([...base.layers, ...from.layers].map((l) => l.id));
  const others = base.layers.flatMap((l) => {
    const namesake = locked.find((h) => h.id === l.id);
    if (!namesake) return [l];
    // Of the same kind it is the same part; of another it is its own, under a name of its own.
    if (namesake.kind === l.kind) return [];
    const id = newLayerId(l.kind, taken);
    taken.add(id);
    return [{ ...l, id }];
  });
  return { design: { ground: base.ground, layers: [...others.slice(0, DESIGN_LIMITS.layers - locked.length), ...locked] }, held: locked.map((l) => l.name) };
}

export type Granted = { asset: Asset; also: Asset[] } | { problem: string };

/** Records what a wish became in its project. */
export function keepResult(project: Project, wish: Wish | undefined, result: Granted): void {
  if ("problem" in result) {
    if (wish) wish.problem = result.problem;
    return;
  }
  for (const a of [...result.also, result.asset]) if (!project.assets.some((o) => o.id === a.id)) project.assets.push(a);
  if (wish) {
    wish.got = result.asset.id;
    delete wish.problem;
  }
}

/** Gets one picture. What cannot be had is told and left out; only a stop ends the work. */
export async function grant(wish: Wish, project: Pick<Project, "assets" | "frames">, from: Sources, pictures: NonNullable<MakerOptions["pictures"]>, signal: AbortSignal, spent: (usd: number) => void): Promise<Granted> {
  const film: Film | null = from.film;
  try {
    let whole: Asset | undefined;
    if (wish.from === "given") whole = project.assets.find((a) => a.id === wish.asset);
    else if (wish.from === "film") {
      const moment = project.frames.find((f) => f.n === wish.frame);
      if (film && moment) whole = project.assets.find((a) => a.kind === "film" && a.from?.atUs === moment.atUs && !a.from.part && a.from.video === film.name) ?? (await momentAt(film, moment.atUs, signal));
    } else if (wish.from === "find") {
      const found = await from.find(wish.words, signal, spent);
      whole = found && (await keepAsset(found.bytes, { kind: "film", name: found.name, from: { mediaId: found.mediaId, atUs: found.atUs, video: found.name } }, signal));
    } else {
      const make = await pictures();
      if (!make) return { problem: "The local image service is not running, so this picture was not made." };
      whole = await keepAsset(await make(wish, signal), { kind: "made", name: wish.words.slice(0, 120), from: { prompt: wish.words, model: "local image service" } }, signal);
    }
    if (!whole) return { problem: wish.from === "find" ? "No moment was found that shows this." : (wish.from === "film" && from.away) || "This picture is not there any more." };
    if (!wish.part && !wish.cut) return { asset: whole, also: [] };
    try {
      return { asset: await takeFrom(whole, { part: wish.part, cut: wish.cut }, signal), also: [whole] };
    } catch (error) {
      if (signal.aborted || !(error instanceof PictureFailure) || !wish.cut) throw error;
      // What cannot be cut out is still a picture.
      return { asset: wish.part ? await takeFrom(whole, { part: wish.part }, signal) : whole, also: [whole] };
    }
  } catch (error) {
    if (signal.aborted) throw error;
    return { problem: said(error).message };
  }
}

export async function designOne(concept: Concept, project: Pick<Project, "assets" | "story">, about: { brand: string | null; patterns: readonly Pattern[]; base: Design | null; words: string }, call: ThumbnailCaller, read: ReadPicture, signal: AbortSignal, spent: (usd: number) => void): Promise<{ design: Design; said: string }> {
  const pictures: Pictured[] = [];
  for (const w of concept.wishes) {
    const asset = w.got ? project.assets.find((a) => a.id === w.got) : undefined;
    if (asset && !pictures.some((p) => p.asset.id === asset.id)) pictures.push({ asset, what: w.from === "make" ? "" : w.words, bytes: (await read(asset.id)).bytes });
  }
  // A template's pictures are there to be kept as well.
  for (const id of about.base ? picturesIn(about.base) : []) {
    const asset = project.assets.find((a) => a.id === id);
    if (asset && !pictures.some((p) => p.asset.id === id)) pictures.push({ asset, what: "A picture of the template", bytes: (await read(id)).bytes });
  }
  const named = new Set(concept.patterns.map((p) => p.id));
  const missing = concept.wishes.filter((w) => !w.got).map((w) => `${w.words} (${w.problem ?? "not there"})`);
  const made = await compose(concept, { story: project.story, ...about, patterns: about.patterns.filter((p) => named.has(p.id)), missing }, pictures, call, signal, spent);
  return { ...made, design: (await fitWords(made.design, "fill", { read, signal })).design };
}

