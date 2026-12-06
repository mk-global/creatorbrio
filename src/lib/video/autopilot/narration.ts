/**
 * Narration in automatic production (#348, under #274): what a scene says,
 * the direction it is narrated with, what its take depends on, the voice
 * fixed into the production before its first take, the take's audio file and
 * its transcript.
 *
 * In automatic production a scene is a script section (one scene per
 * section), so a scene's take is its section's narration. A scene says its
 * lines that may be narrated now (`sceneLines`), in order and in Unicode NFC;
 * a held line is neither spoken nor captioned. What a narrated scene captions
 * is always exactly what its take says (`wordCues` in the production module).
 *
 * A take depends on the scene's text, the voice (engine and adapter version,
 * model, voice id), the delivery and only the pronunciations of words the
 * text contains, so a pronunciation fix re-narrates only the scenes that say
 * the word. The neighbouring scenes' text is sent for continuity and
 * recorded with the take, but never fingerprinted: a change to one scene
 * never makes its neighbours' takes stale.
 */
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { DEFAULT_NARRATION_MODELS, deliverySent, NARRATION_ENGINE_VERSIONS, voiceSnapshot } from "@/lib/video/narration/config";
import { normalizedText, pronunciationsUsed, spokenText } from "@/lib/video/narration/words";
import type { NarrationTake } from "@/lib/video/narration/types";
import { LIMITS } from "@/lib/video/production/limits";
import { lineNarratable } from "@/lib/video/production/claims";
import { NARRATION_GENERATOR_ID, spokenWords, type TakeWord } from "@/lib/video/production/narration";
import { isSafePronunciationKey, isSafePronunciationText } from "@/lib/video/production/shape-narration";
import type { BrandNarration } from "@/types/brand";
import type { NarrationDirection, NarrationEngineName, Production, Scene, ScriptLine, Transcript, VoiceSettings } from "@/types/production";

export const NARRATION_GENERATOR = { generator: NARRATION_GENERATOR_ID, generatorVersion: "1" } as const;
/** Silence a narrated scene keeps after its take, before the next scene starts. */
export const NARRATION_TAIL_MS = 400;

/** A scene's take as the pass found or made it: the media, how long it plays and when each word is said. */
export interface SceneNarration {
  mediaId: string;
  /** The registered audio's duration, as the registry measured it. */
  durationUs: number;
  words: readonly TakeWord[];
}

/** A take's word timings as the transcript kept beside the production. */
export function takeTranscript(mediaId: string, take: NarrationTake): Transcript {
  const words = take.words.map((w, i) => ({ id: `w-${i + 1}`, text: w.word, startUs: w.startMs * 1000, endUs: w.endMs * 1000, kind: "word" as const }));
  return { mediaId, engine: take.provenance.engine, language: "und", words, utterances: [{ id: "u-1", wordIds: words.map((w) => w.id) }], corrections: [] };
}

/** The script lines a scene says, in order: those `sceneLines` shows (they may be narrated now) that hold a word. */
function spokenLines(doc: Production, scene: Scene, ok: ReadonlySet<string>): ScriptLine[] {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  return scene.scriptLineIds.map((id) => lines.get(id)).filter((l): l is ScriptLine => l !== undefined && l.text !== "" && lineNarratable(doc, l.claimIds, ok) && spokenWords(l.text).length > 0);
}

/** What a scene says: its spoken lines' text, joined by single spaces, in NFC. Empty when it says nothing. */
export function narrationText(doc: Production, scene: Scene, ok: ReadonlySet<string>): string {
  return spokenLines(doc, scene, ok)
    .map((l) => l.text.trim())
    .join(" ")
    .normalize("NFC");
}

/** Pronunciation entries that pass the entry rule (#342), in order; an entry stored before it is never sent. */
function safePronunciations(entries: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [word, said] of Object.entries(entries ?? {})) if (isSafePronunciationKey(word, LIMITS.text.short) && isSafePronunciationText(said, LIMITS.text.pronunciation)) kept[word] = said;
  return kept;
}

/**
 * The delivery a scene is narrated with: the voice's default, with the
 * scene's own rate, energy and pitch over it; the pronunciations of the
 * voice, the scene and its spoken lines (a line's over the scene's over the
 * voice's) that the text uses; and each spoken line's pauses and emphasis
 * moved from the line's word positions to the take's, dropping any past the
 * line's end. A line's rate, energy and pitch cannot apply inside one take of
 * the whole scene, and a scene's own pauses and emphasis name words of no
 * single line, so neither is sent.
 */
export function sectionDirection(voice: VoiceSettings, doc: Production, scene: Scene, ok: ReadonlySet<string>): NarrationDirection {
  const own = scene.audio.voiceDirection;
  const base = voice.defaultDirection;
  const lines = spokenLines(doc, scene, ok);
  const pronunciations: Record<string, string> = { ...safePronunciations(base.pronunciations), ...safePronunciations(own?.pronunciations) };
  const pausesMs: Array<{ afterWordIndex: number; ms: number }> = [];
  const emphasis: number[] = [];
  let offset = 0;
  for (const line of lines) {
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
    ...(Object.keys(used).length > 0 ? { pronunciations: used } : {}),
  };
}

/**
 * The inputs a scene's take depends on, by name: never its neighbours, never
 * the plan or the usage intent. The direction is what the engine sends of it
 * (`deliverySent`), so a change the engine never sends (emphasis, pauses or a
 * pitch shift for ElevenLabs, a rate past its clamp) buys nothing again.
 */
export function narrateInputs(engine: NarrationEngineName, voice: VoiceSettings, direction: NarrationDirection, text: string): Record<string, unknown> {
  return { generator: NARRATION_GENERATOR, engine, engineVersion: NARRATION_ENGINE_VERSIONS[engine], model: voice.model ?? null, voiceId: voice.voiceId, direction: deliverySent(engine, direction), text };
}

/** What a take was asked to say: the scene's text with its respellings applied, as the engine sends it. */
export function textSent(text: string, direction: NarrationDirection): string {
  const sent = normalizedText(text, direction.pronunciations);
  return spokenText(sent.text, sent.pronunciations).text;
}

/** The characters a take of `text` is expected to cost: the text sent, respellings applied, as providers count it. */
export function expectedCharacters(text: string, direction: NarrationDirection): number {
  return [...textSent(text, direction)].length;
}

/**
 * The voice to fix into a production before its first take (#348), or null
 * when its voice is already complete. The production's own voice, else its
 * brand's default, named with the engine (`engine`, the installation's when
 * the voice names none) and the model (the engine's default when it names
 * none), so neither a later brand change nor a release that changes an
 * engine's default model changes a production already narrated. A
 * pronunciation entry the entry rule refuses (one stored before it existed)
 * is dropped, since the engine never accepts it and it could never match a
 * word; the caller reports how many.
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

/**
 * Where a production's take for a narrate fingerprint is written in the
 * registry's generated folder. The production is named, because the same
 * scene text and voice in two productions has the same fingerprint, and one
 * production's take must never replace another's kept take.
 */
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

/**
 * A take's media label: the words it says, within the label limit, so a
 * person can tell the takes apart. Never the scene's title or number, which a
 * retitle or a reorder would leave out of date; a take's words never change.
 */
export function narrationLabel(text: string): string {
  const label = `Narration: ${text}`;
  return [...label].length > LIMITS.text.label ? `${[...label].slice(0, LIMITS.text.label - 1).join("")}…` : label;
}
