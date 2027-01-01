/**
 * `/api/video/thumbnails/make`: making thumbnails (#614). A person's only, on
 * this computer, as the rest of the Studio.
 *
 * | Operation                                                    | Route                                      |
 * |--------------------------------------------------------------|--------------------------------------------|
 * | the projects and templates; begin a project                  | `GET`, `POST .`                            |
 * | one project; its name, brief and brand; forget it            | `GET`, `PUT`, `DELETE [id]`                |
 * | make concepts, go on, stop                                   | `POST [id]/work`                           |
 * | add a picture: a file, or one made from what is there        | `POST [id]/pictures`                       |
 * | save a design changed by hand; ask, undo, keep, copy, remove | `PUT`, `POST [id]/concepts/[conceptId]`    |
 * | the finished picture, to download                            | `GET [id]/concepts/[conceptId]/picture`    |
 * | begin a concept by hand, empty or from a template            | `POST [id]/concepts`                       |
 * | a picture, for the page                                      | `GET pictures/[id]`                        |
 * | keep a design as a template; rename, forget                  | `POST templates`, `PUT`, `DELETE templates/[id]` |
 */
import { getBrandById, updateBrandById } from "@/lib/brand";
import { withKept } from "@/lib/brand-thumbnails";
import { imageServiceRunning } from "@/lib/image-service";
import { ImportFailure } from "@/lib/video/media/registry";
import { bounded } from "@/lib/video/motion/api";
import { refuse, words } from "@/lib/video/motion/requests";
import { authorize, run } from "@/lib/video/production/api/handlers";
import { errorResponse, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { loadPictures } from "@/lib/video/render/pictures";
import { visionReady } from "@/lib/vision/vision";
import { forgetAll } from "@/lib/workspace/history";
import { NotInLibrary } from "../store";
import { beginProject, fromProduction } from "./begin";
import { CANVAS, picturesIn, readDesign, type Design } from "./design";
import { StillWorking, theMaker, TooMuchAtOnce } from "./maker";
import { grant, keepResult } from "./making";
import { paint, PaintFailure } from "./paint";
import { keepAsset, momentAt, PictureFailure, takeFrom } from "./pictures";
import { addVersion, after, before, currentOf, MAKE_LIMITS, withTemplateAssets, type Asset, type Concept, type DesignTemplate, type Part, type Project } from "./project";
import { changeProject, changeTemplates, listTemplates, newId, readBytes, readSmall, removeProject, sweep, sweepOnce, type StoredProject } from "./store";

type Context = Awaited<ReturnType<typeof authorize>>["ctx"];
const answers = (request: Request, work: (ctx: Context) => Promise<Response>, mediaRead = false): Promise<Response> =>
  run(async () => {
    const { ctx } = await authorize(request, null, { human: true, ...(mediaRead ? { mediaRead: true as const } : {}) });
    try {
      return await work(ctx);
    } catch (error) {
      if (error instanceof NotInLibrary) return errorResponse(404, { code: "not_there", message: "This is not there any more." });
      if (error instanceof StillWorking) return errorResponse(409, { code: "still_working", message: "Something is being made here already. Wait for it, or stop it." });
      if (error instanceof TooMuchAtOnce) return errorResponse(429, { code: "too_many", message: "There is too much to make at once. Try again when something is done." });
      if (error instanceof PictureFailure) return errorResponse(422, { code: error.code, message: error.message });
      if (error instanceof PaintFailure) return errorResponse(503, { code: error.code, message: error.message });
      if (error instanceof ImportFailure) return errorResponse(422, { code: error.code, message: error.code === "tool_missing" ? "FFmpeg is not installed, so videos cannot be read." : "CreatorBrio cannot read this as a video. Choose another file." });
      throw error;
    }
  });

/** A project as the page may see it: never where a file of the person's lies. */
const shown = ({ videoPath, sheets, ...project }: StoredProject): Project => (void videoPath, void sheets, project);
const showing = async (id: string, status = 200): Promise<Response> => okResponse({ project: shown(await theMaker().read(id)) }, status);
const conceptOf = (project: Project, id: string): Concept => {
  const concept = project.concepts.find((c) => c.id === id);
  if (!concept) throw new NotInLibrary();
  return concept;
};
const now = (): string => new Date().toISOString();

export const listMaking = (request: Request): Promise<Response> =>
  answers(request, async () => {
    await sweepOnce();
    return okResponse({ projects: await theMaker().list(), templates: await listTemplates(), makes: await imageServiceRunning(), cuts: await visionReady() });
  });

/** What a brief may hold, each checked; what is not named stays away. */
async function briefFrom(fields: Record<string, unknown>, ctx: Context) {
  const text = (name: string, max: number, lines = false) => (fields[name] === undefined || fields[name] === null ? undefined : words(fields[name], name, max, { empty: true, lines }));
  const id = (name: string) => {
    const v = fields[name];
    if (v === undefined || v === null) return v as undefined | null;
    if (typeof v !== "string" || !/^[\w-]{1,80}$/.test(v)) throw refuse(`${name} is not an id`);
    return v;
  };
  const { patternIds, titleLocked, video } = fields;
  if (patternIds !== undefined && (!Array.isArray(patternIds) || patternIds.length > 8 || !patternIds.every((p) => typeof p === "string" && /^[\w-]{1,80}$/.test(p)))) throw refuse("patternIds must be a list of at most 8 ids");
  if (titleLocked !== undefined && typeof titleLocked !== "boolean") throw refuse("titleLocked must be true or false");
  const looked = video === undefined || video === null || video === "" ? null : await ctx.media.inspectVideo(words(video, "the video", 4_000));
  const brief = { words: text("words", MAKE_LIMITS.words, true), title: text("title", MAKE_LIMITS.title), script: text("script", MAKE_LIMITS.script, true), titleLocked, patternIds, productionId: id("productionId"), collectionId: id("collectionId"), templateId: id("templateId"), rework: id("rework"), ...(looked ? { video: looked.name } : {}) } as Partial<Project["brief"]>;
  return { brief: Object.fromEntries(Object.entries(brief).filter(([, v]) => v !== undefined)) as Partial<Project["brief"]>, videoPath: looked?.path ?? null };
}
async function brandFrom(value: unknown): Promise<string | null> {
  if (value === null || value === undefined) return null;
  const brand = typeof value === "string" ? await getBrandById(value) : null;
  if (!brand) throw refuse("there is no such brand");
  return brand.id;
}

/** Begins a project; its pictures are added next, and `work` starts it. */
export const beginMaking = (request: Request): Promise<Response> =>
  answers(request, async (ctx) => {
    const fields = selectFields(await readJsonObject(request), [], ["words", "title", "titleLocked", "script", "video", "productionId", "collectionId", "templateId", "patternIds", "brandId"]);
    const { brief, videoPath } = await briefFrom(fields, ctx);
    const from = brief.productionId ? await fromProduction(brief.productionId) : null;
    if (brief.productionId && !from) throw refuse("this production cannot be read");
    const project = await beginProject({ brief: { ...(from && !brief.title ? { title: from.title } : {}), ...brief }, brandId: fields.brandId === undefined ? (from?.brandId ?? null) : await brandFrom(fields.brandId), videoPath, ...(from ? { name: from.title } : {}) });
    return showing(project.id, 201);
  });

export const readMaking = (request: Request, id: string): Promise<Response> => answers(request, async () => showing(id));

export const editMaking = (request: Request, id: string): Promise<Response> =>
  answers(request, async (ctx) => {
    const fields = selectFields(await readJsonObject(request), [], ["name", "words", "title", "titleLocked", "script", "patternIds", "templateId", "rework", "brandId"]);
    const { brief } = await briefFrom(fields, ctx);
    const name = fields.name === undefined ? undefined : words(fields.name, "name", MAKE_LIMITS.name);
    const brandId = fields.brandId === undefined ? undefined : await brandFrom(fields.brandId);
    const template = brief.templateId ? (await listTemplates()).find((t) => t.id === brief.templateId) : undefined;
    await changeProject(id, (p) => {
      if (brief.rework && !p.assets.some((a) => a.id === brief.rework)) throw refuse("this picture is not in the project");
      Object.assign(p.brief, brief);
      p.assets = withTemplateAssets(p.assets, template?.assets ?? []);
      if (name !== undefined) p.name = name;
      if (brandId !== undefined) p.brandId = brandId;
    });
    return showing(id);
  });

export const forgetMaking = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    if (theMaker().isLive(id)) throw new StillWorking();
    await removeProject(id);
    return okResponse({ removed: true });
  });

