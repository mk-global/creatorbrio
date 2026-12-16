/**
 * A fixture source library (C1 of #398, #403): an authored analysis of a
 * short synthetic clip, so the library's consumers build and test against the
 * contract with no whisper.cpp, no model and no real film.
 *
 * - `fixtureSnapshot()` is the analysis alone, keyed to a fixed media id that
 *   is not the hash of any file: enough for research, search and quotes.
 * - `buildFixtureClip(dir)` renders the clip it describes with FFmpeg (six
 *   hard-cut colour shots of 4 s under a 440 Hz tone, 640x360 at 24 fps) and
 *   returns the snapshot keyed to the clip's real SHA-256, for tests that also
 *   need the media; `FFMPEG_MISSING` names why such tests skip.
 *
 * Everything here is synthetic: two invented characters, Mara and Theo, and a
 * second, internal-only collection that stands for material whose terms forbid
 * publishing what is made from it.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { toolPath } from "@/lib/video/media/tools";
import type { Transcript, TranscriptWord } from "@/types/production";
import type { LibrarySnapshot, MediaAnalysis, SceneSummary, Shot, SourceCollection } from "@/types/source-library";

const run = promisify(execFile);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** The fixed media ids of the analysis-only fixture. */
export const FIXTURE_MEDIA = {
  clip: sha("creatorbrio source library fixture: clip"),
  internal: sha("creatorbrio source library fixture: internal"),
} as const;
export const FIXTURE_COLLECTIONS = { shorts: "fixture-shorts", internal: "fixture-internal" } as const;

export const FIXTURE_CLIP = { width: 640, height: 360, fps: 24, shotSeconds: 4, shots: 6 } as const;
const CLIP_US = FIXTURE_CLIP.shotSeconds * FIXTURE_CLIP.shots * 1_000_000;
const SHOT_COLOURS = ["0x1f3b4d", "0x8c2f39", "0x2e6f40", "0x6b4c9a", "0xb5651d", "0x2a4d69"];

/**
 * The dialogue, one sentence per entry: who says it (for the reader only:
 * subtitles carry no speaker), when it starts, and its words with their
 * lengths in milliseconds. Sentences sit inside shots, as cut dialogue does.
 */
const SENTENCES: Array<{ who: "Mara" | "Theo"; atMs: number; words: Array<[string, number]> }> = [
  { who: "Mara", atMs: 100, words: [["The", 180], ["signal", 380], ["came", 260], ["back", 260], ["at", 120], ["dawn.", 420]] },
  { who: "Theo", atMs: 2_000, words: [["Then", 220], ["someone", 360], ["is", 140], ["still", 300], ["out", 220], ["there.", 380]] },
  { who: "Mara", atMs: 4_500, words: [["We", 160], ["didn’t", 300], ["build", 260], ["this", 220], ["to", 120], ["listen", 320], ["alone.", 420]] },
  { who: "Theo", atMs: 8_300, words: [["Twenty-one", 620], ["days", 300], ["without", 320], ["a", 80], ["word", 300], ["—", 60], ["and", 140], ["now", 240], ["this?", 400]] },
  { who: "Mara", atMs: 12_400, words: [["Open", 280], ["the", 120], ["door,", 360], ["Theo.", 420]] },
  { who: "Theo", atMs: 16_400, words: [["If", 140], ["we", 140], ["open", 280], ["it,", 220], ["we", 140], ["can’t", 300], ["close", 300], ["it", 120], ["again.", 440]] },
  { who: "Mara", atMs: 20_300, words: [["Then", 220], ["we", 140], ["don’t", 280], ["close", 300], ["it.", 360]] },
];
/** A short pause between words, in milliseconds. */
const GAP_MS = 40;

function transcriptOf(mediaId: string, engine: string, sentences: typeof SENTENCES): Transcript {
  const words: TranscriptWord[] = [];
  const utterances: Transcript["utterances"] = [];
  sentences.forEach((sentence, s) => {
    let at = sentence.atMs;
    const ids: string[] = [];
    for (const [text, ms] of sentence.words) {
      const id = `w${String(words.length + 1).padStart(4, "0")}`;
      words.push({ id, text, startUs: at * 1000, endUs: (at + ms) * 1000, kind: "word" });
      ids.push(id);
      at += ms + GAP_MS;
    }
    utterances.push({ id: `s${String(s + 1).padStart(3, "0")}`, wordIds: ids });
  });
  return { mediaId, engine, language: "en", words, utterances, corrections: [] };
}

const shots = (): Shot[] =>
  Array.from({ length: FIXTURE_CLIP.shots }, (_, i) => ({
    id: `shot${String(i + 1).padStart(3, "0")}`,
    startUs: i * FIXTURE_CLIP.shotSeconds * 1_000_000,
    endUs: (i + 1) * FIXTURE_CLIP.shotSeconds * 1_000_000,
  }));

