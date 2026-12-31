/**
 * `/api/video/thumbnails`: the Thumbnail Library (#609). A person's only, on
 * this computer, as the rest of the Studio.
 *
 * | Operation                                                     | Route                              |
 * |---------------------------------------------------------------|------------------------------------|
 * | everything in it                                              | `GET .`                            |
 * | how far each collection is; learn from something new          | `GET`, `POST sources`              |
 * | go on, look again, stop, ask a video something else; forget   | `POST`, `DELETE sources/[id]`      |
 * | add a picture; look at one that was added                     | `POST pictures`, `GET pictures/[id]` |
 * | correct, keep, discard, note; study again; remove             | `PUT`, `POST`, `DELETE references/[id]` |
 * | correct, prefer or avoid; merge, write up; remove a pattern   | `PUT`, `POST`, `DELETE patterns/[id]` |
 * | correct or remove a lesson                                    | `PUT`, `DELETE lessons/[id]`       |
 * | the moment of a video a thumbnail was cut out of              | `GET moments/[id]`                 |
 * | ask in words                                                  | `POST ask`                         |
 * | templates                                                     | `POST templates`, `PUT`, `DELETE templates/[id]` |
 *
 * A place on this computer is given once, and never sent back or logged.
 */
import sharp from "sharp";

import { getBrandById, listBrands, updateBrandById } from "@/lib/brand";
import { THUMBNAIL_LIMITS, withPattern } from "@/lib/brand-thumbnails";
import { AnswerRefused } from "@/lib/video/library/understanding/answer";
import { ImportFailure } from "@/lib/video/media/registry";
import { bounded } from "@/lib/video/motion/api";
import { watchConfigured, WatchFailure } from "@/lib/video/motion/gemini";
import { refuse, words } from "@/lib/video/motion/requests";
import { authorize, run } from "@/lib/video/production/api/handlers";
import { errorResponse, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import { ask } from "./ask";
import { claudeThumbnailCaller, ThumbnailFailure, type ThumbnailCaller } from "./claude";
import { keepLocal, learner, place, TooManySources, type LearnRequest } from "./learn";
import { cut } from "./inside/pictures";
import { boxFrom } from "./inside/understand";
import { dropExample, dropLesson, forgetUnused, inViewing, momentName, viewing } from "./inside/viewings";
import { checkPicture, LocalFailure, picturesIn } from "./local";
import { forKeeping, lookOf } from "./look";
import { all, change, changeOne, dropPicture, keepPicture, keptPicture, newId, NotInLibrary, removeReference, resolved, type Candidate } from "./store";
import { patternWords } from "./study";
import { begin, readTemplate } from "./templates";
import { LESSON_TEXTS, LIMITS, PATTERN_TEXTS, SHOWN_AS, STUDY_TEXTS, type Source, type Template, type ThumbnailLibraryView } from "./types";
import { channelSaid, WebVideoFailure, YouTubeFailure, youtubeChannel, youtubeKey, youtubeVideo } from "./youtube";

const MAX_UPLOAD = 20 * 1024 * 1024;
/** Questions answered at one time. */
const ASKING = 3;
let asking = 0;

const answers = (request: Request, work: (media: Awaited<ReturnType<typeof authorize>>["ctx"]["media"]) => Promise<Response>, mediaRead = false): Promise<Response> =>
  run(async () => {
    const { ctx } = await authorize(request, null, { human: true, ...(mediaRead ? { mediaRead: true as const } : {}) });
    try {
      return await work(ctx.media);
    } catch (error) {
      if (error instanceof NotInLibrary) return errorResponse(404, { code: "not_in_library", message: "This is not in the library any more." });
      if (error instanceof TooManySources) return errorResponse(429, { code: "too_many", message: "Several things are being worked on already. Try again when one is done." });
      if (error instanceof LocalFailure) return errorResponse(422, { code: error.code, message: error.message });
      if (error instanceof WebVideoFailure || error instanceof YouTubeFailure || error instanceof WatchFailure) return errorResponse(422, { code: error.code, message: error.message });
      if (error instanceof ThumbnailFailure) return errorResponse(409, { code: error.code, message: error.message });
      if (error instanceof AnswerRefused) return errorResponse(502, { code: "unusable", message: "Claude did not give an answer that could be used. Try again." });
      if (error instanceof ImportFailure) return errorResponse(422, { code: error.code, message: error.code === "tool_missing" ? "FFmpeg is not installed, so videos cannot be read." : "CreatorBrio cannot read this as a video. Choose another file." });
      throw error;
    }
  });

/** A source as the page may see it: of a place on this computer only its name, which the source has already. */
const shown = (s: Source): Source => (s.kind === "folder" || s.kind === "video_file" ? { ...s, request: "" } : s);

export const readLibrary = (request: Request): Promise<Response> =>
  answers(request, async () => {
    void learner().refreshFacts().catch(() => undefined);
    const [references, patterns, sources, lessons, templates] = [await all("references"), await all("patterns"), await learner().sources(), await all("lessons"), await all("templates")];
    const view: ThumbnailLibraryView = { references: resolved(references).map(({ drafts, ...r }) => (void drafts, r)), patterns, sources: sources.map(shown), lessons: lessons.map(({ unplaced, ...l }) => (void unplaced, l)), templates, youtube: youtubeKey() !== null, watches: watchConfigured() };
    return okResponse(view);
  });

export const readSources = (request: Request): Promise<Response> => answers(request, async () => okResponse({ sources: (await learner().sources()).map(shown) }));

/** `{ kind, request?, addresses?, wish?, references?, limit? }`: what each kind needs is in `asked`. */
export const addSource = (request: Request): Promise<Response> =>
  answers(request, async (media) => {
    const fields = selectFields(await readJsonObject(request), ["kind"], ["request", "addresses", "wish", "references", "limit"]);
    const { limit = LIMITS.usual } = fields;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > LIMITS.perRequest) throw refuse(`the most references to take must be 1 to ${LIMITS.perRequest}`);
    return okResponse({ source: shown(await learner().start(await asked(fields, limit, media))) }, 202);
  });

