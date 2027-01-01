/**
 * Writing a part into the video (#622): everything it needs is found,
 * measured or spoken first, then it is laid and put in place of what was
 * there as one step, and whatever comes after it moves along.
 */
import { BACKGROUND_GENERATOR, backgroundInput, groundOf, writeBackground } from "@/lib/video/autopilot/materialize";
import { USUAL_VOICE_LUFS } from "@/lib/video/autopilot/music";
import { DEFAULT_ACCENT } from "@/lib/video/capabilities/emit";
import { imagesOf, NO_PLACEMENT, readMotionGraphic } from "@/lib/video/motion/design";
import { brandStyle, inBrandOf } from "@/lib/video/motion/brand";
import { getGraphic } from "@/lib/video/motion/store";
import type { MotionGraphic } from "@/lib/video/motion/types";
import { realizationDigest, type NewClip, type ProductionOp } from "@/lib/video/production/changes";
import { BACKGROUND_LABEL, STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { sceneSpan } from "@/lib/video/production/scene-span";
import type { MediaRecord } from "@/lib/video/media/registry";
import { framesToMs, framesToSourceSpanUs } from "@/lib/video/production/time";
import { DEFAULT_BRAND } from "@/types/brand";
import type { FrameRate, MediaRole, Production, Scene, ScriptLine, Track, TranscriptWord } from "@/types/production";
import { Desk } from "./desk";
import { clipsOf, lengthOf } from "./describe";
import { findWords, layPart, type FilmFacts, type GraphicCue, type LaidPart, type PartMaterial, type PartSpec, type Picture } from "./parts";
import { clock, isRecord, ToolRefusal, type Fields } from "./read";
import { Narrator, type Spoken } from "./voice";

/** What is read around a picture to tell how loud it is, where its length is not known yet. */
const HEARD_US = 6_000_000;
const sectionOf = (partId: string) => `${partId}-s`;

export interface Written {
  spec: PartSpec;
  laid: LaidPart;
  voices: ReadonlyMap<number, Spoken>;
  /** Media the clips use, with what each is in the video. */
  media: Array<{ record: Pick<MediaRecord, "mediaId">; role: MediaRole; label: string }>;
}

/** Values Claude gives a graphic, with the film and pictures they name made into the library's own. */
async function valuesOf(desk: Desk, value: unknown): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map((v) => valuesOf(desk, v)));
  if (!isRecord(value)) return value;
  const focus = value.focus === undefined ? {} : { focus: value.focus };
  if (typeof value.film === "string") {
    const { mediaId } = await desk.film(value.film);
    const at = typeof value.at === "number" ? Math.round(value.at * 1_000_000) : typeof value.at === "string" ? clockUs(value.at) : 0;
    return { mediaId, frameUs: at, ...focus };
  }
  if (typeof value.image === "string") return { mediaId: (await desk.own(value.image, "image")).mediaId, ...focus };
  return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await valuesOf(desk, v)] as const)));
}
const clockUs = (text: string): number => Math.round(text.split(":").reduce((sum, p) => sum * 60 + Number(p), 0) * 1_000_000) || 0;

/** A graphic of the library as this video shows it: in the brand's look, with what Claude wrote in it. */
export async function graphicFor(desk: Desk, doc: Production, cue: GraphicCue): Promise<{ graphic: MotionGraphic; seconds: number; examples: string[] }> {
  const library = await getGraphic(cue.graphic).catch(() => null);
  if (!library) throw new ToolRefusal(`Nothing was changed. There is no graphic "${cue.graphic}" in the library; list_graphics names them.`);
  const brand = await desk.deps.brand(doc.brandId);
  const content = inBrandOf(library, brand ?? undefined);
  const known = new Set(content.design.inputs.map((i) => i.id));
  const unknown = Object.keys(cue.values).filter((k) => !known.has(k));
  if (unknown.length > 0) throw new ToolRefusal(`Nothing was changed. "${library.name}" has no ${unknown.join(", ")}; it takes ${[...known].join(", ") || "nothing"}.`);
  const values = (await valuesOf(desk, cue.values)) as Fields;
  const speed = cue.speed ?? content.speed;
  const read = readMotionGraphic({ design: content.design, values: { ...content.values, ...values }, style: content.style, speed, place: cue.place ?? { ...NO_PLACEMENT }, from: { id: library.id, name: library.name } });
  if (!read.ok) throw new ToolRefusal(`Nothing was changed. "${library.name}" cannot be shown like this: ${read.issues.slice(0, 6).map((i) => `${i.path || "/"} ${i.message}`).join("; ")}.`);
  return { graphic: read.value, seconds: content.design.duration / speed, examples: [...known].filter((k) => !(k in cue.values)) };
}

