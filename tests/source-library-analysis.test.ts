/**
 * The source library's analyses (#417, B2 of #398): text subtitles read as a
 * transcript, FFmpeg's scene changes read as shots, both run as durable media
 * jobs beside the preview files, and read back as the library's snapshot.
 * The parsers are tested on their own; the jobs run on clips made by FFmpeg
 * in the test (an embedded subtitle stream, known cuts), skipped where FFmpeg
 * is missing (CI installs it, #142).
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

import { analyserKey, shotsAnalyser, SHOTS, SPEECH, subtitlesAnalyser, SUBTITLES } from "@/lib/video/library/analysers";
import { cutTimes, shotsFromCuts } from "@/lib/video/library/shots";
import { readLibrarySnapshot } from "@/lib/video/library/snapshot";
import { chooseStreams, MAX_CUE_CHARS, MAX_WORDS, parseSubRip, spokenLines, transcriptFromCues } from "@/lib/video/library/subtitles";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { MediaJobs, PREVIEW, type Builder, type JobKind } from "@/lib/video/media/jobs";
import { MediaRegistry } from "@/lib/video/media/registry";
import { ToolError, toolPath } from "@/lib/video/media/tools";
import type { Transcript } from "@/types/production";
import type { SourceCollection } from "@/types/source-library";
import { FFMPEG_MISSING, registerMedia } from "./helpers/media-fixtures";

const run = promisify(execFile);
const quiet = () => undefined;
const noPreview: Builder = async () => ({ files: [], color: "none" });
const collection = (mediaIds: string[]): SourceCollection => ({
  id: "shorts",
  title: "Shorts",
  rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Synthetic test clip"], use: "publishable", note: null, decidedBy: "person", decidedAt: "2026-12-16T00:00:00.000Z" },
  mediaIds,
  createdAt: "2026-12-16T00:00:00.000Z",
});

describe("SubRip parsing", () => {
  it("reads cues in time order whatever the line endings, a byte order mark or a dot before the milliseconds", () => {
    const srt = "﻿2\r\n00:00:05,500 --> 00:00:07.25\r\nSecond line.\r\n\r\n1\r\n00:00:01,000 --> 00:00:03,000\r\nFirst, here.\r\nStill first.\r\n\r\nno timing here\r\njust text\r\n";
    expect(parseSubRip(srt)).toEqual([
      { startUs: 1_000_000, endUs: 3_000_000, text: "First, here.\r\nStill first.".replace("\r\n", "\n") },
      { startUs: 5_500_000, endUs: 7_250_000, text: "Second line." },
    ]);
  });

  it("skips a cue that ends before it starts", () => {
    expect(parseSubRip("1\n00:00:04,000 --> 00:00:02,000\nBackwards.\n")).toEqual([]);
  });
});

describe("spoken lines", () => {
  it("drops markup, sound descriptions, music notes and speaker labels, and keeps a new speaker's dash", () => {
    expect(spokenLines("<i>{\\an8}Open the door.</i>")).toEqual(["Open the door."]);
    expect(spokenLines("[DOOR CREAKS]\n(SIGHS) Fine.")).toEqual(["Fine."]);
    expect(spokenLines("♪ la la ♪")).toEqual(["la la"]);
    expect(spokenLines("MARA: We go now.")).toEqual(["We go now."]);
    expect(spokenLines("- Ready?\n- Always.")).toEqual(["- Ready?", "- Always."]);
    expect(spokenLines("Tom &amp; Jerry (quietly) left")).toEqual(["Tom & Jerry (quietly) left"]);
    expect(spokenLines("[music]")).toEqual([]);
  });
});

describe("a transcript from cues", () => {
  const duration = 60_000_000;
  const t = (cues: Array<[number, number, string]>) =>
    transcriptFromCues("a".repeat(64), cues.map(([s, e, text]) => ({ startUs: s * 1_000_000, endUs: e * 1_000_000, text })), duration, "en", SUBTITLES.id);
  const sentences = (tr: Transcript) => tr.utterances.map((u) => u.wordIds.map((id) => tr.words.find((w) => w.id === id)!.text).join(" "));

  it("times each cue's words inside the cue, in order, and keeps the library's guarantees", async () => {
    const tr = await t([[1, 3, "Open the door."], [4, 6, "Then wait."]]);
    expect(tr.words.map((w) => w.text)).toEqual(["Open", "the", "door.", "Then", "wait."]);
    for (const w of tr.words.slice(0, 3)) expect(w.startUs >= 1_000_000 && w.endUs <= 3_000_000).toBe(true);
    for (const w of tr.words.slice(3)) expect(w.startUs >= 4_000_000 && w.endUs <= 6_000_000).toBe(true);
    const lib = createSourceLibrary({
      collections: [collection(["a".repeat(64)])],
      analyses: [{ mediaId: "a".repeat(64), durationUs: duration, transcript: tr, transcriptOrigin: "subtitles", shots: [{ id: "s1", startUs: 0, endUs: duration }], scenes: [], analysers: { transcript: SUBTITLES, shots: SHOTS, scenes: null } }],
    });
    expect(lib.resolveQuote("a".repeat(64), "open the door")?.range.inUs).toBe(tr.words[0].startUs);
  });

  it("carries a sentence across cues and ends it at its punctuation, a new speaker or a long silence", async () => {
    expect(sentences(await t([[1, 2, "I think that"], [2.5, 4, "we should go. Now"], [4.2, 5, "please."]]))).toEqual(["I think that we should go.", "Now please."]);
    expect(sentences(await t([[1, 2, "- Ready?\n- Always"], [2.2, 3, "and forever."]]))).toEqual(["Ready?", "Always and forever."]);
    expect(sentences(await t([[1, 2, "no punctuation"], [10, 11, "after a pause"]]))).toEqual(["no punctuation", "after a pause"]);
  });

  it("keeps start times from going back where cues overlap, and words inside the media", async () => {
    const tr = await t([[10, 14, "One two three four."], [11, 12, "Overlap here."], [59, 70, "Past the end."]]);
    tr.words.forEach((w, i) => {
      if (i > 0) expect(w.startUs).toBeGreaterThanOrEqual(tr.words[i - 1].startUs);
      expect(w.endUs).toBeGreaterThanOrEqual(w.startUs);
      expect(w.endUs).toBeLessThanOrEqual(duration);
    });
  });

  it("closes a sentence of 80 words without punctuation, and joins stray punctuation to the word before", async () => {
    const long = Array.from({ length: 100 }, (_, i) => `w${i}`).join(" ");
    expect((await t([[1, 30, long]])).utterances.map((u) => u.wordIds.length)).toEqual([80, 20]);
    expect((await t([[1, 3, "Wait -- what ?"]])).words.map((w) => w.text)).toEqual(["Wait--", "what?"]);
  });
});

describe("hostile subtitles", () => {
  const id = "a".repeat(64);
  const stamp = (seconds: number) => {
    const two = (n: number) => String(n).padStart(2, "0");
    return `${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)},000`;
  };
  /** A SubRip document of `count` cues, one second each in turn, with the text `text(i)` for the i-th. */
  const documentOf = (count: number, text: (i: number) => string) =>
    Array.from({ length: count }, (_, i) => `${i + 1}\n${stamp(i)} --> ${stamp(i + 1)}\n${text(i)}\n\n`).join("");
  const repeated = (unit: string, chars: number) => unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars);
  const library = (transcript: Transcript, durationUs: number) =>
    createSourceLibrary({
      collections: [collection([id])],
      analyses: [{ mediaId: id, durationUs, transcript, transcriptOrigin: "subtitles", shots: [{ id: "s1", startUs: 0, endUs: durationUs }], scenes: [], analysers: { transcript: SUBTITLES, shots: SHOTS, scenes: null } }],
    });

  it("cleans a cue of 200,000 unclosed openers, alone or mixed, in a moment", () => {
    const started = performance.now();
    for (const unit of ["<", "{", "[", "(", "<{[(", "([{<", "a <", "- <(", "&", "\\N", "#\n"]) {
      expect(Array.isArray(spokenLines(repeated(unit, 200_000))), unit).toBe(true);
    }
    // The quadratic patterns took 185 s here; a loaded machine or CI runner stays far below this bound.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("reads only the first MAX_CUE_CHARS characters of a cue, and never half of a character", () => {
    expect(spokenLines("a".repeat(MAX_CUE_CHARS + 500))).toEqual(["a".repeat(MAX_CUE_CHARS)]);
    const pad = (MAX_CUE_CHARS - 1) % 2;
    const [line] = spokenLines("a".repeat(pad) + "\u{1D400}".repeat(MAX_CUE_CHARS));
    expect(() => encodeURIComponent(line)).not.toThrow();
    expect(line.length).toBe(MAX_CUE_CHARS - 1);
    const [cue] = parseSubRip("1\n00:00:00,000 --> 00:00:01,000\n" + "word\n".repeat(1_000_000) + "\n2\n00:00:02,000 --> 00:00:03,000\n" + "x".repeat(5_000_000));
    expect(cue.text.length).toBeLessThanOrEqual(2 * MAX_CUE_CHARS + 1);
    expect(parseSubRip("1\n00:00:00,000 --> 00:00:01,000\n" + "x".repeat(5_000_000))[0].text.length).toBeLessThanOrEqual(MAX_CUE_CHARS);
  });

  it("parses and lays out a SubRip document of hostile cues near the 16 MiB bound in a short time, into a transcript the library accepts", async () => {
    const units = ["<", "{", "[", "(", "<{[(", "([{<", "&", "\\N", "#\n", "- <(", "\u{1F600}"];
    const srt = documentOf(8000, (i) => (i % 100 === 99 ? "Open the door." : repeated(units[i % units.length], MAX_CUE_CHARS)));
    expect(srt.length).toBeGreaterThan(15 * 1024 * 1024);
    expect(srt.length).toBeLessThan(16 * 1024 * 1024);

    const started = performance.now();
    const cues = parseSubRip(srt);
    const transcript = await transcriptFromCues(id, cues, 9000 * 1_000_000, "en", SUBTITLES.id);
    // The quadratic patterns took about 12 s here; the fix takes under 3 s on a heavily loaded machine.
    expect(performance.now() - started).toBeLessThan(8_000);

    expect(cues).toHaveLength(8000);
    expect(transcript.words.map((w) => w.text).slice(0, 6)).toEqual(["Open", "the", "door.", "Open", "the", "door."]);
    expect(transcript.words).toHaveLength(80 * 3);
    expect(library(transcript, 9000 * 1_000_000).resolveQuote(id, "open the door")).not.toBeNull();
  });

  it("stops at MAX_WORDS words however many a file has, and the library accepts what it read", async () => {
    const srt = documentOf(1000, () => "a ".repeat(MAX_CUE_CHARS / 2));
    const started = performance.now();
    const transcript = await transcriptFromCues(id, parseSubRip(srt), 1000 * 1_000_000, "en", SUBTITLES.id);
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(transcript.words).toHaveLength(MAX_WORDS);
    expect(library(transcript, 1000 * 1_000_000).analysis(id)?.transcript.words).toHaveLength(MAX_WORDS);
  });

  it("gives the event loop a turn while it lays cues out, and stops when the job runner is stopped", async () => {
    const cues = parseSubRip(documentOf(4000, () => "Hello there."));
    let turns = 0;
    let spinning = true;
    const spin = () => {
      if (!spinning) return;
      turns++;
      setImmediate(spin);
    };
    setImmediate(spin);
    const transcript = await transcriptFromCues(id, cues, 5000 * 1_000_000, "en", SUBTITLES.id);
    spinning = false;
    expect(transcript.words).toHaveLength(8000);
    expect(turns).toBeGreaterThanOrEqual(10);

    const stopped = new AbortController();
    stopped.abort();
    await expect(transcriptFromCues(id, cues, 5000 * 1_000_000, "en", SUBTITLES.id, stopped.signal)).rejects.toMatchObject({ name: "ToolError", reason: "aborted" });
  });
});

