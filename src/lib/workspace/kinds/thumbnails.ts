/** Thumbnails that were made, and what the Thumbnail Library learned. Their stores are in `src/lib/video/thumbnails/`. */
import { isDeepStrictEqual } from "node:util";

import { Reading, ToolRefusal, isRecord, type Fields } from "@/lib/claude-session/read";
import { beginProject } from "@/lib/video/thumbnails/make/begin";
import { CRAFT, describe, FORMAT } from "@/lib/video/thumbnails/make/compose";
import { newLayerId, picturesIn, readDesign, type Design } from "@/lib/video/thumbnails/make/design";
import { reader } from "@/lib/video/thumbnails/make/making";
import { misread } from "@/lib/video/thumbnails/make/misread";
import { fitWords, paint, PaintFailure } from "@/lib/video/thumbnails/make/paint";
import { keepAsset, PictureFailure, takeFrom } from "@/lib/video/thumbnails/make/pictures";
import { addVersion, currentOf, MAKE_LIMITS, type Asset, type Concept, type Part } from "@/lib/video/thumbnails/make/project";
import { changeProject, listProjects, listTemplates, newId, readProject, type StoredProject } from "@/lib/video/thumbnails/make/store";
import { all, keptPicture, NotInLibrary, resolved } from "@/lib/video/thumbnails/store";
import { videoPicture } from "@/lib/video/thumbnails/youtube";
import { imageTypeOf } from "@/lib/upload-files";
import { one } from "../drawing";
import { versionOf } from "../history";
import { stampOf } from "../stamps";
import { item, partsOf, Stale, type Desk, type KindOf, type Savable, type State } from "../types";
import { fetchPicture } from "./pictures";
import { applied, editsOf } from "./motion";

interface Content {
  title: string;
  name: string;
  idea: string;
  design: Design;
  /** Pictures it was just given; they join the project's when it is written. */
  added?: Asset[];
  /** The thumbnail whose project a new one joins. */
  beside?: string;
}

const missing = <T,>(work: Promise<T>): Promise<T | null> => work.catch((error) => (error instanceof NotInLibrary ? null : Promise.reject(error)));
const two = (own: string): [string, string] => [own.split("/")[0], own.split("/")[1] ?? ""];
async function conceptOf(own: string): Promise<{ project: StoredProject; concept: Concept } | null> {
  const [projectId, conceptId] = two(own);
  const project = await missing(readProject(projectId));
  const concept = project?.concepts.find((c) => c.id === conceptId);
  return project && concept ? { project, concept } : null;
}
const EMPTY: Design = { ground: "#1b2230", layers: [] };
const contentOf = (c: Concept): Content => ({ title: c.title, name: c.name, idea: c.idea, design: currentOf(c)?.design ?? EMPTY });
/** Its design's version, and its title and words, which change without one: a change to any is another state. */
const versionOfConcept = (c: Concept): string => `${c.current ?? "empty"}-${versionOf([c.title, c.name, c.idea]).slice(0, 8)}`;

/** What a picture layer asks for, put in place of a picture: "picture:…", "film:…@12:34.5", "moment:…@2". */
async function pictured(desk: Desk, kinds: ReadonlyMap<string, KindOf>, layers: unknown[], have: readonly Asset[]): Promise<{ layers: unknown[]; added: Asset[] }> {
  const added: Asset[] = [];
  const next: unknown[] = [];
  for (const layer of layers) {
    if (!isRecord(layer) || typeof layer.picture !== "string") {
      next.push(layer);
      continue;
    }
    const { take, ...rest } = layer;
    let asset = [...have, ...added].find((a) => a.id === layer.picture);
    try {
      const [id, at] = (layer.picture as string).split("@");
      if (!asset && partsOf(id)) {
        const { bytes, source } = await fetchPicture(desk, kinds, { item: id, ...(at ? { at } : {}) });
        asset = await keepAsset(bytes, { kind: /^(film|moment):/.test(id) ? "film" : "given", name: source.slice(0, 200) }, desk.signal);
        added.push(asset);
      }
      if (take !== undefined) {
        const t = isRecord(take) ? take : {};
        const part = t.part;
        if (!asset || (part !== undefined && !(Array.isArray(part) && part.length === 4 && part.every((n) => typeof n === "number" && n >= 0 && n <= 100)))) throw new ToolRefusal('"take" is { "part"?: [x, y, w, h] in percent, "cut"?: true } of a picture that is there.');
        asset = await takeFrom(asset, { ...(part ? { part: part as Part } : {}), cut: t.cut === true }, desk.signal);
        added.push(asset);
      }
    } catch (error) {
      if (error instanceof PictureFailure) throw new ToolRefusal(`Nothing was saved. ${error.message}`);
      throw error;
    }
    next.push({ ...rest, picture: asset?.id ?? layer.picture });
  }
  return { layers: next, added };
}