/** Finds, measures and speaks what a part needs, and lays it from frame 0. */
export async function prepare(desk: Desk, doc: Production, spec: PartSpec): Promise<Written> {
  const narrator = new Narrator(desk);
  const media: Written["media"] = [];
  const notes: string[] = [];
  const films = new Map<string, FilmFacts>();
  const images = new Map<string, { mediaId: string; size: { width: number; height: number } }>();
  const music = new Map<string, { mediaId: string; durationUs: number; lufs: number | null }>();
  const film = async (name: string): Promise<FilmFacts> => {
    const known = films.get(name);
    if (known) return known;
    const record = await desk.film(name);
    const facts = { mediaId: record.mediaId, durationUs: record.facts.durationUs ?? 0, size: Desk.size(record), hasSound: record.facts.audio !== undefined };
    films.set(name, facts);
    media.push({ record, role: "a-roll", label: Desk.title(record) });
    return facts;
  };
  const pictures: Array<{ picture: Picture; level: number | null; lengthUs: number }> = spec.beats.flatMap((b) => (b.kind === "say" ? b.pictures.map((p) => ({ ...p, lengthUs: HEARD_US })) : [b]));
  for (const { picture } of pictures) {
    if (picture.kind === "film" || picture.kind === "still") {
      const facts = await film(picture.film);
      const at = picture.kind === "film" ? picture.fromUs : picture.atUs;
      if (at >= facts.durationUs) throw new ToolRefusal(`Nothing was changed. Film ${picture.film} ends at ${clock(facts.durationUs)}, before ${clock(at)}.`);
    }
    if (picture.kind === "image" && !images.has(picture.image)) {
      const record = await desk.own(picture.image, "image");
      images.set(picture.image, { mediaId: record.mediaId, size: Desk.size(record) });
      media.push({ record, role: "image", label: record.originalName });
    }
  }
  for (const { source } of spec.sounds) {
    if ("film" in source) await film(source.film);
    else if (!music.has(source.music)) {
      const record = await desk.own(source.music, "audio");
      music.set(source.music, { mediaId: record.mediaId, durationUs: record.facts.durationUs ?? 0, lufs: await desk.deps.service.loudness(record.mediaId) });
      media.push({ record, role: "music", label: record.originalName });
    }
  }

  // The narration, a line after another: a voice service is never asked for two at once.
  const voices = new Map<number, Spoken>();
  const lines = spec.beats.flatMap((b, i) => (b.kind === "say" ? [{ beat: b, i }] : []));
  for (const [n, { beat, i }] of lines.entries()) {
    const spoken = await narrator.line(doc, beat, lines[n + 1]?.beat.text ?? null);
    voices.set(i, spoken);
    if (spoken.mediaId) media.push({ record: { mediaId: spoken.mediaId }, role: "narration", label: `Narration: ${beat.text}` });
  }
  const measured = [...voices.values()].flatMap((v) => v.lufs ?? []);
  const voiceLufs = measured.length > 0 ? measured.reduce((a, b) => a + b, 0) / measured.length : USUAL_VOICE_LUFS;

  // How loud the film that is heard is.
  const loud = new Map<string, number | null>();
  const hear = async (name: string, fromUs: number, lengthUs: number) => {
    const facts = films.get(name)!;
    if (!facts.hasSound) return;
    const range = { mediaId: facts.mediaId, inUs: fromUs, outUs: Math.min(facts.durationUs, fromUs + lengthUs) };
    loud.set(`${facts.mediaId}@${fromUs}`, (await desk.deps.hearing.heard(range, desk.signal))?.lufs ?? null);
  };
  await Promise.all([
    ...pictures.map(({ picture, level, lengthUs }) => (picture.kind === "film" && level !== null ? hear(picture.film, picture.fromUs, lengthUs) : undefined)),
    ...spec.sounds.map((s) => ("film" in s.source ? hear(s.source.film, s.fromUs, (s.seconds ?? 30) * 1_000_000) : undefined)),
  ]);

  // The film's own words where it has the word.
  const library = await desk.library();
  const wordsIn = (mediaId: string, inUs: number, outUs: number): TranscriptWord[] => (library?.analysis(mediaId)?.transcript.words ?? []).filter((w) => w.kind !== "breath" && w.endUs > inUs && w.startUs < outUs);
  const quotes = new Map<number, { text: string; anchor: PartMaterial["quotes"] extends ReadonlyMap<number, infer Q> ? (Q extends { anchor: infer A } ? A : never) : never }>();
  spec.beats.forEach((beat, i) => {
    if (beat.kind !== "show" || beat.picture.kind !== "film" || beat.level === null) return;
    const facts = films.get(beat.picture.film)!;
    const [inUs, outUs] = [beat.picture.fromUs, beat.picture.fromUs + beat.lengthUs];
    const touching = wordsIn(facts.mediaId, inUs, outUs);
    const whole = touching.filter((w) => w.startUs >= inUs - 40_000 && w.endUs <= outUs + 40_000);
    for (const w of touching.filter((t) => !whole.includes(t))) notes.push(`beat ${i + 1} cuts into the word "${w.text}", which the film says at ${clock(w.startUs)}-${clock(w.endUs)}`);
    const said = whole.map((w) => w.text);
    const at = beat.quote ? findWords(said, beat.quote) : 0;
    if (beat.quote && !library?.analysis(facts.mediaId)) notes.push(`film ${beat.picture.film} has no transcript, so what beat ${i + 1} quotes was not checked`);
    else if (at < 0) throw new ToolRefusal(`Nothing was changed. Beat ${i + 1} does not play the words it quotes. Between ${clock(inUs)} and ${clock(outUs)} the film says: "${said.join(" ") || "nothing"}".`);
    if (whole.length > 0) quotes.set(i, { text: said.join(" "), anchor: doc.workflow === "script" ? null : { mediaId: facts.mediaId, fromWordId: whole[0].id, toWordId: whole.at(-1)!.id } });
    else if (beat.quote) quotes.set(i, { text: beat.quote, anchor: null });
  });

  const graphics: Array<{ graphic: MotionGraphic; seconds: number }> = [];
  for (const [i, cue] of spec.graphics.entries()) {
    const made = await graphicFor(desk, doc, cue);
    graphics.push(made);
    if (made.examples.length > 0) notes.push(`graphic ${i + 1} still shows the library's own example for ${made.examples.join(", ")}`);
    for (const image of imagesOf(made.graphic)) {
      const record = (await desk.media()).get(image.mediaId);
      if (record) media.push({ record, role: record.kind === "image" ? "image" : "a-roll", label: record.kind === "image" ? record.originalName : Desk.title(record) });
    }
  }

  const brand = await desk.deps.brand(doc.brandId);
  let background: string | null = null;
  if (pictures.some((p) => p.picture.kind === "card")) {
    const { file, inputSha256 } = await writeBackground(desk.deps.service.generatedDir, backgroundInput(doc, brand ? groundOf(brand) : null));
    const { record } = await desk.deps.service.registerGenerated(file, { ...BACKGROUND_GENERATOR, model: null, inputSha256 });
    desk.forget();
    background = record.mediaId;
    media.push({ record, role: "image", label: BACKGROUND_LABEL });
  }
  const laid = layPart(spec, {
    fps: doc.format.fps,
    canvas: doc.format,
    accent: brand && JSON.stringify(brand.colors) !== JSON.stringify(DEFAULT_BRAND.colors) ? brandStyle(brand).palette.accent : DEFAULT_ACCENT,
    voices,
    films,
    images,
    music,
    background,
    graphics,
    voiceLufs,
    loudness: (mediaId, inUs) => loud.get(`${mediaId}@${inUs}`) ?? null,
    filmWords: (mediaId, inUs, outUs) => wordsIn(mediaId, inUs, outUs).filter((w) => w.startUs >= inUs - 40_000).map((w) => ({ text: w.text, startUs: Math.max(inUs, w.startUs), endUs: w.endUs })),
    quotes,
  });
  return { spec, laid: { ...laid, notes: [...notes, ...laid.notes] }, voices, media };
}

