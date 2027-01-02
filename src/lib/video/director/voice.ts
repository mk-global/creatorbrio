/**
 * The narrator of a directed video (#622). Every line is a take of its own,
 * kept by what it says and how, so laying a part again never asks for the
 * same words twice. Drafts are spoken by the free voice on this computer; the
 * video's own voice, which may be paid for, speaks only once Claude asks for
 * it by name (`record_final_voice`), within the person's allowance, and a
 * request that may have been charged is never sent again.
 */
import { createHash } from "node:crypto";
import { Mutex } from "async-mutex";

import { fingerprint } from "@/lib/video/autopilot/fingerprint";
import { expectedCharacters, narrateInputs, narrationFile, narrationLabel, NARRATION_GENERATOR, sectionDirection, takeTranscript, voiceToFix, writeNarration } from "@/lib/video/autopilot/narration";
import { digest } from "@/lib/video/autopilot/fingerprint";
import { quietIn, takePieces, withHeardEnd, type Quiet } from "@/lib/video/autopilot/take-pieces";
import { DEFAULT_NARRATION_MODELS, NARRATION_ENGINE_CHARGES, type NarrationInstallation } from "@/lib/video/narration/config";
import { wordsOf } from "@/lib/video/narration/transcripts";
import { NarrationError, type NarrationEngine } from "@/lib/video/narration/types";
import { spokenWords, type TakeWord } from "@/lib/video/production/narration";
import type { NarrationEngineName, Production, Scene, ScriptLine, Transcript, VoiceSettings } from "@/types/production";
import { findWords, type LineBeat, type Voiced } from "./parts";
import { ToolRefusal } from "@/lib/claude-session/read";
import type { Desk } from "./desk";

export interface NarrationSetup {
  installation(): NarrationInstallation;
  engine(name: NarrationEngineName): NarrationEngine;
  /** A voice of this computer to speak drafts with, or null. */
  draftVoice(): Promise<string | null>;
}

/** Whose voice a line is heard in. */
export type VoiceKind = "own" | "draft" | "none";
export interface Spoken extends Voiced {
  voice: VoiceKind;
  lufs: number | null;
}

interface KeptLine {
  mediaId: string;
  durationUs: number;
  /** Charged or maybe charged without an answer: never sent again. */
  lost?: true;
}

/** Whose voice a take is in, kept beside it: the take's own record names only the model. */
type TakeVoice = Pick<VoiceSettings, "voiceId" | "engine" | "model">;

const locks = new Map<string, Mutex>();
const takes = new Map<string, { words: string[]; voice: TakeVoice | null }>();
const quiet = new Map<string, readonly Quiet[]>();

/** About how a narrator speaks, for a line nobody has spoken: seconds a word, and after a sentence. */
const WORD_US = 370_000;
const STOP_US = 280_000;