/** Only the person locks and unlocks: what they locked must be in the new design as it was, and nothing else is locked there. */
function keepLocked(before: Design, next: Design): void {
  const bare = (l: Design["layers"][number] | undefined) => l && { ...l, held: undefined };
  const locked = before.layers.filter((l) => l.held);
  for (const layer of next.layers) if (!locked.some((l) => l.id === layer.id)) delete layer.held;
  for (const held of locked) {
    const now = next.layers.find((l) => l.id === held.id);
    if (!now || !isDeepStrictEqual(bare(now), bare(held))) throw new ToolRefusal(`Nothing was saved. The person locked "${held.name}"; it stays exactly as it is unless they unlock it.`);
    now.held = true;
  }
}

/** A design out of what was asked: layers that are as they were stay so, also where the editor keeps something a new one may not have. */
function designOf(asked: Fields & { layers: unknown[] }, pictures: ReadonlySet<string>, was: Design | undefined): Design {
  const bare = (l: unknown) => (isRecord(l) ? { ...l, held: undefined } : l);
  const before = (l: unknown) => (isRecord(l) ? was?.layers.find((w) => w.id === l.id && isDeepStrictEqual(bare(w), bare(l))) : undefined);
  const wrong = misread(asked, pictures, (l) => before(l) !== undefined);
  // The editor leaves out what it cannot use; Claude has to know, or it believes that what it asked for is there.
  const read = readDesign({ ...asked, layers: asked.layers.filter((l) => !before(l)) }, pictures);
  if (!read || wrong.length > 0) throw new ToolRefusal(`Nothing was saved. ${wrong.slice(0, 20).join("; ") || "That is not a design"}${wrong.length > 20 ? `; and ${wrong.length - 20} more places` : ""}.`);
  const anew = [...read.design.layers];
  const taken = new Set(asked.layers.flatMap((l) => before(l)?.id ?? []));
  const layers = asked.layers.map((l) => {
    const same = before(l);
    if (same) return structuredClone(same);
    const layer = anew.shift()!;
    if (taken.has(layer.id)) layer.id = newLayerId(layer.kind, new Set([...taken, ...anew.map((a) => a.id)]));
    taken.add(layer.id);
    return layer;
  });
  return { ground: read.design.ground, layers };
}

