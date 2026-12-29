/**
 * A voice's measured rate (#396, under #398): how many words a minute a
 * voice says, read from the takes this installation already bought with the
 * same engine, voice and model, so a script is written for the voice that
 * will speak it.
 *
 * It is the median of those takes' own rates, counting words as narration
 * does and timing each take by its registered audio. With fewer than
 * `MIN_TAKES` takes of at least `MIN_TAKE_WORDS` words it is `DEFAULT_WPM`.
 * It is derived whenever it is needed, never stored in a production, and
 * nothing is ever bought to measure it. A take is matched by the inputs its
 * narrate step recorded (what the pass asked for), never by what an engine
 * says of itself. One that only stood in for a video's own voice was said at
 * that voice's pace (#584), so the speed it was asked for is taken out again.
 *
 * The rate changes only what is newly written or only shown (a new script's
 * size, new lines' estimates and new scenes' planned lengths, the critic's
 * view of a line's length); no narration, line-revision or editorial
 * fingerprint includes it, so a moved rate alone buys nothing again.
 */
import { digest } from "./fingerprint";
import { installationTakes, type InstallationTake } from "./ledger";
import { DEFAULT_WPM } from "./scene-length";

/** Takes a measured rate needs; with fewer the default is used. */
export const MIN_TAKES = 3;
/** Shorter takes say too little for their pace to count. */
export const MIN_TAKE_WORDS = 8;

/** The voice a take was narrated with, as the narrate step names it: the engine the pass chose, the voice and the model sent. */
export interface VoiceKey {
  engine: string;
  voiceId: string;
  model: string | null;
}

/** A rate in words a minute and how many takes it was measured from; 0 takes means the default. */
export interface VoiceRate {
  wpm: number;
  takes: number;
}

/** The rate with no take to measure it from. */
export const DEFAULT_RATE: VoiceRate = { wpm: DEFAULT_WPM, takes: 0 };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** The speed a take standing in for another voice was asked for; 1 for every other take. */
function standInSpeed(proposal: unknown): number {
  const speed = isRecord(proposal) && isRecord(proposal.standIn) ? proposal.standIn.speed : 1;
  return typeof speed === "number" && speed > 0 ? speed : 1;
}

/** The rate of `voice` among `takes`: the median of the matching takes' rates, to a tenth, or the default with too few. */
export function rateOf(takes: readonly InstallationTake[], voice: VoiceKey): VoiceRate {
  const want = { engine: digest(voice.engine), voiceId: digest(voice.voiceId), model: digest(voice.model) };
  const rates: number[] = [];
  for (const { take, step } of takes) {
    // A step record is read from a file: one whose inputs or outputs are not what a narrate step writes is passed over.
    if (!isRecord(step.inputs) || !isRecord(step.outputs)) continue;
    const { engine, voiceId, model } = step.inputs;
    if (typeof engine !== "string" || typeof voiceId !== "string" || typeof model !== "string") continue;
    if (engine !== want.engine || voiceId !== want.voiceId || model !== want.model) continue;
    const words = take.transcript.words.filter((w) => w.kind === "word").length;
    const durationUs = Number(step.outputs.durationUs);
    if (words < MIN_TAKE_WORDS || !Number.isSafeInteger(durationUs) || durationUs <= 0) continue;
    rates.push((words * 60_000_000) / durationUs / standInSpeed(step.proposal));
  }
  if (rates.length < MIN_TAKES) return { ...DEFAULT_RATE };
  return { wpm: Math.round(median(rates) * 10) / 10, takes: rates.length };
}

/** The rate of `voice` on this installation, from every production's kept takes under `storeRoot`. */
export async function measuredRate(storeRoot: string, voice: VoiceKey): Promise<VoiceRate> {
  return rateOf(await installationTakes(storeRoot), voice);
}