// -- Putting parts in place --------------------------------------------------

/** Tracks the clips need that the video does not have, each where the Studio draws or hears it. */
export function tracksFor(doc: Production, needed: ReadonlySet<string>): ProductionOp[] {
  const tracks = doc.timeline.tracks.map((t) => t.id);
  const ops: ProductionOp[] = [];
  const add = (track: Track, index: number) => {
    ops.push({ op: "addTrack", track, index });
    tracks.splice(index, 0, track.id);
  };
  const after = (id: string) => (tracks.includes(id) ? tracks.indexOf(id) + 1 : tracks.length);
  const T = STUDIO_TRACKS;
  for (const id of needed) {
    if (tracks.includes(id)) continue;
    const picture = { id, kind: "video" as const, hidden: false, clips: [] };
    const sound = { id, kind: "audio" as const, muted: false, clips: [] };
    const drawn = { id, kind: "graphics" as const, hidden: false, clips: [] };
    if (id === T.footage) add({ ...picture, role: "a-roll" }, 0);
    else if (id === T.images) add({ ...picture, role: "b-roll" }, tracks.includes(T.footage) ? after(T.footage) : 0);
    else if (id === T.narration) add({ ...sound, role: "voice" }, tracks.length);
    else if (id === T.music) add({ ...sound, role: "music" }, tracks.length);
    else if (id === T.sounds) add({ ...sound, role: "sfx" }, tracks.length);
    else if (id === T.room || id === T.beside) add({ ...sound, role: "ambience" }, after(T.narration));
    else if (id === T.labels) add(drawn, after(T.titles));
    else add(drawn, id === T.motion && tracks.includes(T.fade) ? tracks.indexOf(T.fade) : tracks.length);
  }
  return ops;
}

