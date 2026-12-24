/**
 * `/api/video/motion`: the Motion Graphics Library (#528). A person's only:
 * agents are refused, as for the media registry.
 *
 * | Operation                                        | Route                        |
 * |--------------------------------------------------|------------------------------|
 * | list, copy                                       | `GET`, `POST graphics`       |
 * | read, change by hand, delete                     | `GET`, `PUT`, `DELETE graphics/[id]` |
 * | make an earlier version current                  | `POST graphics/[id]/restore` |
 * | see a stored graphic, or one being edited        | `GET graphics/[id]/preview`, `POST preview` |
 * | add a photograph, see a chosen picture           | `POST`, `GET pictures`       |
 * | ask for a graphic, a change or a variation       | `POST jobs`                  |
 * | follow, stop, dismiss                            | `GET jobs`, `POST jobs/[id]` |
 *
 * A preview is the overlay document a video would draw the graphic with, for a
 * sandboxed frame. Logs hold ids and codes, never what a graphic says.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { listBrands } from "@/lib/brand";
import { authorize, run, type ApiContext } from "@/lib/video/production/api/handlers";
import { errorResponse, HttpFailure, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { previewPictures } from "@/lib/video/render/pictures";
import { brandStyle } from "./brand";
import { undrawable } from "./capability";
import { NO_PLACEMENT, imagesOf, readMotionGraphic } from "./design";
import { graphicDocument, naturalFrames, PREVIEW_FPS } from "./document";
import { motionJobs, TooManyJobs } from "./jobs";
import { layOut, TooHeavy } from "./layout";
import { CATEGORIES, type GraphicDetails, type GraphicView, type LibraryGraphic, type MotionContent } from "./library-types";
import { createGraphic, deleteGraphic, getGraphic, GraphicConflict, GraphicNotFound, InvalidGraphic, listGraphics, restoreVersion, saveContent, updateDetails } from "./store";
import type { CanvasLayout, MotionGraphic } from "./types";

export const MAX_INSTRUCTION = 2_000;

/** Runs a handler with the library's own refusals as their stable HTTP form. */
function answering(work: () => Promise<Response>): Promise<Response> {
  return run(async () => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof GraphicNotFound) return errorResponse(404, { code: "graphic_not_found", message: "This graphic is not in the library." });
      if (error instanceof GraphicConflict) return errorResponse(409, { code: "graphic_changed", message: "This graphic was changed in the meantime. Look at it again before saving.", revision: error.revision });
      if (error instanceof InvalidGraphic) return errorResponse(422, { code: "invalid_graphic", message: error.issues[0] ? `This cannot be drawn: ${error.issues[0].message}.` : "This cannot be drawn.", issues: error.issues.slice(0, 20) });
      if (error instanceof TooHeavy) return errorResponse(422, { code: "invalid_graphic", message: "This has more in it than can be drawn." });
      if (error instanceof TooManyJobs) return errorResponse(429, { code: "too_many_jobs", message: "Several graphics are already being made. Try again when one is done." });
      throw error;
    }
  });
}

const refuse = (message: string) => new HttpFailure(errorResponse(400, { code: "invalid_field", message }));

/** A line or a paragraph of a person's words: no control or invisible characters but, in a paragraph, line breaks. */
function words(value: unknown, name: string, max: number, options: { empty?: boolean; lines?: boolean } = {}): string {
  if (typeof value !== "string") throw refuse(`${name} must be text`);
  const text = value.replace(/\r\n?/g, "\n").trim();
  if (text === "" && !options.empty) throw refuse(`${name} may not be empty`);
  if (Array.from(text).length > max) throw refuse(`${name} may be at most ${max} characters`);
  if (/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(options.lines ? text.replace(/[\n\t]/g, "") : text)) throw refuse(`${name} holds a character that cannot be shown`);
  return text;
}

async function brandId(value: unknown): Promise<string | null> {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !(await listBrands()).brands.some((b) => b.id === value)) throw refuse("there is no such brand");
  return value;
}

const viewOf = (graphic: LibraryGraphic): GraphicView => ({ ...graphic, versions: graphic.versions.map(({ revision, note, by, at }) => ({ revision, note, by, at })) });

