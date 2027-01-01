/** Motion graphics, described techniques and the videos both were learned from. Their stores are in `src/lib/video/motion/`. */
import { Reading, ToolRefusal, isRecord, type Fields } from "@/lib/claude-session/read";
import { text, type Block, picture } from "@/lib/claude-session/tool";
import { drawable, momentsOf, warningsOf } from "@/lib/video/motion/assistant";
import { contactSheet } from "@/lib/video/motion/document";
import { CATEGORIES, type LibraryGraphic, type LibraryTechnique, type MotionContent, type MotionEditorial } from "@/lib/video/motion/library-types";
import { CRAFT, FORMAT } from "@/lib/video/motion/prompt";
import { AREAS, clock, type Area } from "@/lib/video/motion/reference-types";
import { listReferences } from "@/lib/video/motion/reference-store";
import { createGraphic, getGraphic, GraphicConflict, GraphicNotFound, InvalidGraphic, libraryGraphics, saveContent } from "@/lib/video/motion/store";
import { changeTechnique, createTechnique, listTechniques, TechniqueNotFound } from "@/lib/video/motion/technique-store";
import type { MotionGraphic } from "@/lib/video/motion/types";
import { applyEdits } from "@/lib/video/motion/workshop";
import sharp from "sharp";
import { versionOf } from "../history";
import { stampOf } from "../stamps";
import { item, Stale, type Desk, type KindOf, type LookOptions, type Savable } from "../types";

const LEVELS = ["calm", "medium", "high"] as const;
const NO_EDITORIAL: MotionEditorial = { purpose: "", useWhen: "", avoidWhen: "", mood: [], energy: "medium" };

/** Lists of short words, such as tags and moods. */
const short = (r: Reading, o: Fields, key: string, count: number, fallback: string[]): string[] => (o[key] === undefined ? fallback : r.list(o, key, "content", count).filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim().slice(0, 40)));

function editorial(r: Reading, v: unknown, was: MotionEditorial): MotionEditorial {
  if (v === undefined) return was;
  const o = r.object(v, "content.editorial", ["purpose", "useWhen", "avoidWhen", "mood", "energy"]);
  const say = (key: "purpose" | "useWhen" | "avoidWhen") => (o[key] === undefined ? was[key] : r.text(o, key, "content.editorial", 300, false));
  return { purpose: say("purpose"), useWhen: say("useWhen"), avoidWhen: say("avoidWhen"), mood: short(r, o, "mood", 4, was.mood), energy: r.oneOf(o, "energy", "content.editorial", LEVELS) ?? was.energy };
}

/** `[{ at, to }]` with `to` as the value itself, as the edits of a design are made. */
export const editsOf = (r: Reading, o: Fields): Record<string, unknown>[] =>
  r.list(o, "edits", "content", 200).flatMap((e, i) => {
    if (isRecord(e) && typeof e.at === "string" && e.at !== "") return [{ at: e.at, to: e.to === undefined || e.to === null ? "" : JSON.stringify(e.to) }];
    r.problem(`content.edits[${i}]`, 'needs "at", and "to" with the new value');
    return [];
  });
/** Edits that name no place there is are dropped in silence by `applyEdits`, and Claude has to know. */
export function applied<T extends object>(whole: T, edits: readonly Record<string, unknown>[]): T {
  let now = whole;
  for (const edit of edits) {
    const next = applyEdits(now, [edit]);
    if (edit.to !== "" && JSON.stringify(next) === JSON.stringify(now) && JSON.stringify(valueAt(now, String(edit.at))) !== edit.to) throw new ToolRefusal(`Nothing was saved. There is no place "${edit.at}" to change.`);
    now = next;
  }
  return now;
}
const valueAt = (whole: unknown, at: string): unknown => at.split("/").filter(Boolean).reduce<unknown>((v, key) => (typeof v === "object" && v !== null ? (v as Fields)[key] : undefined), whole);

type GraphicContent = Pick<LibraryGraphic, "name" | "description" | "category" | "tags" | "editorial"> & MotionContent;
const graphicContent = ({ name, description, category, tags, editorial: e, content }: Pick<LibraryGraphic, "name" | "description" | "category" | "tags" | "editorial" | "content">): GraphicContent => ({ name, description, category, tags, editorial: e, ...content });
/** Its revision, how often that revision was put right, and what is said of it, which the library changes without a revision: each is another state. */
const versionOfGraphic = (g: LibraryGraphic): string => `${g.revision}${g.polished ? `.${g.polished}` : ""}-${versionOf([g.name, g.description, g.category, g.tags, g.editorial]).slice(0, 8)}`;
const motionOf = ({ design, values, style, speed }: MotionContent): MotionContent => ({ design, values, style, speed });
const placed = (content: MotionContent): MotionGraphic => ({ ...motionOf(content), place: { x: 0, y: 0, scale: 1 } });

