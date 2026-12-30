import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// How a film is listened to and its own subtitles are read (#600): what is worked out from what the tools print, on
// synthetic text and sound, and, where FFmpeg is installed, one small film made here.
import { chooseTrack, choosing, createFilmHearing, CUES_AT_ONCE, cueText, cueTimes, drawnAlone, levelsOf, onsetsIn, soundOf, withoutRumble } from "@/lib/video/media/film-listener";
import { runTool, toolPath } from "@/lib/video/media/tools";
import type { MediaRecord } from "@/lib/video/media/registry";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";

const S = 1_000_000;
const RATE = 16_000;
const track = (codec: string, language?: string, more: object = {}) => ({ codec_name: codec, tags: language ? { language } : {}, ...more });
const chosen = (...streams: object[]) => chooseTrack(JSON.stringify({ streams }));

describe("the film's own subtitles (#600)", () => {
  it("reads the English track that says what is said, as text rather than as pictures", () => {
    expect(chosen(track("hdmv_pgs_subtitle", "fre"), track("hdmv_pgs_subtitle", "eng"))).toEqual({ index: 1, pictures: true });
    expect(chosen(track("hdmv_pgs_subtitle", "eng"), track("subrip", "eng"))).toEqual({ index: 1, pictures: false });
    expect(chosen(track("subrip"), track("hdmv_pgs_subtitle", "eng"))).toEqual({ index: 1, pictures: true });
    expect(chosen(track("subrip", "eng", { disposition: { forced: 1 } }), track("subrip", "eng", { tags: { language: "eng", title: "Commentary" } }))).toBeNull();
    expect(chosen(track("dvd_subtitle", "eng"), track("subrip", "ger"))).toBeNull();
    expect(chooseTrack("not json")).toBeNull();
  });

  it("knows how long a picture is on screen by what clears it or takes its place", () => {
    expect(cueTimes("1.000000,N/A,9000\n3.500000,N/A,30\n5.0,N/A,8000\n6.0,N/A,7000\n40.0,,12\nx,,\n")).toEqual([
      { startUs: S, endUs: 3.5 * S },
      { startUs: 5 * S, endUs: 6 * S },
      { startUs: 6 * S, endUs: 18 * S },
    ]);
  });

  it("reads the lines that have a picture of their own, in the order the pictures are drawn", () => {
    expect(drawnAlone([5, 20, 31])).toEqual([0, 1, 2]);
    // Two that share one are not read, and the others still are.
    expect(drawnAlone([5, 20, 20, 31])).toEqual([0, 3]);
    // A short line over a longer one that began before it is drawn first.
    expect(drawnAlone([15, 13, 31])).toEqual([1, 0, 2]);
    expect(drawnAlone([7, 7])).toEqual([]);
  });

  it("keeps what is said, and knows what is sung and what is only heard", () => {
    expect(cueText("- Who's there?\n- | am.")).toEqual({ text: "Who's there? I am." });
    expect(cueText("<i>MAN 2: Row!</i>")).toEqual({ text: "Row!" });
    expect(cueText("(DOOR\nSLAMS) Get down!")).toEqual({ text: "Get down!" });
    expect(cueText("[FOGHORN]")).toEqual({ text: "FOGHORN", kind: "sound" });
    expect(cueText("\u266a Row the boat \u266a")).toEqual({ text: "Row the boat", kind: "sung" });
    expect(cueText("# Row the boat #")).toEqual({ text: "Row the boat", kind: "sung" });
    expect(cueText(" \n")).toEqual({ text: null });
    // A mark at one end only is part of what is said, and a long run of them is read at once.
    expect(cueText("#1 is the boat")).not.toHaveProperty("kind");
    const at = Date.now();
    cueText(`${"#".repeat(1_999)}x`);
    expect(Date.now() - at).toBeLessThan(500);
  });
});

const tone = (seconds: number, hz: number, gain: number) => Float64Array.from({ length: seconds * RATE }, (_, i) => Math.sin((2 * Math.PI * hz * i) / RATE) * gain);
let seed = 7;
const noise = (seconds: number, gain: number) => Float64Array.from({ length: seconds * RATE }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * gain);
const mixed = (...parts: Float64Array[]) => parts[0].map((_, i) => parts.reduce((sum, p) => sum + (p[i] ?? 0), 0));