/** `{ action: "make", count?, words? }`, `{ action: "go_on" }` or `{ action: "stop" }`. */
export const workOn = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const { action, count = MAKE_LIMITS.usual, words: wish = "" } = selectFields(await readJsonObject(request), ["action"], ["count", "words"]);
    if (action === "stop") theMaker().stop(id);
    else if (action === "go_on") await theMaker().start(id, null);
    else if (action === "make") {
      if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAKE_LIMITS.most) throw refuse(`count must be 1 to ${MAKE_LIMITS.most}`);
      await theMaker().start(id, { count, words: words(wish, "words", MAKE_LIMITS.ask, { empty: true, lines: true }) });
    } else throw refuse("action must be make, go_on or stop");
    return showing(id, 202);
  });

/* ----------------------------- pictures ----------------------------- */

async function added(id: string, assets: readonly Asset[]): Promise<Response> {
  await changeProject(id, (p) => {
    for (const a of assets) {
      const there = p.assets.find((o) => o.id === a.id);
      // One a template had brought is the person's once they give it themselves.
      if (there) delete there.template;
      else p.assets.push(a);
    }
  });
  return okResponse({ asset: assets.at(-1), project: shown(await theMaker().read(id)) }, 201);
}

/** A picture's bytes, or in JSON which one to take from what is there. */
export const addPicture = (request: Request, id: string): Promise<Response> => ((request.headers.get("content-type") ?? "").startsWith("application/json") ? takePicture(request, id) : keepPicture(request, id));