const graphicSave: Savable<GraphicContent> = {
  guide: async () => `{ "name", "description", "category": ${CATEGORIES.map((c) => `"${c}"`).join(" | ")}, "tags": [...], "editorial": { "purpose", "useWhen", "avoidWhen", "mood": [...], "energy": "calm" | "medium" | "high" }, "design": { ... }, "values"?: { input id: its value, in place of the default }, "speed"?: 1 }
To change one, give only what changes: a whole "design", or "edits": [ { "at": "design/layers/2/box/wide/x", "to": 120 } ] where "to" is the new value and is left out to take something away. Places are counted from 0.
The words a design brings must be examples: what a video says is filled in there. Look at it after saving.

${FORMAT}

${CRAFT}`,
  async state(_desk, id) {
    try {
      const g = await getGraphic(id);
      return { version: versionOfGraphic(g), name: g.name, brandId: g.brandId, content: graphicContent(g) };
    } catch (error) {
      if (error instanceof GraphicNotFound) return null;
      throw error;
    }
  },
  async complete(_desk, given, now) {
    const r = new Reading();
    const o = r.object(given, "content", ["name", "description", "category", "tags", "editorial", "design", "values", "speed", "edits"]);
    const was = now?.content;
    const say = (key: "name" | "description", max: number) => (o[key] === undefined && was ? was[key] : r.text(o, key, "content", max));
    const details = { name: say("name", 80), description: say("description", 240), category: r.oneOf(o, "category", "content", CATEGORIES) ?? was?.category ?? "other", tags: short(r, o, "tags", 8, was?.tags ?? []).map((t) => t.toLowerCase()), editorial: editorial(r, o.editorial, was?.editorial ?? NO_EDITORIAL) };
    const edits = editsOf(r, o);
    if (o.design === undefined && !was) r.problem("content.design", "is missing");
    if (o.design !== undefined && edits.length > 0) r.problem("content", "takes a design or edits, not both");
    if (o.values !== undefined && !isRecord(o.values)) r.problem("content.values", "must be an object");
    const speed = r.number(o, "speed", "content", 0.25, 4) ?? was?.speed ?? 1;
    r.done();
    const start = { design: o.design ?? was!.design, values: (o.values ?? was?.values ?? {}) as MotionContent["values"] };
    const next = applied(start, edits);
    const read = drawable(next.design);
    if (!read.ok) throw new ToolRefusal(`Nothing was saved. The design cannot be drawn as it is:\n${read.problems.join("\n")}`);
    return { ...details, design: read.design, values: { ...read.values, ...next.values }, style: was?.style ?? {}, speed };
  },
  async write(_desk, id, content, { expected, brandId, reason }) {
    try {
      if (id === null) {
        const made = await createGraphic({ name: content.name, description: content.description, category: content.category, tags: content.tags, editorial: content.editorial, brandId, parentId: null, origin: "created", content: motionOf(content) });
        return made.id;
      }
      const { name, description, category, tags, editorial } = content;
      await saveContent(id, motionOf(content), { note: reason.slice(0, 400), by: "assistant" }, (now) => versionOfGraphic(now) === expected, { name, description, category, tags, editorial });
      return id;
    } catch (error) {
      if (error instanceof GraphicConflict || error instanceof GraphicNotFound) throw new Stale();
      if (error instanceof InvalidGraphic) throw new ToolRefusal(`Nothing was saved. ${error.issues.slice(0, 20).map((i) => `${i.path || "/"}: ${i.message}`).join("; ")}.`);
      throw error;
    }
  },
  findings: async (_desk, content) => warningsOf(placed(content), false),
  async earlier(_desk, id) {
    const g = await getGraphic(id);
    return g.versions.map((v) => ({ version: String(v.revision), at: v.at, by: v.by === "person" ? "the person" : v.by, reason: v.note, content: { ...graphicContent(g), ...v.content } }));
  },
};

/** Its moments on both canvases, or the times that were asked for. */
async function drawnGraphic(desk: Desk, content: MotionContent, { at }: LookOptions): Promise<Block[]> {
  const graphic = placed(content);
  const seconds = at.map(Number);
  if (!seconds.every((s) => Number.isFinite(s) && s >= 0 && s <= content.design.duration)) throw new ToolRefusal(`Name times in seconds from 0 to ${content.design.duration}.`);
  const shares = seconds.length > 0 ? seconds.map((s) => s / content.design.duration) : null;
  const moments = momentsOf(content.design);
  const sheet = async (layout: "wide" | "tall", times: readonly number[]) => picture(await sharp(await contactSheet(graphic, { layout, at: times, columns: layout === "wide" ? Math.min(3, times.length) : Math.min(6, times.length), width: layout === "wide" ? 520 : 250, signal: desk.signal })).jpeg({ quality: 88 }).toBuffer());
  return [text("Wide:"), await sheet("wide", shares ?? moments), text("Tall:"), await sheet("tall", shares ?? moments.filter((_, i) => i % 2 === 1))];
}