describe("what a stretch of film sounds like (#600)", () => {
  const quiet = noise(3, 0.002);
  const kind = (centre: Float64Array, sides: Float64Array | null) => soundOf({ centre, sides, all: sides ? mixed(centre, sides) : centre }).kind;

  it("hears a score beside an empty centre, and not one under somebody speaking", () => {
    expect(kind(quiet, tone(3, 440, 0.1))).toBe("music");
    expect(kind(mixed(quiet, noise(3, 0.06)), tone(3, 440, 0.1))).not.toBe("music");
    expect(kind(quiet, noise(3, 0.002))).toBe("room");
    expect(kind(new Float64Array(3 * RATE), new Float64Array(3 * RATE))).toBe("silence");
  });

  it("hears when something sudden begins", () => {
    const blow = new Float64Array(3 * RATE);
    blow.set(noise(0.3, 0.5), 1.5 * RATE);
    const sound = soundOf({ centre: mixed(quiet, blow), sides: null, all: mixed(quiet, blow) });
    expect(sound).toEqual({ kind: "effects", onsets: [150] });
    expect(onsetsIn(Array(100).fill(-20))).toEqual([]);
  });

  it("measures levels in steps of ten milliseconds, and leaves a rumble out", () => {
    expect(levelsOf(tone(0.1, 1_000, 1)).map(Math.round)).toEqual(Array(10).fill(-3));
    const level = (samples: Float64Array) => levelsOf(samples, samples.length)[0];
    expect(level(withoutRumble(tone(1, 30, 0.5)))).toBeLessThan(level(tone(1, 30, 0.5)) - 12);
    expect(level(withoutRumble(tone(1, 1_000, 0.5)))).toBeGreaterThan(level(tone(1, 1_000, 0.5)) - 1);
  });
});

/** A subtitle track kept as pictures: a white bar as wide as each line says, cleared at its end unless the next takes its place. */
function barsAsSubtitles(bars: ReadonlyArray<{ from: number; to: number; wide: number }>): Buffer {
  const u16 = (n: number) => [n >> 8, n & 255];
  let shown = 0;
  const packet = (at: number, ...segments: Array<[number, number[]]>) =>
    Buffer.concat(segments.map(([type, data]) => {
      const head = Buffer.alloc(13);
      head.write("PG");
      head.writeUInt32BE(Math.round(at * 90_000), 2);
      head.writeUInt8(type, 10);
      head.writeUInt16BE(data.length, 11);
      return Buffer.concat([head, Buffer.from(data)]);
    }));
  const screen = (state: number, objects: number[]) => [...u16(64), ...u16(36), 0x10, ...u16(++shown), state, 0, 0, ...objects];
  const HIGH = 8;
  return Buffer.concat(bars.flatMap(({ from, to, wide }, i) => {
    const rows = Array.from({ length: HIGH }, () => [0, 0x80 | wide, 1, 0, 0]).flat();
    const place = [...u16(2), ...u16(20)];
    const bar = packet(from,
      [0x16, screen(0x80, [1, ...u16(0), 0, 0, ...place])],
      [0x17, [1, 0, ...place, ...u16(wide), ...u16(HIGH)]],
      [0x14, [0, 0, 0, 16, 128, 128, 0, 1, 235, 128, 128, 255]],
      [0x15, [...u16(0), 0, 0xc0, 0, ...u16(rows.length + 4), ...u16(wide), ...u16(HIGH), ...rows]],
      [0x80, []]);
    if (bars[i + 1]?.from === to) return [bar];
    return [bar, packet(to, [0x16, screen(0, [0])], [0x17, [1, 0, ...u16(0), ...u16(0), ...u16(8), ...u16(8)]], [0x80, []])];
  }));
}

