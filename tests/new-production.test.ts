/**
 * The Studio's new production (#150) is admitted as it is, so creating one
 * from the page can never be refused for its shape, and each call returns a
 * document that shares nothing with another. And the target a length asked
 * for gives a video (#558).
 */
import { describe, expect, it } from "vitest";

import { admitProduction } from "@/lib/video/production/admit";
import { aimedSeconds, durationRange, leastRangeWidth, NEW_PRODUCTION_FORMATS, newAutopilotProduction, newEditProduction, rangeProblem, STUDIO_TRACKS, targetForDuration, YOUTUBE_LONGEST_SECONDS } from "@/lib/video/production/new-production";

const input = { id: "studio-1", name: "My reel", at: "2026-11-06T09:00:00.000Z" };

describe("a new Edit Studio production", () => {
  it("is admitted, at revision 0, as an Instagram Reel with the Studio's tracks bottom to top", () => {
    const doc = newEditProduction(input);
    const admitted = admitProduction(doc);
    expect(admitted.ok ? [] : admitted.issues).toEqual([]);
    expect(doc).toMatchObject({ id: "studio-1", name: "My reel", revision: 0, workflow: "footage", stage: "assembly", createdAt: input.at, updatedAt: input.at });
    expect(doc.format).toEqual({ width: 1080, height: 1920, fps: 30, maxDurationMs: 90_000, platform: "instagram-reel" });
    expect(doc.timeline.tracks.map((t) => t.id)).toEqual([STUDIO_TRACKS.footage, STUDIO_TRACKS.images, STUDIO_TRACKS.music, STUDIO_TRACKS.titles, STUDIO_TRACKS.captions]);
  });

  it("returns a fresh document every time", () => {
    const a = newEditProduction(input);
    const b = newEditProduction(input);
    expect(a).toEqual(b);
    expect(a.format).not.toBe(a.deliverables[0].format);
    a.timeline.tracks[0].clips.push({} as never);
    expect(b.timeline.tracks[0].clips).toEqual([]);
  });
});

describe("the length a video is asked for (#558)", () => {
  const FORMATS = ["instagram-reel", "youtube"] as const;
  const made = (over: Partial<Parameters<typeof newAutopilotProduction>[0]>) => {
    const doc = newAutopilotProduction({ ...input, instruction: "Explain sleep", ...over });
    const admitted = admitProduction(doc);
    expect(admitted.ok ? [] : admitted.issues).toEqual([]);
    return doc.brief.targetDurationMs;
  };

  it("offers a Reel up to its export limit and a YouTube video up to the one ceiling, inside what it exports", () => {
    expect(durationRange("instagram-reel")).toEqual({ min: 15, max: 90 });
    expect(durationRange("youtube")).toEqual({ min: 30, max: YOUTUBE_LONGEST_SECONDS });
    for (const format of FORMATS) expect(durationRange(format).max * 1000).toBeLessThanOrEqual(NEW_PRODUCTION_FORMATS[format].format.maxDurationMs);
  });

  it("spreads a length 15% either way inside the format's range", () => {
    expect(made({ format: "youtube", durationSeconds: 600 })).toEqual({ min: 510_000, max: 690_000 });
    expect(made({ format: "youtube", durationSeconds: 1_800 })).toEqual({ min: 1_530_000, max: 1_800_000 });
    expect(made({ format: "youtube", durationSeconds: 180 })).toEqual({ min: 153_000, max: 207_000 });
    expect(made({ format: "instagram-reel", durationSeconds: 90 })).toEqual({ min: 77_000, max: 90_000 });
  });

  it("takes a range in place of the spread, and keeps the format's own target when no length is asked for", () => {
    expect(made({ format: "youtube", durationSeconds: 300, durationRange: { min: 240, max: 420 } })).toEqual({ min: 240_000, max: 420_000 });
    expect(made({ format: "youtube" })).toEqual({ min: 30_000, max: 600_000 });
    expect(made({})).toEqual({ min: 15_000, max: 90_000 });
    expect([aimedSeconds(300, null), aimedSeconds(300, { min: 240, max: 420 })]).toEqual([300, 330]);
  });

  it("refuses a range outside the format, not around the length, or too narrow, and never the usual spread of any length", () => {
    expect(rangeProblem("youtube", 300, { min: 29, max: 400 })).toBe("format");
    expect(rangeProblem("youtube", 1_800, { min: 1_500, max: 1_801 })).toBe("format");
    expect(rangeProblem("youtube", 300, { min: 301, max: 400 })).toBe("length");
    expect(rangeProblem("youtube", 300, { min: 200, max: 299 })).toBe("length");
    expect(rangeProblem("youtube", 300, { min: 280, max: 324 })).toBe("narrow");
    expect(rangeProblem("youtube", 300, { min: 280, max: 325 })).toBeNull();
    expect(leastRangeWidth(300)).toBe(45);
    // At the ceiling all the room is below the length, and the least is what the usual spread leaves there.
    expect(leastRangeWidth(600)).toBe(90);
    expect(rangeProblem("youtube", 600, { min: 510, max: 600 })).toBeNull();
    expect(rangeProblem("youtube", 600, { min: 511, max: 600 })).toBe("narrow");
    expect(rangeProblem("youtube", 590, { min: 512, max: 600 })).toBeNull();
    expect(rangeProblem("youtube", 590, { min: 513, max: 600 })).toBe("narrow");
    for (const format of FORMATS) {
      const ask = durationRange(format);
      for (let seconds = ask.min; seconds <= ask.max; seconds++) {
        const usual = targetForDuration(format, seconds);
        expect(rangeProblem(format, seconds, { min: usual.min / 1000, max: usual.max / 1000 }), `${format} ${seconds}`).toBeNull();
      }
    }
  });
});
