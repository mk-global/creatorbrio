/**
 * Voice auditions (#512): one short sample said by several voices, so a
 * creator chooses a narrator by listening.
 *
 * A sample is named by exactly what its engine is sent, so the same voice,
 * model, delivery and words are one sample, prepared once and played as often
 * as wanted. Preparing one is the only thing here that can cost anything. It
 * happens only when the person asks for that sample with the number of
 * characters they were shown, and a sample already prepared, or being
 * prepared, is never asked for again. A paid request is written down before it
 * is sent and struck out only when it is known not to have been charged, or
 * its sample is kept (#515), so a crash, a failed save or an answer that never
 * came is said, and preparing that sample again takes a press that says so.
 *
 * The audio is `data/narration-auditions/<id>.wav`, listed in
 * `data/narration-auditions.json`. Neither holds a key.
 */
import { createHash } from "node:crypto";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { mutateData, readDataSafe } from "@/lib/data";
import { NARRATION_TONES, type NarrationDirection, type NarrationEngineName, type NarrationTone } from "@/types/production";
import { DEFAULT_NARRATION_MODELS, deliverySent, engineFor, narrationAdapterVersion, sentWithCues } from "./config";
import { NarrationError, type NarrationEngine, type SectionDirection } from "./types";
import { normalizedText, pronunciationsUsed, spokenText } from "./words";

const INDEX = "narration-auditions.json";
const FOLDER = "narration-auditions";
/** About half a minute of speech: enough to hear a turn, and a small known cost. */
export const AUDITION_TEXT_MAX = 700;

export interface AuditionRequest {
  engine: NarrationEngineName;
  voiceId: string;
  model?: string;
  direction: Pick<NarrationDirection, "rate" | "energy" | "tone" | "pronunciations">;
  /** The sample as the person wrote it, a tone in square brackets where it changes: "[dry] It's mostly labels." */
  text: string;
}

export interface Audition {
  id: string;
  engine: NarrationEngineName;
  voiceId: string;
  model: string | null;
  durationMs: number;
  /** What the provider charged, in characters; 0 for the local engine. */
  characters: number;
  /** Whether the take's word timings could be read, without which a video cannot be narrated with this voice. */
  timed: boolean;
  /** Delivery the engine did not apply, in words. */
  notApplied: string[];
  at: string;
}

export interface AuditionPlan {
  id: string;
  /** The characters the provider is expected to bill for preparing it; 0 when nothing would be charged. */
  characters: number;
  /** The sample, when it was prepared before. */
  prepared: Audition | null;
  /** An earlier paid request for this sample that left none, and may have been charged: when, and the characters charged when that is known (#515). */
  unsettled: { at: string; charged: number | null } | null;
}

/** The characters the person was shown are not what this sample would be billed now. */
export class AuditionEstimateChanged extends Error {
  constructor(readonly characters: number) {
    super("the sample changed since its cost was shown");
  }
}

/** An earlier request for this sample may have been charged, and the person has not said to pay for it again. */
export class AuditionUnsettled extends Error {
  constructor() {
    super("an earlier request for this sample may have been charged");
  }
}

const MARKER = /\[\s*([a-z]+)\s*\]/giu;

/** The sample's words, and the tones marked in it by the word each starts at. Only the seven tones are read as marks; anything else in brackets stays text. */
export function readSample(sample: string): { text: string; tones: Array<{ atWordIndex: number; tone: NarrationTone }> } {
  const tones: Array<{ atWordIndex: number; tone: NarrationTone }> = [];
  const words = (s: string) => s.split(/\s+/u).filter(Boolean);
  let text = "";
  let from = 0;
  for (const mark of sample.matchAll(MARKER)) {
    const tone = NARRATION_TONES.find((t) => t === mark[1].toLowerCase());
    if (!tone) continue;
    text += `${sample.slice(from, mark.index)} `;
    from = mark.index + mark[0].length;
    tones.push({ atWordIndex: words(text).length, tone });
  }
  text += sample.slice(from);
  const said = words(text);
  // Two marks before one word: the later one is meant.
  const kept = tones.filter((t, i) => t.atWordIndex < said.length && tones[i + 1]?.atWordIndex !== t.atWordIndex);
  return { text: said.join(" "), tones: kept };
}

interface Resolved {
  id: string;
  characters: number;
  text: string;
  model: string | null;
  direction: SectionDirection;
}

function resolve(r: AuditionRequest): Resolved {
  const { text, tones } = readSample(r.text);
  const { tone, ...rest } = r.direction;
  // The voice's usual tone opens the sample when the sample gives none, as it opens a section.
  const opening = tone && tones[0]?.atWordIndex !== 0 ? [{ atWordIndex: 0, tone }] : [];
  // Only the pronunciations the sample's words use, so adding one for another word makes no new sample to pay for (#515).
  const given = normalizedText(text, r.direction.pronunciations);
  const used = pronunciationsUsed(given.text, given.pronunciations);
  const direction: SectionDirection = { ...rest, pronunciations: Object.keys(used).length > 0 ? used : undefined, ...(opening.length + tones.length > 0 ? { tones: [...opening, ...tones] } : {}) };
  const model = r.model ?? DEFAULT_NARRATION_MODELS[r.engine];
  const identity = { engine: r.engine, engineVersion: narrationAdapterVersion(r.engine, model), model, voiceId: r.voiceId, direction: deliverySent(r.engine, direction, model), text, tones: direction.tones && sentTones(r.engine, model, text, direction) };
  const normalized = normalizedText(text, direction.pronunciations);
  const sent = sentWithCues(r.engine, model, spokenText(normalized.text, normalized.pronunciations), direction);
  return { id: createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 32), characters: r.engine === "elevenlabs" ? [...sent].length : 0, text, model, direction };
}