describe.skipIf(FFMPEG_MISSING)("subtitles kept as pictures, in a film made here", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-pictures-"));
    // Text recognition is not installed everywhere, so what stands in for it measures the bar in each picture it is given.
    const reader = path.join(dir, "reader");
    await writeFile(reader, `#!${process.execPath}
const { readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
if (process.argv[2] === "--version") process.exit(0);
const wide = (file) => execFileSync(${JSON.stringify(toolPath("ffmpeg"))}, ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "gray", "-"]).filter((v) => v < 128).length / 8;
process.stdout.write(readFileSync(process.argv[2], "utf8").trim().split("\\n").map((file) => "Boat " + wide(file) + "\\n\\f").join(""));
`);
    await chmod(reader, 0o755);
    vi.stubEnv("CREATORBRIO_TESSERACT", reader);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("gives every line the text of its own picture, though two others share one", async () => {
    const [track, file] = [path.join(dir, "s.sup"), path.join(dir, "film.mkv")];
    await writeFile(track, barsAsSubtitles([{ from: 1, to: 2, wide: 10 }, { from: 3, to: 4, wide: 20 }, { from: 5, to: 5.03, wide: 30 }, { from: 5.03, to: 5.06, wide: 40 }, { from: 7, to: 8, wide: 50 }]));
    await runTool("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=64x36:r=24:d=10", "-i", track, "-copyts", "-map", "0:v", "-map", "1:s", "-c:v", "mpeg4", "-c:s", "copy", "-metadata:s:s:0", "language=eng", file], { timeoutMs: 60_000 });
    const h = createFilmHearing({ get: async () => ({ kind: "video", facts: { audio: null, video: { width: 64, height: 36 } } }) as unknown as MediaRecord, originalPath: () => file });
    const cues = (await h.cues({ mediaId: "m", inUs: 0, outUs: 10 * S }))!;
    expect(cues.map((c) => [Math.round(c.startUs / 10_000) / 100, c.text])).toEqual([[1, "Boat 10"], [3, "Boat 20"], [5, null], [5.03, null], [7, "Boat 50"]]);
  });
});

describe.skipIf(FFMPEG_MISSING)(`a film made here${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  let dir: string;
  let file: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "creatorbrio-listener-"));
    file = path.join(dir, "film.mkv");
    await writeFile(path.join(dir, "s.srt"), "1\n00:00:01,000 --> 00:00:02,500\n- Who rows tonight?\n\n2\n00:00:04,000 --> 00:00:05,000\n(FOGHORN)\n");
    await runTool("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=gray:s=64x36:r=24:d=6", "-f", "lavfi", "-i", "aevalsrc=0.0005*random(0)+0.8*(random(1)-0.5)*between(t\\,3\\,3.4):s=48000:d=6", "-i", path.join(dir, "s.srt"), "-map", "0:v", "-map", "1:a", "-map", "2:s", "-c:v", "mpeg4", "-c:a", "pcm_s16le", "-c:s", "srt", "-metadata:s:s:0", "language=eng", file], { timeoutMs: 60_000 });
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));
  const hearing = (to = () => file) => createFilmHearing({ get: async () => ({ kind: "video", facts: { audio: { codec: "pcm_s16le", channels: 1, sampleRate: 48_000, track: 0 }, video: { width: 64, height: 36 } } }) as unknown as MediaRecord, originalPath: to });
  const range = (from: number, to: number) => ({ mediaId: "m", inUs: from * S, outUs: to * S });

  it("says what is said in a stretch of it and what is heard there, in the time of the film", async () => {
    const h = hearing();
    expect(await h.cues(range(0.5, 6))).toEqual([{ startUs: S, endUs: 2.5 * S, text: "Who rows tonight?" }, { startUs: 4 * S, endUs: 5 * S, text: "FOGHORN", kind: "sound" }]);
    expect(await h.cues(range(2, 3))).toHaveLength(1);
    const heard = (await h.heard(range(2, 4)))!;
    expect(heard.kind).toBe("effects");
    expect(heard.onsets).toHaveLength(1);
    expect(Math.abs(heard.onsets![0] - 3 * S)).toBeLessThanOrEqual(20_000);
    const levels = (await h.voice!(range(2.5, 3.5)))!;
    // To the end of a packet, so a few steps can be missing at its end.
    expect(levels.length).toBeGreaterThan(90);
    expect(levels[70] - levels[20]).toBeGreaterThan(30);
  });

  it("draws no more lines at once than FFmpeg can choose", async () => {
    const frames = Array.from({ length: CUES_AT_ONCE }, (_, i) => 5000 + 3 * i);
    const { stdout } = await runTool("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=black:s=16x16:r=10:d=520", "-vf", `select='${choosing(frames)}'`, "-fps_mode", "passthrough", "-f", "framemd5", "pipe:1"], { timeoutMs: 60_000 });
    expect(stdout.split("\n").filter((l) => /^0,/.test(l))).toHaveLength(CUES_AT_ONCE);
  });

  it("says that it cannot when the film is not there, and passes a stop on", async () => {
    const gone = hearing(() => path.join(dir, "gone.mkv"));
    expect([await gone.heard(range(0, 1)), await gone.cues(range(0, 1)), await gone.voice!(range(0, 1))]).toEqual([null, null, null]);
    const stop = new AbortController();
    stop.abort();
    await expect(hearing().heard(range(0, 1), stop.signal)).rejects.toThrow();
  });
});
