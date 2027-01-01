/**
 * A production compiled as its export would be, for the routes that show or
 * queue it (#150, #144, #514): the same registry records, narration words,
 * catalog and profile, so none of them can describe a different video.
 */
import type { Production } from "@/types/production";
import { DEFAULT_CATALOG } from "../../capabilities/catalog";
import type { MediaRecord } from "../../media/registry";
import { takeWordsOf } from "../../narration/transcripts";
import { filmHandles } from "../../picture/handles";
import { compile } from "../../render/compile";
import type { CompileResult } from "../../render/plan";
import { profileFor, type ExportProfile } from "../../render/profile";
import type { TakeWords } from "../narration";
import type { ApiContext } from "./handlers";

export interface CompiledForExport {
  compiled: CompileResult;
  media: ReadonlyMap<string, MediaRecord>;
  narration: TakeWords;
}

/** Without a stated profile, the one the production's canvas is exported with (#282). */
export async function compileForExport(ctx: Pick<ApiContext, "media" | "store">, production: Production, profile: ExportProfile = profileFor(production.format)): Promise<CompiledForExport> {
  const media = new Map((await ctx.media.list()).map((record) => [record.mediaId, record]));
  const narration = await takeWordsOf(ctx.store.root, production);
  return { compiled: compile(production, media, { profile, catalog: DEFAULT_CATALOG, narration, handles: await filmHandles(production, media, ctx.media) }), media, narration };
}
