import type { ApiContext } from "@/lib/video/production/api/handlers";
import type { Directors } from "@/lib/video/director/controller";

/**
 * A server restart for API tests: stops the media and render runners of every
 * API context this process created and waits for them, then forgets the
 * contexts, so the next request builds fresh in-memory state over the same
 * files. What Claude works on (#622) is stopped.
 * Call it before removing a folder the runners may write into, or a job still
 * writing there makes the removal fail.
 */
export async function restartApi(): Promise<void> {
  const directors = (globalThis as { __creatorbrioDirectors?: Map<string, Directors> }).__creatorbrioDirectors;
  for (const d of directors?.values() ?? []) await d.shutdown();
  directors?.clear();
  const contexts = (globalThis as { __creatorbrioProductionApi?: Map<string, ApiContext> }).__creatorbrioProductionApi;
  for (const ctx of contexts?.values() ?? []) {
    ctx.folders.stop();
    ctx.jobs.stop();
    ctx.scenes.stop();
    ctx.understanding.stop();
    ctx.finder.stop();
    ctx.renders.stop();
    await Promise.all([ctx.folders.idle(), ctx.jobs.idle(), ctx.scenes.idle(), ctx.understanding.idle(), ctx.finder.idle(), ctx.renders.idle()]);
  }
  contexts?.clear();
}
