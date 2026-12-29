/**
 * Narration in automatic production (#348, under #274): what a scene says,
 * the direction it is narrated with, what its take depends on, the voice
 * fixed into the production before its first take, the take's audio file and
 * its transcript. See docs/architecture/video-autopilot.md#narration.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { DEFAULT_NARRATION_MODELS, deliverySent, NARRATION_ENGINE_VERSIONS, narrationAdapterVersion, sentWithCues, voiceSnapshot } from "@/lib/video/narration/config";
import { elevenLabsDelivery } from "@/lib/video/narration/elevenlabs";
import { tonesOf } from "@/lib/video/narration/dialogue";
import { usesDialogue } from "@/lib/video/narration/models";
import { normalizedText, pronunciationsUsed, spokenText } from "@/lib/video/narration/words";
import type { NarrationTake, SectionDirection } from "@/lib/video/narration/types";
import { LIMITS } from "@/lib/video/production/limits";
import { quietIn, type TakePiece } from "./take-pieces";
import { heardTimes } from "./take-times";
import { lineNarratable } from "@/lib/video/production/claims";
import { NARRATION_GENERATOR_ID, spokenWords, type TakeWord } from "@/lib/video/production/narration";
import { isSafePronunciationKey, isSafePronunciationText } from "@/lib/video/production/shape-narration";
import type { BrandNarration } from "@/types/brand";
import type { NarrationDirection, NarrationEngineName, NarrationTone, Production, Scene, ScriptLine, Transcript, VoiceSettings } from "@/types/production";
import { momentOf } from "./scene-cut";

export const NARRATION_GENERATOR = { generator: NARRATION_GENERATOR_ID, generatorVersion: "1" } as const;
/** Silence a narrated scene keeps after its take, before the next scene starts: what every estimate counts, and what a take made before #510, or by another model than Eleven v4, keeps. */
export const NARRATION_TAIL_MS = 400;
/**
 * The silence after an Eleven v4 take (#510), by what follows it, so a thought
 * that runs on into the next scene is not broken by the pause a new chapter
 * gets: the same chapter's next narrated scene, the film's own words, a new
 * chapter, and the end of the video.
 */
export const JOIN_TAIL_MS = { runsOn: 150, dialogue: 250, chapter: 500, end: 600 } as const;

/**
 * The whole silence heard at the same joins in a run made by the rules of #600, whichever voice speaks: about what an
 * Eleven v4 take's own closing silence and `JOIN_TAIL_MS` come to, so a draft in another voice keeps the video's rhythm.
 */
export const JOIN_HEARD_MS = { runsOn: 600, dialogue: 650, chapter: 950, end: 1_050 } as const;

/** A scene's take as the pass found or made it: the media, how long it plays and when each word is said. */
export interface SceneNarration {
  mediaId: string;
  /** The registered audio's duration, as the registry measured it. */
  durationUs: number;
  words: readonly TakeWord[];
  /** The silence kept after it, when the take is one `joinTailMs` decides; else NARRATION_TAIL_MS. */
  tailMs?: number;
  /** The parts of it played, with the silences between them, when the scene's plan pauses it (#554); absent plays it whole. */
  pieces?: readonly TakePiece[];
  /** It says lines the scene no longer has (#556): `words` are those of the lines it still does, and only they are played. */
  shortened?: true;
  /** How far the narrator is turned down to stand beside the film's own quotations, in dB (#600). */
  downDb?: number;
}

/** What the viewer hears after a narrated scene. */
export function joinOf(doc: Production, sceneId: string): keyof typeof JOIN_TAIL_MS {
  const scenes = doc.storyboard?.scenes ?? [];
  const at = scenes.findIndex((s) => s.id === sceneId);
  const next = scenes[at + 1];
  if (at < 0 || !next) return "end";
  if (hasQuotedLine(doc, next) || momentOf(next)) return "dialogue";
  const chapterOf = (scene: Scene) => {
    const section = (doc.script?.sections ?? []).find((s) => s.lines.some((l) => scene.scriptLineIds.includes(l.id)));
    return section && doc.script?.chapters?.find((c) => c.sectionIds.includes(section.id))?.id;
  };
  const here = chapterOf(scenes[at]);
  return here !== undefined && here === chapterOf(next) ? "runsOn" : "chapter";
}