interface Placement {
  from: number;
  to: number;
}
export interface Placed {
  ops: ProductionOp[];
  spans: Map<string, Placement>;
  /** Clips that lie over a part that changed its length, and were left where they are. */
  across: string[];
  /** What was laid around something the person, or something outside the parts, keeps there. */
  kept: string[];
}

/** What is left of a clip where `busy` is not, in the clip's own frames; a clip that cannot be cut is left out whole. */
function around(clip: NewClip, busy: ReadonlyArray<{ start: number; end: number }>, fps: FrameRate): NewClip[] {
  const end = clip.start + clip.duration;
  const over = busy.filter((b) => b.start < end && clip.start < b.end).sort((a, b) => a.start - b.start);
  if (over.length === 0) return [clip];
  if (clip.kind === "graphics") return [];
  const free: Array<[number, number]> = [];
  let at = clip.start;
  for (const b of over) {
    if (b.start > at) free.push([at, b.start]);
    at = Math.max(at, b.end);
  }
  if (at < end) free.push([at, end]);
  return free.map(([from, to], i) => {
    const base = { ...clip, id: i === 0 ? clip.id : `${clip.id}-${i + 1}`, start: from, duration: to - from } as NewClip;
    if (base.kind === "still") {
      // A movement that would be cut off is left out: the picture is held.
      const { framing: _framing, ...held } = base;
      void _framing;
      return held;
    }
    if (base.kind === "graphics") return base;
    const inUs = base.source.inUs + framesToSourceSpanUs(from - clip.start, fps);
    return { ...base, source: { ...base.source, inUs, outUs: inUs + framesToSourceSpanUs(to - from, fps) } };
  });
}

