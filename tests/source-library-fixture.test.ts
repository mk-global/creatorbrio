/**
 * The fixture source library (C1 of #398, #403): its analysis keeps the
 * contract's guarantees for transcripts, shots and scenes, its collections
 * carry the two uses, and, where FFmpeg is installed, the clip it renders is
 * the clip it describes, keyed to its own hash.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { probeFile } from "@/lib/video/media/facts";
import type { MediaAnalysis } from "@/types/source-library";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { buildFixtureClip, FIXTURE_CLIP, FIXTURE_COLLECTIONS, FIXTURE_MEDIA, FIXTURE_SPEAKERS, fixtureSnapshot } from "./helpers/source-library-fixture";

const analysisOf = (mediaId: string): MediaAnalysis => fixtureSnapshot().analyses.find((a) => a.mediaId === mediaId)!;

describe("the fixture library", () => {
  it("keeps every sentence inside one shot and names who says it", () => {
    const a = analysisOf(FIXTURE_MEDIA.clip);
    for (const u of a.transcript.utterances) {
      const words = u.wordIds.map((id) => a.transcript.words.find((w) => w.id === id)!);
      const shot = a.shots.find((s) => s.startUs <= words[0].startUs && words[0].startUs < s.endUs)!;
      expect(words[words.length - 1].endUs, u.id).toBeLessThanOrEqual(shot.endUs);
    }
    expect(FIXTURE_SPEAKERS).toHaveLength(a.transcript.utterances.length);
    expect(a.transcript.words.length).toBeGreaterThan(40);
  });

  it("keeps the contract's guarantees for transcripts, shots and scenes", () => {
    for (const a of fixtureSnapshot().analyses) {
      const words = a.transcript.words;
      expect(new Set(words.map((w) => w.id)).size, a.mediaId).toBe(words.length);
      expect(words.every((w, i) => (i === 0 || w.startUs >= words[i - 1].startUs) && w.endUs >= w.startUs && w.endUs <= a.durationUs)).toBe(true);
      expect(words.every((w) => w.text.length > 0 && !/\s/u.test(w.text))).toBe(true);
      // Each utterance is a run of consecutive words, and no word is in two.
      const position = new Map(words.map((w, i) => [w.id, i]));
      const sentenced = a.transcript.utterances.flatMap((u) => u.wordIds.map((id) => position.get(id)!));
      expect(sentenced).toEqual(sentenced.map((_, i) => sentenced[0] + i));
      // Shots tile the media; each scene runs from its first shot's start to its last shot's end.
      a.shots.forEach((s, i) => expect(s.startUs, s.id).toBe(i === 0 ? 0 : a.shots[i - 1].endUs));
      expect(a.shots[a.shots.length - 1].endUs).toBe(a.durationUs);
      for (const scene of a.scenes) {
        const own = scene.shotIds.map((id) => a.shots.find((s) => s.id === id)!);
        expect([own[0].startUs, own[own.length - 1].endUs], scene.id).toEqual([scene.startUs, scene.endUs]);
      }
    }
  });

  it("has a publishable and an internal-only collection, each media in exactly one", () => {
    const { collections, analyses } = fixtureSnapshot();
    expect(collections.map((c) => c.id).sort()).toEqual([FIXTURE_COLLECTIONS.internal, FIXTURE_COLLECTIONS.shorts]);
    const shorts = collections.find((c) => c.id === FIXTURE_COLLECTIONS.shorts)!;
    const internal = collections.find((c) => c.id === FIXTURE_COLLECTIONS.internal)!;
    expect(shorts).toMatchObject({ mediaIds: [FIXTURE_MEDIA.clip], rights: { basis: "open-licence", use: "publishable", decidedBy: "person" } });
    expect(internal).toMatchObject({ mediaIds: [FIXTURE_MEDIA.internal], rights: { use: "internal-only" } });
    expect(internal.rights.note).toBeTruthy();
    for (const c of collections) expect(c.rights.credits.length, c.id).toBeGreaterThan(0);
    expect(analyses.map((a) => a.mediaId).sort()).toEqual([FIXTURE_MEDIA.clip, FIXTURE_MEDIA.internal].sort());
    expect(analysisOf(FIXTURE_MEDIA.internal)).toMatchObject({ scenes: [], transcriptOrigin: "speech-recognition", analysers: { scenes: null } });
  });
});

describe.skipIf(FFMPEG_MISSING)(`the rendered fixture clip${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  let work: string | null = null;
  afterAll(async () => {
    if (work) await rm(work, { recursive: true, force: true });
  });

  it("is the clip the analysis describes, keyed to its own hash", async () => {
    work = await realpath(await mkdtemp(path.join(tmpdir(), "cb-source-library-")));
    const built = await buildFixtureClip(work);
    expect(built.mediaId).toBe(createHash("sha256").update(await readFile(built.file)).digest("hex"));
    const facts = await probeFile(built.file);
    expect(facts.kind).toBe("video");
    expect(facts.video).toMatchObject({ width: FIXTURE_CLIP.width, height: FIXTURE_CLIP.height });
    const durationUs = FIXTURE_CLIP.shots * FIXTURE_CLIP.shotSeconds * 1_000_000;
    expect(Math.abs((facts.durationUs ?? 0) - durationUs)).toBeLessThan(100_000);
    expect(built.snapshot.collections.find((c) => c.id === FIXTURE_COLLECTIONS.shorts)?.mediaIds).toEqual([built.mediaId]);
    expect(built.snapshot.analyses.find((a) => a.mediaId === built.mediaId)?.transcript.mediaId).toBe(built.mediaId);
  });
});
