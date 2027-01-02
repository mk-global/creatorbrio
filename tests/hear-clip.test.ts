/**
 * Hearing one stretch of a film (#462, #603): its sound is cut from the
 * original and heard on its own. With an injected hearer, the cutting runs
 * wherever FFmpeg is; with whisper.cpp, a model and macOS's `say`, each
 * sentence of a spoken clip is heard end to end. Which of a film's sound
 * tracks is heard is also in film-sound.test.ts.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { hearClip, MAX_DIALOGUE_US, speechHearer, type DialogueHearer } from "@/lib/video/library/hear-clip";
import { TooManyWords } from "@/lib/video/library/speech";
import { probeFile, type AudioFacts } from "@/lib/video/media/facts";
import { toolPath, ToolError } from "@/lib/video/media/tools";
import { wordDifference } from "@/lib/video/narration/word-difference";
import { WHISPER_MODEL_ENV } from "@/lib/video/narration/whisper";
import type { SourceRange } from "@/types/production";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { SAY, spokenClip } from "./helpers/spoken-clip";

const run = promisify(execFile);
const MODEL = process.env[WHISPER_MODEL_ENV]?.trim() ?? "";
const SPEECH_MISSING = FFMPEG_MISSING ?? (toolPath("whisper-cli") ? null : "whisper.cpp is not installed") ?? (MODEL ? null : `${WHISPER_MODEL_ENV} is not set`) ?? (SAY ? null : "macOS say is not here");

const dirs: string[] = [];
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});
async function root(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "cb-hear-clip-")));
  dirs.push(dir);
  return dir;
}

const range = (fromS: number, toS: number): SourceRange => ({ mediaId: "a".repeat(64), inUs: Math.round(fromS * 1e6), outUs: Math.round(toS * 1e6) });

/** The sound of a 16-bit PCM WAV file: its rate, channels and samples. */
async function soundOf(wav: string): Promise<{ rate: number; channels: number; samples: Int16Array }> {
  const bytes = await readFile(wav);
  const data = bytes.indexOf("data", 12, "latin1") + 8;
  return {
    rate: bytes.readUInt32LE(24),
    channels: bytes.readUInt16LE(22),
    samples: new Int16Array(bytes.buffer.slice(bytes.byteOffset + data, bytes.byteOffset + bytes.length - ((bytes.length - data) % 2))),
  };
}
/** The loudness (root mean square, 0 to 1) of samples from `fromS` to `toS` seconds. */
function loudness({ rate, samples }: { rate: number; samples: Int16Array }, fromS: number, toS: number): number {
  const part = samples.subarray(Math.round(fromS * rate), Math.round(toS * rate));
  return Math.sqrt(part.reduce((sum, s) => sum + (s / 32768) ** 2, 0) / Math.max(1, part.length));
}

/** A hearer that says `words`, and keeps the sound it was given, read while it existed. */
function scripted(words: string, unready: string | null = null) {
  const calls: Array<{ wav: string; lengthMs: number } & Awaited<ReturnType<typeof soundOf>>> = [];
  const hearer: DialogueHearer = {
    unready: async () => unready,
    hear: async (wav, lengthMs) => {
      calls.push({ wav, lengthMs, ...(await soundOf(wav)) });
      return words.split(" ").filter(Boolean);
    },
  };
  return { hearer, calls };
}