export const graphics: KindOf = {
  kind: "graphic",
  what: "Animated motion graphics that videos use.",
  stamp: () => stampOf("motion-graphics/"),
  items: async () => (await libraryGraphics()).map((g) => item("graphic", g.id, { name: g.name, note: `${g.category}: ${g.description}`, text: [g.tags.join(" "), g.editorial.purpose, g.editorial.useWhen, g.editorial.mood.join(" "), g.learnedFrom ? `learned from ${g.learnedFrom.name}: ${g.learnedFrom.technique}` : ""].join(" "), brandId: g.brandId, at: g.updatedAt })),
  async open(_desk, id) {
    const g = await getGraphic(id).catch((error) => (error instanceof GraphicNotFound ? null : Promise.reject(error)));
    return g && { name: g.name, text: `${g.learnedFrom ? `learned from: ${g.learnedFrom.name}, ${clock(g.learnedFrom.startUs)}\n` : ""}${JSON.stringify(graphicContent(g))}` };
  },
  async look(desk, id, options) {
    const g = await getGraphic(id).catch((error) => (error instanceof GraphicNotFound ? null : Promise.reject(error)));
    return g && drawnGraphic(desk, g.content, options);
  },
  draw: (desk, content, options) => drawnGraphic(desk, content as GraphicContent, options),
  save: graphicSave,
};

type TechniqueContent = Pick<LibraryTechnique, "area" | "name" | "summary" | "purpose" | "steps" | "look" | "notes" | "seconds" | "use">;
const techniqueContent = ({ area, name, summary, purpose, steps, look, notes, seconds, use }: LibraryTechnique): TechniqueContent => ({ area, name, summary, purpose, steps, look, notes, seconds, use });
const readTechnique = async (id: string): Promise<LibraryTechnique | null> => (await listTechniques()).find((t) => t.id === id) ?? null;
const FOOTAGE_AREAS = AREAS.filter((a): a is Exclude<Area, "graphic"> => a !== "graphic");

const techniqueSave: Savable<TechniqueContent> = {
  guide: async () => `{ "name", "area": ${FOOTAGE_AREAS.map((a) => `"${a}"`).join(" | ")}, "summary": "what happens and what it does for the viewer", "purpose": "when an editor reaches for it", "steps": ["what moves or changes, in order, each with its time"], "look": "...", "notes": [...], "seconds": 2, "use": { "settings": [ { "name", "value", "range" } ], "useWhen", "avoidWhen", "mood": [...], "energy": "calm" | "medium" | "high" } }
- A way of treating footage or of cutting that is described, not drawn: something drawn over the footage is a graphic. Describe it so that somebody who never saw it could do it.
- To change one, give only the fields that change.`,
  async state(_desk, id) {
    const t = await readTechnique(id);
    return t && { version: versionOf(techniqueContent(t)), name: t.name, brandId: null, content: techniqueContent(t) };
  },
  async complete(_desk, given, now) {
    const r = new Reading();
    const o = r.object(given, "content", ["name", "area", "summary", "purpose", "steps", "look", "notes", "seconds", "use"]);
    const was = now?.content;
    const say = (key: "name" | "summary" | "purpose" | "look", max: number, needed = true) => (o[key] === undefined && was ? was[key] : r.text(o, key, "content", max, needed));
    const lines = (key: "steps" | "notes", count: number) => (o[key] === undefined ? (was?.[key] ?? []) : r.list(o, key, "content", count).map((v, i) => r.text({ v }, "v", `content.${key}[${i}]`, 300)));
    const area = r.oneOf(o, "area", "content", FOOTAGE_AREAS) ?? was?.area;
    if (!area) r.problem("content.area", "is missing");
    const steps = lines("steps", 16);
    if (steps.length === 0) r.problem("content.steps", "must say how it works");
    const u = o.use === undefined ? null : r.object(o.use, "content.use", ["settings", "useWhen", "avoidWhen", "mood", "energy"]);
    const old = was?.use ?? { settings: [], useWhen: "", avoidWhen: "", mood: [], energy: "medium" as const };
    const use = !u ? old : {
      settings: u.settings === undefined ? old.settings : r.list(u, "settings", "content.use", 20).map((v, i) => {
        const s = r.object(v, `content.use.settings[${i}]`, ["name", "value", "range"]);
        const at = `content.use.settings[${i}]`;
        return { name: r.text(s, "name", at, 60), value: r.text(s, "value", at, 120), range: r.text(s, "range", at, 120, false) };
      }),
      useWhen: u.useWhen === undefined ? old.useWhen : r.text(u, "useWhen", "content.use", 400, false),
      avoidWhen: u.avoidWhen === undefined ? old.avoidWhen : r.text(u, "avoidWhen", "content.use", 400, false),
      mood: short(r, u, "mood", 6, old.mood),
      energy: r.oneOf(u, "energy", "content.use", LEVELS) ?? old.energy,
    };
    const content = { area: area!, name: say("name", 80), summary: say("summary", 700), purpose: say("purpose", 400), steps, look: say("look", 700, false), notes: lines("notes", 12), seconds: r.number(o, "seconds", "content", 0, 600) ?? was?.seconds ?? 1, use };
    r.done();
    return content;
  },
  async write(_desk, id, content, { expected }) {
    if (id === null) return (await createTechnique({ ...content, seenIn: [] })).id;
    await changeTechnique(id, (t) => {
      if (versionOf(techniqueContent(t)) !== expected) throw new Stale();
      Object.assign(t, content);
      // What the editor can do with it was worked out from the words it had.
      if (versionOf(techniqueContent(t)) !== expected) delete t.works;
    }).catch((error) => Promise.reject(error instanceof TechniqueNotFound ? new Stale() : error));
    return id;
  },
};

