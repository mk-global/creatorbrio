/**
 * Writing a part into the video (#622): everything it needs is found,
 * measured or spoken first, then it is laid and put in place of what was
 * there as one step, and whatever comes after it moves along.
 */
import { createHash } from "node:crypto";
import { BACKGROUND_GENERATOR, backgroundInput, groundOf, writeBackground } from "@/lib/video/autopilot/materialize";
import { USUAL_VOICE_LUFS } from "@/lib/video/autopilot/music";
import { DEFAULT_ACCENT } from "@/lib/video/capabilities/emit";
import { imagesOf, NO_PLACEMENT, readMotionGraphic } from "@/lib/video/motion/design";
import { brandStyle, inBrandOf } from "@/lib/video/motion/brand";
import { getGraphic } from "@/lib/video/motion/store";
import type { MotionGraphic } from "@/lib/video/motion/types";
import { realizationDigest } from "@/lib/video/production/changes";
import { BACKGROUND_LABEL } from "@/lib/video/production/new-production";
import { sceneSpan } from "@/lib/video/production/scene-span";
import type { MediaRecord } from "@/lib/video/media/registry";
import { DEFAULT_BRAND } from "@/types/brand";
import type { MediaRole, Production, TranscriptWord } from "@/types/production";
import { Desk } from "./desk";
import { clipsOf, editTouches, lengthOf } from "./describe";
import { findWords, layPart, type FilmFacts, type GraphicCue, type LaidPart, type PartMaterial, type PartSpec, type Picture } from "./parts";
import { clock, isRecord, ToolRefusal, type Fields } from "@/lib/claude-session/read";
import { Narrator, type Spoken } from "./voice";

/** What is read around a picture to tell how loud it is, where its length is not known yet. */
const HEARD_US = 6_000_000;

export interface Written {
  spec: PartSpec;
  laid: LaidPart;
  voices: ReadonlyMap<number, Spoken>;
  /** Media the clips use, with what each is in the video. */
  media: Array<{ record: Pick<MediaRecord, "mediaId">; role: MediaRole; label: string }>;
  /** The part as it was when this was prepared (`partState`); null for a new one. */
  seen: string | null;
}

/** Somebody changed a part while it was written anew. */
export class ChangedMeanwhile extends ToolRefusal {}

/** What a part is now: its clips, in their places, and its words; null when there is none. */
export function partState(doc: Production, partId: string): string | null {
  const scene = doc.storyboard?.scenes.find((s) => s.id === partId);
  if (!scene) return null;
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l.text]));
  return createHash("sha256").update(JSON.stringify([realizationDigest(doc, partId), scene.scriptLineIds.map((id) => lines.get(id))])).digest("hex");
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

/** What is seen outside every part, among `partStates`. */
const OUTSIDE = "outside the parts";

/** Every part with something in it, as it is now and where, in seconds; a video without parts is one, called "". */
export function partStates(doc: Production): Record<string, { state: string; from: number; to: number }> {
  const at = (frame: number) => frame / doc.format.fps;
  const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
  const known = new Set((doc.storyboard?.scenes ?? []).map((s) => s.id));
  const loose = clipsOf(doc).filter(({ track, clip }) => track.kind !== "audio" && (clip.sceneId === undefined || !known.has(clip.sceneId)));
  /** What is seen over a part without being of it. */
  const over = (id: string, span: { start: number; end: number }) => [
    (doc.timeline.picture ?? []).filter((e) => editTouches(doc, e, id)),
    loose.filter(({ clip }) => clip.start < span.end && clip.start + clip.duration > span.start).map(({ clip }) => ({ ...clip, provenance: null, start: clip.start - span.start })),
  ];
  const parts = (doc.storyboard?.scenes ?? []).flatMap((s) => {
    const span = sceneSpan(doc, s.id);
    return span ? [[s.id, { state: digest([partState(doc, s.id), ...over(s.id, span)]), from: at(span.start), to: at(span.end) }] as const] : [];
  });
  if (parts.length > 0) {
    // What is seen where there is no part.
    const spans = parts.map(([id]) => sceneSpan(doc, id)!);
    const outside = loose.filter(({ clip }) => !spans.some((s) => clip.start < s.end && clip.start + clip.duration > s.start)).map(({ clip }) => ({ ...clip, provenance: null }));
    const rest = outside.length === 0 ? [] : [[OUTSIDE, { state: digest(outside), from: at(Math.min(...outside.map((c) => c.start))), to: at(Math.max(...outside.map((c) => c.start + c.duration))) }] as const];
    return Object.fromEntries([...parts, ...rest]);
  }
  return { "": { state: createHash("sha256").update(JSON.stringify(clipsOf(doc).map(({ track, clip }) => [track.id, { ...clip, provenance: null }]))).digest("hex"), from: 0, to: at(lengthOf(doc)) } };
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
  const pictures: Array<{ picture: Picture; level: number | null; lengthUs: number }> = spec.beats.flatMap((b) => (b.kind === "say" ? b.pictures.map((p) => ({ ...p, lengthUs: HEARD_US })) : [b, ...b.pictures.map((p) => ({ ...p, lengthUs: HEARD_US }))]));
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
  return { spec, laid: { ...laid, notes: [...notes, ...laid.notes] }, voices, media, seen: partState(doc, spec.id) };
}
