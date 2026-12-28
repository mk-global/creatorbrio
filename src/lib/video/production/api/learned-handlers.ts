/**
 * `GET /api/brands/[id]/graphics` (#531): what a brand's videos teach about
 * its motion graphics (`motion/learned.ts`), for a person only; and the same
 * for a video that is started. The videos are read here and at a start, and
 * nowhere else.
 */
import { getBrandById } from "@/lib/brand";
import { learnedGraphics } from "@/lib/video/motion/learned";
import type { LibraryGraphic } from "@/lib/video/motion/library-types";
import { libraryGraphics } from "@/lib/video/motion/store";
import type { LearnedPreference } from "@/types/playbook";
import type { Production } from "@/types/production";
import { authorize, run, type ApiContext } from "./handlers";
import { errorResponse, okResponse } from "./http";

/** How long reading the videos may take: a start waits for it. What was read stays in the store's memory, so the next reading goes further. */
const READ_MS = 4_000;

/**
 * What the brand's videos teach; null when they cannot be read, or not in
 * time. It never throws, and a production that cannot be read only teaches
 * nothing. Of each it reads the current document and no history.
 */
export async function learnedFor(ctx: ApiContext, brandId: string, library: () => Promise<LibraryGraphic[]> = async () => []): Promise<LearnedPreference[] | null> {
  let late = false;
  let timer: NodeJS.Timeout | undefined;
  const read = async (): Promise<LearnedPreference[] | null> => {
    const listed = await ctx.store.list();
    if (listed.status !== "ok") return null;
    const videos: Production[] = [];
    for (const { productionId, status } of listed.productions) {
      if (late) return null;
      const newest = status === "ok" ? await ctx.store.journal(productionId, { maxRecords: 1 }) : null;
      const video = newest?.status === "ok" ? newest.entries[0]?.document : undefined;
      if (video?.brandId === brandId) videos.push(video);
    }
    const graphics = await library().catch(() => []);
    return learnedGraphics(videos, graphics.filter((g) => g.brandId === null || g.brandId === brandId));
  };
  const enough = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), READ_MS);
  });
  const learned = await Promise.race([read(), enough]).catch(() => null);
  late = true;
  clearTimeout(timer);
  if (learned === null) console.error("[video motion] learned_unreadable", { brandId });
  return learned;
}

export function readLearnedGraphics(request: Request, brandId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    if (!(await getBrandById(brandId))) return errorResponse(404, { code: "brand_not_found", message: "no brand with this id" });
    const learned = await learnedFor(ctx, brandId, libraryGraphics);
    return learned ? okResponse({ learned }) : errorResponse(503, { code: "videos_unreadable", message: "your videos could not be read now; try again in a moment" });
  });
}