const wishOf = (wish: unknown): string => words(wish, "what you want from it", LIMITS.request, { lines: true });

async function asked({ kind, request, addresses, wish, references }: Record<string, unknown>, limit: number, media: { inspectVideo(input: unknown): Promise<{ path: string; name: string }> }): Promise<LearnRequest> {
  switch (kind) {
    case "videos": {
      if (!Array.isArray(addresses) || addresses.length === 0 || addresses.length > LIMITS.perRequest) throw refuse(`give 1 to ${LIMITS.perRequest} addresses of videos`);
      const ids = new Set<string>();
      for (const a of addresses) {
        const named = typeof a === "string" && a.length <= 2_000 ? youtubeVideo(a) : null;
        if (!named) throw new WebVideoFailure("not_an_address", `This is not the address of a YouTube video: ${String(a).slice(0, 80)}`);
        ids.add(named.videoId);
      }
      const name = ids.size === 1 ? "One video" : `${ids.size} videos`;
      // With words, what is meant is found out first: their own thumbnails, or what is shown inside them.
      if (wish !== undefined) return { kind, name: named(wishOf(wish)), request: [...ids].join(" "), wish: wishOf(wish), limit };
      return { kind, name, request: "", limit: ids.size, todo: [...ids].map((videoId): Candidate => ({ videoId })) };
    }
    case "channel": {
      const address = words(request, "the address", 2_000);
      const channel = youtubeChannel(address);
      if (!channel) throw new YouTubeFailure("no_channel", "This is not the address of a YouTube channel.");
      return { kind, name: channelSaid(channel), request: address, limit };
    }
    case "research":
    {
      const wanted = words(request, "what to look for", LIMITS.request, { lines: true });
      return { kind, name: named(wanted), request: wanted, limit };
    }
    case "folder": {
      const folder = words(request, "the folder", 4_000);
      await picturesIn(folder, 1);
      return { kind, name: folder.replace(/\/+$/, "").split("/").pop() || "Folder", request: folder, limit };
    }
    case "video_file": {
      const { name } = await media.inspectVideo(request);
      return { kind, name, request: words(request, "the video", 4_000), limit: LIMITS.perRequest, ...(wish === undefined ? {} : { wish: wishOf(wish) }) };
    }
    case "pictures": {
      const known = new Map((await all("references")).map((r) => [r.id, r]));
      if (!Array.isArray(references) || references.length === 0 || references.length > LIMITS.perRequest || !references.every((id) => typeof id === "string" && known.has(id))) throw refuse("give the pictures that were added");
      const ids = [...new Set(references as string[])];
      return { kind, name: ids.length === 1 ? (known.get(ids[0])!.name ?? "One picture") : `${ids.length} pictures`, request: "", limit: ids.length, todo: ids.map((referenceId): Candidate => ({ referenceId })) };
    }
    default:
      throw refuse("name what to learn from");
  }
}