function scenes(all: Shot[]): SceneSummary[] {
  const scene = (id: string, from: number, to: number, characters: string[], summary: string): SceneSummary => ({
    id,
    startUs: all[from].startUs,
    endUs: all[to].endUs,
    shotIds: all.slice(from, to + 1).map((s) => s.id),
    characters,
    summary,
  });
  return [
    scene("scene001", 0, 1, ["Mara", "Theo"], "At dawn Mara tells Theo the signal has returned, and they agree someone is still out there."),
    scene("scene002", 2, 3, ["Theo", "Mara"], "Theo counts twenty-one silent days; Mara asks him to open the door."),
    scene("scene003", 4, 5, ["Théo", "Mara"], "Théo warns that an opened door cannot be closed again; Mara decides to leave it open."),
  ];
}

function analysisOf(mediaId: string): MediaAnalysis {
  const all = shots();
  return {
    mediaId,
    durationUs: CLIP_US,
    transcript: transcriptOf(mediaId, "creatorbrio.subtitles", SENTENCES),
    transcriptOrigin: "subtitles",
    shots: all,
    scenes: scenes(all),
    analysers: {
      transcript: { id: "creatorbrio.subtitles", version: "1" },
      shots: { id: "creatorbrio.shots", version: "1" },
      scenes: { id: "creatorbrio.scene-summaries", version: "1" },
    },
  };
}

/** The internal collection's one short media: a single shot and a single line, no summaries. */
function internalAnalysis(mediaId: string): MediaAnalysis {
  const durationUs = 6_000_000;
  return {
    mediaId,
    durationUs,
    transcript: transcriptOf(mediaId, "whisper.cpp:ggml-fixture.en", [{ who: "Mara", atMs: 1_000, words: [["The", 180], ["signal", 380], ["is", 140], ["ours", 300], ["now.", 400]] }]),
    transcriptOrigin: "speech-recognition",
    shots: [{ id: "shot001", startUs: 0, endUs: durationUs }],
    scenes: [],
    analysers: { transcript: { id: "whisper.cpp:ggml-fixture.en", version: "1" }, shots: { id: "creatorbrio.shots", version: "1" }, scenes: null },
  };
}

function collections(clip: string, internal: string): SourceCollection[] {
  return [
    {
      id: FIXTURE_COLLECTIONS.shorts,
      title: "Fixture Shorts",
      rights: {
        basis: "open-licence",
        licence: "CC BY 4.0",
        credits: ["Fixture Shorts: a synthetic clip made for CreatorBrio's tests"],
        use: "publishable",
        note: null,
        decidedBy: "person",
        decidedAt: "2026-12-15T00:00:00.000Z",
      },
      mediaIds: [clip],
      createdAt: "2026-12-15T00:00:00.000Z",
    },
    {
      id: FIXTURE_COLLECTIONS.internal,
      title: "Fixture Internal",
      rights: {
        basis: "open-licence",
        licence: "CC BY-ND 4.0",
        credits: ["Fixture Internal: a synthetic clip made for CreatorBrio's tests"],
        use: "internal-only",
        note: "Stands for a soundtrack under a no-derivatives licence: nothing made from it is published.",
        decidedBy: "person",
        decidedAt: "2026-12-15T00:00:00.000Z",
      },
      mediaIds: [internal],
      createdAt: "2026-12-15T00:00:00.000Z",
    },
  ];
}

/** The fixture library's analysis, keyed to `FIXTURE_MEDIA`, or to `clip` when the clip was rendered. */
export function fixtureSnapshot(clip: string = FIXTURE_MEDIA.clip): LibrarySnapshot {
  return { collections: collections(clip, FIXTURE_MEDIA.internal), analyses: [analysisOf(clip), internalAnalysis(FIXTURE_MEDIA.internal)] };
}

/** Who says each sentence of the fixture clip, in order: the reader's key to the dialogue, never part of the library. */
export const FIXTURE_SPEAKERS = SENTENCES.map((s) => s.who);

/**
 * Renders the clip the fixture describes into `dir` and returns its path and
 * the snapshot keyed to its SHA-256. Needs FFmpeg.
 */
export async function buildFixtureClip(dir: string): Promise<{ file: string; mediaId: string; snapshot: LibrarySnapshot }> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "fixture-shorts.mp4");
  const { width, height, fps, shotSeconds } = FIXTURE_CLIP;
  const inputs = SHOT_COLOURS.flatMap((c) => ["-f", "lavfi", "-i", `color=c=${c}:s=${width}x${height}:r=${fps}:d=${shotSeconds}`]);
  const concat = `${SHOT_COLOURS.map((_, i) => `[${i}:v]`).join("")}concat=n=${SHOT_COLOURS.length}:v=1:a=0[v]`;
  await run(
    toolPath("ffmpeg")!,
    [
      "-nostdin", "-hide_banner", "-v", "error", "-y",
      ...inputs,
      "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${CLIP_US / 1_000_000}`,
      "-filter_complex", concat,
      "-map", "[v]", "-map", `${SHOT_COLOURS.length}:a`,
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-g", String(fps),
      "-c:a", "aac", "-shortest", file,
    ],
    { timeout: 60_000 }
  );
  const mediaId = createHash("sha256").update(await readFile(file)).digest("hex");
  return { file, mediaId, snapshot: fixtureSnapshot(mediaId) };
}
