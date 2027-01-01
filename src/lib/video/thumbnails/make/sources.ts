/**
 * What a project's video already is to CreatorBrio (#614): a finished
 * production's script and rendered picture, a video on this computer and what
 * is said in it, or the watched moments of a collection. What is known is
 * read, never worked out again; nothing here changes a production or a media.
 */
import path from "node:path";
import sharp from "sharp";

import { apiContext } from "@/lib/video/production/api/handlers";
import { collectionMedia } from "@/lib/video/library/understanding/api";
import { FindFailed } from "@/lib/video/library/understanding/find";
import { speechUnready, transcribeSpeech } from "@/lib/video/library/speech";
import { sheetOf } from "@/lib/video/motion/document";
import { CollectionStore } from "@/lib/video/media/collections";
import { probeFile } from "@/lib/video/media/facts";
import { ImportFailure } from "@/lib/video/media/registry";
import { compileForExport, type CompiledForExport } from "@/lib/video/production/api/compiled";
import type { RenderPlan } from "@/lib/video/render/plan";
import { loadPictures } from "@/lib/video/render/pictures";
import type { Production } from "@/types/production";
import { ThumbnailFailure } from "../claude";
import { lessonLine, lessonsFor } from "../lessons";
import { all } from "../store";
import type { Film } from "./pictures";
import type { Asset } from "./project";
import { readBytes, type StoredProject } from "./store";