export function listLibrary(request: Request): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    return okResponse({ ...(await listGraphics()), jobs: await motionJobs().list(), usage: await motionJobs().usage() });
  });
}

/**
 * `{ copyOf, name?, brandId?, content? }`: a variation without the designer; for
 * a brand, in its colours and type. `content` is what the person had set by hand.
 */
export function copyGraphic(request: Request): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    const fields = selectFields(await readJsonObject(request), ["copyOf"], ["name", "brandId", "content"]);
    const from = await getGraphic(typeof fields.copyOf === "string" ? fields.copyOf : "");
    const content = { ...from.content, ...byHand(fields.content) };
    const forBrand = await brandId(fields.brandId);
    const brand = forBrand === null ? null : (await listBrands()).brands.find((b) => b.id === forBrand)!;
    const { description, category, tags, editorial, collection } = from;
    const name = fields.name === undefined ? copyName(from.name, brand?.name) : words(fields.name, "the name", 80);
    const made = await createGraphic({
      name, description, category, tags, editorial, collection, brandId: brand ? forBrand : from.brandId, parentId: from.id, origin: "variation",
      content: brand ? { ...content, style: brandStyle(brand) } : content,
    });
    return okResponse({ graphic: viewOf(made) }, 201);
  });
}

const copyName = (name: string, brand: string | undefined): string => Array.from(brand ? `${name} for ${brand}` : `${name} copy`).slice(0, 80).join("");

export function readGraphic(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    return okResponse({ graphic: viewOf(await getGraphic(id)) });
  });
}

/**
 * `{ details?, content?, basedOn? }`: `details` are its name, description,
 * category, tags, collection, favourite and brand; `content` is what the
 * person set by hand (`values`, `style`, `speed`), saved as a new version when
 * `basedOn` is still the current one. The design itself is never taken from a request.
 */
export function editGraphic(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    const body = selectFields(await readJsonObject(request), [], ["details", "content", "basedOn"]);
    let graphic = await getGraphic(id);
    const details = body.details === undefined ? null : await detailsOf(body.details);
    if (body.content !== undefined) {
      if (typeof body.basedOn !== "number") throw refuse("basedOn must be the version the change was made on");
      graphic = await saveContent(id, { ...graphic.content, ...byHand(body.content) }, { note: "Changed by hand", by: "person" }, body.basedOn);
    }
    if (details) graphic = await updateDetails(id, details);
    return okResponse({ graphic: viewOf(graphic) });
  });
}

const record = (value: unknown, name: string): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw refuse(`${name} must be an object`);
  return value as Record<string, unknown>;
};

/** The parts of a graphic a person sets by hand; its design is never taken from a request. `readMotionGraphic` judges them. */
const byHand = (value: unknown): Partial<MotionContent> => (value === undefined ? {} : (selectFields(record(value, "content"), [], ["values", "style", "speed"]) as Partial<MotionContent>));

async function detailsOf(value: unknown): Promise<GraphicDetails> {
  const f = selectFields(record(value, "details"), [], ["name", "description", "category", "tags", "collection", "favourite", "brandId"]);
  const details: GraphicDetails = {};
  if (f.name !== undefined) details.name = words(f.name, "the name", 80);
  if (f.description !== undefined) details.description = words(f.description, "the description", 240, { empty: true });
  if (f.category !== undefined) {
    const category = CATEGORIES.find((c) => c === f.category);
    if (!category) throw refuse("there is no such category");
    details.category = category;
  }
  if (f.tags !== undefined) {
    if (!Array.isArray(f.tags) || f.tags.length > 12) throw refuse("tags must be a list of at most 12");
    details.tags = [...new Set(f.tags.map((t) => words(t, "a tag", 30).toLowerCase()))];
  }
  if (f.collection !== undefined) details.collection = f.collection === null || f.collection === "" ? null : words(f.collection, "the collection", 60);
  if (f.favourite !== undefined) {
    if (typeof f.favourite !== "boolean") throw refuse("favourite must be true or false");
    details.favourite = f.favourite;
  }
  if (f.brandId !== undefined) details.brandId = await brandId(f.brandId);
  return details;
}

export function removeGraphic(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    await deleteGraphic(id);
    return okResponse({ status: "deleted" });
  });
}