export const techniques: KindOf = {
  kind: "technique",
  what: "Ways of cutting and treating footage, described in words.",
  stamp: () => stampOf("creative-techniques/"),
  items: async () => (await listTechniques()).map((t) => item("technique", t.id, { name: t.name, note: `${t.area}: ${t.summary}`, text: [t.purpose, t.look, t.steps.join(" "), t.use.useWhen, t.use.mood.join(" "), t.seenIn.map((s) => s.name).join(" ")].join(" "), at: t.updatedAt })),
  async open(_desk, id) {
    const t = await readTechnique(id);
    if (!t) return null;
    const works = t.works;
    const can = !works ? "what the editor can do with it was not worked out yet" : works.recipe ? `the editor can do it${works.misses ? `, without: ${works.misses}` : ""}` : works.how ? `done with the editor's ordinary changes: ${works.how}` : `cannot be done in the editor yet: ${works.cannot ?? ""}`;
    return { name: t.name, text: `${can}\nseen in: ${t.seenIn.map((s) => `${s.name}, ${clock(s.startUs)}`).join("; ") || "nowhere that is kept"}\n${JSON.stringify(techniqueContent(t))}` };
  },
  save: techniqueSave,
};

export const studiedVideos: KindOf = {
  kind: "studied_video",
  what: "Videos that were studied for how they are made, with what was found in each.",
  stamp: () => stampOf("motion-references/"),
  items: async () => (await listReferences()).map((v) => item("studied_video", v.id, { name: v.name, note: `${v.web ? `on YouTube, by ${v.web.channel}; ` : ""}${v.animations.length} things found in it`, text: v.animations.map((a) => `${a.found?.name ?? ""} ${a.technique?.name ?? ""} ${a.technique?.summary ?? ""}`).join(" "), at: v.updatedAt })),
  async open(_desk, id) {
    // Without its place on this computer, which stays on the server.
    const v = (await listReferences()).find((x) => x.id === id);
    if (!v) return null;
    const rhythm = v.film?.rhythm;
    return {
      name: v.name,
      text: [
        v.web ? `https://www.youtube.com/watch?v=${v.web.videoId}, by ${v.web.channel}` : "a video on this computer",
        ...(rhythm ? [`${rhythm.shots} shots in ${Math.round(rhythm.seconds)} s; half of them are shorter than ${rhythm.medianShot.toFixed(1)} s, a tenth shorter than ${rhythm.shortShot.toFixed(1)} s and a tenth longer than ${rhythm.longShot.toFixed(1)} s`] : []),
        ...v.animations.map((a) => `- ${clock(a.startUs)} to ${clock(a.endUs)}: ${a.technique?.name ?? a.found?.name ?? a.why ?? "not studied"}. ${a.technique?.summary ?? a.found?.purpose ?? ""}${a.graphicId ? ` Made: graphic:${a.graphicId}` : ""}${a.techniqueId ? ` Kept: technique:${a.techniqueId}` : ""}${a.covered ? ` Already had: ${a.covered.name}` : ""}`),
      ].join("\n"),
    };
  },
};
