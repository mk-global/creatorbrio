/**
 * Narration in automatic production (#348, under #274): what a scene says,
 * the direction it is narrated with, what its take depends on, the voice
 * fixed into the production before its first take, the take's audio file and
 * its transcript. See docs/architecture/video-autopilot.md#narration.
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

/** What the person is told while a dialogue scene cannot be realized as the film (#476, #483). */
export const DIALOGUE_NOT_REALIZED = "a scene that quotes the source footage cannot be made into video without the source library, so this video is not rendered until it can be; the narrator's scenes are still narrated";

/** What the person is told while a scene holds both a quoted line and narrator lines (#489): it is the film or the narrator, never both. */
export const DIALOGUE_MIXED = "this scene both quotes the source footage and has narrator lines, and a scene is either the film saying its words or the narrator, so it is not made into video and this video is not rendered; move the quoted lines into a scene of their own";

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
 * The delivery a scene is narrated with: the voice's default under the
 * scene's own, the pronunciations the text uses (a line's over the scene's
 * over the voice's), and each spoken line's pauses and emphasis moved to the
 * take's word positions. A line's rate, energy and pitch and a scene's own
 * pauses and emphasis cannot apply to one take of the scene, so are not sent.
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
