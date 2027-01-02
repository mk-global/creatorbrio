/**
 * A draft of a video (#603): the export's plan drawn at a third of the size.
 * What must hold is that it shows the same things at the same times, and that
 * nothing which knows of exports ever takes it for one.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { draftPlan, draftProfile } from "@/lib/video/render/draft";
import { RenderJobs } from "@/lib/video/render/jobs";
import { coverPlacement, framingWindows } from "@/lib/video/render/placement";
import { PLAN_VERSION, type RenderPlan, type VideoLayer } from "@/lib/video/render/plan";
import { YOUTUBE_PROFILE } from "@/lib/video/render/profile";
import { fakePipeline } from "./helpers/render-fixtures";
import { footageProduction } from "./helpers/production-fixtures";

const layer = (over: Partial<VideoLayer>): VideoLayer => ({ clipId: "c", trackId: "t", trackIndex: 0, kind: "video", mediaId: "m", startFrame: 0, durationFrames: 30, placement: { scaledWidth: 1920, scaledHeight: 1080, offsetX: 0, offsetY: 0 }, ...over });
const planOf = (canvas: { width: number; height: number }, video: VideoLayer[]): RenderPlan => ({ version: PLAN_VERSION, productionId: "p", revision: 1, profile: "youtube", canvas: { ...canvas, fps: 30 }, durationFrames: 30, video, audio: [], graphics: [], captions: [], inputs: [], loudness: { targetLufs: -14 } });

describe("a draft's plan", () => {
  it("is the export's at a third of the size, with every layer still covering the canvas", () => {
    for (const canvas of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 1080, height: 1350 }, { width: 1080, height: 1080 }]) {
      for (const display of [{ width: 1920, height: 1080 }, { width: 1918, height: 802 }, { width: 720, height: 577 }, { width: 333, height: 1000 }]) {
        const placement = coverPlacement(display, canvas);
        const framing = framingWindows([{ frame: 0, value: { x: 0, y: 0, ...display } }, { frame: 29, value: { x: display.width / 2, y: display.height / 2, width: display.width / 2, height: display.height / 2 }, ease: "ease-out" }], display, canvas, placement);
        if (!Array.isArray(framing)) throw new Error(framing.problem);
        const plan = planOf(canvas, [layer({ placement, kind: "still", framing })]);
        const small = draftPlan(plan);
        const at = small.canvas;
        expect([at.width, at.height, at.fps]).toEqual([canvas.width / 3, canvas.height / 3, 30]);
        const p = small.video[0].placement;
        expect(Object.values(p).every(Number.isInteger)).toBe(true);
        expect(p.offsetX >= 0 && p.offsetY >= 0 && p.offsetX + at.width <= p.scaledWidth && p.offsetY + at.height <= p.scaledHeight).toBe(true);
        small.video[0].framing!.forEach((w, i) => {
          expect([w.frame, w.ease]).toEqual([framing[i].frame, framing[i].ease]);
          expect(w.width / w.height).toBeCloseTo(canvas.width / canvas.height, 6);
          expect(w.x >= 0 && w.y >= 0 && w.x + w.width <= p.scaledWidth + 1e-6 && w.y + w.height <= p.scaledHeight + 1e-6).toBe(true);
          expect(Math.abs(w.x - framing[i].x / 3)).toBeLessThan(1);
        });
        // Everything but the size is the export's own.
        expect({ ...small, canvas: plan.canvas, video: plan.video }).toEqual(plan);
      }
    }
  });

  it("is encoded quickly, with the export's own sound", () => {
    const draft = draftProfile(YOUTUBE_PROFILE);
    expect([draft.video.preset, YOUTUBE_PROFILE.video.preset]).toEqual(["veryfast", "medium"]);
    expect([draft.audio, draft.loudness, draft.id]).toEqual([YOUTUBE_PROFILE.audio, YOUTUBE_PROFILE.loudness, "youtube"]);
    // Only one asked for so is mixed to the same loudness and not refused for missing it (#622).
    const any = draftProfile(YOUTUBE_PROFILE, true);
    expect([any.audio, any.loudness, any.video]).toEqual([YOUTUBE_PROFILE.audio, { ...YOUTUBE_PROFILE.loudness, toleranceLu: 100 }, draft.video]);
  });
});

describe("a draft among the renders", () => {
  let root: string;
  beforeEach(async () => void (root = await mkdtemp(path.join(tmpdir(), "cb-draft-"))));
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("never answers for an export of the same document, nor an export for a draft", async () => {
    const jobs = new RenderJobs({ root, pipeline: fakePipeline(), log: () => {} });
    const production = footageProduction();
    const draft = await jobs.request(production, "instagram", true);
    const video = await jobs.request(production, "instagram");
    const again = await jobs.request(production, "instagram", true);
    expect([draft.created, video.created, again.created]).toEqual([true, true, false]);
    expect([draft.job.draft, video.job.draft, again.job.renderId]).toEqual([true, undefined, draft.job.renderId]);
    await expect.poll(async () => (await jobs.list(production.id)).map((j) => j.state)).toEqual(["succeeded", "succeeded"]);
    expect((await jobs.finished(production, "instagram"))?.renderId).toBe(video.job.renderId);
    expect((await jobs.finished(production, "instagram", true))?.renderId).toBe(draft.job.renderId);
    expect((await jobs.readRequest(production.id, draft.job.renderId))?.draft).toBe(true);
    jobs.stop();
  });
});
