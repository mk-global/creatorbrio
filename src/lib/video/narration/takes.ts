/**
 * One take of narration (#348): the direction it is spoken with, what it depends on and costs, the voice fixed into the
 * video before the first one, its audio file and its transcript. See docs/architecture/video-narration.md.
 */
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_NARRATION_MODELS, deliverySent, narrationAdapterVersion, sentWithCues, voiceSnapshot } from "@/lib/video/narration/config";
import { normalizedText, pronunciationsUsed, spokenText } from "@/lib/video/narration/words";
import type { NarrationTake, SectionDirection } from "@/lib/video/narration/types";
import { LIMITS } from "@/lib/video/production/limits";
import { quietIn } from "./take-pieces";
import { heardTimes } from "./take-times";
import { NARRATION_GENERATOR_ID, spokenWords } from "@/lib/video/production/narration";
import { isSafePronunciationKey, isSafePronunciationText } from "@/lib/video/production/shape-narration";
import type { BrandNarration } from "@/types/brand";
import type { NarrationDirection, NarrationEngineName, NarrationTone, Production, Scene, ScriptLine, Transcript, VoiceSettings } from "@/types/production";

export const NARRATION_GENERATOR = { generator: NARRATION_GENERATOR_ID, generatorVersion: "1" } as const;

/** A take's words as the transcript kept beside the production: at the times its own silences say (#600), which the engine's can miss by half a second. */
export function takeTranscript(mediaId: string, take: NarrationTake): Transcript {
  const timed = take.words.map((w) => ({ text: w.word, startUs: w.startMs * 1000, endUs: w.endMs * 1000 }));
  const words = heardTimes(timed, quietIn(take.wav), take.durationMs * 1000).map((w, i) => ({ id: `w-${i + 1}`, ...w, kind: "word" as const }));
  return { mediaId, engine: take.provenance.engine, language: "und", words, utterances: [{ id: "u-1", wordIds: words.map((w) => w.id) }], corrections: [] };
}

/** The script lines a scene's narration says, in order: the narrator's own (#474) that hold a word. What is quoted from a film is said by the film's own sound. */
function spokenLines(doc: Production, scene: Scene): ScriptLine[] {
  const lines = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  return scene.scriptLineIds.map((id) => lines.get(id)).filter((l): l is ScriptLine => l !== undefined && isNarratorLine(l) && spokenWords(l.text).length > 0);
}

/** Whether a line is the narrator's, and not anchored to speech of the footage (#474). */
const isNarratorLine = (line: Pick<ScriptLine, "speaker" | "spoken">): boolean => line.speaker === "narrator" && line.spoken === undefined;

/** What a scene says: its spoken lines' text, joined by single spaces, in NFC. Empty when it says nothing. */
function narrationText(doc: Production, scene: Scene): string {
  return spokenLines(doc, scene)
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
 * The delivery a scene is narrated with: the voice's default under the
 * scene's own, the pronunciations the text uses (a line's over the scene's
 * over the voice's), and each spoken line's pauses and emphasis moved to the
 * take's word positions, and its tone, which holds until a later line has
 * another (#510). A line's rate, energy and pitch and a scene's own
 * pauses and emphasis cannot apply to one take of the scene, so are not sent.
 */
export function sectionDirection(voice: VoiceSettings, doc: Production, scene: Scene): SectionDirection {
  const own = scene.audio.voiceDirection;
  const base = voice.defaultDirection;
  const lines = spokenLines(doc, scene);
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
  const used = pronunciationsUsed(narrationText(doc, scene), normalizedText("", pronunciations).pronunciations);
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