/** The new lines with the ids of those already there that say the same, so whose words they are stays known. */
function linesKept(old: readonly ScriptLine[], fresh: readonly ScriptLine[], taken: ReadonlySet<string>): Array<{ line: ScriptLine; there: boolean }> {
  const same = (a: ScriptLine, b: ScriptLine) => a.speaker === b.speaker && a.text === b.text && JSON.stringify(a.spoken ?? null) === JSON.stringify(b.spoken ?? null);
  const used = new Set(taken);
  let next = 0;
  const matched = fresh.map((line) => {
    const at = old.findIndex((o, i) => i >= next && same(o, line));
    if (at < 0) return null;
    next = at + 1;
    return old[at];
  });
  return fresh.map((line, i) => {
    const there = matched[i];
    if (there) return { line: there, there: true };
    let id = line.id;
    for (let n = 2; used.has(id); n++) id = `${line.id}-${n}`;
    used.add(id);
    return { line: { ...line, id }, there: false };
  });
}

export interface PlaceOptions {
  /** Where a new part comes: after this one, or "start"; at the end when left out. */
  after?: string;
  /** The person asked for what they made to be replaced too. */
  replaceTheirs?: boolean;
  /** Clips, by id, that were taken out of a part by hand and stay out. */
  gone?: ReadonlySet<string>;
}

