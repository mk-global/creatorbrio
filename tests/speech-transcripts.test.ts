/**
 * Speech recognition for videos without text subtitles (#418, B2 of #398):
 * the segment cutting and silence parsing on their own, and whisper.cpp run
 * as a media job on clips spoken by macOS's `say` and made by FFmpeg in the
 * test. The spoken tests are skipped where whisper.cpp, a model named by
 * CREATORBRIO_WHISPER_MODEL or `say` is missing (CI has none of them); the
 * rest need FFmpeg only.
 */
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

import { analyserKey, SHOTS, shotsAnalyser, SPEECH, speechAnalyser, SUBTITLES, subtitlesAnalyser, type SpeechOutput } from "@/lib/video/library/analysers";
import { readLibrarySnapshot } from "@/lib/video/library/snapshot";
import { cutPoints, parseSilences, speechAfter, spokenWords } from "@/lib/video/library/speech";
import { MediaJobs, type Builder } from "@/lib/video/media/jobs";
import { MediaRegistry } from "@/lib/video/media/registry";
import { toolPath } from "@/lib/video/media/tools";
import { WHISPER_MODEL_ENV } from "@/lib/video/narration/whisper";
import type { SourceCollection } from "@/types/source-library";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";

const run = promisify(execFile);
const quiet = () => undefined;
const noPreview: Builder = async () => ({ files: [], color: "none" });
const MODEL = process.env[WHISPER_MODEL_ENV]?.trim() ?? "";
const SAY = process.platform === "darwin" ? "/usr/bin/say" : null;
const SPEECH_MISSING = FFMPEG_MISSING ?? (toolPath("whisper-cli") ? null : "whisper.cpp is not installed") ?? (MODEL ? null : `${WHISPER_MODEL_ENV} is not set`) ?? (SAY ? null : "macOS say is not here");
const collection = (mediaIds: string[]): SourceCollection => ({
  id: "spoken",
  title: "Spoken",
  rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Synthetic test clip"], use: "publishable", note: null, decidedBy: "person", decidedAt: "2026-12-18T00:00:00.000Z" },
  mediaIds,
  createdAt: "2026-12-18T00:00:00.000Z",
});