/** `{ version }`: makes an earlier version the current one again, as a new version. */
export function restoreGraphic(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    const { version } = selectFields(await readJsonObject(request), ["version"]);
    if (typeof version !== "number" || !Number.isSafeInteger(version)) throw refuse("version must be a whole number");
    return okResponse({ graphic: viewOf(await restoreVersion(id, version)) });
  });
}

// -- previews -------------------------------------------------------------------

function layoutOf(value: unknown): CanvasLayout {
  if (value !== "wide" && value !== "tall") throw refuse("layout must be wide or tall");
  return value;
}

async function preview(ctx: ApiContext, graphic: MotionGraphic, layout: CanvasLayout, seconds?: number): Promise<Response> {
  const refused = undrawable(graphic);
  if (refused.length > 0) throw new InvalidGraphic(refused);
  const pictures = imagesOf(graphic);
  const records = new Map<string, NonNullable<Awaited<ReturnType<typeof ctx.media.get>>>>();
  for (const { mediaId } of pictures) {
    const found = await ctx.media.get(mediaId);
    if (found) records.set(mediaId, found);
  }
  const frames = seconds === undefined ? naturalFrames(graphic) : Math.max(1, Math.round(seconds * PREVIEW_FPS));
  const { overlay } = await graphicDocument(graphic, { layout, frames, target: "preview", pictures: await previewPictures(ctx.media, records, pictures.filter((p) => records.has(p.mediaId))) });
  // The poster in the design's own time is where it is at its natural length.
  const poster = Math.min(frames - 1, Math.round((graphic.design.poster / graphic.design.duration) * frames));
  return okResponse({ html: overlay.html, frames, fps: PREVIEW_FPS, posterFrame: poster, warnings: layOut(graphic, layout).warnings });
}

/** `?layout=wide|tall`: a stored graphic. */
export function previewGraphic(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const layout = layoutOf(new URL(request.url).searchParams.get("layout") ?? "wide");
    const { content } = await getGraphic(id);
    return preview(ctx, { ...content, place: NO_PLACEMENT }, layout);
  });
}

/**
 * `{ graphicId, layout, values?, style?, speed? }`: the same with what the
 * person is setting now, before it is saved. `{ graphic, layout, seconds? }`: a
 * whole one, as a video holds it, for the length it has there.
 */
export function previewDraft(request: Request): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const body = await readJsonObject(request);
    if ("graphic" in body) {
      const { graphic, layout, seconds } = selectFields(body, ["graphic", "layout"], ["seconds"]);
      const read = readMotionGraphic(graphic);
      if (!read.ok) throw new InvalidGraphic(read.issues);
      if (seconds !== undefined && !(typeof seconds === "number" && seconds > 0 && seconds <= 600)) throw refuse("seconds must be a number up to 600");
      return preview(ctx, read.value, layoutOf(layout), seconds as number | undefined);
    }
    const { graphicId, layout, ...content } = selectFields(body, ["graphicId", "layout"], ["values", "style", "speed"]);
    const stored = await getGraphic(typeof graphicId === "string" ? graphicId : "");
    const read = readMotionGraphic({ ...stored.content, ...content });
    if (!read.ok) throw new InvalidGraphic(read.issues);
    return preview(ctx, read.value, layoutOf(layout));
  });
}

// -- pictures ---------------------------------------------------------------------

/** What Next passes on of a body behind `src/proxy.ts`: a longer one arrives cut short, so it is refused by the length it names. */
export const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
const PICTURE_SIDE = 4_096;

/**
 * The body is a photograph (JPEG, PNG or WebP) from the person's computer,
 * named by `?name=`. It is stood upright, stripped of its metadata and
 * imported into the media registry like any local file.
 */