/** The operations that put these parts in the video: each in place of the one with its id, or new after `after`. Everything later moves by what changed, and what a person made in a part stays in it. */
export function placeOps(doc: Production, written: readonly Written[], { after, replaceTheirs = false, gone }: PlaceOptions = {}): Placed {
  const scenes = doc.storyboard?.scenes ?? [];
  if (after !== undefined && after !== "start" && !scenes.some((s) => s.id === after)) throw new ToolRefusal(`Nothing was changed. There is no part "${after}" to come after; the parts are ${scenes.map((s) => s.id).join(", ") || "none yet"}.`);
  const ops: ProductionOp[] = [];
  const spans = new Map<string, Placement>();
  const own = clipsOf(doc);
  const end = lengthOf(doc);
  /** Where each was, or where it comes in. */
  const places = written.map(({ spec, laid }) => {
    const scene = scenes.find((s) => s.id === spec.id);
    let was = scene ? sceneSpan(doc, scene.id) : null;
    if (!was) {
      const before = scene ? scenes[scenes.indexOf(scene) - 1]?.id : after;
      const at = before === "start" ? 0 : before === undefined ? end : (sceneSpan(doc, before)?.end ?? end);
      was = { start: at, end: at };
    }
    return { scene, was, delta: laid.frames - (was.end - was.start) };
  });
  /** How far something that begins at `frame` moves. */
  const shift = (frame: number, self = -1) => places.reduce((sum, p, i) => (i !== self && p.was.end <= frame && (p.was.start < frame || i < self || self < 0) ? sum + p.delta : sum), 0);
  const starts = places.map(({ was }, i) => was.start + shift(was.start, i));

  const replaced = new Map(written.map((w, i) => [w.spec.id, i]));
  ops.push(...tracksFor(doc, new Set(written.flatMap((w) => w.laid.clips.map((c) => c.track)))));
  const listed = new Set(doc.media.map((m) => m.mediaId));
  for (const { record, role, label } of written.flatMap((w) => w.media)) {
    if (listed.has(record.mediaId)) continue;
    listed.add(record.mediaId);
    ops.push({ op: "addMedia", media: { mediaId: record.mediaId, role, label: [...label].slice(0, 110).join("") } });
  }
  const across: string[] = [];
  const kept: string[] = [];
  const staying: Array<{ track: string; id: string; start: number; end: number; theirs: boolean }> = [];
  for (const { track, clip } of own) {
    const part = clip.sceneId === undefined ? undefined : replaced.get(clip.sceneId);
    const theirs = clip.provenance.by === "user";
    if (part !== undefined && (!theirs || replaceTheirs)) {
      ops.push({ op: "removeClip", clipId: clip.id, ripple: false });
      continue;
    }
    const by = part === undefined ? shift(clip.start) : starts[part] - places[part].was.start;
    if (by !== 0) ops.push({ op: "moveClip", clipId: clip.id, start: clip.start + by });
    staying.push({ track: track.id, id: clip.id, start: clip.start + by, end: clip.start + by + clip.duration, theirs });
    if (part !== undefined && clip.start + by + clip.duration > starts[part] + written[part].laid.frames) {
      const needed = (clip.start + clip.duration - places[part].was.start) / doc.format.fps;
      throw new ToolRefusal(`Nothing was changed. The person made the clip "${clip.id}" in part "${clip.sceneId}", and it needs the part to last at least ${needed.toFixed(1)} s; it would be ${(written[part].laid.frames / doc.format.fps).toFixed(1)} s. Make room for it, or send they_asked if they asked for it to go.`);
    }
    if (part === undefined && places.some((p) => p.delta !== 0 && clip.start < p.was.end && clip.start + clip.duration > p.was.end)) across.push(clip.id);
  }

  // A timeline begun before #622 is an edit of footage for good, which has no narrator.
  const onlyFootage = doc.workflow === "footage";
  if (onlyFootage && written.some(({ spec }) => spec.beats.some((b) => b.kind === "say"))) throw new ToolRefusal("Nothing was changed. This timeline was begun as an edit of footage alone and cannot have a narrator: tell it with film, pictures, cards and graphics, or tell the person that a new blank timeline can be narrated.");
  if (!doc.script) ops.push({ op: "initScript", origin: onlyFootage ? "transcribed" : "written" });
  if (!doc.storyboard) ops.push({ op: "initStoryboard", storyboardId: "board" });
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const sections = (doc.script?.sections ?? []).map((s) => s.id);
  const takenClips = new Set(staying.map((c) => c.id));
  written.forEach(({ spec, laid }, i) => {
    const { scene } = places[i];
    const from = starts[i];
    spans.set(spec.id, { from, to: from + laid.frames });
    const old = (scene?.scriptLineIds ?? []).flatMap((id) => lines.get(id) ?? []);
    const now = linesKept(old, laid.lines, new Set(lines.keys()));
    for (const line of old) if (!now.some((n) => n.there && n.line.id === line.id)) ops.push({ op: "removeScriptLine", lineId: line.id });
    const section = sectionOf(spec.id);
    const before = after === "start" ? undefined : scene ? scenes[scenes.indexOf(scene) - 1]?.id : (after ?? scenes.at(-1)?.id);
    if (sections.includes(section)) now.forEach(({ line, there }, j) => (there ? undefined : ops.push({ op: "insertScriptLine", sectionId: section, afterLineId: now[j - 1]?.line.id ?? null, line })));
    else {
      ops.push({ op: "addScriptSection", section: { id: section, role: "point", lines: now.map((n) => n.line) }, afterSectionId: before !== undefined && sections.includes(sectionOf(before)) ? sectionOf(before) : after === "start" ? null : (sections.at(-1) ?? null) });
      sections.push(section);
    }
    const ms = Math.round(framesToMs(laid.frames, doc.format.fps));
    const plan = { title: spec.title, scriptLineIds: now.map((n) => n.line.id), durationTargetMs: { min: ms, max: ms }, visual: { mode: "mixed" as const, description: spec.intent || spec.title, layers: [] } };
    if (scene) ops.push({ op: "editScene", sceneId: spec.id, patch: plan });
    else {
      const fresh = { id: spec.id, purpose: "point" as Scene["purpose"], audio: { sfx: [] }, captions: { emphasisWordIds: [] }, slots: [], frames: [], ...plan };
      ops.push({ op: "addScene", scene: fresh, afterSceneId: after === "start" ? null : (before ?? null) });
    }
    for (const { track, clip } of laid.clips) {
      if (gone?.has(clip.id)) continue;
      const busy = staying.filter((c) => c.track === track);
      const placed = around({ ...clip, start: clip.start + from }, busy, doc.format.fps);
      if (placed.length !== 1 || placed[0].duration !== clip.duration) {
        const by = busy.filter((b) => b.start < clip.start + from + clip.duration && clip.start + from < b.end);
        kept.push(`${clip.id} gave way to ${by.map((b) => `${b.id}${b.theirs ? " (the person's)" : ""}`).join(", ")}`);
      }
      for (const piece of placed) {
        let { id } = piece;
        for (let n = 2; takenClips.has(id); n++) id = `${piece.id}-n${n}`;
        takenClips.add(id);
        ops.push({ op: "insertClip", trackId: track, clip: { ...piece, id } });
      }
    }
  });
  return { ops, spans, across, kept };
}

// -- How a part was written --------------------------------------------------

interface KeptPart {
  input: unknown;
  /** The clips it was laid as. */
  clips: string[];
}

