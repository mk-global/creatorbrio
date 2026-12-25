/**
 * The film's own sound (#544): which track of a file is chosen, that every
 * reader of an original uses it, and that videos from before the rule are
 * looked at once, with only those whose sound was wrong made again. The files
 * are synthetic, and whisper.cpp is a stand-in that keeps what it was given to
 * hear. The export's mix is in render-execute.test.ts.
 */
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { analyserKey, shotsAnalyser, speechAnalyser, SPEECH_LATER_TRACK, subtitlesAnalyser } from "@/lib/video/library/analysers";
import { createDialogueVerifier } from "@/lib/video/library/dialogue-check";
import { SceneSummaries } from "@/lib/video/library/scene-run";
import { SCENES_EFFORT, SCENES_FILE, SCENES_MODEL, SCENES_PROMPT_VERSION, scenesIdentity, silentScenes } from "@/lib/video/library/scenes";
import { readAnalysis, readStoredLibrarySnapshot } from "@/lib/video/library/snapshot";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { METHOD_VERSION, readUnderstanding, UNDERSTANDING_EFFORT, UNDERSTANDING_FILE, UNDERSTANDING_MODEL, understandingIdentity } from "@/lib/video/library/understanding/store";
import { Understandings } from "@/lib/video/library/understanding/run";
import { CollectionStore } from "@/lib/video/media/collections";
import { parseProbe, soundStream } from "@/lib/video/media/facts";
import { MediaJobs, PREVIEW, type JobKind, type JobOptions } from "@/lib/video/media/jobs";
import { buildDerived } from "@/lib/video/media/proxy";
import { MediaRegistry, soundChosen, type MediaRecord } from "@/lib/video/media/registry";
import { ffmpegDecodesSound, toolPath } from "@/lib/video/media/tools";
import { WHISPER_MODEL_ENV } from "@/lib/video/narration/whisper";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { transcript } from "./helpers/scene-fixtures";
import { COMMENTARY_HZ, FILM_HZ, toneOf, twoTrackFilm } from "./helpers/two-track-film";

const run = promisify(execFile);
type Track = { channels?: number; language?: string; title?: string; handler?: string; flags?: string[]; codec?: string | null };

/** What ffprobe says of a film with these sound tracks, as far as the facts read it. */
function probed(...tracks: Track[]) {
  const sound = tracks.map((t) => ({
    codec_type: "audio",
    ...(t.codec === null ? {} : { codec_name: t.codec ?? "aac" }),
    sample_rate: "48000",
    channels: t.channels ?? 2,
    disposition: Object.fromEntries((t.flags ?? []).map((flag) => [flag, 1])),
    tags: { ...(t.language ? { language: t.language } : {}), ...(t.title ? { title: t.title } : {}), ...(t.handler ? { handler_name: t.handler } : {}) },
  }));
  const picture = { codec_type: "video", codec_name: "h264", width: 1920, height: 1080, r_frame_rate: "24/1", avg_frame_rate: "24/1" };
  return parseProbe(JSON.stringify({ format: { format_name: "matroska,webm", duration: "60.0" }, streams: [picture, ...sound] }));
}
const chosen = (...tracks: Track[]) => probed(...tracks).audio?.track;
const DEFAULT = ["default"];