const save = (kinds: ReadonlyMap<string, KindOf>): Savable<Content> => ({
  guide: async () => `{ "title": "the video's title it stands beside", "name": "a few words for this one", "idea": "why somebody would click", "design": { ... }, "beside"?: "thumbnail:…" }
- "beside" puts a new one into the same project as another, as one more way to sell the same video.
- To change one, give only what changes: a whole "design", or "edits": [ { "at": "design/layers/0/text", "to": "NEW" } ], where "to" is left out to take something away. A layer the person locked ("held") must stay as it is.
- A picture layer's "picture" is an id of its own pictures, or something of the workspace: "picture:…", "film:…@12:34.5", "moment:…@2" for the second of its pictures. Beside it, "take": { "part": [x, y, w, h] in percent, "cut": true } takes only a part, or the subject without its background.
- Real people are shown as they are in their pictures: moved, cropped, cut out and lit, never drawn anew.
- It is drawn exactly as it is downloaded, so look at it after saving.

${FORMAT}

${CRAFT}`,
  async state(_desk, own): Promise<State<Content> | null> {
    const found = await conceptOf(own);
    return found && { version: versionOfConcept(found.concept), name: found.concept.name || found.project.name, brandId: found.project.brandId, content: contentOf(found.concept) };
  },
  async complete(desk, given: Fields, now, own) {
    const r = new Reading();
    const o = r.object(given, "content", ["title", "name", "idea", "design", "edits", "beside"]);
    const was = now?.content;
    const say = (key: "title" | "name" | "idea", max: number, needed: boolean) => (o[key] === undefined && was ? was[key] : r.text(o, key, "content", max, needed));
    const words = { title: say("title", MAKE_LIMITS.title, false), name: say("name", 60, true), idea: say("idea", 600, false) };
    const edits = editsOf(r, o);
    if (o.design === undefined && !was) r.problem("content.design", "is missing");
    if (o.design !== undefined && edits.length > 0) r.problem("content", "takes a design or edits, not both");
    if (now && o.beside !== undefined) r.problem("content.beside", "is only for a new one");
    const beside = o.beside === undefined ? undefined : partsOf(r.text(o, "beside", "content", 200));
    if (o.beside !== undefined && beside?.kind !== "thumbnail") r.problem("content.beside", "must be a thumbnail's id");
    r.done();
    const { design } = applied({ design: (o.design ?? was!.design) as Fields }, edits);
    if (!isRecord(design) || !Array.isArray(design.layers)) throw new ToolRefusal("Nothing was saved. A design has layers.");
    const asked = beside?.own;
    const project = (await conceptOf(asked ?? own ?? ""))?.project ?? null;
    if (asked && !project) throw new ToolRefusal("Nothing was saved. The thumbnail it should stand beside is not there.");
    const have = project?.assets ?? [];
    const { layers, added } = await pictured(desk, kinds, design.layers, have);
    const known = new Set([...have.map((a) => a.id), ...added.map((a) => a.id), ...(was ? picturesIn(was.design) : [])]);
    const made = designOf({ ...design, layers }, known, was?.design);
    if (was) keepLocked(was.design, made);
    else for (const l of made.layers) delete l.held;
    return { ...words, design: made, ...(added.length > 0 ? { added } : {}), ...(asked ? { beside: asked } : {}) };
  },
  async write(_desk, own, content, { expected, brandId, reason }) {
    const at = new Date().toISOString();
    const version = { id: newId("ver"), design: structuredClone(content.design), said: reason.slice(0, 160) || "Made with Claude", by: "asked" as const, at };
    const give = (p: StoredProject) => void (p.assets = [...p.assets, ...(content.added ?? []).filter((a) => !p.assets.some((x) => x.id === a.id))]);
    if (own === null) {
      const projectId = content.beside ? two(content.beside)[0] : (await beginProject({ brief: { title: content.title, words: content.idea }, brandId, name: content.title || content.name })).id;
      const concept: Concept = { id: newId("con"), name: content.name, idea: content.idea, why: "", titles: content.title ? [content.title] : [], title: content.title, patterns: [], plan: "", wishes: [], versions: [], current: null, state: "looked", createdAt: at };
      addVersion(concept, version);
      await changeProject(projectId, (p) => {
        if (p.concepts.length >= MAKE_LIMITS.concepts) throw new ToolRefusal(`Nothing was saved. This project has ${MAKE_LIMITS.concepts} thumbnails already.`);
        give(p);
        p.concepts.push(concept);
      });
      return `${projectId}/${concept.id}`;
    }
    const [projectId, conceptId] = two(own);
    await missing(
      changeProject(projectId, (p) => {
        const concept = p.concepts.find((c) => c.id === conceptId);
        if (!concept || versionOfConcept(concept) !== expected) throw new Stale();
        give(p);
        const before = currentOf(concept)?.design;
        // Going back to a state from before the lock comes here without being read again.
        if (before) keepLocked(before, version.design);
        if (!isDeepStrictEqual(before, version.design)) addVersion(concept, version);
        Object.assign(concept, { name: content.name, idea: content.idea, title: content.title, titles: content.title && !concept.titles.includes(content.title) ? [content.title, ...concept.titles].slice(0, 16) : concept.titles });
      })
    );
    return own;
  },
  async findings(desk, content) {
    const fitted = await fitWords(content.design, "shrink", { read: reader(), signal: desk.signal }).catch(() => null);
    const sizes = new Map(content.design.layers.flatMap((l) => (l.kind === "text" ? [[l.id, l.size] as const] : [])));
    return (fitted?.design.layers ?? []).flatMap((l) => (l.kind === "text" && l.size < (sizes.get(l.id) ?? 0) ? [`- "${l.name}": its words do not fit their box at ${sizes.get(l.id)}; they would at ${l.size}`] : []));
  },
  async earlier(_desk, own) {
    const found = await conceptOf(own);
    if (!found) return [];
    const { title, name, idea } = found.concept;
    return found.concept.versions.filter((v) => v.id !== found.concept.current).map((v) => ({ version: v.id, at: v.at, by: v.by === "hand" ? "the person" : "the app", reason: v.said, content: { title, name, idea, design: v.design } }));
  },
});