export function addPicture(request: Request): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!["image/jpeg", "image/png", "image/webp"].includes(type)) return notPicture(415);
    const name = new URL(request.url).searchParams.get("name") ?? "";
    const bytes = await bounded(request, MAX_PICTURE_BYTES);
    let picture: { bytes: Buffer; extension: string };
    try {
      const image = sharp(bytes).rotate().resize(PICTURE_SIDE, PICTURE_SIDE, { fit: "inside", withoutEnlargement: true }).toColorspace("srgb");
      const { hasAlpha, format } = await sharp(bytes).metadata();
      if (!["jpeg", "png", "webp"].includes(format ?? "")) return notPicture(415);
      picture = hasAlpha ? { bytes: await image.png().toBuffer(), extension: "png" } : { bytes: await image.jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer(), extension: "jpg" };
    } catch {
      return notPicture(422);
    }
    const dir = await mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), "creatorbrio-photo-"));
    try {
      const file = path.join(/*turbopackIgnore: true*/ dir, `photo.${picture.extension}`);
      await writeFile(file, picture.bytes);
      const stem = Array.from(name.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[\p{C}/\\]/gu, " ").trim()).slice(0, 80).join("") || "Photograph";
      const { record: added } = await ctx.media.importPath(file, `${stem}.${picture.extension}`);
      return okResponse({ mediaId: added.mediaId, name: added.originalName }, 201);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

const notPicture = (status: number) => errorResponse(status, { code: "not_a_picture", message: "Choose a JPEG, PNG or WebP picture." });

const tooLarge = (max: number) => new HttpFailure(errorResponse(413, { code: "body_too_large", message: `A picture may be at most ${max / 1024 / 1024} MB.` }));

async function bounded(request: Request, max: number): Promise<Buffer> {
  if (Number(request.headers.get("content-length") ?? 0) > max) {
    await request.body?.cancel().catch(() => undefined);
    throw tooLarge(max);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
    size += part.value.byteLength;
    if (size > max) {
      await reader!.cancel().catch(() => undefined);
      throw tooLarge(max);
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks);
}

/** `?mediaId=&frameUs=`: a chosen picture, small, for the page's own `<img>`. */
export function showPicture(request: Request): Promise<Response> {
  return answering(async () => {
    const { ctx } = await authorize(request, null, { human: true, mediaRead: true });
    const query = new URL(request.url).searchParams;
    const mediaId = query.get("mediaId") ?? "";
    const frame = query.get("frameUs");
    const media = /^[0-9a-f]{64}$/.test(mediaId) ? await ctx.media.get(mediaId) : null;
    if (!media || (frame !== null && !/^\d{1,15}$/.test(frame))) return errorResponse(404, { code: "picture_not_found", message: "There is no such picture." });
    const [picture] = await previewPictures(ctx.media, new Map([[mediaId, media]]), [{ mediaId, ...(frame === null ? {} : { frameUs: Number(frame) }) }]);
    if (!picture) return errorResponse(409, { code: "not_ready", message: "This picture cannot be shown yet." });
    const small = await sharp(picture.bytes).resize(320, 320, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
    return new Response(new Uint8Array(small), { headers: { "content-type": "image/webp", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" } });
  });
}

// -- the designer -----------------------------------------------------------------

/** `{ kind, instruction, graphicId?, brandId? }`: asks for a new graphic, or a change or a variation of one. */
export function startJob(request: Request): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    const f = selectFields(await readJsonObject(request), ["kind", "instruction"], ["graphicId", "brandId"]);
    if (f.kind !== "create" && f.kind !== "change" && f.kind !== "variation") throw refuse("kind must be create, change or variation");
    if ((f.kind === "create") !== (f.graphicId === undefined || f.graphicId === null)) throw refuse("a change or a variation names the graphic it starts from, and a new one names none");
    if (f.graphicId !== undefined && f.graphicId !== null && typeof f.graphicId !== "string") throw refuse("graphicId must be text");
    const instruction = words(f.instruction, "the description", MAX_INSTRUCTION, { lines: true });
    const job = await motionJobs().start({ kind: f.kind, instruction, brandId: await brandId(f.brandId), graphicId: (f.graphicId as string | undefined) ?? null });
    return okResponse({ job }, 202);
  });
}

export function listJobs(request: Request): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    return okResponse({ jobs: await motionJobs().list(), usage: await motionJobs().usage() });
  });
}

/** `{ action: "cancel" | "dismiss" }`. */
export function controlJob(request: Request, id: string): Promise<Response> {
  return answering(async () => {
    await authorize(request, null, { human: true });
    const { action } = selectFields(await readJsonObject(request), ["action"]);
    if (action === "cancel") await motionJobs().cancel(id);
    else if (action === "dismiss") await motionJobs().dismiss(id);
    else throw refuse("action must be cancel or dismiss");
    return okResponse({ jobs: await motionJobs().list(), usage: await motionJobs().usage() });
  });
}