export interface RememberedPart {
  input: unknown;
  /** Somebody changed the part on the timeline since. */
  changed: boolean;
  /** Its clips that were taken out since. */
  gone: ReadonlySet<string>;
}

/** Keeps how a part was written, by what it looks like on the timeline, so it is found again after an undo, and as the part's latest. */
export async function rememberPart(desk: Desk, doc: Production, partId: string, input: unknown): Promise<void> {
  const kept: KeptPart = { input, clips: clipsOf(doc).flatMap(({ clip }) => (clip.sceneId === partId ? [clip.id] : [])) };
  await desk.deps.files.writePart(desk.productionId, realizationDigest(doc, partId), kept);
  await desk.deps.files.writeLatest(desk.productionId, partId, kept);
}

/** A part as it was written, while its narrator still says those words; else null, and it is read from the timeline. */
export async function rememberedPart(desk: Desk, doc: Production, partId: string): Promise<RememberedPart | null> {
  const scene = doc.storyboard?.scenes.find((s) => s.id === partId);
  if (!scene) return null;
  const { files } = desk.deps;
  const exact = (await files.readPart(desk.productionId, realizationDigest(doc, partId))) as KeptPart | null;
  const kept = exact ?? ((await files.readLatest(desk.productionId, partId)) as KeptPart | null);
  if (!kept) return null;
  const beats = (kept.input as { beats?: Array<{ say?: unknown }> }).beats ?? [];
  const said = beats.flatMap((b) => (typeof b?.say === "string" ? [b.say.replace(/\s+/g, " ").trim()] : []));
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const now = scene.scriptLineIds.flatMap((id) => lines.get(id) ?? []).filter((l) => l.speaker === "narrator").map((l) => l.text);
  if (said.length !== now.length || !said.every((t, i) => t === now[i])) return null;
  const there = new Set(clipsOf(doc).map(({ clip }) => clip.id));
  return { input: kept.input, changed: exact === null, gone: new Set(exact ? [] : kept.clips.filter((id) => !there.has(id))) };
}

/** The video's parts in another order, without those left out, back to back; what lies in a part's time without belonging to it goes with it. */
export function arrangeOps(doc: Production, order: readonly string[]): ProductionOp[] {
  const scenes = doc.storyboard?.scenes ?? [];
  const unknown = order.filter((id) => !scenes.some((s) => s.id === id));
  if (unknown.length > 0 || new Set(order).size !== order.length) throw new ToolRefusal(`Nothing was changed. ${unknown.length > 0 ? `There is no part ${unknown.join(", ")}` : "A part is named twice"}; the parts are ${scenes.map((s) => s.id).join(", ")}.`);
  const spans = new Map(scenes.flatMap((s) => (sceneSpan(doc, s.id) ? [[s.id, sceneSpan(doc, s.id)!] as const] : [])));
  const starts = new Map<string, number>();
  let at = Math.min(...[...spans.values()].map((s) => s.start), Number.MAX_SAFE_INTEGER);
  for (const id of order) {
    const span = spans.get(id);
    if (!span) continue;
    starts.set(id, at);
    at += span.end - span.start;
  }
  const ops: ProductionOp[] = [];
  const ids = new Set(scenes.map((s) => s.id));
  for (const { clip } of clipsOf(doc)) {
    const part = clip.sceneId !== undefined && ids.has(clip.sceneId) ? clip.sceneId : [...spans].find(([, s]) => clip.start >= s.start && clip.start < s.end)?.[0];
    if (part === undefined) continue;
    const start = starts.get(part);
    if (start === undefined) ops.push({ op: "removeClip", clipId: clip.id, ripple: false });
    else if (start !== spans.get(part)!.start) ops.push({ op: "moveClip", clipId: clip.id, start: clip.start + start - spans.get(part)!.start });
  }
  for (const scene of scenes.filter((s) => !order.includes(s.id))) {
    ops.push({ op: "removeScene", sceneId: scene.id });
    for (const id of scene.scriptLineIds) ops.push({ op: "removeScriptLine", lineId: id });
  }
  if (order.length > 0) ops.push({ op: "reorderScenes", sceneIds: [...order] });
  return ops;
}