describe("silences and where a media is cut", () => {
  it("reads FFmpeg's silencedetect report into silences in order, passing over an unfinished one", () => {
    const report = [
      "[silencedetect @ 0x1] silence_start: 0",
      "[silencedetect @ 0x1] silence_end: 1.0045 | silence_duration: 1.0045",
      "size=N/A time=00:00:05.00 bitrate=N/A speed= 500x",
      "[silencedetect @ 0x1] silence_start: 3.25",
      "[silencedetect @ 0x1] silence_end: 3.9 | silence_duration: 0.65",
      "[silencedetect @ 0x1] silence_start: 12.5",
    ].join("\n");
    expect(parseSilences(report)).toEqual([{ startMs: 0, endMs: 1005 }, { startMs: 3250, endMs: 3900 }]);
  });

  it("cuts in the longest silence near each nominal end, else a quieter stretch there, else the next one after, else at twice a segment", () => {
    const silences = [{ startMs: 900, endMs: 1100 }, { startMs: 9400, endMs: 9600 }, { startMs: 9800, endMs: 10600 }, { startMs: 25_000, endMs: 25_400 }];
    // Near 10 s: the longer of the two silences there; near 20 s none, so the next one after, at 25.2 s; the rest fits in one longest segment.
    expect(cutPoints(40_000, 10_000, 1000, silences)).toEqual([10_200, 25_200]);
    // A quieter stretch near the nominal end comes before a real silence further off, and the rest then fits in one longest segment.
    expect(cutPoints(40_000, 10_000, 1000, silences, [{ startMs: 19_900, endMs: 20_100 }])).toEqual([10_200, 20_000]);
    // A media no longer than one segment is never cut; one with no quiet at all is cut every two segments, so no segment is unbounded.
    expect(cutPoints(10_000, 10_000, 1000, silences)).toEqual([]);
    expect(cutPoints(45_000, 10_000, 1000, [])).toEqual([20_000, 40_000]);
    expect(cutPoints(40_000, 10_000, 1000, [])).toEqual([20_000]);
    // A silence past the longest segment is not waited for, and one within it after the nominal end is taken.
    expect(cutPoints(60_000, 10_000, 1000, [{ startMs: 35_000, endMs: 35_400 }])).toEqual([20_000, 35_200, 55_200]);
  });

  it("leaves out whisper.cpp's annotations of sounds and music notes, keeping an unclosed bracket as speech", () => {
    const w = (text: string) => ({ text });
    const texts = (words: { text: string }[]) => spokenWords(words).map((x) => x.text);
    expect(texts(["Go!", "[MUSIC", "PLAYING]", "Come", "on.", "(speaking", "in", "foreign", "language)", "♪", "(sighs).", "Done."].map(w))).toEqual(["Go!", "Come", "on.", "Done."]);
    expect(texts(["(but", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine)"].map(w))).toEqual(["(but", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine)"]);
  });

  it("dates a word said to start in a silence it outlasts from the silence's end", () => {
    const silences = [{ startMs: 0, endMs: 1000 }];
    expect(speechAfter(silences, 200, 1400)).toBe(1000);
    expect(speechAfter(silences, 200, 800)).toBe(200);
    expect(speechAfter(silences, 1200, 1500)).toBe(1200);
  });
});

/** A video under gray of `seconds`, with `text` spoken from 1 s by `say` when given, an English SubRip stream when asked, and no sound when `silent`. */
async function clip(dir: string, name: string, options: { text?: string; seconds: number; subtitles?: boolean; silent?: boolean; audioSeconds?: number; audioOffset?: number }): Promise<string> {
  const ffmpeg = toolPath("ffmpeg")!;
  const out = path.join(dir, name);
  const inputs = ["-f", "lavfi", "-i", `color=gray:s=160x90:r=24:d=${options.seconds}`];
  const maps = ["-map", "0:v"];
  if (options.text) {
    const spoken = path.join(dir, `${name}.aiff`);
    await run(SAY!, ["-o", spoken, options.text]);
    inputs.push(...(options.audioOffset ? ["-itsoffset", String(options.audioOffset)] : []), "-i", spoken);
    maps.push("-filter_complex", `[1:a]adelay=1000|1000,apad=whole_dur=${options.audioSeconds ?? options.seconds}[a]`, "-map", "[a]");
  } else if (!options.silent) {
    inputs.push("-f", "lavfi", "-i", `sine=frequency=440:duration=${options.seconds}`);
    maps.push("-map", "1:a");
  }
  if (options.subtitles) {
    const srt = path.join(dir, `${name}.srt`);
    await (await import("node:fs/promises")).writeFile(srt, "1\n00:00:01,000 --> 00:00:02,500\nOpen the door.\n");
    inputs.push("-i", srt);
    maps.push("-map", `${inputs.filter((a) => a === "-i").length - 1}:s`, "-c:s", "srt", "-metadata:s:s:0", "language=eng");
  }
  const length = options.audioSeconds ? [] : ["-t", String(options.seconds)];
  await run(ffmpeg, ["-v", "error", "-y", ...inputs, ...maps, "-c:v", "libx264", "-pix_fmt", "yuv420p", ...(options.silent ? [] : ["-c:a", "aac"]), ...length, out]);
  return out;
}

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});
async function setup() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "cb-speech-")));
  dirs.push(root);
  return { root, registry: new MediaRegistry({ dataDir: path.join(root, "data") }) };
}
const key = analyserKey(SPEECH);