describe("which sound track is the film's", () => {
  it("is the only one, or the first of equal ones, and none in a silent file", () => {
    expect(probed({ channels: 2, flags: DEFAULT }).audio).toEqual({ track: 0, codec: "aac", sampleRate: 48_000, channels: 2 });
    expect(chosen({ flags: ["comment"], title: "Commentary" })).toBe(0);
    expect(chosen({}, {}, {})).toBe(0);
    expect(probed().audio).toBeUndefined();
  });

  it("is the 5.1 track after a stereo default without a title in the same language, with its own facts", () => {
    expect(probed({ language: "eng", flags: DEFAULT }, { language: "eng", channels: 6, codec: "ac3" }).audio).toEqual({ track: 1, codec: "ac3", sampleRate: 48_000, channels: 6 });
    expect(chosen({ language: "eng", channels: 6, flags: DEFAULT }, { language: "eng" })).toBe(0);
  });

  it("is never one marked or titled as a commentary or an audio description while there is another, whatever its channels", () => {
    for (const aside of [{ flags: ["comment"] }, { flags: ["visual_impaired"] }, { flags: ["descriptions"] }, { title: "Director's Commentary" }, { title: "Audiokommentar" }, { title: "Commentaire" }, { title: "English [Audio Description]" }, { title: "Descriptive Audio" }, { handler: "Cast commentary" }] satisfies Track[]) {
      const track = { ...aside, channels: 6, flags: [...(aside.flags ?? []), "default"] };
      expect(chosen(track, { channels: 2 }), JSON.stringify(aside)).toBe(1);
      expect(chosen({ channels: 1 }, track), JSON.stringify(aside)).toBe(0);
    }
    // Every track is an aside: the other rules decide between them.
    expect(chosen({ title: "Commentary 1" }, { title: "Commentary 2", channels: 6 })).toBe(1);
    expect(chosen({ handler: "SoundHandler", title: "Surround 5.1" }, { title: "Stereo" })).toBe(0);
  });

  it("stays in the language of the track the file would play, even when a larger one is in another", () => {
    expect(chosen({ language: "eng", flags: DEFAULT }, { language: "deu", channels: 6 })).toBe(0);
    expect(chosen({ language: "deu", channels: 6 }, { language: "eng", flags: DEFAULT }, { language: "ENG", channels: 6 })).toBe(2);
    // No default: the first is played. A track that names no language is not known to be in the same one.
    expect(chosen({ language: "eng" }, { channels: 6 })).toBe(0);
    expect(chosen({}, { language: "und", channels: 6 })).toBe(1);
    // The played track is the commentary, and only another language is left.
    expect(chosen({ language: "eng", flags: ["default", "comment"] }, { language: "jpn" })).toBe(1);
  });

  it.skipIf(FFMPEG_MISSING)("is never one the installed FFmpeg cannot decode while there is another", () => {
    expect(chosen({ language: "eng", flags: DEFAULT }, { language: "eng", channels: 6, codec: "nosuchcodec" })).toBe(0);
    expect(chosen({ title: "Commentary" }, { channels: 6, codec: "nosuchcodec" })).toBe(0);
    expect(chosen({ codec: "nosuchcodec" })).toBe(0);
    expect(chosen({ codec: "nosuchcodec" }, { codec: "nosuchcodec", channels: 6 })).toBe(1);
  });

  it("is the default among tracks that are otherwise equal, and never one that cannot be read", () => {
    expect(chosen({}, { flags: DEFAULT })).toBe(1);
    expect(chosen({ channels: 2 }, { channels: 6, codec: null })).toBe(0);
  });

  it("is named to FFmpeg by its place among the sound tracks, the first for facts from before", () => {
    expect([soundStream({ track: 1 }), soundStream({}), soundStream(undefined)]).toEqual(["a:1", "a:0", "a:0"]);
  });
});

// ---------------------------------------------------------------------------

const roots: string[] = [];
const running: { stop(): void; idle(): Promise<void> }[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) {
    r.stop();
    await r.idle();
  }
});
afterAll(async () => {
  for (const dir of roots) await rm(dir, { recursive: true, force: true });
});
const quiet = () => undefined;
const near = (hz: number, tone: number) => Math.abs(hz - tone) < tone * 0.05;
const RIGHTS = { basis: "open-licence", licence: "CC BY 4.0", credits: ["Synthetic"], use: "publishable", note: null } as const;
/** The names today's library is stored under, spelled out: they must not change for a video whose sound was right. */
const OLD_SPEECH = { id: "creatorbrio.speech", version: "1" };
const OLD_SHOTS = { id: "creatorbrio.shots", version: "1" };