async function drawn(desk: Desk, design: Design, width = 1280): Promise<Buffer> {
  try {
    return await paint(design, { read: reader(), width, format: "jpeg", signal: desk.signal });
  } catch (error) {
    if (error instanceof PaintFailure) throw new ToolRefusal(error.message);
    throw error;
  }
}

export const thumbnails = (kinds: ReadonlyMap<string, KindOf>): KindOf => ({
  kind: "thumbnail",
  what: "Thumbnails made here, each with its title and idea; several can belong to one video.",
  stamp: () => stampOf("thumbnail-projects/"),
  async items() {
    const found = await Promise.all((await listProjects()).map((card) => missing(readProject(card.id))));
    return found.flatMap((p) => (p?.concepts ?? []).map((c) => item("thumbnail", `${p!.id}/${c.id}`, { name: c.title || c.name || p!.name, note: `${c.name}. ${c.idea}`, text: `${p!.name} ${p!.brief.words.slice(0, 2_000)} ${c.why} ${p!.story?.about ?? ""}`, brandId: p!.brandId, at: p!.updatedAt })));
  },
  async open(_desk, own) {
    const found = await conceptOf(own);
    if (!found) return null;
    const { project, concept } = found;
    return {
      name: concept.title || concept.name,
      text: [
        `in the project "${project.name}"${project.brief.productionId ? `, for video:${project.brief.productionId}` : ""}, with ${project.concepts.length} thumbnails: ${project.concepts.map((c) => `thumbnail:${project.id}/${c.id} "${c.name}"`).join(", ")}`,
        ...(project.brief.words ? [`asked for: ${project.brief.words}`] : []),
        ...(project.story ? [`the video: ${project.story.about} ${project.story.interest}`] : []),
        `its pictures:\n${project.assets.map((a) => describe(a)).join("\n") || "none"}`,
        JSON.stringify(contentOf(concept)),
      ].join("\n"),
    };
  },
  async look(desk, own) {
    const found = await conceptOf(own);
    return found && [await one(await drawn(desk, contentOf(found.concept).design))];
  },
  async picture(desk, own) {
    const found = await conceptOf(own);
    return found && { bytes: await drawn(desk, contentOf(found.concept).design, 1920), name: found.concept.name };
  },
  draw: async (desk, content) => [await one(await drawn(desk, (content as Content).design))],
  save: save(kinds),
});

export const thumbnailTemplates: KindOf = {
  kind: "thumbnail_template",
  what: "Thumbnail designs kept to begin others from.",
  stamp: () => stampOf("thumbnail-projects/kept/"),
  items: async () => (await listTemplates()).map((t) => item("thumbnail_template", t.id, { name: t.name, text: t.design.layers.map((l) => l.name).join(" "), brandId: t.brandId, at: t.createdAt })),
  async open(_desk, id) {
    const t = (await listTemplates()).find((x) => x.id === id);
    return t ? { name: t.name, text: JSON.stringify(t.design) } : null;
  },
  async look(desk, id) {
    const t = (await listTemplates()).find((x) => x.id === id);
    return t ? [await one(await drawn(desk, t.design))] : null;
  },
};

const LIBRARY = (file: string) => () => stampOf(`thumbnail-library/${file}.json`);