/** The bytes of a picture, its name in `?name=`. */
const keepPicture = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const project = await theMaker().read(id);
    if (project.assets.filter((a) => a.kind === "given" && !a.template).length >= MAKE_LIMITS.given) throw refuse(`a project may hold ${MAKE_LIMITS.given} pictures of yours`);
    const name = words(new URL(request.url).searchParams.get("name") ?? "", "name", 200, { empty: true }).replace(/\.[a-z0-9]{1,5}$/i, "") || "A picture";
    return added(id, [await keepAsset(await bounded(request, MAKE_LIMITS.upload), { kind: "given", name }, request.signal)]);
  });

/** `{ from, cut?, part? }` takes from a picture; `{ moment }` a moment of its video in microseconds; `{ mediaId, frameUs? }` one of the media library; `{ make }` has one made. */
const takePicture = (request: Request, id: string): Promise<Response> =>
  answers(request, async (ctx) => {
    const fields = selectFields(await readJsonObject(request), [], ["from", "cut", "part", "moment", "mediaId", "frameUs", "make", "style"]);
    const project = await theMaker().read(id);
    const { signal } = request;
    if (typeof fields.from === "string") {
      const from = project.assets.find((a) => a.id === fields.from);
      if (!from) throw new NotInLibrary();
      const part = fields.part;
      if (part !== undefined && (!Array.isArray(part) || part.length !== 4 || !part.every((n) => typeof n === "number" && n >= 0 && n <= 100) || part[2] < 1 || part[3] < 1)) throw refuse("part must be [x, y, w, h] in percent");
      return added(id, [await takeFrom(from, { ...(part ? { part: part as Part } : {}), cut: fields.cut === true }, signal)]);
    }
    if (typeof fields.moment === "number" && fields.moment >= 0) {
      const { film, away } = await theMaker().sources(project);
      if (!film) throw new PictureFailure("video_unreadable", away ?? "This project has no video that can be read just now.");
      return added(id, [await momentAt(film, Math.min(fields.moment, film.durationUs - 1), signal)]);
    }
    if (typeof fields.mediaId === "string" && /^[0-9a-f]{64}$/.test(fields.mediaId)) {
      const record = await ctx.media.get(fields.mediaId);
      const frameUs = fields.frameUs;
      if (!record || (frameUs !== undefined && (typeof frameUs !== "number" || !Number.isInteger(frameUs) || frameUs < 0))) throw new NotInLibrary();
      const [picture] = await loadPictures(ctx.media, new Map([[record.mediaId, record]]), [{ mediaId: record.mediaId, ...(frameUs === undefined ? {} : { frameUs }) }], "export", signal).catch(() => []);
      if (!picture) throw new PictureFailure("video_unreadable", "This picture could not be read. Its drive may be away.");
      return added(id, [await keepAsset(picture.bytes, { kind: record.kind === "video" ? "film" : "given", name: record.originalName, from: { mediaId: record.mediaId, ...(frameUs === undefined ? {} : { atUs: frameUs }) } }, signal)]);
    }
    if (typeof fields.make === "string") {
      const style = (["photorealistic", "editorial", "conceptual"] as const).find((s) => s === fields.style) ?? "photorealistic";
      const wish = { key: "p1", from: "make" as const, words: words(fields.make, "what to make", 1_600, { lines: true }), style };
      const result = await grant(wish, project, await theMaker().sources(project), theMaker().pictures, signal, () => undefined);
      if ("problem" in result) return errorResponse(503, { code: "not_made", message: result.problem });
      await changeProject(id, (p) => keepResult(p, undefined, result));
      return added(id, [result.asset]);
    }
    throw refuse("say which picture to take");
  });

