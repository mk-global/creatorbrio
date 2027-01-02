/**
 * The video as a file, for Claude to look at (#622): a small quick draft of
 * all of it or of one stretch, or the finished export, made by the render
 * jobs every export uses. The same video is never rendered twice.
 */
import { compileForExport } from "@/lib/video/production/api/compiled";
import { applyChangeSet, type ProductionOp } from "@/lib/video/production/changes";
import type { RenderJob } from "@/lib/video/render/render-record";
import type { Production } from "@/types/production";
import { clipsOf } from "./describe";
import type { Desk } from "./desk";
import { ToolRefusal } from "@/lib/claude-session/read";

const POLL_MS = 400;

/** The video from one frame to another as a video of its own, made in memory by the engine's own cuts. */
export function excerptOf(doc: Production, from: number, to: number): Production {
  const ops: ProductionOp[] = [];
  for (const { clip } of clipsOf(doc)) {
    const end = clip.start + clip.duration;
    if (end <= from || clip.start >= to) {
      ops.push({ op: "removeClip", clipId: clip.id, ripple: false });
      continue;
    }
    if (end > to) ops.push({ op: "trimClip", clipId: clip.id, edge: "out", toFrame: to });
    if (clip.start < from) ops.push({ op: "trimClip", clipId: clip.id, edge: "in", toFrame: from });
    if (from > 0) ops.push({ op: "moveClip", clipId: clip.id, start: Math.max(clip.start, from) - from });
  }
  if (ops.length === 0) return doc;
  const cut = applyChangeSet(doc, { id: "excerpt", baseRevision: doc.revision, at: doc.updatedAt, by: "user", summary: "A stretch to look at", ops });
  if (cut.status !== "applied") throw new ToolRefusal("This stretch cannot be rendered by itself. Render the whole video.");
  return cut.production;
}

export interface Rendered {
  renderId: string;
  file: string;
}

/** The finished file of exactly this video, when there is one: the export, else its draft. */
export async function renderedFile(desk: Desk, doc: Production): Promise<(Rendered & { draft: boolean }) | null> {
  const { service } = desk.deps;
  const job = (await service.finishedRender(doc, false)) ?? (await service.finishedRender(doc, true));
  return job ? { renderId: job.renderId, file: service.renderFile(doc.id, job.renderId, "video.mp4"), draft: job.draft === true } : null;
}

/** Renders the video and waits for it. */
export async function render(desk: Desk, doc: Production, draft: boolean): Promise<Rendered> {
  const { service } = desk.deps;
  if (clipsOf(doc).length === 0) throw new ToolRefusal("There is nothing in the video yet.");
  const done = (job: RenderJob): Rendered => ({ renderId: job.renderId, file: service.renderFile(doc.id, job.renderId, "video.mp4") });
  const there = await service.finishedRender(doc, draft);
  if (there) return done(there);
  const { compiled } = await compileForExport(desk.deps, doc);
  if (!compiled.ok) throw new ToolRefusal(`It cannot be rendered: ${compiled.issues.slice(0, 10).map((i) => `${i.clipId ? `${i.clipId}: ` : ""}${i.message}`).join("; ")}.`);
  const { job: asked, created } = await service.requestRender(doc, draft, draft);
  for (;;) {
    const job = await service.readRender(doc.id, asked.renderId);
    if (!job) throw new ToolRefusal("The render is not there any more. Ask for it again.");
    if (job.state === "succeeded") return done(job);
    if (job.state === "failed") {
      const loud = job.failure?.message.includes("integrated_loudness") ? " As a whole it could not be brought to the loudness of a finished video: single loud moments stand over much that is quiet. Bring them closer together; watch says where they are." : "";
      throw new ToolRefusal(`The render failed: ${job.failure?.message ?? "no reason was given"}.${loud}`);
    }
    if (job.state === "cancelled") throw new ToolRefusal("The render was cancelled.");
    if (desk.signal.aborted) {
      // One a person asked for too is theirs to stop.
      if (created && !service.renderAskedAgain(asked.renderId)) await service.cancelRender(doc.id, asked.renderId).catch(() => undefined);
      throw new ToolRefusal("The work was stopped.");
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