/** The silence after a scene's Eleven v4 take, by what the viewer hears next (`JOIN_TAIL_MS`). */
export const joinTailMs = (doc: Production, sceneId: string): number => JOIN_TAIL_MS[joinOf(doc, sceneId)];

/** A take's words as the transcript kept beside the production: at the times its own silences say (#600), which the engine's can miss by half a second. */
export function takeTranscript(mediaId: string, take: NarrationTake): Transcript {
  const timed = take.words.map((w) => ({ text: w.word, startUs: w.startMs * 1000, endUs: w.endMs * 1000 }));
  const words = heardTimes(timed, quietIn(take.wav), take.durationMs * 1000).map((w, i) => ({ id: `w-${i + 1}`, ...w, kind: "word" as const }));
  return { mediaId, engine: take.provenance.engine, language: "und", words, utterances: [{ id: "u-1", wordIds: words.map((w) => w.id) }], corrections: [] };
}

/**
 * The script lines a scene's narration says, in order: those `sceneLines` shows (they may be narrated now) that hold a
 * word and are the narrator's own (#474). A quoted line, one anchored to words someone says in source footage or
 * spoken by anyone but the narrator, is never narrated: it is never sent to the engine, placed as a take, charged or
 * sized at narrator pace, because the source's own sound says it.
 */
export function spokenLines(doc: Production, scene: Scene, ok: ReadonlySet<string>): ScriptLine[] {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  return scene.scriptLineIds.map((id) => lines.get(id)).filter((l): l is ScriptLine => l !== undefined && isNarratorLine(l) && l.text !== "" && lineNarratable(doc, l.claimIds, ok) && spokenWords(l.text).length > 0);
}

/** Whether automatic production may narrate a line at all: the narrator's, with no anchor to source speech (#474). */
export const isNarratorLine = (line: Pick<ScriptLine, "speaker" | "spoken">): boolean => line.speaker === "narrator" && line.spoken === undefined;

/**
 * Whether a scene holds a line that is not a narrator line: a dialogue scene (#476), which automatic production realizes
 * as the film saying its words (#483) and never narrates. Without the source library to find the film it cannot be
 * realized, and the video is not rendered until it can be.
 */
export function hasQuotedLine(doc: Production, scene: Scene): boolean {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  return scene.scriptLineIds.some((id) => {
    const line = lines.get(id);
    return line !== undefined && !isNarratorLine(line);
  });
}

/** Why a moment of film that plays by itself is not made (#554). */
export const MOMENT_NOT_REALIZED = "this moment of film cannot be shown: its film cannot be read now, or it ends before the moment does, so the video is not rendered until it can; connect the film's drive, or choose another moment";

/** Why a narrated scene waits for the steady sound under it (#582). */
export const FILM_SOUND_NOT_READ = "the film's sound under this scene cannot be read now, so the scene stays as it was and the video is not rendered until it can; connect the film's drive, then press Resume";

/** What the person is told of a narrated scene none of the film has a sound for, or almost none, or that shows no film (#582). */
export const NO_FILM_SOUND = "neither the film this scene shows nor the film beside it has a steady stretch of sound without words, music or beeps to lie under the narrator, so this scene's silences are silent; show other footage in it, or put a sound of your own under it";
export const FAINT_FILM_SOUND = "the film this scene shows and the film beside it have only a very faint stretch without words or music to lie under the narrator, so this scene's silences are nearly silent; show other footage in it, or put a sound of your own under it";
export const NO_FILM_SHOWN = "this scene shows no film, so no sound of a place lies under the narrator and its silences are silent; show footage in it, or put a sound of your own under it";

/** What the person is told while a dialogue scene cannot be realized as the film (#476, #483). */
export const DIALOGUE_NOT_REALIZED = "a scene that quotes the source footage cannot be made into video without the source library, so this video is not rendered until it can be; the narrator's scenes are still narrated";

/** What the person is told when a quoted line's words are not where the footage's transcript had them (#544), as after its sound was heard again. */
export const DIALOGUE_MOVED = "the words this scene quotes are no longer where the footage's transcript had them, as after its sound was transcribed again, so it is not made into video and this video is not rendered; remove the scene's quoted lines, or start a new video from the footage";

/** What the person is told while a scene holds both a quoted line and narrator lines (#489): it is the film or the narrator, never both. */
export const DIALOGUE_MIXED = "this scene both quotes the source footage and has narrator lines, and a scene is either the film saying its words or the narrator, so it is not made into video and this video is not rendered; move the quoted lines into a scene of their own";

