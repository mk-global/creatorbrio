/**
 * `GET /api/video/productions/[id]/usage` (#514): what the current revision
 * is made of, measured on the plan its export would render, and, apart from
 * the numbers, the rights its collections record. Only a person may read it.
 *
 * A revision that cannot be exported answers with the compiler's issues, as
 * the preview does. Nothing here is bought, rendered or stored, and the
 * answer holds no path.
 */
import { CollectionStore } from "../../media/collections";
import type { MediaRecord, MediaRegistry } from "../../media/registry";
import { creditsFor, type RenderCredits } from "../../render/credits";
import { RenderFailure } from "../../render/execute-types";
import type { CompileIssue, RenderPlan } from "../../render/plan";
import { usageMedia } from "../../usage/read";
import { targetsOf, usageReport } from "../../usage/report";
import type { UsageReport } from "../../usage/types";
import { compileForExport } from "./compiled";
import { authorize, run } from "./handlers";
import { failureResponse, okResponse } from "./http";

/** The rights of the collections a video uses, as its export will credit them; or why they cannot be read. */
export type UsageRights = ({ ok: true } & RenderCredits) | { ok: false; message: string };

export interface UsageView {
  productionId: string;
  revision: number;
  generation: number;
  usage: { ok: true; report: UsageReport; rights: UsageRights } | { ok: false; issues: CompileIssue[] };
}

export function getUsage(request: Request, productionId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, productionId, { human: true });
    const loaded = await ctx.store.load(productionId);
    if (loaded.status !== "ok") return failureResponse(loaded);
    const production = loaded.state.history.current;
    const answer = (usage: UsageView["usage"]) => okResponse({ productionId, revision: production.revision, generation: loaded.state.generation, usage } satisfies UsageView);

    const { compiled, media: records, narration } = await compileForExport(ctx, production);
    if (!compiled.ok) return answer({ ok: false, issues: compiled.issues });
    const media = await usageMedia(ctx.media, compiled.plan, production, records, narration);
    return answer({ ok: true, report: usageReport(compiled.plan, media, targetsOf(production, media)), rights: await rightsOf(ctx.media, compiled.plan, records) });
  });
}

async function rightsOf(registry: MediaRegistry, plan: RenderPlan, records: ReadonlyMap<string, MediaRecord>): Promise<UsageRights> {
  const store = new CollectionStore(registry);
  try {
    return { ok: true, ...(await creditsFor(plan, records, (id) => store.read(id))) };
  } catch (error) {
    // The numbers stand without them, and the export itself refuses to publish without its credits.
    if (!(error instanceof RenderFailure)) throw error;
    return { ok: false, message: error.message };
  }
}