describe("choosing a subtitle stream", () => {
  const probe = (streams: object[]) => JSON.stringify({ streams });
  const s = (index: number, codec: string, language: string | null, extra: object = {}) => ({
    index,
    codec_type: "subtitle",
    codec_name: codec,
    tags: language ? { language } : {},
    disposition: { default: 0, forced: 0, hearing_impaired: 0 },
    ...extra,
  });

  it("reads text streams in English or no stated language, never forced, image or translated ones", () => {
    const chosen = chooseStreams(probe([s(2, "hdmv_pgs_subtitle", "eng"), s(3, "subrip", "fre"), s(4, "subrip", "eng", { disposition: { forced: 1 } }), s(5, "ass", null), s(6, "mov_text", "eng")]));
    expect(chosen.map((c) => c.index)).toEqual([6, 5]);
  });

  it("prefers English over unstated, plain over hearing-impaired, then the default, then the first", () => {
    const sdh = s(3, "subrip", "eng", { tags: { language: "eng", title: "English SDH" } });
    const chosen = chooseStreams(probe([s(2, "subrip", "und"), sdh, s(4, "subrip", "eng"), s(5, "subrip", "eng", { disposition: { default: 1 } })]));
    expect(chosen.map((c) => c.index)).toEqual([5, 4, 3, 2]);
    expect(chooseStreams("not json")).toEqual([]);
  });
});

