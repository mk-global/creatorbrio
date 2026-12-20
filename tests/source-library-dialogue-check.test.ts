/**
 * Dialogue verification (B3 of #398, #462): a placed dialogue clip's range is
 * cut from the original's sound and heard again, then compared with its
 * anchored words. With an injected hearer, the extraction and comparison run
 * wherever FFmpeg is; with whisper.cpp, a model and macOS's `say`, a clip the
 * speech analyser transcribed is checked end to end.
 */
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";

import { analyserKey, shotsAnalyser, SPEECH, speechAnalyser, subtitlesAnalyser } from "@/lib/video/library/analysers";
import { createDialogueVerifier, MAX_DIALOGUE_DIFFERENCE, MAX_DIALOGUE_US, speechHearer, type DialogueHearer } from "@/lib/video/library/dialogue-check";
import { readLibrarySnapshot } from "@/lib/video/library/snapshot";
import { TooManyWords } from "@/lib/video/library/speech";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { MediaJobs, type Builder } from "@/lib/video/media/jobs";
import { MediaRegistry } from "@/lib/video/media/registry";
import { toolPath, ToolError } from "@/lib/video/media/tools";
import { WHISPER_MODEL_ENV } from "@/lib/video/narration/whisper";
import type { SourceRange } from "@/types/production";
import type { LibrarySnapshot, SourceCollection, SourceLibrary, WordSpan } from "@/types/source-library";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { buildFixtureClip } from "./helpers/source-library-fixture";
import { SAY, spokenClip } from "./helpers/spoken-clip";

const run = promisify(execFile);
const MODEL = process.env[WHISPER_MODEL_ENV]?.trim() ?? "";
const SPEECH_MISSING = FFMPEG_MISSING ?? (toolPath("whisper-cli") ? null : "whisper.cpp is not installed") ?? (MODEL ? null : `${WHISPER_MODEL_ENV} is not set`) ?? (SAY ? null : "macOS say is not here");

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});
async function root(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "cb-dialogue-")));
  dirs.push(dir);
  return dir;
}

/** What the hearer was handed: the clip's length and the WAV's own facts, read while it existed. */
interface Heard {
  lengthMs: number;
  seconds: number;
  sampleRate: number;
  channels: number;
}

/** A hearer that says `words`, and records the WAV it was given. */
function scripted(words: string, calls: Heard[] = [], unready: string | null = null): DialogueHearer {
  return {
    unready: async () => unready,
    identity: () => "scripted",
    hear: async (wav, lengthMs) => {
      const { stdout } = await run(toolPath("ffprobe")!, ["-v", "error", "-show_entries", "stream=sample_rate,channels:format=duration", "-of", "json", wav]);
      const probe = JSON.parse(stdout) as { streams: Array<{ sample_rate: string; channels: number }>; format: { duration: string } };
      calls.push({ lengthMs, seconds: Number(probe.format.duration), sampleRate: Number(probe.streams[0].sample_rate), channels: probe.streams[0].channels });
      return words.split(" ").filter(Boolean);
    },
  };
}

/** A library of one media whose transcript is the single word "Hello." from 1 s to 1.4 s. */
function oneWordLibrary(mediaId: string, durationUs: number): SourceLibrary {
  const collection: SourceCollection = {
    id: "one-word",
    title: "One word",
    rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Synthetic"], use: "publishable", note: null, decidedBy: "person", decidedAt: "2026-12-18T00:00:00.000Z" },
    mediaIds: [mediaId],
    createdAt: "2026-12-18T00:00:00.000Z",
  };
  const snapshot: LibrarySnapshot = {
    collections: [collection],
    analyses: [
      {
        mediaId,
        durationUs,
        transcript: { mediaId, engine: "test", language: "en", words: [{ id: "w1", text: "Hello.", startUs: 1_000_000, endUs: 1_400_000, kind: "word" }], utterances: [{ id: "s1", wordIds: ["w1"] }], corrections: [] },
        transcriptOrigin: "subtitles",
        shots: [{ id: "shot001", startUs: 0, endUs: durationUs }],
        scenes: [],
        analysers: { transcript: { id: "test", version: "1" }, shots: { id: "test", version: "1" }, scenes: null },
      },
    ],
  };
  return createSourceLibrary(snapshot);
}

/** The loudness (root mean square, 0 to 1) of a 16-bit PCM WAV file's samples from `fromS` to `toS` seconds. */
async function loudness(wav: string, fromS: number, toS: number): Promise<number> {
  const bytes = await readFile(wav);
  const data = bytes.indexOf("data", 12, "latin1") + 8;
  const rate = bytes.readUInt32LE(24);
  const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset + data, bytes.byteOffset + bytes.length - ((bytes.length - data) % 2)));
  const part = samples.subarray(Math.round(fromS * rate), Math.round(toS * rate));
  let sum = 0;
  for (const s of part) sum += (s / 32768) ** 2;
  return Math.sqrt(sum / Math.max(1, part.length));
}