describe.skipIf(FFMPEG_MISSING)(`hearing a stretch of a film with an injected hearer${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  /** A 6 s film that is silent for 3 s, then a tone. */
  async function film(): Promise<{ file: string; audio: AudioFacts }> {
    const file = path.join(await root(), "step.mp4");
    await run(toolPath("ffmpeg")!, ["-v", "error", "-y", "-f", "lavfi", "-i", "color=gray:s=160x90:r=24:d=6", "-f", "lavfi", "-i", "aevalsrc=if(gte(t\\,3)\\,0.5*sin(2*PI*440*t)\\,0):s=48000:d=6", "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-t", "6", file]);
    return { file, audio: (await probeFile(file)).audio! };
  }

  it("gives the words heard, handing the hearer exactly the stretch's sound at 16 kHz mono, and keeps no file of it", async () => {
    const { file, audio } = await film();
    const { hearer, calls } = scripted("Open the door, Theo.");
    expect(await hearClip(file, audio, range(1.0004, 2.48), undefined, hearer)).toEqual(["Open", "the", "door,", "Theo."]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ lengthMs: 1480, rate: 16_000, channels: 1 });
    expect(Math.abs(calls[0].samples.length / 16_000 - 1.4796)).toBeLessThan(0.05);
    await expect(readdir(path.dirname(calls[0].wav))).rejects.toMatchObject({ code: "ENOENT" });
    // Nothing heard is an answer, unlike nothing that can hear.
    expect(await hearClip(file, audio, range(1, 2), undefined, scripted("").hearer)).toEqual([]);
  });

  it("cuts exactly the stretch's own part of the original's sound", async () => {
    const { file, audio } = await film();
    const { hearer, calls } = scripted("Hello.");
    for (const [from, to] of [[2.5, 3.5], [0.5, 1.5], [4, 5]]) await hearClip(file, audio, range(from, to), undefined, hearer);
    const [step, before, after] = calls.map((c) => [loudness(c, 0, 0.4), loudness(c, 0.6, 1)]);
    expect(step[0]).toBeLessThan(0.01);
    expect(step[1]).toBeGreaterThan(0.2);
    expect(Math.max(...before)).toBeLessThan(0.01);
    expect(Math.min(...after)).toBeGreaterThan(0.2);
  });

  it("is null, and hears nothing, where it cannot hear or for a stretch longer than is heard at once", async () => {
    const { file, audio } = await film();
    const unready = scripted("Hello.", "whisper.cpp (whisper-cli) is not installed");
    expect(await hearClip(file, audio, range(1, 2), undefined, unready.hearer)).toBeNull();
    expect(unready.calls).toHaveLength(0);
    // The real hearer never runs whisper.cpp without a model, and is the one used when none is given.
    expect(await speechHearer({}).unready()).toMatch(/whisper/);
    vi.stubEnv(WHISPER_MODEL_ENV, "");
    expect(await hearClip(file, audio, range(1, 2))).toBeNull();
    const long = scripted("Hello.");
    expect(await hearClip(file, audio, { ...range(0, 0), outUs: MAX_DIALOGUE_US + 1 }, undefined, long.hearer)).toBeNull();
    expect(long.calls).toHaveLength(0);
    expect(await hearClip(file, audio, { ...range(0, 0), outUs: MAX_DIALOGUE_US }, undefined, long.hearer)).toEqual(["Hello."]);
  });

  it("is null when the sound cannot be cut, or the hearer fails, is too slow or runs away", async () => {
    const { file, audio } = await film();
    const { hearer, calls } = scripted("Hello.");
    expect(await hearClip(`${file}.gone`, audio, range(1, 2), undefined, hearer)).toBeNull();
    expect(calls).toHaveLength(0);
    for (const error of [new ToolError("missing", "not found"), new ToolError("timeout", "too slow"), new ToolError("failed", "exited 1", 1), new TooManyWords()]) {
      expect(await hearClip(file, audio, range(1, 2), undefined, { unready: async () => null, hear: () => Promise.reject(error) }), error.message).toBeNull();
    }
  });

  it("passes on a stop instead of saying that nothing was heard", async () => {
    const { file, audio } = await film();
    const before = scripted("Hello.");
    await expect(hearClip(file, audio, range(1, 2), AbortSignal.abort(), before.hearer)).rejects.toBeInstanceOf(ToolError);
    expect(before.calls).toHaveLength(0);
    // Stopped while it listens: the hearer is given the same signal.
    const stop = new AbortController();
    const listening: DialogueHearer = {
      unready: async () => null,
      hear: async (_wav, _lengthMs, signal) => {
        stop.abort();
        expect(signal.aborted).toBe(true);
        throw new ToolError("aborted", "stopped");
      },
    };
    await expect(hearClip(file, audio, range(1, 2), stop.signal, listening)).rejects.toMatchObject({ message: "stopped" });
  });
});

describe.skipIf(SPEECH_MISSING)(`hearing a stretch of a film with whisper.cpp${SPEECH_MISSING ? ` (skipped: ${SPEECH_MISSING})` : ""}`, () => {
  it("hears a spoken clip say its own sentence and not another", { timeout: 300_000 }, async () => {
    const SAID = ["Open the gate before the storm arrives.", "Carry the lantern and follow the old road north."];
    const dir = await root();
    for (const [i, text] of SAID.entries()) {
      const file = await spokenClip(dir, `spoken-${i}.mp4`, { seconds: 8, text });
      const heard = await hearClip(file, (await probeFile(file)).audio!, range(0.5, 7.5), undefined, speechHearer({ [WHISPER_MODEL_ENV]: MODEL }));
      expect(wordDifference(text, heard!.join(" ")), text).toBeLessThanOrEqual(0.5);
      expect(wordDifference(SAID[1 - i], heard!.join(" ")), text).toBeGreaterThan(0.5);
    }
  });
});