/** Other creators' thumbnails are seen and talked about, and never become a picture of one's own work: there is no `picture` here. */
export const thumbnailExamples: KindOf = {
  kind: "thumbnail_example",
  what: "Thumbnails other people made, with what was understood of each. To learn from, never to copy.",
  stamp: LIBRARY("references"),
  items: async () => resolved(await all("references")).filter((t) => t.verdict !== "discarded").map((t) => item("thumbnail_example", t.id, { name: t.title ?? t.name ?? "A thumbnail", note: `${t.channel ? `by ${t.channel}. ` : ""}${t.study?.idea ?? "not studied"}`, text: [t.study?.promise, t.study?.draws, t.study?.feeling, t.study?.field, t.study?.composition, t.note].join(" "), at: t.addedAt })),
  async open(_desk, id) {
    const t = resolved(await all("references")).find((x) => x.id === id);
    if (!t) return null;
    const names = new Map((await all("patterns")).map((p) => [p.id, p.name]));
    return { name: t.title ?? t.name ?? "A thumbnail", text: [t.videoId ? `https://www.youtube.com/watch?v=${t.videoId}, by ${t.channel ?? "an unknown channel"}` : `a ${t.kind} the person gave`, t.study ? JSON.stringify(t.study) : (t.problem ?? "not studied"), `colours: ${t.look.colours.join(", ")}`, `techniques in it: ${t.patterns.map((p) => `thumbnail_pattern:${p} "${names.get(p) ?? ""}"`).join(", ") || "none named"}`, t.note].join("\n") };
  },
  async look(desk, id) {
    const t = (await all("references")).find((x) => x.id === id);
    const bytes = t && (t.videoId ? await videoPicture(t.videoId, desk.signal).catch(() => null) : await keptPicture(t.id).catch(() => null));
    if (!t) return null;
    // It came from outside: a picture by its own bytes, or not decoded at all.
    if (!bytes || !imageTypeOf(bytes)) throw new ToolRefusal("Its picture cannot be had just now.");
    return [await one(bytes)];
  },
};

export const thumbnailPatterns: KindOf = {
  kind: "thumbnail_pattern",
  what: "Techniques seen in many thumbnails: how each works, and when not to use it.",
  stamp: LIBRARY("patterns"),
  items: async () => (await all("patterns")).map((p) => item("thumbnail_pattern", p.id, { name: p.name, note: `${p.preference ? `${p.preference} by the person. ` : ""}${p.what}`, text: `${p.family} ${p.why} ${p.make} ${p.fits.join(" ")}`, at: p.updatedAt })),
  async open(_desk, id) {
    const p = (await all("patterns")).find((x) => x.id === id);
    if (!p) return null;
    const seen = resolved(await all("references")).filter((t) => t.verdict !== "discarded" && t.patterns.includes(id));
    const { name, family, what, why, make, avoid, title, fits, layout, preference } = p;
    return { name, text: `${JSON.stringify({ family, what, why, make, avoid, title, fits, layout, preference })}\nseen in ${seen.length}: ${seen.slice(0, 12).map((t) => `thumbnail_example:${t.id} "${t.title ?? t.name ?? ""}"`).join(", ")}` };
  },
};

export const thumbnailLessons: KindOf = {
  kind: "thumbnail_lesson",
  what: "What videos about thumbnails teach, with what each rests on.",
  stamp: LIBRARY("lessons"),
  items: async () => (await all("lessons")).map((l) => item("thumbnail_lesson", l.id, { name: l.text.slice(0, 120), note: `${l.basis === "claimed" ? "a presenter's claim" : l.basis}${l.performance ? ", about performance, which nobody can check here" : ""}. ${l.applies}`, text: l.text, at: l.addedAt })),
  async open(_desk, id) {
    const l = (await all("lessons")).find((x) => x.id === id);
    return l ? { name: l.text.slice(0, 120), text: JSON.stringify({ text: l.text, basis: l.basis, performance: l.performance ?? false, applies: l.applies, patterns: l.patterns.map((p) => `thumbnail_pattern:${p}`), examples: l.examples, from: l.from.video }) } : null;
  },
};