/** What a scene says: its spoken lines' text, joined by single spaces, in NFC. Empty when it says nothing. */
export function narrationText(doc: Production, scene: Scene, ok: ReadonlySet<string>): string {
  return spokenLines(doc, scene, ok)
    .map((l) => l.text.trim())
    .join(" ")
    .normalize("NFC");
}

/** A digest of a scene's narrator lines as they are written, for telling whether they are still the ones the person was told about (#556). */
export function narratedWords(doc: Production, sceneId: string): string {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const said = (doc.storyboard?.scenes.find((s) => s.id === sceneId)?.scriptLineIds ?? []).flatMap((id) => lines.get(id) ?? []).filter(isNarratorLine);
  return createHash("sha256").update(JSON.stringify(said.map((l) => l.text.trim().normalize("NFC")))).digest("hex");
}

/** Pronunciation entries that pass the entry rule (#342), in order; an entry stored before it is never sent. */
function safePronunciations(entries: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [word, said] of Object.entries(entries ?? {})) if (isSafePronunciationKey(word, LIMITS.text.short) && isSafePronunciationText(said, LIMITS.text.pronunciation)) kept[word] = said;
  return kept;
}

/**
 * The delivery a scene is narrated with: the voice's default under the
 * scene's own, the pronunciations the text uses (a line's over the scene's
 * over the voice's), and each spoken line's pauses and emphasis moved to the
 * take's word positions, and its tone, which holds until a later line has
 * another (#510). A line's rate, energy and pitch and a scene's own
 * pauses and emphasis cannot apply to one take of the scene, so are not sent.
 */
export function sectionDirection(voice: VoiceSettings, doc: Production, scene: Scene, ok: ReadonlySet<string>): SectionDirection {
  const own = scene.audio.voiceDirection;
  const base = voice.defaultDirection;
  const lines = spokenLines(doc, scene, ok);
  const pronunciations: Record<string, string> = { ...safePronunciations(base.pronunciations), ...safePronunciations(own?.pronunciations) };
  const pausesMs: Array<{ afterWordIndex: number; ms: number }> = [];
  const emphasis: number[] = [];
  const tones: Array<{ atWordIndex: number; tone: NarrationTone }> = [];
  const opening = own?.tone ?? base.tone;
  if (opening && !lines[0]?.delivery?.tone) tones.push({ atWordIndex: 0, tone: opening });
  let offset = 0;
  for (const line of lines) {
    if (line.delivery?.tone) tones.push({ atWordIndex: offset, tone: line.delivery.tone });
    Object.assign(pronunciations, safePronunciations(line.delivery?.pronunciations));
    const count = spokenWords(line.text).length;
    for (const p of line.delivery?.pausesMs ?? []) if (p.afterWordIndex >= 0 && p.afterWordIndex < count) pausesMs.push({ afterWordIndex: offset + p.afterWordIndex, ms: p.ms });
    for (const i of line.delivery?.emphasis ?? []) if (i >= 0 && i < count) emphasis.push(offset + i);
    offset += count;
  }
  const used = pronunciationsUsed(narrationText(doc, scene, ok), normalizedText("", pronunciations).pronunciations);
  const energy = own?.energy ?? base.energy;
  const pitchShift = own?.pitchShift ?? base.pitchShift;
  return {
    rate: own?.rate ?? base.rate,
    ...(energy ? { energy } : {}),
    ...(pitchShift !== undefined ? { pitchShift } : {}),
    ...(pausesMs.length > 0 ? { pausesMs } : {}),
    ...(emphasis.length > 0 ? { emphasis } : {}),
    ...(tones.length > 0 ? { tones } : {}),
    ...(Object.keys(used).length > 0 ? { pronunciations: used } : {}),
  };
}

/**
 * The inputs a scene's take depends on, by name: never its neighbours, never
 * the plan or the usage intent. The direction is what the engine sends of it
 * (`deliverySent`), so a change the engine never sends (emphasis, pauses or a
 * pitch shift for ElevenLabs, a rate past its clamp) buys nothing again.
 */