/** What a collection is called that was asked for in words. */
const named = (wish: string): string => (wish.length > 160 ? `${wish.slice(0, 159).trimEnd()}…` : wish);

export const controlSource = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const { action, wish } = selectFields(await readJsonObject(request), ["action"], ["wish"]);
    const source = (await all("sources")).find((s) => s.id === id);
    if (!source) throw new NotInLibrary();
    if (action === "stop") await learner().stop(id);
    else if (action === "go_on") await learner().resume(id);
    else if (action === "look_again") {
      if (!["channel", "folder", "research"].includes(source.kind)) throw refuse("there is nothing new to look for in this");
      await learner().resume(id, true);
    } else if (action === "ask") {
      // Another question about a video that was looked through: answered from what was kept of it.
      const record = source.viewing ? await viewing(source.viewing) : null;
      if (!record?.complete) throw refuse("this is no video that was looked inside");
      await learner().start({ kind: source.kind, name: record.name, request: "", wish: wishOf(wish), viewing: record.id, limit: LIMITS.perRequest });
    } else throw refuse("name what to do");
    return okResponse({ sources: (await learner().sources()).map(shown) });
  });

/** Forgets a collection, never what was learned from it. */
export const forgetSource = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    if (learner().isLive(id)) return errorResponse(409, { code: "being_studied", message: "This is still being studied. Stop it first." });
    const [gone] = await change("sources", (items) => {
      const at = items.findIndex((s) => s.id === id);
      if (at === -1) throw new NotInLibrary();
      return items.splice(at, 1);
    });
    for (const v of new Set([gone.viewing, ...(gone.taught ?? []).map((t) => t.viewing)])) if (v) await forgetUnused(v);
    return okResponse({ removed: true });
  });

/** The body is one picture from the person's computer, named by `?name=`. It is studied when a source asks for it. */
export const addPicture = (request: Request): Promise<Response> =>
  answers(request, async () => {
    const name = (new URL(request.url).searchParams.get("name") ?? "").replace(/[\p{C}/\\]/gu, " ").trim().slice(0, 200) || "Picture";
    const reference = await keepLocal(await checkPicture(await bounded(request, MAX_UPLOAD)), "picture", name);
    const { id } = await change("references", (items) => ({ id: place(items, reference).id }));
    if (id !== reference.id) await dropPicture(reference.id);
    return okResponse({ referenceId: id }, 201);
  });