describe.skipIf(FFMPEG_MISSING)(`speech analysis without transcribing${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  it("never transcribes a video with text subtitles: the library reads the subtitles", async () => {
    const { root, registry } = await setup();
    const { record } = await registry.importPath(await clip(root, "subtitled.mkv", { seconds: 4, subtitles: true }));
    // No model is named, so reaching whisper.cpp would fail the job as a configuration failure.
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [subtitlesAnalyser(), shotsAnalyser(), speechAnalyser(SPEECH, { env: {} })] });
    await jobs.start();
    await jobs.idle();
    expect(await jobs.read(record.mediaId, key)).toMatchObject({ state: "succeeded", output: { words: 0, none: "has-text-subtitles" } });
    const snapshot = await readLibrarySnapshot(registry, [collection([record.mediaId])]);
    expect(snapshot.analyses[0]).toMatchObject({ transcriptOrigin: "subtitles", analysers: { transcript: SUBTITLES, shots: SHOTS } });
  });

  it("gives a video without sound a transcript with no words, without transcribing, so the library reads its shots", async () => {
    const { root, registry } = await setup();
    const { record } = await registry.importPath(await clip(root, "silent.mp4", { seconds: 3, silent: true }));
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [subtitlesAnalyser(), shotsAnalyser(), speechAnalyser(SPEECH, { env: {} })] });
    await jobs.start();
    await jobs.idle();
    expect(await jobs.read(record.mediaId, key)).toMatchObject({ state: "succeeded", output: { words: 0, none: "no-audio" } });
    const snapshot = await readLibrarySnapshot(registry, [collection([record.mediaId])]);
    expect(snapshot.analyses).toHaveLength(1);
    expect(snapshot.analyses[0]).toMatchObject({ transcriptOrigin: "speech-recognition", transcript: { words: [], utterances: [] }, analysers: { transcript: SPEECH } });
  });

  it("fails as a configuration failure naming what is missing when whisper.cpp or its model is not set up", async () => {
    const { root, registry } = await setup();
    const { record } = await registry.importPath(await clip(root, "tone.mp4", { seconds: 3 }));
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [speechAnalyser(SPEECH, { env: {} })] });
    await jobs.start();
    await jobs.idle();
    const failure = toolPath("whisper-cli")
      ? { failureClass: "configuration", code: "model_missing", message: expect.stringContaining(WHISPER_MODEL_ENV) }
      : { failureClass: "configuration", code: "tool_missing", message: expect.stringContaining("whisper") };
    expect(await jobs.read(record.mediaId, key)).toMatchObject({ state: "failed", failure });
  });
});

const SPOKEN = "Open the gate before the storm arrives. [[slnc 700]] The river is rising fast, and the bridge will not hold. [[slnc 700]] Carry the lantern and follow the old road north. [[slnc 700]] We meet again at dawn.";
const WORDS = "open the gate before the storm arrives the river is rising fast and the bridge will not hold carry the lantern and follow the old road north we meet again at dawn".split(" ");
const plain = (text: string) => text.toLowerCase().replace(/[^a-z']/gu, "");

describe.skipIf(SPEECH_MISSING)(`speech recognition with whisper.cpp${SPEECH_MISSING ? ` (skipped: ${SPEECH_MISSING})` : ""}`, () => {
  it("transcribes a spoken clip without subtitles, its words as said and within the speech, and the library reads it", { timeout: 240_000 }, async () => {
    const { root, registry } = await setup();
    const { record } = await registry.importPath(await clip(root, "spoken.mp4", { seconds: 14, text: SPOKEN }));
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [subtitlesAnalyser(), shotsAnalyser(), speechAnalyser(SPEECH, { env: { [WHISPER_MODEL_ENV]: MODEL } })] });
    await jobs.start();
    await jobs.idle();
    expect(await jobs.read(record.mediaId, analyserKey(SUBTITLES))).toMatchObject({ state: "succeeded", output: { none: "no-text-subtitles" } });
    expect(await jobs.read(record.mediaId, key)).toMatchObject({ state: "succeeded", output: { words: WORDS.length, none: null } });

    const snapshot = await readLibrarySnapshot(registry, [collection([record.mediaId])]);
    const analysis = snapshot.analyses[0];
    expect(analysis).toMatchObject({ transcriptOrigin: "speech-recognition", analysers: { transcript: SPEECH, shots: SHOTS } });
    expect(analysis.transcript.words.map((w) => plain(w.text))).toEqual(WORDS);
    // The speech begins at 1 s and ends before 13 s; whisper.cpp's word times are close, not exact.
    for (const w of analysis.transcript.words) {
      expect(w.startUs).toBeGreaterThanOrEqual(900_000);
      expect(w.endUs).toBeLessThanOrEqual(13_500_000);
      expect(w.endUs).toBeGreaterThanOrEqual(w.startUs);
    }
  });

  it("transcribes a media longer than one segment in order, with no word repeated or lost at a boundary, and records what it heard with", { timeout: 240_000 }, async () => {
    const { root, registry } = await setup();
    const { record } = await registry.importPath(await clip(root, "long.mp4", { seconds: 14, text: SPOKEN }));
    // Segments of 3 s: the clip is cut in three of its pauses.
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [speechAnalyser(SPEECH, { env: { [WHISPER_MODEL_ENV]: MODEL }, segmentMs: 3000, searchMs: 1500 })] });
    await jobs.start();
    await jobs.idle();
    const output = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(registry.objectDir(record.mediaId), "analysis", encodeURIComponent(key), "transcript.json"), "utf-8")) as SpeechOutput;
    expect(output.source).toMatchObject({ engine: "whisper.cpp", model: path.basename(MODEL), modelSha256: expect.stringMatching(/^[0-9a-f]{64}$/), segmentMs: 3000 });
    expect(output.source!.cutsMs.length).toBeGreaterThanOrEqual(2);
    expect(output.transcript!.words.map((w) => plain(w.text))).toEqual(WORDS);
    const starts = output.transcript!.words.map((w) => w.startUs);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it("gives a video whose sound holds no words a transcript with no words, so the library reads its shots", { timeout: 240_000 }, async () => {
    const { root, registry } = await setup();
    const { record } = await registry.importPath(await clip(root, "tone.mp4", { seconds: 4 }));
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [subtitlesAnalyser(), shotsAnalyser(), speechAnalyser(SPEECH, { env: { [WHISPER_MODEL_ENV]: MODEL } })] });
    await jobs.start();
    await jobs.idle();
    expect(await jobs.read(record.mediaId, key)).toMatchObject({ state: "succeeded", output: { words: 0, none: "no-words" } });
    const snapshot = await readLibrarySnapshot(registry, [collection([record.mediaId])]);
    expect(snapshot.analyses[0]).toMatchObject({ transcriptOrigin: "speech-recognition", transcript: { words: [] }, analysers: { transcript: SPEECH } });
  });

  it("keeps the media's timeline for a sound stream that starts late", { timeout: 240_000 }, async () => {
    const { root, registry } = await setup();
    // The speech starts 1 s into a sound stream that starts 3 s into the file.
    const { record } = await registry.importPath(await clip(root, "late.mkv", { seconds: 10, text: "Open the gate before the storm arrives.", audioOffset: 3 }));
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [speechAnalyser(SPEECH, { env: { [WHISPER_MODEL_ENV]: MODEL } })] });
    await jobs.start();
    await jobs.idle();
    const output = JSON.parse(await (await import("node:fs/promises")).readFile(path.join(registry.objectDir(record.mediaId), "analysis", encodeURIComponent(key), "transcript.json"), "utf-8")) as SpeechOutput;
    expect(output.transcript!.words.map((w) => plain(w.text))).toEqual("open the gate before the storm arrives".split(" "));
    expect(output.transcript!.words[0].startUs).toBeGreaterThanOrEqual(3_800_000);
  });

  it("reads nothing past the end of a sound stream shorter than the picture, even when a cut falls in its last silence", { timeout: 240_000 }, async () => {
    const { root, registry } = await setup();
    // Speech from 1 s, then silence to 20 s, and the picture runs to 26 s: the cut falls in the silence that ends the sound.
    const { record } = await registry.importPath(await clip(root, "short-sound.mkv", { seconds: 26, audioSeconds: 20, text: "Open the gate before the storm arrives." }));
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [speechAnalyser(SPEECH, { env: { [WHISPER_MODEL_ENV]: MODEL }, segmentMs: 8000, searchMs: 6000 })] });
    await jobs.start();
    await jobs.idle();
    expect(await jobs.read(record.mediaId, key)).toMatchObject({ state: "succeeded", output: { words: 7, none: null } });
  });

  it("runs again on a person's retry once the model it lacked is set up", { timeout: 240_000 }, async () => {
    const { root, registry } = await setup();
    const { record } = await registry.importPath(await clip(root, "retry.mp4", { seconds: 6, text: "Open the gate before the storm arrives." }));
    const env: Record<string, string | undefined> = {};
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [speechAnalyser(SPEECH, { env })] });
    await jobs.start();
    await jobs.idle();
    expect(await jobs.read(record.mediaId, key)).toMatchObject({ state: "failed", failure: { failureClass: "configuration", code: "model_missing" } });
    env[WHISPER_MODEL_ENV] = MODEL;
    expect((await jobs.retry(record.mediaId, key)).ok).toBe(true);
    await jobs.idle();
    expect(await jobs.read(record.mediaId, key)).toMatchObject({ state: "succeeded", output: { words: 7, none: null } });
  });
});