export interface FoundPicture {
  bytes: Buffer;
  name: string;
  mediaId: string;
  atUs: number;
}
export interface Sources {
  film: Film | null;
  /** What the video says, once it is asked for. */
  words(signal: AbortSignal): Promise<string>;
  /** The collection moments can be looked for in, by name. */
  finds: string | null;
  find(words: string, signal: AbortSignal, spent: (usd: number) => void): Promise<FoundPicture | undefined>;
  /** What presenters teach that fits these patterns and words, as lines. */
  lessons(patternIds: readonly string[], words: string): Promise<string[]>;
  /** What the person should know of how it was read. */
  notes: string[];
  /** Why no new moment of the video can be had just now, in words for the person. */
  away?: string;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function sourcesOf(project: StoredProject): Promise<Sources> {
  const ctx = apiContext();
  const { brief } = project;
  const sources: Sources = { film: null, words: async () => brief.script, finds: null, find: async () => undefined, lessons: async (ids, words) => lessonsFor(await all("lessons"), ids, words).map(lessonLine), notes: [] };
  let collectionId = brief.collectionId;
  /** A video that was moved, or whose drive or record cannot be read, costs its moments and never the work. */
  const without = (why: string) => {
    sources.away = why;
    sources.notes.push(why);
  };
  if (brief.productionId) {
    try {
      const loaded = await ctx.store.load(brief.productionId);
      if (loaded.status !== "ok") throw new Error(loaded.status);
      const production = loaded.state.history.current;
      // The collection its footage is from: a moment the video does not show may say it better.
      for (const { mediaId } of production.media) collectionId ??= (await ctx.media.get(mediaId))?.collection?.id ?? null;
      sources.words = async () => brief.script || wordsOf(production);
      sources.film = await finished(production);
      if (!sources.film) sources.notes.push("The video has not been rendered yet, so none of its pictures could be used.");
    } catch {
      without("The production could not be read, so no new moments of its video can be used.");
    }
  } else if (project.videoPath) {
    try {
      const { path: file, name, facts } = await ctx.media.inspectVideo(project.videoPath);
      sources.film = { path: file, name, durationUs: facts.durationUs!, video: facts.video! };
      sources.words = async (signal) => {
        if (brief.script) return brief.script;
        if (!facts.audio) return "";
        if (await speechUnready()) {
          sources.notes.push("What is said in the video was not heard, because speech recognition is not set up. Paste its script to help.");
          return "";
        }
        const heard = await transcribeSpeech(file, "thumbnail", facts.durationUs!, "thumbnail", signal).catch((error: unknown) => {
          if (signal.aborted) throw error;
          return null;
        });
        if (!heard) sources.notes.push("What is said in the video could not be heard. Paste its script to help.");
        return heard?.transcript.words.map((w) => w.text).join(" ") ?? "";
      };
    } catch (error) {
      const moved = error instanceof ImportFailure && (error.code === "not_found" || error.code === "not_a_file");
      without(moved ? "The video is not where it was, so no new moments of it can be used." : "The video cannot be read just now, so no new moments of it can be used.");
    }
  }
  if (collectionId) {
    const id = collectionId;
    const collection = await new CollectionStore(ctx.media).get(id).catch(() => null);
    if (!collection) sources.notes.push("The collection could not be read, so no moments were looked for in it.");
    else {
      sources.finds = collection.title;
      sources.find = async (words, signal, spent) => {
        const answer = await ctx.finder.find(words, await collectionMedia(ctx, id)).catch((error: unknown) => {
          if (error instanceof FindFailed) throw new ThumbnailFailure("unusable", "Moments could not be looked for just now.");
          throw error;
        });
        if (!answer.kept) spent(answer.costUsd);
        const videos = new Map((await ctx.finder.watched([...new Set(answer.found.map((f) => f.mediaId))])).map((u) => [u.mediaId, u]));
        for (const f of answer.found.slice(0, 4)) {
          const moment = videos.get(f.mediaId)?.moments.find((m) => m.id === f.momentIds[0]);
          const record = await ctx.media.get(f.mediaId);
          const atUs = moment?.pictures[(f.picture ?? 1) - 1]?.atUs;
          if (!record || atUs === undefined) continue;
          const [picture] = await loadPictures(ctx.media, new Map([[f.mediaId, record]]), [{ mediaId: f.mediaId, frameUs: atUs }], "export", signal).catch(() => []);
          if (picture) return { bytes: picture.bytes, name: path.parse(record.originalName).name, mediaId: f.mediaId, atUs };
        }
        return undefined;
      };
    }
  }
  return sources;
}

/** What a production's video says, line by line, with its question and its film's own lines. */
export function wordsOf(production: Production): string {
  const objective = production.brief.objective;
  const plan = production.storyboard?.structure?.plan;
  const lines = production.script?.sections.flatMap((s) => s.lines.map((l) => (l.speaker === "narrator" ? l.text : `"${l.text}"`))) ?? [];
  return [`"${production.name}"`, objective && "value" in objective ? `Made to: ${String(objective.value)}` : "", plan ? `Its question: ${plan.question}` : "", lines.join("\n")].filter(Boolean).join("\n\n");
}

/** The production's newest finished video, and behind each of its moments the footage it was cut from, while that can be reached. */
async function finished(production: Production): Promise<Film | null> {
  const ctx = apiContext();
  for (const job of await ctx.renders.list(production.id)) {
    if (job.state !== "succeeded") continue;
    const request = await ctx.renders.readRequest(production.id, job.renderId);
    if (!request || request.draft) continue;
    const file = ctx.renders.filePath(production.id, job.renderId, "video.mp4");
    const facts = await probeFile(file).catch(() => null);
    if (!facts?.video || !facts.durationUs) continue;
    let behind: { plan: RenderPlan | null; media: CompiledForExport["media"] } | undefined;
    const film: Film = {
      path: file,
      name: production.name,
      durationUs: facts.durationUs,
      video: facts.video,
      clean: async (atUs, signal) => {
        if (!behind) {
          const { compiled, media } = await compileForExport(ctx, request.production);
          behind = { plan: compiled.ok ? compiled.plan : null, media };
        }
        const { plan, media: records } = behind;
        if (!plan) return null;
        const frame = Math.floor((atUs * plan.canvas.fps) / 1e6);
        const layer = plan.video.filter((v) => v.startFrame <= frame && frame < v.startFrame + v.durationFrames).at(-1);
        const record = layer && records.get(layer.mediaId);
        if (!record || record.kind !== "video" || layer.sourceInUs === undefined) return null;
        const frameUs = layer.kind === "still" ? layer.sourceInUs : layer.sourceInUs + Math.round(((frame - layer.startFrame) * 1e6) / plan.canvas.fps);
        const [picture] = await loadPictures(ctx.media, records, [{ mediaId: layer.mediaId, frameUs }], "export", signal);
        return picture ? { bytes: picture.bytes, mediaId: layer.mediaId, frameUs } : null;
      },
    };
    return film;
  }
  return null;
}

/** The pictures the person gave on one sheet, numbered as the ideas name them. */
export async function givenSheet(assets: readonly Asset[]): Promise<Buffer> {
  const [width, height] = [384, 288];
  const cells = await Promise.all(assets.map(async (a, i) => ({ label: `A${i + 1}   ${a.name.replace(/[<>&"']/g, " ").slice(0, 34)}`, picture: await sharp((await readBytes(a.id)).bytes).flatten({ background: "#8f9499" }).resize(width, height, { fit: "contain", background: "#8f9499" }).jpeg({ quality: 85 }).toBuffer() })));
  return sheetOf(cells, { columns: Math.min(4, Math.max(1, assets.length)), width, height }).jpeg({ quality: 84 }).toBuffer();
}