/** When each word would be said. */
export function estimatedWords(text: string): TakeWord[] {
  let at = 0;
  return spokenWords(text).map((word) => {
    const from = at;
    at += Math.round(WORD_US * Math.min(1.7, Math.max(0.6, word.length / 5)));
    const said = { text: word, startUs: from, endUs: at };
    if (/[.!?…:;]["'”’)]*$/.test(word)) at += STOP_US;
    return said;
  });
}

/** A line nobody has spoken, with the times it would about take. */
export function estimatedLine(beat: LineBeat): Spoken {
  const words = estimatedWords(beat.text);
  const durationUs = (words.at(-1)?.endUs ?? 0) + 50_000;
  return { mediaId: null, words, pieces: [{ inUs: 0, outUs: durationUs, gapUs: 0 }], tailMs: beat.pauseAfter * 1000, voice: "none", lufs: null };
}

/** After which word of a line each pause is asked for, and how long; refused when the line does not say it. */
function pausesIn(beat: LineBeat): Map<number, number> {
  const all = spokenWords(beat.text);
  const cuts = new Map<number, number>();
  for (const p of beat.pauses) {
    const at = findWords(all, p.after);
    if (at < 0) throw new ToolRefusal(`Nothing was changed. The line "${beat.text.slice(0, 80)}" does not say "${p.after}", where a pause is asked for.`);
    const end = at + spokenWords(p.after).length;
    if (end < all.length) cuts.set(end, p.seconds);
  }
  return cuts;
}

export class Narrator {
  constructor(private readonly desk: Desk) {}

  /** The voice the video is delivered in, with its engine and model named; null when none is chosen or it is not set up. */
  async ownVoice(doc: Production): Promise<VoiceSettings | null> {
    const installation = this.desk.deps.narration.installation();
    const brand = doc.voice ? undefined : (await this.desk.deps.brand(doc.brandId))?.narration;
    const engine = doc.voice?.engine ?? brand?.engine ?? (installation.elevenlabs.configured ? "elevenlabs" : "local");
    if (!installation[engine].configured) return null;
    return voiceToFix(doc, brand, engine)?.voice ?? doc.voice;
  }

  async draftVoice(own: VoiceSettings | null): Promise<VoiceSettings | null> {
    const { narration } = this.desk.deps;
    if (own && !NARRATION_ENGINE_CHARGES[own.engine!]) return own;
    if (!narration.installation().local.configured) return null;
    const voiceId = await narration.draftVoice().catch(() => null);
    if (!voiceId) return null;
    const model = DEFAULT_NARRATION_MODELS.local;
    const pronunciations = own?.defaultDirection.pronunciations;
    return { voiceId, engine: "local", ...(model ? { model } : {}), lexiconId: null, defaultDirection: { rate: 1, ...(pronunciations ? { pronunciations } : {}) } };
  }

  /** A line as it is played now: in the video's own voice where it was recorded, else in the draft's, else with estimated times. */
  async line(doc: Production, beat: LineBeat, next: string | null): Promise<Spoken> {
    // Before anything is spoken, or paid for.
    pausesIn(beat);
    const own = await this.ownVoice(doc);
    const recorded = own && (await this.kept(this.request(doc, own, beat).fp));
    if (own && recorded) return this.played(recorded, beat, "own");
    const draft = await this.draftVoice(own);
    if (draft) {
      const take = await this.record(doc, draft, beat, null, next).catch((error: unknown) => {
        if (error instanceof NarrationError && !this.desk.signal.aborted) return null;
        throw error;
      });
      if (take) return this.played(take, beat, draft === own ? "own" : "draft");
    }
    return estimatedLine(beat);
  }

  /** What recording these lines in the video's own voice would still cost, in characters; 0 for a voice that charges nothing. */
  async cost(doc: Production, beats: readonly LineBeat[]): Promise<number> {
    const own = await this.ownVoice(doc);
    if (!own || !NARRATION_ENGINE_CHARGES[own.engine!]) return 0;
    let characters = 0;
    for (const fp of new Map(beats.map((b) => [this.request(doc, own, b).fp, b])).entries()) if (!(await this.kept(fp[0]))) characters += this.request(doc, own, fp[1]).expected;
    return characters;
  }

  /** Records a line in the video's own voice, unless it is there. */
  async recordOwn(doc: Production, own: VoiceSettings, beat: LineBeat, previous: string | null, next: string | null): Promise<void> {
    await this.record(doc, own, beat, previous, next);
  }

  private request(doc: Production, voice: VoiceSettings, beat: LineBeat) {
    const { tone, energy, rate } = beat.direction;
    const line: ScriptLine = { id: "line", speaker: "narrator", text: beat.text, claimIds: [] };
    const scene = { id: "scene", scriptLineIds: ["line"], audio: { sfx: [], voiceDirection: { rate: Math.round(voice.defaultDirection.rate * (rate ?? 1) * 100) / 100, ...(tone ? { tone } : {}), ...(energy ? { energy } : {}) } } } as unknown as Scene;
    const alone = { ...doc, research: null, script: { origin: "written", hookOptions: [], selectedHookId: null, status: "draft", sections: [{ id: "section", role: "point", lines: [line] }] } } as Production;
    const direction = sectionDirection(voice, alone, scene, new Set());
    const inputs = narrateInputs(voice.engine!, voice, direction, beat.text);
    return { direction, inputs, fp: fingerprint({ kind: "narrate", unit: "line", inputs }).fingerprint, expected: expectedCharacters(beat.text, direction, voice.engine!, voice.model) };
  }

  private async kept(fp: string): Promise<KeptLine | null> {
    const kept = (await this.desk.deps.files.readTake(this.desk.productionId, fp)) as (KeptLine & { transcript?: Transcript }) | null;
    if (!kept || kept.lost) return null;
    return (await this.desk.deps.service.readTranscript(this.desk.productionId, kept.mediaId)) ? kept : null;
  }

  private async record(doc: Production, voice: VoiceSettings, beat: LineBeat, previous: string | null, next: string | null): Promise<KeptLine> {
    const { productionId, deps, signal } = this.desk;
    let lock = locks.get(productionId);
    if (!lock) locks.set(productionId, (lock = new Mutex()));
    return lock.runExclusive(async () => {
      const { direction, inputs, fp, expected } = this.request(doc, voice, beat);
      const there = await this.kept(fp);
      if (there) return there;
      const before = (await deps.files.readTake(productionId, fp)) as (KeptLine & { transcript?: Transcript }) | null;
      if (before?.transcript) return this.register(beat.text, fp, inputs, before.mediaId, before.transcript, voice, voice.model ?? "");
      // A reservation nobody settled is a request whose end was never written down.
      if (before?.lost || (await this.desk.record()).narration.reserved[fp] !== undefined) throw new ToolRefusal(`The voice service was asked for "${beat.text.slice(0, 80)}" before and may have charged for it without giving a take that can be used, so it is not asked again. Word the line differently.`);
      const charges = NARRATION_ENGINE_CHARGES[voice.engine!];
      if (charges) {
        const { narration } = await this.desk.record();
        const left = narration.cap - narration.used - narration.uncertain - Object.values(narration.reserved).reduce((a, b) => a + b, 0);
        if (expected > left) throw new ToolRefusal(`The person allows ${narration.cap} characters of paid narration for this video and ${Math.max(0, left)} are left; this line needs ${expected}. Tell them, and keep the draft voice.`);
        await deps.files.update(productionId, (r) => void (r.narration.reserved[fp] = expected));
      }
      const settle = (used: number, uncertain = 0) =>
        deps.files.update(productionId, (r) => {
          if (r.narration.reserved[fp] === undefined) return false;
          delete r.narration.reserved[fp];
          r.narration.used += used;
          r.narration.uncertain += uncertain;
        });
      let paid: number | null = null;
      let stored = false;
      try {
        const take = await deps.narration.engine(voice.engine!).narrate({ text: beat.text, voiceId: voice.voiceId, ...(voice.model ? { model: voice.model } : {}), direction, usage: doc.usageIntent, previousText: previous, nextText: next, signal });
        paid = take.provenance.characters;
        const mediaId = createHash("sha256").update(take.wav).digest("hex");
        const transcript = takeTranscript(mediaId, take);
        await writeNarration(deps.service.generatedDir, productionId, fp, take.wav);
        // Kept before it is settled: what was paid for is never lost to a stop in between.
        await deps.files.writeTake(productionId, fp, { mediaId, durationUs: take.durationMs * 1000, transcript });
        stored = true;
        await settle(paid);
        return await this.register(beat.text, fp, inputs, mediaId, transcript, voice, take.provenance.model);
      } catch (error) {
        // What is kept is used the next time.
        if (stored || !charges) throw error;
        const failed = error instanceof NarrationError ? error : null;
        const charged = paid ?? failed?.charactersCharged ?? 0;
        const unsure = paid === null && (failed === null || failed.possiblyCharged);
        // Paid for and not usable, or nobody knows: asking again would pay again.
        if (unsure || charged > 0) await deps.files.writeTake(productionId, fp, { mediaId: "", durationUs: 0, lost: true });
        await settle(unsure ? 0 : charged, unsure ? Math.max(expected, charged) : 0);
        throw error;
      }
    });
  }

  /** What a server that stopped had asked for: settled as paid when the take is there, else as maybe charged. */
  async settleReservations(): Promise<void> {
    const { files } = this.desk.deps;
    for (const [fp, characters] of Object.entries((await this.desk.record()).narration.reserved)) {
      const kept = (await files.readTake(this.desk.productionId, fp)) as KeptLine | null;
      const paid = kept !== null && !kept.lost;
      if (!kept) await files.writeTake(this.desk.productionId, fp, { mediaId: "", durationUs: 0, lost: true });
      await files.update(this.desk.productionId, (r) => {
        delete r.narration.reserved[fp];
        r.narration[paid ? "used" : "uncertain"] += characters;
      });
    }
  }

  private async register(text: string, fp: string, inputs: Record<string, unknown>, mediaId: string, transcript: Transcript, { voiceId, engine, model: asked }: VoiceSettings, model: string): Promise<KeptLine> {
    const { deps, productionId } = this.desk;
    await deps.files.writeVoice(productionId, mediaId, { voiceId, engine, model: asked } satisfies TakeVoice);
    await deps.service.writeTranscript(productionId, transcript);
    const { record } = await deps.service.registerGenerated(narrationFile(deps.service.generatedDir, productionId, fp), { ...NARRATION_GENERATOR, model, inputSha256: digest(inputs) });
    if (record.mediaId !== mediaId) throw new ToolRefusal("The narration changed on disk before it could be used. Try again.");
    this.desk.forget();
    const kept: KeptLine & { transcript: Transcript } = { mediaId, durationUs: record.facts.durationUs ?? 0, transcript };
    await deps.files.writeTake(productionId, fp, kept);
    return kept;
  }

  /** A take with the silences the beat asks for, cut in its own quiet. */
  private async played(kept: KeptLine, beat: LineBeat, voice: VoiceKind): Promise<Spoken> {
    const { service } = this.desk.deps;
    const transcript = (await service.readTranscript(this.desk.productionId, kept.mediaId))!;
    const words = wordsOf(transcript);
    let silences = quiet.get(kept.mediaId);
    if (!silences) {
      const wav = await service.narrationAudio(kept.mediaId);
      quiet.set(kept.mediaId, (silences = wav ? quietIn(wav) : []));
    }
    const take = { durationUs: kept.durationUs, words };
    // The line in stretches, each ending where a silence was asked for.
    const all = spokenWords(beat.text);
    const cuts = pausesIn(beat);
    const ends = [...cuts.keys()].sort((a, b) => a - b);
    const stretches = [...ends, all.length].map((end, i) => all.slice(i === 0 ? 0 : ends[i - 1], end).join(" "));
    const pieces = takePieces(take, stretches, new Map(ends.map((end, i) => [i, cuts.get(end)! * 1000])), silences);
    return { mediaId: kept.mediaId, words, ...withHeardEnd(take, pieces, silences, beat.pauseAfter * 1000, true), voice, lufs: await service.loudness(kept.mediaId) };
  }
}

/** What a take says and whose voice it is in; null for a sound nobody narrated. */
export async function takeOf(desk: Desk, mediaId: string): Promise<{ words: readonly string[]; voice: TakeVoice | null } | null> {
  const known = takes.get(mediaId);
  if (known) return known;
  const transcript = await desk.deps.service.readTranscript(desk.productionId, mediaId);
  if (!transcript) return null;
  const take = { words: wordsOf(transcript).map((w) => w.text), voice: (await desk.deps.files.readVoice(desk.productionId, mediaId)) as TakeVoice | null };
  if (takes.size > 2_000) takes.clear();
  takes.set(mediaId, take);
  return take;
}

export const takeLabel = narrationLabel;