export const showPicture = (request: Request, id: string): Promise<Response> =>
  answers(
    request,
    async () => {
      const small = new URL(request.url).searchParams.has("small");
      const { bytes, type } = small ? { bytes: await readSmall(id), type: "image/webp" } : await readBytes(id);
      // Named by its content, so it never changes.
      return new Response(new Uint8Array(bytes), { headers: { "content-type": type, "content-length": String(bytes.length), "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" } });
    },
    true
  );

/* ----------------------------- concepts ----------------------------- */

/** A design the person changed by hand, kept as they have it, also with words they have taken away. */
const checked = (value: unknown, assets: readonly Asset[]): Design => {
  const read = readDesign(value, new Set(assets.map((a) => a.id)), true);
  if (!read) throw refuse("this is not a design");
  if (read.unusable > 0) throw refuse("a part of this design cannot be drawn");
  return read.design;
};

/** `{ design, said, from }`: a design changed by hand; `from` is the version it was made from. */
export const saveDesign = (request: Request, id: string, conceptId: string): Promise<Response> =>
  answers(request, async () => {
    const { design, said: what, from } = selectFields(await readJsonObject(request), ["design", "from"], ["said"]);
    const saidOf = words(what ?? "", "said", 160, { empty: true }) || "Changed by hand";
    const saved = await changeProject(id, (p) => {
      const concept = conceptOf(p, conceptId);
      if (concept.current !== from) return false;
      addVersion(concept, { id: newId("ver"), design: checked(design, [...p.assets, ...earlier(concept)]), said: saidOf, by: "hand", at: now() });
      return true;
    });
    if (!saved) return errorResponse(409, { code: "changed_meanwhile", message: "This thumbnail was changed in the meantime. Look at it again." });
    return showing(id);
  });
/** Pictures an earlier version shows, which may be shown again. */
const earlier = (concept: Concept): Asset[] => [...new Set(concept.versions.flatMap((v) => picturesIn(v.design)))].map((id) => ({ id }) as Asset);

/** `{}` begins with an empty picture, `{ templateId }` with a template's design. */
export const addConcept = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const { templateId } = selectFields(await readJsonObject(request), [], ["templateId"]);
    const template = templateId === undefined ? null : (await listTemplates()).find((t) => t.id === templateId);
    if (template === undefined) throw new NotInLibrary();
    const concept: Concept = { id: newId("con"), name: template?.name ?? "By hand", idea: "", why: "", titles: [], title: "", patterns: [], plan: "", wishes: [], versions: [], current: null, state: "looked", createdAt: now() };
    addVersion(concept, { id: newId("ver"), design: template?.design ?? { ground: "#1b2230", layers: [] }, said: template ? `From the template ${template.name}` : "An empty picture", by: "hand", at: now() });
    await changeProject(id, (p) => {
      if (p.concepts.length >= MAKE_LIMITS.concepts) throw new TooMuchAtOnce();
      concept.title = p.brief.title;
      concept.titles = p.brief.title ? [p.brief.title] : [];
      p.assets = withTemplateAssets(p.assets, template?.assets ?? []);
      p.concepts.push(concept);
    });
    return showing(id, 201);
  });

/**
 * `{ action }`: `ask` with `words` and maybe `layerId`; `undo`, `redo`, `go_to` with `versionId`; `title` with `title`;
 * `rename` with `name`; `copy`; `remove`; `keep` with `turnId` keeps what a change showed for the brand's next thumbnails.
 */