/** The words with their cues, when the model is sent any, so where a tone starts is part of what a sample is. */
function sentTones(engine: NarrationEngineName, model: string | null, text: string, direction: SectionDirection): string | undefined {
  const sent = sentWithCues(engine, model, spokenText(text), direction);
  return sent === spokenText(text).text ? undefined : sent;
}

interface Index {
  auditions: Audition[];
  /** Paid requests that left no sample yet: being answered, or never settled (#515). */
  unsettled?: Array<{ id: string; at: string; charged: number | null }>;
}

export class Auditions {
  /** Samples being prepared now, by id, so a second press waits for the first. */
  private readonly preparing = new Map<string, Promise<Audition>>();

  constructor(
    private readonly dataDir: string,
    private readonly engine: (name: NarrationEngineName) => NarrationEngine = (name) => engineFor(name),
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  file(id: string): string {
    return path.join(this.dataDir, FOLDER, `${id}.wav`);
  }

  /** Every prepared sample whose audio is still there, newest first. */
  async list(): Promise<Audition[]> {
    const { auditions } = await readDataSafe<Index>(INDEX, { auditions: [] });
    const present = await Promise.all(auditions.map((a) => stat(this.file(a.id)).then(() => true, () => false)));
    return auditions.filter((_, i) => present[i]).reverse();
  }

  async find(id: string): Promise<Audition | null> {
    return (await this.list()).find((a) => a.id === id) ?? null;
  }

  /** What preparing a sample would cost, and the sample when it is prepared already. Asks no engine. */
  async plan(request: AuditionRequest): Promise<AuditionPlan> {
    const { id, characters } = resolve(request);
    return { id, characters, prepared: await this.find(id), unsettled: this.preparing.has(id) ? null : await this.unsettled(id) };
  }

  private async unsettled(id: string): Promise<AuditionPlan["unsettled"]> {
    const { unsettled = [] } = await readDataSafe<Index>(INDEX, { auditions: [] });
    const found = unsettled.find((u) => u.id === id);
    return found ? { at: found.at, charged: found.charged } : null;
  }

  /** Writes down a sample's paid request, or strikes it out with null. */
  private settle(id: string, request: { at: string; charged: number | null } | null): Promise<void> {
    return mutateData<Index, void>(INDEX, () => ({ auditions: [] }), (index) => {
      index.unsettled = [...(index.unsettled ?? []).filter((u) => u.id !== id), ...(request ? [{ id, ...request }] : [])];
    });
  }

  /** The sample, prepared now if it never was: the one call here that may be charged, made for the cost the person agreed to and never repeated. `again` is the person paying anew for a sample whose earlier request may have been charged. */
  async prepare(request: AuditionRequest, agreedCharacters: number, again = false): Promise<Audition> {
    const wanted = resolve(request);
    const existing = this.preparing.get(wanted.id);
    if (existing) return existing;
    const work = (async () => {
      const prepared = await this.find(wanted.id);
      if (prepared) return prepared;
      if (agreedCharacters !== wanted.characters) throw new AuditionEstimateChanged(wanted.characters);
      if (!again && (await this.unsettled(wanted.id))) throw new AuditionUnsettled();
      return this.make(request, wanted);
    })().finally(() => this.preparing.delete(wanted.id));
    this.preparing.set(wanted.id, work);
    return work;
  }

  private async make(request: AuditionRequest, wanted: Resolved): Promise<Audition> {
    const paid = wanted.characters > 0;
    const at = this.now();
    if (paid) await this.settle(wanted.id, { at, charged: null });
    // Judged as a new video is, so a plan that could not narrate one says so here.
    const take = await this.engine(request.engine).narrate({ text: wanted.text, voiceId: request.voiceId, ...(wanted.model ? { model: wanted.model } : {}), direction: wanted.direction, usage: "commercial", previousText: null, nextText: null, timings: "optional" }).catch(async (error: unknown) => {
      if (paid && error instanceof NarrationError) await this.settle(wanted.id, error.charactersCharged > 0 ? { at, charged: error.charactersCharged } : error.possiblyCharged ? { at, charged: null } : null);
      throw error;
    });
    if (paid) await this.settle(wanted.id, { at, charged: take.provenance.characters });
    const audition: Audition = { id: wanted.id, engine: request.engine, voiceId: request.voiceId, model: wanted.model, durationMs: Math.round(take.durationMs), characters: take.provenance.characters, timed: take.words.length > 0, notApplied: take.provenance.notApplied, at };
    const file = this.file(wanted.id);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, take.wav);
    await rename(`${file}.tmp`, file);
    await mutateData<Index, void>(INDEX, () => ({ auditions: [] }), (index) => {
      index.auditions = [...index.auditions.filter((a) => a.id !== audition.id), audition];
      index.unsettled = (index.unsettled ?? []).filter((u) => u.id !== audition.id);
    });
    return audition;
  }
}