describe("shots from cuts", () => {
  it("reads FFmpeg's frame times and tiles the media, ignoring the ends and repeats", () => {
    expect(cutTimes("frame:0 pts:24576 pts_time:2\nlavfi.scene_score=0.4\nframe:1 pts:61440 pts_time:5.041667\n")).toEqual([2_000_000, 5_041_667]);
    expect(shotsFromCuts([5_000_000, 2_000_000, 2_000_000, 0, 9_000_000], 9_000_000)).toEqual([
      { id: "shot00001", startUs: 0, endUs: 2_000_000 },
      { id: "shot00002", startUs: 2_000_000, endUs: 5_000_000 },
      { id: "shot00003", startUs: 5_000_000, endUs: 9_000_000 },
    ]);
    expect(shotsFromCuts([], 1_000)).toEqual([{ id: "shot00001", startUs: 0, endUs: 1_000 }]);
  });
});

const SRT = `1
00:00:00,500 --> 00:00:01,800
Open the door.

2
00:00:02,300 --> 00:00:04,500
- Is anyone there?
- [footsteps] Only us.

3
00:00:05,200 --> 00:00:06,600
Then we go.
`;

/** A 7 s clip with hard cuts at 2 s and 5 s under a tone, with or without an English SubRip stream. */
async function clip(dir: string, name: string, withSubtitles: boolean): Promise<string> {
  const ffmpeg = toolPath("ffmpeg")!;
  const out = path.join(dir, name);
  const srt = path.join(dir, `${name}.srt`);
  await writeFile(srt, SRT);
  const subtitleInput = withSubtitles ? ["-i", srt] : [];
  const subtitleMap = withSubtitles ? ["-map", "4:s", "-c:s", "srt", "-metadata:s:s:0", "language=eng"] : [];
  await run(ffmpeg, [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=red:s=320x180:r=24:d=2",
    "-f", "lavfi", "-i", "color=blue:s=320x180:r=24:d=3",
    "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=2",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=7",
    ...subtitleInput,
    "-filter_complex", "[0][1][2]concat=n=3:v=1:a=0[v]",
    "-map", "[v]", "-map", "3:a", ...subtitleMap,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", out,
  ]);
  return out;
}