export const showPicture = (request: Request, id: string): Promise<Response> =>
  answers(
    request,
    async () => {
      const bytes = await keptPicture(id).catch(() => null);
      if (!bytes) throw new NotInLibrary();
      return new Response(new Uint8Array(bytes), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
    },
    true
  );

/** The whole picture of a video at the moment `?at=` (milliseconds) a thumbnail was cut out of. */
export const showMoment = (request: Request, id: string): Promise<Response> =>
  answers(
    request,
    async () => {
      const at = Number(new URL(request.url).searchParams.get("at") ?? NaN);
      const bytes = Number.isInteger(at) && at >= 0 ? await inViewing(id, momentName(at * 1000)).catch(() => null) : null;
      if (!bytes) throw new NotInLibrary();
      return new Response(new Uint8Array(bytes), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
    },
    true
  );

const VERDICTS = ["kept", "discarded", null] as const;

export const changeReference = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const f = selectFields(await readJsonObject(request), [], ["verdict", "note", "study", "patterns", "showing"]);
    if (f.verdict !== undefined && !VERDICTS.some((v) => v === f.verdict)) throw refuse("a reference is kept, discarded or neither");
    const note = f.note === undefined ? undefined : words(f.note, "the note", LIMITS.note, { empty: true, lines: true });
    const texts = f.study === undefined ? {} : selectFields(Object(f.study) as Record<string, unknown>, [], STUDY_TEXTS);
    const study = Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, words(v, "what was understood", LIMITS.text)]));
    const known = new Set((await all("patterns")).map((p) => p.id));
    const { patterns } = f;
    if (patterns !== undefined && !(Array.isArray(patterns) && patterns.length <= 12 && patterns.every((p) => typeof p === "string" && known.has(p)))) throw refuse("name patterns that are in the library");
    if (f.showing !== undefined) await changeShowing(id, Object(f.showing) as Record<string, unknown>);
    const own = await changeOne("references", id, (r) => {
      if (f.verdict !== undefined) r.verdict = f.verdict as (typeof VERDICTS)[number];
      if (note !== undefined) r.note = note;
    });
    // What was understood belongs to the picture, which another reference may share.
    if (Object.keys(study).length > 0 || patterns !== undefined)
      await changeOne("references", own.sameAs ?? id, (r) => {
        if (r.study) Object.assign(r.study, study);
        if (patterns !== undefined) {
          r.patterns = [...new Set(patterns as string[])];
          delete r.drafts;
        }
        r.corrected = [...new Set([...(r.corrected ?? []), ...(r.study ? Object.keys(study) : []), ...(patterns !== undefined ? ["patterns"] : [])])];
      });
    return okResponse({ saved: true });
  });

/** What a person puts right of a thumbnail that was found in a video: that it is one, what it was shown as, and where its edges are. Its picture is then cut anew out of the same moment. */
async function changeShowing(id: string, fields: Record<string, unknown>): Promise<void> {
  const f = selectFields(fields, ["viewing", "n"], ["sure", "as", "box"]);
  const reference = (await all("references")).find((r) => r.id === id);
  const at = reference?.shown?.findIndex((s) => s.viewing === f.viewing && s.n === f.n) ?? -1;
  if (at === -1) throw new NotInLibrary();
  if (f.sure !== undefined && f.sure !== true) throw refuse("a thumbnail is confirmed, or the reference discarded");
  if (f.as !== undefined && !SHOWN_AS.some((a) => a === f.as)) throw refuse("name what it was shown as");
  const box = f.box === undefined ? null : boxFrom(f.box);
  if (f.box !== undefined && !box) throw refuse("the part of the picture must be a box in percent");
  let look: Awaited<ReturnType<typeof lookOf>> | null = null;
  if (box && reference!.kind === "shown" && at === 0) {
    const picture = await inViewing(String(f.viewing), momentName(reference!.shown![0].atUs));
    const { width = 0, height = 0 } = await sharp(picture).metadata();
    const its = await cut({ picture, size: { width, height } }, box);
    look = await lookOf(its);
    await keepPicture(id, await forKeeping(its));
  }
  await changeOne("references", id, (r) => {
    const s = r.shown![at];
    if (f.as !== undefined) s.as = f.as as typeof s.as;
    if (box) s.box = box;
    if (f.sure === true || box) s.sure = true;
    if (look) r.look = look;
  });
}

export const studyAgain = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    selectFields(await readJsonObject(request), []);
    const reference = (await all("references")).find((r) => r.id === id);
    if (!reference) throw new NotInLibrary();
    return okResponse({ source: shown(await learner().again(reference.sameAs ?? id)) }, 202);
  });

export const forgetReference = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const gone = (await all("references")).find((r) => r.id === id);
    await removeReference(id);
    // The copies kept with the video go too, and another question about it does not bring them back.
    if (gone?.kind === "shown") for (const s of gone.shown ?? []) await dropExample(s.viewing, s.n);
    await change("lessons", (items) => items.forEach((l) => l.examples.forEach((e) => e.referenceId === id && (e.referenceId = null))));
    return okResponse({ removed: true });
  });