describe.skipIf(FFMPEG_MISSING)(`dialogue verification with an injected hearer${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  /** The fixture clip imported into a registry: six 4 s shots under a tone, with the fixture's dialogue as its transcript. */
  async function fixture() {
    const dir = await root();
    const registry = new MediaRegistry({ dataDir: path.join(dir, "data") });
    const built = await buildFixtureClip(path.join(dir, "clip"));
    const { record } = await registry.importPath(built.file);
    expect(record.mediaId).toBe(built.mediaId);
    const library = createSourceLibrary(built.snapshot);
    const line = library.searchText("open the door theo")[0];
    return { registry, library, line, mediaId: built.mediaId };
  }
  const handles = (span: WordSpan): SourceRange => ({ ...span.range, inUs: span.range.inUs - 120_000, outUs: span.range.outUs + 120_000 });

  it("passes a clip heard saying its anchored words, handing the hearer exactly the clip's sound at 16 kHz mono", async () => {
    const { registry, library, line } = await fixture();
    const calls: Heard[] = [];
    const verify = createDialogueVerifier({ registry, hearer: scripted("Open the door, Theo.", calls) });
    const source = handles(line);
    const check = await verify(library, { source, anchor: line.anchor });
    expect(check).toEqual({ status: "passed", expected: "Open the door, Theo.", heard: "Open the door, Theo.", difference: 0, threshold: MAX_DIALOGUE_DIFFERENCE, transcriber: "scripted" });
    expect(calls).toHaveLength(1);
    const lengthSeconds = (source.outUs - source.inUs) / 1_000_000;
    expect(calls[0].lengthMs).toBe(Math.ceil((source.outUs - source.inUs) / 1000));
    expect(Math.abs(calls[0].seconds - lengthSeconds)).toBeLessThan(0.05);
    expect(calls[0]).toMatchObject({ sampleRate: 16_000, channels: 1 });
  });

  it("fails a clip heard saying other words, or too few of its own, and says what it expected and heard", async () => {
    const { registry, library, line } = await fixture();
    const other = await createDialogueVerifier({ registry, hearer: scripted("If we open it, we can't close it again.") })(library, { source: handles(line), anchor: line.anchor });
    expect(other).toMatchObject({ status: "failed", expected: "Open the door, Theo.", heard: "If we open it, we can't close it again." });
    expect(other.status === "failed" && other.difference).toBeGreaterThan(MAX_DIALOGUE_DIFFERENCE);
    // The threshold is inclusive: half the words heard passes, a quarter fails.
    const half = await createDialogueVerifier({ registry, hearer: scripted("the door") })(library, { source: handles(line), anchor: line.anchor });
    expect(half).toMatchObject({ status: "passed", difference: 0.5 });
    const quarter = await createDialogueVerifier({ registry, hearer: scripted("door") })(library, { source: handles(line), anchor: line.anchor });
    expect(quarter).toMatchObject({ status: "failed", difference: 0.75 });
    const nothing = await createDialogueVerifier({ registry, hearer: scripted("") })(library, { source: handles(line), anchor: line.anchor });
    expect(nothing).toMatchObject({ status: "failed", heard: "", difference: 1 });
  });

  it("is not run, never passed, where it cannot hear, or where the registry has no such media", async () => {
    const { registry, library, line } = await fixture();
    const calls: Heard[] = [];
    const unready = await createDialogueVerifier({ registry, hearer: scripted("Open the door, Theo.", calls, "whisper.cpp (whisper-cli) is not installed") })(library, { source: handles(line), anchor: line.anchor });
    expect(unready).toEqual({ status: "not-run", reason: "whisper.cpp (whisper-cli) is not installed" });
    expect(calls).toHaveLength(0);
    const elsewhere = new MediaRegistry({ dataDir: path.join(await root(), "data") });
    const missing = await createDialogueVerifier({ registry: elsewhere, hearer: scripted("Open the door, Theo.") })(library, { source: handles(line), anchor: line.anchor });
    expect(missing).toEqual({ status: "not-run", reason: "the clip's media is not in this installation's media registry" });
    // The real hearer names what is missing; it never runs whisper.cpp without a model.
    const unconfigured = await createDialogueVerifier({ registry, hearer: speechHearer({}) })(library, { source: handles(line), anchor: line.anchor });
    expect(unconfigured.status).toBe("not-run");
    expect(unconfigured.status === "not-run" && unconfigured.reason).toMatch(/whisper/);
  });

  it("fails a clip from a media without sound: it says nothing", async () => {
    const dir = await root();
    const registry = new MediaRegistry({ dataDir: path.join(dir, "data") });
    const { record } = await registry.importPath(await spokenClip(dir, "silent.mp4", { seconds: 3, silent: true }));
    const calls: Heard[] = [];
    const check = await createDialogueVerifier({ registry, hearer: scripted("Hello.", calls) })(oneWordLibrary(record.mediaId, 3_000_000), {
      source: { mediaId: record.mediaId, inUs: 900_000, outUs: 1_500_000 },
      anchor: { mediaId: record.mediaId, fromWordId: "w1", toWordId: "w1" },
    });
    expect(check).toMatchObject({ status: "failed", expected: "Hello.", heard: "", difference: 1 });
    expect(calls).toHaveLength(0);
  });

  it("cuts exactly the clip's own stretch of the original's sound", async () => {
    // Silence for 3 s, then a tone: a clip from 2.5 s to 3.5 s is silent in its first part and loud in its last.
    const dir = await root();
    const file = path.join(dir, "step.mp4");
    await run(toolPath("ffmpeg")!, ["-v", "error", "-y", "-f", "lavfi", "-i", "color=gray:s=160x90:r=24:d=6", "-f", "lavfi", "-i", "aevalsrc=if(gte(t\\,3)\\,0.5*sin(2*PI*440*t)\\,0):s=48000:d=6", "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-t", "6", file]);
    const registry = new MediaRegistry({ dataDir: path.join(dir, "data") });
    const { record } = await registry.importPath(file);
    const levels: number[][] = [];
    const measuring: DialogueHearer = {
      unready: async () => null,
      identity: () => "measuring",
      hear: async (wav) => {
        levels.push([await loudness(wav, 0, 0.4), await loudness(wav, 0.6, 1)]);
        return ["Hello."];
      },
    };
    const verify = createDialogueVerifier({ registry, hearer: measuring });
    const library = oneWordLibrary(record.mediaId, 6_000_000);
    const anchor = { mediaId: record.mediaId, fromWordId: "w1", toWordId: "w1" };
    await verify(library, { source: { mediaId: record.mediaId, inUs: 2_500_000, outUs: 3_500_000 }, anchor });
    await verify(library, { source: { mediaId: record.mediaId, inUs: 500_000, outUs: 1_500_000 }, anchor });
    await verify(library, { source: { mediaId: record.mediaId, inUs: 4_000_000, outUs: 5_000_000 }, anchor });
    const [step, before, after] = levels;
    expect(step[0]).toBeLessThan(0.01);
    expect(step[1]).toBeGreaterThan(0.2);
    expect(Math.max(...before)).toBeLessThan(0.01);
    expect(Math.min(...after)).toBeGreaterThan(0.2);
  });

  it("is not run, never passed, when FFmpeg cannot cut the clip's sound, and names FFmpeg", async () => {
    const { registry, library, line } = await fixture();
    const record = (await registry.get(line.anchor.mediaId))!;
    const original = registry.originalPath(record);
    await chmod(path.dirname(original), 0o755);
    await rm(original);
    const calls: Heard[] = [];
    const check = await createDialogueVerifier({ registry, hearer: scripted("Open the door, Theo.", calls) })(library, { source: handles(line), anchor: line.anchor });
    expect(check).toEqual({ status: "not-run", reason: "FFmpeg could not cut the clip's sound from its original" });
    expect(calls).toHaveLength(0);
  });

  it("is not run, never passed, when the speech recognizer is missing, too slow or fails, and fails a clip it runs away on", async () => {
    const { registry, library, line } = await fixture();
    const throwing = (error: Error): DialogueHearer => ({ unready: async () => null, identity: () => "whisper.cpp:model.bin", hear: async () => Promise.reject(error) });
    const check = (error: Error) => createDialogueVerifier({ registry, hearer: throwing(error) })(library, { source: handles(line), anchor: line.anchor });
    expect(await check(new ToolError("missing", "not found"))).toEqual({ status: "not-run", reason: "the speech recognizer (whisper.cpp:model.bin) is not installed, so the clip could not be heard" });
    expect(await check(new ToolError("timeout", "too slow"))).toEqual({ status: "not-run", reason: "the speech recognizer (whisper.cpp:model.bin) took too long to hear the clip" });
    expect(await check(new ToolError("failed", "/private/path exited 1", 1))).toEqual({ status: "not-run", reason: "the speech recognizer (whisper.cpp:model.bin) could not hear the clip" });
    expect(await check(new TooManyWords())).toEqual({ status: "failed", expected: "Open the door, Theo.", heard: "", difference: 1, threshold: MAX_DIALOGUE_DIFFERENCE, transcriber: "whisper.cpp:model.bin" });
    await expect(check(new ToolError("aborted", "stopped"))).rejects.toBeInstanceOf(ToolError);
    await expect(check(new Error("a defect"))).rejects.toThrow("a defect");
  });

  it("refuses an unknown anchor, a source of another media, a range outside the media and a clip too long to be dialogue", async () => {
    const { registry, library, line, mediaId } = await fixture();
    const verify = createDialogueVerifier({ registry, hearer: scripted("x") });
    await expect(verify(library, { source: handles(line), anchor: { ...line.anchor, fromWordId: "nope" } })).rejects.toThrow(RangeError);
    await expect(verify(library, { source: { ...handles(line), mediaId: "0".repeat(64) }, anchor: line.anchor })).rejects.toThrow(RangeError);
    await expect(verify(library, { source: { mediaId, inUs: 20_000_000, outUs: 30_000_000 }, anchor: line.anchor })).rejects.toThrow(RangeError);
    await expect(verify(library, { source: { mediaId, inUs: 5_000_000, outUs: 4_000_000 }, anchor: line.anchor })).rejects.toThrow(RangeError);
    const long: SourceLibrary = { ...library, analysis: (id) => ({ ...library.analysis(id)!, durationUs: MAX_DIALOGUE_US * 2 }), spanOf: (a) => library.spanOf(a) };
    await expect(verify(long, { source: { mediaId, inUs: 0, outUs: MAX_DIALOGUE_US + 1 }, anchor: line.anchor })).rejects.toThrow(/checked only up to/);
  });

  it("stops when its caller aborts, instead of reporting a result", async () => {
    const { registry, library, line } = await fixture();
    const controller = new AbortController();
    controller.abort();
    const verify = createDialogueVerifier({ registry, hearer: scripted("Open the door, Theo.") });
    await expect(verify(library, { source: handles(line), anchor: line.anchor }, controller.signal)).rejects.toBeInstanceOf(ToolError);
  });
});

const SPOKEN = "Open the gate before the storm arrives. [[slnc 900]] The river is rising fast, and the bridge will not hold. [[slnc 900]] Carry the lantern and follow the old road north. [[slnc 900]] We meet again at dawn.";

describe.skipIf(SPEECH_MISSING)(`dialogue verification with whisper.cpp${SPEECH_MISSING ? ` (skipped: ${SPEECH_MISSING})` : ""}`, () => {
  it("passes each sentence's clip, and fails a clip shifted onto the next sentence or anchored to other words", { timeout: 300_000 }, async () => {
    const dir = await root();
    const registry = new MediaRegistry({ dataDir: path.join(dir, "data") });
    const { record } = await registry.importPath(await spokenClip(dir, "spoken.mp4", { seconds: 16, text: SPOKEN }));
    const noPreview: Builder = async () => ({ files: [], color: "none" });
    const jobs = new MediaJobs(registry, { builder: noPreview, log: () => undefined, analysers: [subtitlesAnalyser(), shotsAnalyser(), speechAnalyser(SPEECH, { env: { [WHISPER_MODEL_ENV]: MODEL } })] });
    await jobs.start();
    await jobs.idle();
    expect(await jobs.read(record.mediaId, analyserKey(SPEECH))).toMatchObject({ state: "succeeded", output: { none: null } });
    const collection: SourceCollection = {
      id: "spoken",
      title: "Spoken",
      rights: { basis: "open-licence", licence: "CC BY 4.0", credits: ["Synthetic"], use: "publishable", note: null, decidedBy: "person", decidedAt: "2026-12-18T00:00:00.000Z" },
      mediaIds: [record.mediaId],
      createdAt: "2026-12-18T00:00:00.000Z",
    };
    const snapshot = await readLibrarySnapshot(registry, [collection]);
    const analysis = snapshot.analyses[0];
    expect(analysis.transcriptOrigin).toBe("speech-recognition");
    const library = createSourceLibrary(snapshot);
    const verify = createDialogueVerifier({ registry, hearer: speechHearer({ [WHISPER_MODEL_ENV]: MODEL }) });
    const sentences = analysis.transcript.utterances.map((u) => library.spanOf({ mediaId: record.mediaId, fromWordId: u.wordIds[0], toWordId: u.wordIds.at(-1)! })!);
    expect(sentences).toHaveLength(4);
    const around = (s: WordSpan): SourceRange => ({ ...s.range, inUs: Math.max(0, s.range.inUs - 120_000), outUs: Math.min(analysis.durationUs, s.range.outUs + 120_000) });
    for (const [i, sentence] of sentences.entries()) {
      const correct = await verify(library, { source: around(sentence), anchor: sentence.anchor });
      expect(correct, sentence.text).toMatchObject({ status: "passed" });
      const next = sentences[(i + 1) % sentences.length];
      expect(await verify(library, { source: around(next), anchor: sentence.anchor }), `shifted: ${sentence.text}`).toMatchObject({ status: "failed" });
      expect(await verify(library, { source: around(sentence), anchor: next.anchor }), `other words: ${sentence.text}`).toMatchObject({ status: "failed" });
    }
  });
});