describe.skipIf(FFMPEG_MISSING)(`the film's sound in real files${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  let sources: string;
  let heard: string;
  let model: string;
  let films: Record<"commentary" | "film", string>;

  beforeAll(async () => {
    sources = await realpath(await mkdtemp(path.join(tmpdir(), "cb-film-sound-")));
    roots.push(sources);
    films = { commentary: await twoTrackFilm(sources, "commentary-first.mkv", "commentary"), film: await twoTrackFilm(sources, "film-first.mkv", "film") };
    heard = path.join(sources, "heard");
    await mkdir(heard);
    model = path.join(sources, "model.bin");
    await writeFile(model, "stand-in");
    // Keeps each file it is asked to hear, and hears "Hello there." in it.
    const whisper = path.join(sources, "whisper-cli");
    await writeFile(whisper, `#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = "-f" ]; then cp "$2" "${heard}/$$.wav"; fi\n  shift\ndone\necho "[00:00:01.500 --> 00:00:01.900]  Hello"\necho "[00:00:01.900 --> 00:00:02.300]  there."\n`);
    await chmod(whisper, 0o755);
    vi.stubEnv("CREATORBRIO_WHISPER_CLI", whisper);
  }, 60_000);
  afterAll(() => vi.unstubAllEnvs());

  async function setup() {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "cb-film-sound-")));
    roots.push(root);
    for (const file of await readdir(heard)) await rm(path.join(heard, file));
    const registry = new MediaRegistry({ dataDir: path.join(root, "data") });
    await new CollectionStore(registry).create({ id: "films", title: "Films", rights: { ...RIGHTS, credits: [...RIGHTS.credits] } });
    return { root, registry };
  }
  /** The media jobs as they ship, with a preview that only counts and says which track it was asked for. */
  function runner(registry: MediaRegistry, options: JobOptions = {}) {
    const previews: string[] = [];
    const speech = { env: { [WHISPER_MODEL_ENV]: model } };
    const jobs = new MediaJobs(registry, {
      builder: async (record, _original, dir) => {
        previews.push(soundStream(record.facts.audio));
        await writeFile(path.join(dir, "proxy.mp4"), soundStream(record.facts.audio));
        return { files: ["proxy.mp4"], color: "sdr" };
      },
      analysers: [subtitlesAnalyser(), shotsAnalyser(), speechAnalyser(undefined, speech), speechAnalyser(SPEECH_LATER_TRACK, speech)] as JobKind[],
      backoff: () => 1,
      log: quiet,
      ...options,
    });
    running.push(jobs);
    return { jobs, previews };
  }
  const finish = async (jobs: MediaJobs) => {
    await jobs.start();
    await jobs.idle();
  };
  const dirOf = (registry: MediaRegistry, record: MediaRecord, by: { id: string; version: string }) => path.join(registry.filesDir(record), "analysis", encodeURIComponent(`${by.id}@${by.version}`));
  const onDisk = async (registry: MediaRegistry, mediaId: string) => JSON.parse(await readFile(path.join(registry.objectDir(mediaId), "record.json"), "utf-8")) as MediaRecord;
  const jobFiles = async (registry: MediaRegistry, mediaId: string) => {
    const dir = registry.objectDir(mediaId);
    const names = ["job.json", ...(await readdir(path.join(dir, "analysis-jobs"))).sort().map((n) => path.join("analysis-jobs", n))];
    return Object.fromEntries(await Promise.all(names.map(async (n) => [n, await readFile(path.join(dir, n), "utf-8")])));
  };

  /**
   * A video as CreatorBrio left it before #544: the first track's facts, whose place they do not name, its preview, and a
   * transcript heard in that track with the scene summaries and the understanding made from it.
   */
  async function before(registry: MediaRegistry, record: MediaRecord): Promise<MediaRecord> {
    const { mediaId } = record;
    const shot = { id: "t00001", startUs: 0, endUs: record.facts.durationUs! };
    const first = { codec: "aac", sampleRate: 48_000, channels: record.facts.audio!.track === 0 ? record.facts.audio!.channels : 2 };
    const old: MediaRecord = { ...record, facts: { ...record.facts, audio: first } };
    const dir = registry.objectDir(mediaId);
    await mkdir(path.join(dir, "analysis-jobs"), { recursive: true });
    await writeFile(path.join(dir, "record.json"), JSON.stringify(old));
    const at = "2026-12-01T00:00:00.000Z";
    const job = (output: unknown, kind?: string) => JSON.stringify({ version: 1, mediaId, ...(kind ? { kind } : {}), state: "succeeded", attempts: 1, updatedAt: at, output, history: [{ at, event: "succeeded" }] });
    await writeFile(path.join(dir, "job.json"), job({ files: ["proxy.mp4"], color: "sdr" }));
    const place = async (by: { id: string; version: string }, file: string, value: unknown, asJob = true) => {
      await mkdir(dirOf(registry, record, by), { recursive: true });
      await writeFile(path.join(dirOf(registry, record, by), file), JSON.stringify(value));
      if (asJob) await writeFile(path.join(dir, "analysis-jobs", `${encodeURIComponent(`${by.id}@${by.version}`)}.json`), job({ analyser: `${by.id}@${by.version}` }, `${by.id}@${by.version}`));
    };
    await mkdir(registry.filesDir(record), { recursive: true });
    await writeFile(registry.derivedPath(record, "proxy.mp4"), "the old preview");
    await place({ id: "creatorbrio.subtitles", version: "1" }, "transcript.json", { stream: null, transcript: null, none: "no-text-subtitles" });
    await place(OLD_SHOTS, "shots.json", { threshold: 0.3, shots: [shot] });
    await place(OLD_SPEECH, "transcript.json", { source: null, transcript: { ...transcript(mediaId, [{ at: 0, words: ["Heard", "before."] }]), engine: OLD_SPEECH.id }, none: null });
    const inputs = { transcript: OLD_SPEECH, shots: OLD_SHOTS };
    await place(scenesIdentity(inputs.transcript, inputs.shots), SCENES_FILE, { promptVersion: SCENES_PROMPT_VERSION, model: SCENES_MODEL, effort: SCENES_EFFORT, inputs, writtenAt: at, costUsd: 0.1, droppedCharacters: 0, scenes: silentScenes([shot]) }, false);
    const moment = { id: "m0001", startUs: 0, endUs: shot.endUs, firstShotId: shot.id, lastShotId: shot.id, newScene: true, place: "", seen: "A pattern.", people: [], kinds: [], reading: "", feeling: "", told: "now", said: [], pictures: [{ atUs: 0, shows: "", use: [], means: "" }], printed: [], worth: 1 };
    const story = { synopsis: "It moves.", people: [], threads: [], links: [], relationships: [], themes: [], statements: [], corrections: [] };
    await place(understandingIdentity(inputs), UNDERSTANDING_FILE, { method: METHOD_VERSION, model: UNDERSTANDING_MODEL, effort: UNDERSTANDING_EFFORT, inputs, writtenAt: at, costUsd: 0.4, told: [], shots: [shot], moments: [moment], story }, false);
    // Every process reads the records again, as after any change to one.
    return (await new MediaRegistry({ dataDir: registry.dataDir }).get(mediaId))!;
  }
  /** What the library holds of a video, and the version everything made from it is known by. */
  async function library(registry: MediaRegistry, mediaId: string) {
    const analysis = await readAnalysis(registry, mediaId);
    const understanding = analysis && (await readUnderstanding(registry, (await registry.get(mediaId))!, analysis));
    return { analysis, understanding, version: createSourceLibrary(await readStoredLibrarySnapshot(registry)).version };
  }
  /** One old video in the collection, in a registry that has read nothing yet. */
  async function oldVideo(first: "commentary" | "film") {
    const s = await setup();
    const { record } = await s.registry.importPath(films[first]);
    await new CollectionStore(s.registry).addMedia("films", record.mediaId);
    const old = await before(s.registry, (await s.registry.get(record.mediaId))!);
    return { ...s, registry: new MediaRegistry({ dataDir: s.registry.dataDir }), mediaId: record.mediaId, old };
  }

  it("transcribes, previews and checks a new file with the second track when the commentary comes first, and with the first when the film does", { timeout: 60_000 }, async () => {
    for (const [first, track] of [["commentary", 1], ["film", 0]] as const) {
      const { root, registry } = await setup();
      const { record } = await registry.importPath(films[first]);
      expect(record.facts.audio).toMatchObject({ track, channels: 6 });

      // The preview and its waveform, whose first second is the film's silence.
      const out = path.join(root, "derived");
      await mkdir(out);
      await buildDerived(record, registry.originalPath(record), out, new AbortController().signal);
      expect(near(await toneOf(path.join(out, "proxy.mp4")), FILM_HZ)).toBe(true);
      const { peaks, peaksPerSecond } = JSON.parse(await readFile(path.join(out, "peaks.json"), "utf-8")) as { peaks: number[]; peaksPerSecond: number };
      expect(Math.max(...peaks.slice(0, 0.9 * peaksPerSecond))).toBeLessThan(5);
      expect(Math.max(...peaks.slice(1.5 * peaksPerSecond))).toBeGreaterThan(20);

      // What speech recognition is given, and the one transcript job the video has.
      const { jobs } = runner(registry);
      await finish(jobs);
      const files = await readdir(heard);
      expect(files).toHaveLength(1);
      // The segment starts where the first silence ends, so the film's tone fills it.
      expect(near(await toneOf(path.join(heard, files[0]), 0.5, 1.5), FILM_HZ)).toBe(true);
      expect(jobs.analysesFor(record).filter((key) => key.startsWith("creatorbrio.speech@"))).toEqual([track === 0 ? "creatorbrio.speech@1" : analyserKey(SPEECH_LATER_TRACK)]);
      await new CollectionStore(registry).addMedia("films", record.mediaId);
      const source = createSourceLibrary(await readStoredLibrarySnapshot(registry));
      const words = source.analysis(record.mediaId)!.transcript.words;
      expect(words.map((w) => w.text)).toEqual(["Hello", "there."]);

      // The check of a quoted line.
      let tone = 0;
      const verify = createDialogueVerifier({
        registry,
        hearer: { unready: async () => null, identity: () => "measuring", hear: async (wav) => ((tone = await toneOf(wav, 0, 1)), ["Hello", "there."]) },
      });
      await verify(source, { source: { mediaId: record.mediaId, inUs: 1_500_000, outUs: 3_000_000 }, anchor: { mediaId: record.mediaId, fromWordId: words[0].id, toWordId: words[1].id } });
      expect(near(tone, FILM_HZ)).toBe(true);
    }
    expect(near(await toneOf(films.commentary), COMMENTARY_HZ)).toBe(true);
  });

  it("makes nothing again for a video from before whose film sound comes first: its files, versions and fingerprints stay as they are", { timeout: 60_000 }, async () => {
    const { registry, mediaId, old } = await oldVideo("film");
    expect(soundChosen(old)).toBe(false);
    const was = await library(registry, mediaId);
    expect(was.analysis).toMatchObject({ analysers: { transcript: OLD_SPEECH, shots: OLD_SHOTS, scenes: scenesIdentity(OLD_SPEECH, OLD_SHOTS) } });
    expect(was.understanding!.by).toEqual(understandingIdentity({ transcript: OLD_SPEECH, shots: OLD_SHOTS }));
    const files = await jobFiles(registry, mediaId);
    const folders = await readdir(path.join(registry.filesDir(old), "analysis"));

    const { jobs, previews } = runner(registry);
    await finish(jobs);
    expect(await onDisk(registry, mediaId)).toEqual({ ...old, facts: { ...old.facts, audio: { ...old.facts.audio, track: 0 } } });
    expect(await library(registry, mediaId)).toEqual(was);
    expect(await jobFiles(registry, mediaId)).toEqual(files);
    expect(await readdir(path.join(registry.filesDir(old), "analysis"))).toEqual(folders);
    expect(await readFile(registry.derivedPath(old, "proxy.mp4"), "utf-8")).toBe("the old preview");
    expect([previews, await readdir(heard)]).toEqual([[], []]);
  });

  it("makes the preview and the transcript again, once, for a video from before whose commentary comes first, and reads nothing made from it", { timeout: 60_000 }, async () => {
    const { registry, mediaId } = await oldVideo("commentary");
    expect((await library(registry, mediaId)).analysis!.transcript.words[0].text).toBe("Heard");

    const { jobs, previews } = runner(registry);
    const made: string[] = [];
    jobs.onMade = (id) => void made.push(id);
    await finish(jobs);
    expect(await onDisk(registry, mediaId)).toMatchObject({ facts: { audio: { track: 1, channels: 6 } }, collection: { id: "films" } });
    expect(await jobs.read(mediaId, PREVIEW)).toMatchObject({ state: "succeeded", output: { track: 1 } });
    expect([previews, (await readdir(heard)).length, made.length]).toEqual([["a:1"], 1, 3]);
    const now = await library(registry, mediaId);
    expect(now.analysis).toMatchObject({ analysers: { transcript: SPEECH_LATER_TRACK, shots: OLD_SHOTS, scenes: null }, scenes: [] });
    expect(now.analysis!.transcript.words.map((w) => w.text)).toEqual(["Hello", "there."]);
    // The understanding was made from what the commentary says, though its moments still fit the shots.
    expect(now.understanding).toBeNull();

    const files = await jobFiles(registry, mediaId);
    const again = runner(new MediaRegistry({ dataDir: registry.dataDir }));
    await finish(again.jobs);
    expect([again.previews, (await readdir(heard)).length]).toEqual([[], 1]);
    expect(await jobFiles(registry, mediaId)).toEqual(files);
  });

  it("stops reading the old transcript as soon as the choice is known, and finishes after a stop at any point", { timeout: 60_000 }, async () => {
    const { registry, mediaId, old } = await oldVideo("commentary");
    // Stopped right after the choice was written: the record alone says what is left to do.
    await registry.chooseSound(old);
    expect(await readAnalysis(registry, mediaId)).toBeNull();

    // Stopped again while the preview is made.
    let reached = () => {};
    const building = new Promise<void>((resolve) => (reached = resolve));
    const first = runner(registry, {
      builder: (_record, _original, _dir, signal) => {
        reached();
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("stopped"))));
      },
    });
    void first.jobs.start();
    await building;
    first.jobs.stop();
    await first.jobs.idle();
    expect(await first.jobs.read(mediaId)).toMatchObject({ state: "running" });

    const second = runner(new MediaRegistry({ dataDir: registry.dataDir }));
    await finish(second.jobs);
    expect(second.previews).toEqual(["a:1"]);
    expect((await library(registry, mediaId)).analysis!.analysers.transcript).toEqual(SPEECH_LATER_TRACK);
  });

  it("waits for a drive that is away without failing the video, and goes on by itself when it is back", { timeout: 60_000 }, async () => {
    const { root, registry } = await setup();
    const drive = path.join(root, "drive");
    await mkdir(drive);
    const film = await twoTrackFilm(drive, "episode.mkv", "commentary");
    const { record } = await registry.referencePath(film, path.join(drive, "index"));
    const old = await before(registry, record);
    const { mediaId } = old;
    const untouched = await stat(film);
    await rename(drive, `${drive} away`);

    const fresh = new MediaRegistry({ dataDir: registry.dataDir });
    const { jobs, previews } = runner(fresh, { lookAgainMs: 50 });
    await finish(jobs);
    expect(await onDisk(registry, mediaId)).toEqual(old);
    for (const key of [PREVIEW, ...jobs.analysesFor(old)]) expect((await jobs.read(mediaId, key))!.state).toBe("succeeded");
    // Kept from running on what may be the wrong track, even when asked for.
    expect(previews).toEqual([]);

    await rename(`${drive} away`, drive);
    await vi.waitFor(async () => expect((await readAnalysis(fresh, mediaId))?.analysers.transcript).toEqual(SPEECH_LATER_TRACK), { timeout: 30_000, interval: 50 });
    expect(previews).toEqual(["a:1"]);
    expect(await stat(film)).toMatchObject({ size: untouched.size, mtimeMs: untouched.mtimeMs, mode: untouched.mode });
  });

  it("keeps what is still to be made again queued while the drive is away, also after a restart", { timeout: 60_000 }, async () => {
    const { root, registry } = await setup();
    const drive = path.join(root, "drive");
    await mkdir(drive);
    const { record } = await registry.referencePath(await twoTrackFilm(drive, "episode.mkv", "commentary"), path.join(drive, "index"));
    const { mediaId } = record;
    await registry.chooseSound(await before(registry, record));
    await rename(drive, `${drive} away`);

    const { jobs, previews } = runner(new MediaRegistry({ dataDir: registry.dataDir }), { lookAgainMs: 200 });
    await finish(jobs);
    for (const key of [PREVIEW, analyserKey(SPEECH_LATER_TRACK)]) expect(await jobs.read(mediaId, key)).toMatchObject({ state: "queued", attempts: 0 });
    await rename(`${drive} away`, drive);
    await vi.waitFor(async () => expect((await jobs.read(mediaId, analyserKey(SPEECH_LATER_TRACK)))!.state).toBe("succeeded"), { timeout: 30_000, interval: 50 });
    expect(previews).toEqual(["a:1"]);
  });

  it("keeps a preview still to be made queued while the drive of a video whose sound is not chosen is away", { timeout: 60_000 }, async () => {
    const { root, registry } = await setup();
    const drive = path.join(root, "drive");
    await mkdir(drive);
    const { record } = await registry.referencePath(await twoTrackFilm(drive, "episode.mkv", "commentary"), path.join(drive, "index"));
    const { mediaId } = record;
    await before(registry, record);
    const file = path.join(registry.objectDir(mediaId), "job.json");
    await writeFile(file, JSON.stringify({ version: 1, mediaId, state: "queued", attempts: 0, updatedAt: "2026-12-01T00:00:00.000Z", history: [] }));
    await rename(drive, `${drive} away`);

    const { jobs, previews } = runner(new MediaRegistry({ dataDir: registry.dataDir }), { lookAgainMs: 200 });
    await finish(jobs);
    expect(await jobs.read(mediaId)).toMatchObject({ state: "queued", attempts: 0 });
    await rename(`${drive} away`, drive);
    await vi.waitFor(async () => expect((await jobs.read(mediaId))!.state).toBe("succeeded"), { timeout: 30_000, interval: 50 });
    expect(previews).toEqual(["a:1"]);
  });

  it.skipIf(process.getuid?.() === 0)("waits in the same way for a drive that answers and refuses its files, or its working folder", { timeout: 60_000 }, async () => {
    for (const refused of ["episode.mkv", path.join("index", "tmp")]) {
      const { root, registry } = await setup();
      const drive = path.join(root, "drive");
      await mkdir(path.join(drive, "index", "tmp"), { recursive: true });
      const { record } = await registry.referencePath(await twoTrackFilm(drive, "episode.mkv", "commentary"), path.join(drive, "index"));
      const { mediaId } = record;
      await registry.chooseSound(await before(registry, record));
      const withheld = path.join(drive, refused);
      const { mode } = await stat(withheld);
      await chmod(withheld, 0);
      const { jobs, previews } = runner(registry, { lookAgainMs: 200 });
      try {
        await finish(jobs);
        for (const key of [PREVIEW, analyserKey(SPEECH_LATER_TRACK)]) expect(await jobs.read(mediaId, key), refused).toMatchObject({ state: "queued", attempts: 0 });
      } finally {
        await chmod(withheld, mode);
      }
      await vi.waitFor(async () => expect((await jobs.read(mediaId, analyserKey(SPEECH_LATER_TRACK)))!.state).toBe("succeeded"), { timeout: 30_000, interval: 50 });
      expect(previews).toEqual(["a:1"]);
    }
  });

  it("tells the summaries and the watching of a video whose sound something else chose meanwhile", { timeout: 60_000 }, async () => {
    const { root, registry } = await setup();
    const drive = path.join(root, "drive");
    await mkdir(drive);
    const { record } = await registry.referencePath(await twoTrackFilm(drive, "episode.mkv", "film"), path.join(drive, "index"));
    const old = await before(registry, record);
    await rename(drive, `${drive} away`);
    const { jobs } = runner(registry, { lookAgainMs: 200 });
    const made: string[] = [];
    jobs.onMade = (id) => void made.push(id);
    await finish(jobs);
    expect(made).toEqual([]);
    await rename(`${drive} away`, drive);
    // As a render or a run does before it reads the video.
    await registry.chooseSound(old);
    await vi.waitFor(() => expect(made).toEqual([record.mediaId]), { timeout: 10_000, interval: 50 });
  });

  it.skipIf(ffmpegDecodesSound("ac4"))("makes the preview of a film whose larger track this FFmpeg cannot decode from the one it can", { timeout: 60_000 }, async () => {
    const { root, registry } = await setup();
    // An AC-3 track whose sample description says AC-4, which FFmpeg knows and has no decoder for.
    const made = path.join(root, "ac3.mp4");
    await run(toolPath("ffmpeg")!, ["-v", "error", "-i", await twoTrackFilm(root, "film.mkv", "commentary"), "-map", "0", "-c", "copy", "-c:a:1", "ac3", made]);
    const bytes = await readFile(made);
    bytes.write("ac-4", bytes.indexOf("ac-3"), "latin1");
    const film = path.join(root, "ac4.mp4");
    await writeFile(film, bytes);
    const { record } = await registry.importPath(film);
    expect(record.facts.audio).toMatchObject({ track: 0, codec: "aac" });
    const { jobs } = runner(registry, { builder: buildDerived, analysers: [] });
    await finish(jobs);
    expect((await jobs.read(record.mediaId))!.state).toBe("succeeded");
    expect(near(await toneOf(registry.derivedPath(record, "proxy.mp4")), COMMENTARY_HZ)).toBe(true);
  });

  it("pays for no summary and no watching of a video before its sound was looked at", { timeout: 60_000 }, async () => {
    const { registry, mediaId, old } = await oldVideo("commentary");
    for (const by of [scenesIdentity(OLD_SPEECH, OLD_SHOTS), understandingIdentity({ transcript: OLD_SPEECH, shots: OLD_SHOTS })]) await rm(dirOf(registry, old, by), { recursive: true });
    const asked: string[] = [];
    const scenes = new SceneSummaries(registry, { caller: async (input) => (asked.push(input), { status: "failed", costUsd: 0, message: "stand-in" }), enabled: true, log: quiet });
    const understanding = new Understandings(registry, { caller: async () => (asked.push("watch"), { status: "failed", costUsd: 0, message: "stand-in" }), frames: async () => [], enabled: true, log: quiet });
    running.push(scenes, understanding);
    const look = async () => {
      for (const lane of [scenes, understanding]) {
        lane.wake(mediaId);
        await lane.idle();
      }
    };
    await look();
    expect([scenes.of(mediaId).state, understanding.of(mediaId).state, asked]).toEqual(["waiting", "waiting", []]);
    await finish(runner(registry).jobs);
    await look();
    expect(asked.length).toBeGreaterThan(0);
    expect(asked[0]).toContain("Hello there.");
    expect(asked.join()).not.toContain("Heard");
  });

  it("loses no collection to a choice made at the same moment", async () => {
    const { registry } = await setup();
    const { record } = await registry.importPath(films.commentary);
    const old = await before(registry, record);
    for (let i = 0; i < 5; i++) {
      await writeFile(path.join(registry.objectDir(record.mediaId), "record.json"), JSON.stringify(old));
      await rm(path.join(registry.objectDir(record.mediaId), "collection-claim.json"), { force: true });
      const both = new MediaRegistry({ dataDir: registry.dataDir });
      await Promise.all([both.chooseSound(old), both.assignToCollection(record.mediaId, { id: "films", rights: { basis: "open-licence", licence: "CC BY 4.0" } })]);
      expect(await onDisk(registry, record.mediaId)).toMatchObject({ facts: { audio: { track: 1 } }, collection: { id: "films" } });
    }
  });

  it("reads a record whose track is not a whole number as no record", async () => {
    const { registry } = await setup();
    const { record } = await registry.importPath(films.film);
    await writeFile(path.join(registry.objectDir(record.mediaId), "record.json"), JSON.stringify({ ...record, facts: { ...record.facts, audio: { ...record.facts.audio, track: "0 -i /etc/hosts" } } }));
    expect(await new MediaRegistry({ dataDir: registry.dataDir }).get(record.mediaId)).toBeNull();
  });
});