export const changeLesson = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const f = selectFields(await readJsonObject(request), [], [...LESSON_TEXTS, "patterns"]);
    const texts = LESSON_TEXTS.filter((k) => f[k] !== undefined).map((k) => [k, words(f[k], "the lesson", LIMITS.text, { empty: k === "applies", lines: true })] as const);
    const known = new Set((await all("patterns")).map((p) => p.id));
    const { patterns } = f;
    if (patterns !== undefined && !(Array.isArray(patterns) && patterns.length <= 12 && patterns.every((p) => typeof p === "string" && known.has(p)))) throw refuse("name patterns that are in the library");
    const lesson = await changeOne("lessons", id, (l) => {
      Object.assign(l, Object.fromEntries(texts));
      if (patterns !== undefined) l.patterns = [...new Set(patterns as string[])];
      l.corrected = [...new Set([...(l.corrected ?? []), ...texts.map(([k]) => k), ...(patterns === undefined ? [] : ["patterns"])])];
    });
    return okResponse({ lesson });
  });

/** Takes a lesson away; another question about its video does not bring it back. */
export const forgetLesson = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const [gone] = await change("lessons", (items) => {
      const at = items.findIndex((l) => l.id === id);
      if (at === -1) throw new NotInLibrary();
      return items.splice(at, 1);
    });
    await dropLesson(gone.from.viewing, gone.from.n);
    return okResponse({ removed: true });
  });

export const changePattern = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const f = selectFields(await readJsonObject(request), [], [...PATTERN_TEXTS, "preference", "brand"]);
    if (f.preference !== undefined && !["preferred", "avoided", null].includes(f.preference as string | null)) throw refuse("a pattern is preferred, avoided or neither");
    const texts = PATTERN_TEXTS.filter((k) => f[k] !== undefined).map((k) => [k, patternWords(words(f[k], "the text", LIMITS.text + 200, { empty: k !== "name" && k !== "what" && k !== "family", lines: true }), k)] as const);
    const brand = f.brand === undefined ? null : selectFields(Object(f.brand) as Record<string, unknown>, ["brandId", "as"]);
    if (brand && !["prefer", "avoid", null].includes(brand.as as string | null)) throw refuse("a brand prefers a pattern, avoids it or neither");
    const its = brand && (await getBrandById(String(brand.brandId)));
    if (brand && !its) return errorResponse(404, { code: "brand_not_found", message: "This brand is not there any more." });
    // Refused here, because a brand with more could not be saved or imported any more.
    const list = brand?.as === "prefer" ? its!.thumbnails?.prefer : brand?.as === "avoid" ? its!.thumbnails?.avoid : undefined;
    if (list && list.length >= THUMBNAIL_LIMITS.patterns && !list.some((p) => p.id === id))
      return errorResponse(409, { code: "brand_full", message: `A brand can ${brand!.as} at most ${THUMBNAIL_LIMITS.patterns} patterns. Take one away first.` });
    const pattern = await changeOne("patterns", id, (p) => {
      Object.assign(p, Object.fromEntries(texts));
      if (texts.length > 0) p.corrected = [...new Set([...(p.corrected ?? []), ...texts.map(([k]) => k)])];
      if (f.preference !== undefined) p.preference = f.preference as typeof p.preference;
    });
    if (its) await updateBrandById(its.id, { thumbnails: tidy(withPattern(its.thumbnails, pattern, brand!.as as "prefer" | "avoid" | null)) });
    return okResponse({ pattern });
  });

/** Preferences without empty parts; null when nothing is set. */
function tidy(t: ReturnType<typeof withPattern>): ReturnType<typeof withPattern> | null {
  const kept = { ...(t.direction ? { direction: t.direction } : {}), ...(t.prefer?.length ? { prefer: t.prefer } : {}), ...(t.avoid?.length ? { avoid: t.avoid } : {}) };
  return Object.keys(kept).length > 0 ? kept : null;
}