export function narrateInputs(engine: NarrationEngineName, voice: VoiceSettings, direction: SectionDirection, text: string): Record<string, unknown> {
  return { generator: NARRATION_GENERATOR, engine, engineVersion: narrationAdapterVersion(engine, voice.model), model: voice.model ?? null, voiceId: voice.voiceId, direction: deliverySent(engine, direction, voice.model), text };
}

/**
 * The inputs an Eleven v4 take was bought under before the way of asking for
 * it changed, or null for another model: with a tone, the same without the
 * version of its cue's words (#601); without one, those of text to speech,
 * before #510, which sent none. The same voice said the same words, so a take
 * recorded under them is kept, and never bought again.
 */
export function earlierNarrateInputs(engine: NarrationEngineName, voice: VoiceSettings, direction: SectionDirection, text: string): Record<string, unknown> | null {
  if (engine !== "elevenlabs" || !usesDialogue(voice.model)) return null;
  if (tonesOf(direction).length > 0) {
    const { cues: _cues, ...sent } = deliverySent(engine, direction, voice.model);
    void _cues;
    return { ...narrateInputs(engine, voice, direction, text), direction: sent };
  }
  const { pronunciations } = deliverySent(engine, direction, voice.model) as { pronunciations?: Record<string, string> };
  return { ...narrateInputs(engine, voice, direction, text), engineVersion: NARRATION_ENGINE_VERSIONS[engine], direction: { ...elevenLabsDelivery(direction), ...(pronunciations ? { pronunciations } : {}) } };
}

/** What a take was asked to say: the scene's text with its respellings applied, as the engine sends it. */
export function textSent(text: string, direction: NarrationDirection): string {
  const sent = normalizedText(text, direction.pronunciations);
  return spokenText(sent.text, sent.pronunciations).text;
}

/** The characters a take of `text` is expected to cost: the text sent, respellings applied, as providers count it, with Eleven v4's cues (#510), which may be charged too. */
export function expectedCharacters(text: string, direction: SectionDirection, engine: NarrationEngineName, model: string | null | undefined): number {
  const normalized = normalizedText(text, direction.pronunciations);
  return [...sentWithCues(engine, model, spokenText(normalized.text, normalized.pronunciations), direction)].length;
}

/**
 * The voice to fix into a production before its first take (#348), or null
 * when it is already complete: its own voice, else its brand's default, with
 * the engine and model named, so no later default changes it. Pronunciation
 * entries the entry rule refuses are dropped; the caller reports how many.
 */
export function voiceToFix(doc: Production, brand: BrandNarration | undefined, engine: NarrationEngineName): { voice: VoiceSettings; dropped: number } | null {
  const current = doc.voice ?? voiceSnapshot(brand);
  if (!current) return null;
  const model = current.model ?? DEFAULT_NARRATION_MODELS[engine] ?? undefined;
  const entries = current.defaultDirection.pronunciations ?? {};
  const kept = safePronunciations(entries);
  const dropped = Object.keys(entries).length - Object.keys(kept).length;
  if (doc.voice && doc.voice.engine === engine && (doc.voice.model ?? undefined) === model && dropped === 0) return null;
  const direction: NarrationDirection = { ...current.defaultDirection };
  delete direction.pronunciations;
  return {
    voice: { ...current, engine, ...(model ? { model } : {}), defaultDirection: { ...direction, ...(Object.keys(kept).length > 0 ? { pronunciations: kept } : {}) } },
    dropped,
  };
}

/** Where a production's take for a narrate fingerprint is written; the production is named because two can share a fingerprint. */
export function narrationFile(generatedDir: string, productionId: string, fingerprint: string): string {
  return path.join(/*turbopackIgnore: true*/ generatedDir, `narration-${productionId}-${fingerprint.slice(0, 24)}.wav`);
}

/** Writes a take's audio where `narrationFile` names it, atomically, and returns its path. */
export async function writeNarration(generatedDir: string, productionId: string, fingerprint: string, wav: Buffer): Promise<string> {
  await mkdir(generatedDir, { recursive: true });
  const file = narrationFile(generatedDir, productionId, fingerprint);
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, wav, { mode: 0o600 });
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
  return file;
}

/** A take's media label: the words it says, which never change, unlike a scene's title or number. */
export function narrationLabel(text: string): string {
  const label = `Narration: ${text}`;
  return [...label].length > LIMITS.text.label ? `${[...label].slice(0, LIMITS.text.label - 1).join("")}…` : label;
}