export const changeConcept = (request: Request, id: string, conceptId: string): Promise<Response> =>
  answers(request, async () => {
    const f = selectFields(await readJsonObject(request), ["action"], ["words", "layerId", "versionId", "title", "name", "turnId"]);
    if (f.action === "ask") {
      const layerId = typeof f.layerId === "string" ? f.layerId.slice(0, 60) : undefined;
      await theMaker().ask(id, conceptId, { words: words(f.words, "what you want", MAKE_LIMITS.ask, { lines: true }), ...(layerId ? { layerId } : {}) });
      return showing(id, 202);
    }
    if (f.action === "keep") {
      const project = await theMaker().read(id);
      const turn = project.talk.find((t) => t.id === f.turnId);
      if (!turn?.keep || !project.brandId) throw new NotInLibrary();
      const brand = await getBrandById(project.brandId);
      if (!brand) throw new NotInLibrary();
      await updateBrandById(brand.id, { thumbnails: withKept(brand.thumbnails, turn.keep) });
      await changeProject(id, (p) => void Object.assign(p.talk.find((t) => t.id === f.turnId) ?? {}, { kept: true }));
      return showing(id);
    }
    const title = f.action === "title" ? words(f.title, "the title", MAKE_LIMITS.title, { empty: true }) : "";
    const name = f.action === "rename" ? words(f.name, "the name", 60) : "";
    await changeProject(id, (p) => {
      const concept = conceptOf(p, conceptId);
      switch (f.action) {
        case "undo":
          concept.current = before(concept) ?? concept.current;
          return;
        case "redo":
          concept.current = after(concept) ?? concept.current;
          return;
        case "go_to":
          if (!concept.versions.some((v) => v.id === f.versionId)) throw new NotInLibrary();
          concept.current = f.versionId as string;
          return;
        case "title":
          concept.title = title;
          if (title && !concept.titles.includes(title)) concept.titles = [title, ...concept.titles].slice(0, 16);
          return;
        case "rename":
          concept.name = name;
          return;
        case "copy": {
          if (p.concepts.length >= MAKE_LIMITS.concepts) throw new TooMuchAtOnce();
          const version = currentOf(concept);
          const copy: Concept = { ...structuredClone(concept), id: newId("con"), name: `${concept.name.slice(0, 50)}, copy`, versions: [], current: null, of: concept.id, state: "looked", createdAt: now() };
          if (version) addVersion(copy, { id: newId("ver"), design: version.design, said: `A copy of ${concept.name}`, by: "hand", at: now() });
          p.concepts.splice(p.concepts.indexOf(concept) + 1, 0, copy);
          return;
        }
        case "remove":
          p.concepts.splice(p.concepts.indexOf(concept), 1);
          return;
        default:
          throw refuse("this action is not known");
      }
    });
    // What Claude saved of it goes with it, as with a whole project.
    if (f.action === "remove") await forgetAll([`thumbnail:${id}/${conceptId}`]);
    return showing(id);
  });

export const EXPORT_WIDTHS = [CANVAS.width, 1920, 3840] as const;
/** `?width=3840&format=jpeg`: the finished picture, drawn from the same design the editor shows. */
export const exportPicture = (request: Request, id: string, conceptId: string): Promise<Response> =>
  answers(
    request,
    async () => {
      const query = new URL(request.url).searchParams;
      const width = EXPORT_WIDTHS.find((w) => String(w) === (query.get("width") ?? "3840"));
      const format = (["jpeg", "png"] as const).find((f) => f === (query.get("format") ?? "jpeg"));
      if (!width || !format) throw refuse(`width must be ${EXPORT_WIDTHS.join(", ")} and format jpeg or png`);
      const project = await theMaker().read(id);
      const concept = conceptOf(project, conceptId);
      const design = currentOf(concept)?.design;
      if (!design) throw new NotInLibrary();
      const bytes = await paint(design, { read: readBytes, width, format, quality: 93, signal: request.signal });
      const stem = `${project.name || concept.name}-${concept.name}`.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "thumbnail";
      return new Response(new Uint8Array(bytes), { headers: { "content-type": `image/${format}`, "content-length": String(bytes.length), "content-disposition": `attachment; filename="${stem}-${width}.${format === "png" ? "png" : "jpg"}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
    },
    true
  );

/* ----------------------------- templates ----------------------------- */

/** `{ projectId, conceptId, name }` keeps a design, with its pictures, to begin others from. */
export const keepTemplate = (request: Request): Promise<Response> =>
  answers(request, async () => {
    const f = selectFields(await readJsonObject(request), ["projectId", "conceptId", "name"]);
    const project = await theMaker().read(String(f.projectId));
    const design = currentOf(conceptOf(project, String(f.conceptId)))?.design;
    if (!design) throw new NotInLibrary();
    const ids = new Set(picturesIn(design));
    const template: DesignTemplate = { id: newId("dst"), name: words(f.name, "the name", 60), brandId: project.brandId, design, assets: project.assets.filter((a) => ids.has(a.id)), createdAt: now() };
    await changeTemplates((items) => {
      if (items.length >= 200) throw refuse("there are 200 templates already");
      items.unshift(template);
    });
    return okResponse({ template }, 201);
  });

export const renameTemplate = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const { name } = selectFields(await readJsonObject(request), ["name"]);
    const wanted = words(name, "the name", 60);
    await changeTemplates((items) => {
      const template = items.find((t) => t.id === id);
      if (!template) throw new NotInLibrary();
      template.name = wanted;
    });
    return okResponse({ templates: await listTemplates() });
  });

export const dropTemplate = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    await changeTemplates((items) => {
      const at = items.findIndex((t) => t.id === id);
      if (at === -1) throw new NotInLibrary();
      items.splice(at, 1);
    });
    await sweep();
    return okResponse({ templates: await listTemplates() });
  });