describe.skipIf(FFMPEG_MISSING)(`analysis jobs on clips made by FFmpeg${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  const dirs: string[] = [];
  afterAll(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });
  async function setup() {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "cb-analysis-")));
    dirs.push(root);
    const registry = new MediaRegistry({ dataDir: path.join(root, "data") });
    return { root, registry };
  }
  const FRAME_US = Math.round(1_000_000 / 24);

  it("reads an imported video's subtitles as its transcript and its cuts as shots, and the library returns them", async () => {
    const { root, registry } = await setup();
    const file = await clip(root, "subtitled.mkv", true);
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet });
    registry.onPublished = (r) => void jobs.enqueue(r.mediaId);
    const { record } = await registry.importPath(file);
    // The import's own notification queues the jobs in the background; waiting on the same enqueue makes idle() meaningful.
    await jobs.enqueue(record.mediaId);
    await jobs.idle();
    for (const kind of [PREVIEW, ...jobs.analysesFor(record)]) expect((await jobs.read(record.mediaId, kind))?.state, kind).toBe("succeeded");

    const lib = createSourceLibrary(await readLibrarySnapshot(registry, [collection([record.mediaId])]));
    const analysis = lib.analysis(record.mediaId)!;
    expect(analysis.analysers).toEqual({ transcript: SUBTITLES, shots: SHOTS, scenes: null });
    const text = (from: number, to: number) => analysis.transcript.words.filter((w) => w.startUs >= from && w.endUs <= to).map((w) => w.text).join(" ");
    expect(text(500_000, 1_800_000)).toBe("Open the door.");
    expect(text(2_300_000, 4_500_000)).toBe("Is anyone there? Only us.");
    expect(text(5_200_000, 6_600_000)).toBe("Then we go.");
    expect(analysis.transcript.utterances).toHaveLength(4);
    expect(lib.resolveQuote(record.mediaId, "is anyone there")?.range.inUs).toBeGreaterThanOrEqual(2_300_000);

    const cuts = analysis.shots.slice(1).map((s) => s.startUs);
    expect(cuts).toHaveLength(2);
    expect(Math.abs(cuts[0] - 2_000_000)).toBeLessThanOrEqual(FRAME_US);
    expect(Math.abs(cuts[1] - 5_000_000)).toBeLessThanOrEqual(FRAME_US);
    expect(analysis.shots.at(-1)!.endUs).toBe(record.facts.durationUs);
  });

  it("finds no subtitles' transcript in a video without subtitles, leaves it out of the snapshot without speech recognition, and analyses no audio file", async () => {
    const { root, registry } = await setup();
    const video = (await registry.importPath(await clip(root, "plain.mp4", false))).record;
    const wav = path.join(root, "tone.wav");
    await run(toolPath("ffmpeg")!, ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", wav]);
    const audio = (await registry.importPath(wav)).record;
    // Only the subtitles and shots: what speech recognition makes of such a video is tested in tests/speech-transcripts.test.ts.
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [subtitlesAnalyser(), shotsAnalyser()] });
    await jobs.start();
    await jobs.idle();
    expect((await jobs.read(video.mediaId, analyserKey(SUBTITLES)))?.output).toMatchObject({ words: 0, none: "no-text-subtitles" });
    expect((await jobs.read(video.mediaId, analyserKey(SHOTS)))?.state).toBe("succeeded");
    expect(await jobs.read(audio.mediaId, analyserKey(SUBTITLES))).toBeNull();
    expect((await jobs.read(audio.mediaId, PREVIEW))?.state).toBe("succeeded");
    expect((await readLibrarySnapshot(registry, [collection([video.mediaId, audio.mediaId])])).analyses).toEqual([]);
  });

  it("writes a raised analyser version beside the old one, and only that changes the library version", async () => {
    const { root, registry } = await setup();
    const { record } = await registry.importPath(await clip(root, "subtitled.mkv", true));
    const first = new MediaJobs(registry, { builder: noPreview, log: quiet });
    await first.start();
    await first.idle();
    const read = async () => createSourceLibrary(await readLibrarySnapshot(registry, [collection([record.mediaId])]));
    const before = (await read()).version;

    const again = new MediaJobs(registry, { builder: noPreview, log: quiet });
    await again.start();
    await again.idle();
    expect((await read()).version).toBe(before);

    const raised = { id: SHOTS.id, version: "2" };
    const upgraded = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [subtitlesAnalyser(), shotsAnalyser(raised)] });
    await upgraded.start();
    await upgraded.idle();
    expect(await readdir(path.join(registry.objectDir(record.mediaId), "analysis"))).toEqual(
      [analyserKey(SHOTS), analyserKey(raised), analyserKey(SPEECH), analyserKey(SUBTITLES)].map(encodeURIComponent).sort()
    );
    const after = await read();
    expect(after.analysis(record.mediaId)!.analysers.shots).toEqual(raised);
    expect(after.version).not.toBe(before);
  });

  it("queues an interrupted analysis again, fails a missing tool as configuration, and runs it again on a person's retry", async () => {
    const { root, registry } = await setup();
    const { record } = await registry.importPath(await clip(root, "subtitled.mkv", true));
    const key = analyserKey(SHOTS);
    let broken = true;
    const flaky = { ...shotsAnalyser(), build: async (...args: Parameters<ReturnType<typeof shotsAnalyser>["build"]>) => {
      if (broken) throw new ToolError("missing", "ffmpeg is not installed");
      return shotsAnalyser().build(...args);
    } };
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [flaky] });
    await jobs.start();
    await jobs.idle();
    expect(await jobs.read(record.mediaId, key)).toMatchObject({ state: "failed", attempts: 1, failure: { failureClass: "configuration", code: "tool_missing" } });

    broken = false;
    expect((await jobs.retry(record.mediaId, key)).ok).toBe(true);
    await jobs.idle();
    expect((await jobs.read(record.mediaId, key))?.state).toBe("succeeded");
    expect(await jobs.retry(record.mediaId, key)).toMatchObject({ ok: false, code: "not_failed" });
    expect(await jobs.retry(record.mediaId, "nobody@1")).toMatchObject({ ok: false, code: "not_found" });

    const jobFile = path.join(registry.objectDir(record.mediaId), "analysis-jobs", `${encodeURIComponent(key)}.json`);
    const job = (await jobs.read(record.mediaId, key))!;
    await writeFile(jobFile, JSON.stringify({ ...job, state: "running", owner: { pid: 2 ** 22 + 12345, host: (await import("node:os")).hostname(), instance: "gone" } }));
    const restarted = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [shotsAnalyser()] });
    await restarted.start();
    await restarted.idle();
    const recovered = (await restarted.read(record.mediaId, key))!;
    expect(recovered.state).toBe("succeeded");
    expect(recovered.history.map((h) => h.event)).toContain("interrupted");
  });

  it("never runs a media's analysis while another live process holds the media", async () => {
    const { root, registry } = await setup();
    const { record } = await registry.importPath(await clip(root, "subtitled.mkv", true));
    const lock = path.join(registry.objectDir(record.mediaId), "job.lock");
    await writeFile(lock, JSON.stringify({ pid: process.ppid, host: (await import("node:os")).hostname(), instance: "other" }));
    let built = 0;
    const counting = { ...shotsAnalyser(), build: async () => (built++, { analyser: "x" }) };
    const jobs = new MediaJobs(registry, { builder: noPreview, log: quiet, analysers: [counting] });
    await jobs.start();
    await jobs.idle();
    expect(built).toBe(0);
    expect((await jobs.read(record.mediaId, counting.key))?.state).toBe("queued");
    await rm(lock);
  });
});

describe("the order media jobs run in", () => {
  const dirs: string[] = [];
  afterAll(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });
  const [A, B, C, D] = ["1", "2", "3", "4"].map((c) => c.repeat(64));

  /** Media whose previews are still to make, a preview builder and a slow analysis kind that record the order they run in, and a gate that holds the first media's analysis. */
  async function setup(options: { failPreviewOf?: string } = {}) {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "cb-job-order-")));
    dirs.push(root);
    const dataDir = path.join(root, "data");
    await registerMedia(dataDir, [A, B, C, D].map((mediaId) => ({ mediaId, kind: "video" as const })));
    const registry = new MediaRegistry({ dataDir });
    for (const mediaId of [A, B, C, D]) await rm(path.join(registry.objectDir(mediaId), "job.json"));
    const events: string[] = [];
    let failing = options.failPreviewOf;
    const builder: Builder = async (record) => {
      events.push(`preview ${record.mediaId[0]}`);
      if (record.mediaId === failing) throw new Error("synthetic failure");
      return { files: [], color: "none" };
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let parked!: () => void;
    const isParked = new Promise<void>((resolve) => (parked = resolve));
    const analysis: JobKind = {
      key: "slow@1",
      applies: () => true,
      async build(record) {
        events.push(`analysis ${record.mediaId[0]}`);
        if (record.mediaId === A) {
          parked();
          await gate;
        }
        return { analyser: "slow@1" };
      },
      async publish() {},
      classify: (error) => ({ failureClass: "permanent", code: "internal_error", message: String(error) }),
    };
    const jobs = new MediaJobs(registry, { builder, analysers: [analysis], log: quiet });
    return { jobs, events, release, isParked, heal: () => (failing = undefined) };
  }

  it("runs a preview ahead of the analyses queued before it, behind the job already running, and keeps the analyses in order", async () => {
    const { jobs, events, release, isParked } = await setup();
    await jobs.enqueue(A);
    await isParked;
    // The first analysis is running; two imports queue their previews and analyses, then a third arrives.
    await jobs.enqueue(B);
    await jobs.enqueue(C);
    await jobs.enqueue(D);
    release();
    await jobs.idle();
    expect(events).toEqual(["preview 1", "analysis 1", "preview 2", "preview 3", "preview 4", "analysis 2", "analysis 3", "analysis 4"]);
    for (const mediaId of [A, B, C, D]) {
      expect((await jobs.read(mediaId))?.state, `preview of ${mediaId[0]}`).toBe("succeeded");
      expect((await jobs.read(mediaId, "slow@1"))?.state, `analysis of ${mediaId[0]}`).toBe("succeeded");
    }
  });

  it("puts a person's retry of a failed preview ahead of the queued analyses too", async () => {
    const { jobs, events, release, isParked, heal } = await setup({ failPreviewOf: B });
    await jobs.enqueue(B);
    await jobs.idle();
    expect((await jobs.read(B))?.state).toBe("failed");
    expect((await jobs.read(B, "slow@1"))?.state).toBe("succeeded");

    events.length = 0;
    heal();
    await jobs.enqueue(A);
    await isParked;
    await jobs.enqueue(C);
    expect((await jobs.retry(B)).ok).toBe(true);
    release();
    await jobs.idle();
    expect(events).toEqual(["preview 1", "analysis 1", "preview 3", "preview 2", "analysis 3"]);
    expect((await jobs.read(B))?.state).toBe("succeeded");
  });
});