/** `{ action: "write" }`, or `{ action: "merge", into }`: its references, and what brands think of it, go to the other one. */
export const developPattern = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const { action, into } = selectFields(await readJsonObject(request), ["action"], ["into"]);
    if (action === "write") {
      await atOnce(() => learner().develop(id, request.signal));
      return okResponse({ pattern: (await all("patterns")).find((p) => p.id === id) });
    }
    if (action !== "merge" || typeof into !== "string" || into === id) throw refuse("name what to do");
    const patterns = await all("patterns");
    const other = patterns.find((p) => p.id === into);
    if (!other || !patterns.some((p) => p.id === id)) throw new NotInLibrary();
    await learner().removePattern(id, into);
    for (const brand of (await listBrands()).brands) {
      const as = brand.thumbnails?.prefer?.some((p) => p.id === id) ? "prefer" : brand.thumbnails?.avoid?.some((p) => p.id === id) ? "avoid" : null;
      if (!as) continue;
      const said = [...(brand.thumbnails?.prefer ?? []), ...(brand.thumbnails?.avoid ?? [])].some((p) => p.id === into);
      const without = withPattern(brand.thumbnails, { id, name: "" }, null);
      await updateBrandById(brand.id, { thumbnails: tidy(said ? without : withPattern(without, other, as)) });
    }
    return okResponse({ pattern: other });
  });

export const forgetPattern = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    await learner().removePattern(id, null);
    return okResponse({ removed: true });
  });

/** Runs a call the person waits for, unless several are being answered. */
async function atOnce<T>(work: () => Promise<T>): Promise<T> {
  if (asking >= ASKING) throw new TooManySources();
  asking++;
  try {
    return await work();
  } finally {
    asking--;
  }
}

let caller: ThumbnailCaller | null = null;
/** For tests: what answers questions instead of Claude. */
export const answerWith = (stand: ThumbnailCaller | null): void => void (caller = stand);

export const askLibrary = (request: Request): Promise<Response> =>
  answers(request, async () => {
    const f = selectFields(await readJsonObject(request), ["request"], ["brandId"]);
    const wanted = words(f.request, "the question", LIMITS.request, { lines: true });
    const brand = typeof f.brandId === "string" ? await getBrandById(f.brandId) : null;
    const [references, patterns] = [await all("references"), await all("patterns")];
    const lessons = await all("lessons");
    if (!references.some((r) => r.study) && lessons.length === 0) return okResponse({ answer: { patterns: [], references: [], lessons: [], note: "Nothing has been studied yet." } });
    let usd = 0;
    const began = Date.now();
    const about = brand && [brand.playbook?.audience, brand.styleKeywords.join(", "), brand.thumbnails?.direction, saidOf("Prefers", brand.thumbnails?.prefer), saidOf("Avoids", brand.thumbnails?.avoid)].filter(Boolean).join(" ");
    const answer = await atOnce(() => ask(wanted, references, patterns, brand && { name: brand.name, about: about ?? "" }, caller ?? claudeThumbnailCaller(), request.signal, (cost) => void (usd += cost), lessons));
    console.info("[thumbnails] asked", { patterns: answer.patterns.length, references: answer.references.length, estimatedUsd: Math.round(usd * 1e4) / 1e4, ms: Date.now() - began });
    return okResponse({ answer });
  });
const saidOf = (what: string, list: { name: string }[] | undefined): string => (list?.length ? `${what}: ${list.map((p) => p.name).join("; ")}.` : "");

export const addTemplate = (request: Request): Promise<Response> =>
  answers(request, async () => {
    const f = selectFields(await readJsonObject(request), [], ["patternId", "brandId"]);
    const pattern = f.patternId == null ? null : (await all("patterns")).find((p) => p.id === f.patternId);
    if (pattern === undefined) throw new NotInLibrary();
    const at = new Date().toISOString();
    const template: Template = { id: newId("tpl"), ...begin(pattern, typeof f.brandId === "string" ? await getBrandById(f.brandId) : null), createdAt: at, updatedAt: at };
    await change("templates", (items) => void items.push(template));
    return okResponse({ template }, 201);
  });

export const changeTemplate = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    const read = readTemplate(selectFields(await readJsonObject(request), ["name", "colours", "font", "parts"]));
    if (typeof read === "string") throw refuse(read);
    return okResponse({ template: await changeOne("templates", id, (t) => void Object.assign(t, read)) });
  });

export const forgetTemplate = (request: Request, id: string): Promise<Response> =>
  answers(request, async () => {
    await change("templates", (items) => {
      const at = items.findIndex((t) => t.id === id);
      if (at === -1) throw new NotInLibrary();
      items.splice(at, 1);
    });
    return okResponse({ removed: true });
  });
