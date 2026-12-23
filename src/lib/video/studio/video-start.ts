/**
 * What starting a video sends (#498): the lengths each platform offers
 * (moved unchanged from the one-instruction form, #345) and the start request
 * the creative direction screen builds from the creator's choices. Pure, so
 * exactly what is sent is tested.
 */
import { MAX_BUDGET_USD, MAX_NARRATION_CHARACTERS } from "@/lib/video/autopilot/budget-limits";
import { VIDEO_INSTRUCTION_MAX } from "@/lib/video/production/brief-limits";
import { composeInstruction, storedLength, type CreativeDirection } from "./creative-presets";
import { checkProductionName, nameFromText } from "./production-ids";
import type { VideoFormat } from "./creation-prefs";
import type { PlaybookMix } from "@/types/playbook";

/**
 * The model spending limit a Studio video starts with. A narrated run reserves each call's whole cap before it makes
 * it, so a five-minute video from footage needs more room than the API's default ($8) leaves; the source-driven runs
 * made so far spent under $2 each within a $15 limit. A limit, never a charge: the run spends only what it uses.
 */
export const STUDIO_BUDGET_USD = 15;

export const PLATFORMS: ReadonlyArray<{ id: VideoFormat; label: string; detail: string }> = [
  { id: "youtube", label: "YouTube", detail: "16:9 · 1920 × 1080" },
  { id: "instagram-reel", label: "Instagram Reel", detail: "9:16 · 1080 × 1920" },
];

/** The lengths offered per format, in seconds, shortest first, inside the range the server accepts (#345). */
export const LENGTHS: Record<VideoFormat, ReadonlyArray<{ seconds: number; label: string }>> = {
  youtube: [
    { seconds: 60, label: "About 1 minute" },
    { seconds: 180, label: "About 3 minutes" },
    { seconds: 300, label: "About 5 minutes" },
    { seconds: 600, label: "About 10 minutes" },
  ],
  "instagram-reel": [
    { seconds: 30, label: "About 30 seconds" },
    { seconds: 60, label: "About 60 seconds" },
    { seconds: 90, label: "About 90 seconds" },
  ],
};

/** The length each format starts on. */
export const DEFAULT_LENGTH: Record<VideoFormat, number> = { youtube: 180, "instagram-reel": 60 };

/** The person's length for as long as the format offers it, else the format's own default (a Reel has no 5 minutes). */
export function lengthFor(format: VideoFormat, chosen: number | null): number {
  return LENGTHS[format].find((l) => l.seconds === chosen)?.seconds ?? DEFAULT_LENGTH[format];
}

export interface StartChoices {
  direction: CreativeDirection;
  title: string;
  format: VideoFormat;
  seconds: number | null;
  brandId: string | null;
  /** Whether the creator wants narration, and whether the chosen voice can narrate here. */
  narration: boolean;
  voiceAvailable: boolean;
  /** The local voice the video is narrated with in place of its brand's, when it is (#502). */
  localVoice: string | null;
  /** Advanced settings, as typed; empty means the default. */
  budgetUsd: string;
  narrationCharacters: string;
  /** False leaves the brand's Video Playbook out of this video (#512). */
  playbook?: boolean;
  /** The balance shown for a video from footage (`balanceFor`, #514), or why its typed numbers are not one. */
  balance?: { ok: true; mix: PlaybookMix | null } | { ok: false; error: string };
  /** A video from footage: the collection, its media and those chosen. */
  source: { collectionId: string; mediaIds: readonly string[]; chosen: readonly string[] } | null;
}

export interface StartRequest {
  instruction: string;
  format: VideoFormat;
  durationSeconds: number;
  brandId?: string;
  budgetUsd: number;
  narration: boolean;
  narrationCharacters?: number;
  collectionId?: string;
  mediaIds?: string[];
  title?: string;
  voice?: { engine: "local"; voiceId: string };
  playbook?: false;
  mix?: PlaybookMix;
}

export type BuiltStart = { ok: true; request: StartRequest } | { ok: false; message: string };

/** The start request, or why it cannot be sent yet, in the words the screen shows. */
export function buildStartRequest(c: StartChoices): BuiltStart {
  if (c.direction.direction.trim() === "") return { ok: false, message: "Describe the video you want in the creative direction." };
  const instruction = composeInstruction(c.direction);
  if (storedLength(instruction) > VIDEO_INSTRUCTION_MAX) return { ok: false, message: `The creative direction is too long: shorten it to fit ${VIDEO_INSTRUCTION_MAX.toLocaleString("en-US")} characters in all.` };
  let title: string | undefined;
  if (c.title.trim() !== "") {
    const checked = checkProductionName(c.title);
    if (!checked.ok) return { ok: false, message: `The working title: ${checked.message}` };
    title = checked.name;
  } else {
    // Untitled, the video is named from the creator's own direction, never from the preset's sentence or the additional instructions.
    const named = checkProductionName(nameFromText(c.direction.direction));
    if (named.ok) title = named.name;
  }
  const budget = c.budgetUsd.trim() === "" ? STUDIO_BUDGET_USD : Number(c.budgetUsd);
  if (!Number.isFinite(budget) || budget <= 0 || budget > MAX_BUDGET_USD) return { ok: false, message: `The model spending limit is more than $0 and at most $${MAX_BUDGET_USD}.` };
  const narrated = c.narration && c.voiceAvailable;
  let characters: number | undefined;
  if (narrated && c.narrationCharacters.trim() !== "") {
    characters = Number(c.narrationCharacters.replace(/[,\s]/g, ""));
    if (!Number.isSafeInteger(characters) || characters < 1 || characters > MAX_NARRATION_CHARACTERS) {
      return { ok: false, message: `The narration allowance is a whole number of characters from 1 to ${MAX_NARRATION_CHARACTERS.toLocaleString("en-US")}.` };
    }
  }
  // A video from footage is never sent without its collection: without one the server would research the web (#498).
  if (c.direction.kind === "source" && !c.source) return { ok: false, message: "Your footage is not chosen: go back to Footage and choose it." };
  if (c.source && c.source.chosen.length === 0) return { ok: false, message: "Choose the footage the video is made from." };
  // A balance in numbers is always sent, the brand's own included (#514), so the video keeps the one shown here even when the brand
  // was changed in another tab meanwhile. A topic video has no footage to divide its time with.
  const balance = c.source ? c.balance : undefined;
  if (balance && !balance.ok) return { ok: false, message: `The balance for this video: ${balance.error}.` };
  // The chosen media are always named, all of a collection's included, so a collection that grows later (#505) does not change what this video is made from.
  const scoped = c.source ? c.source.mediaIds.filter((id) => c.source!.chosen.includes(id)) : null;
  return {
    ok: true,
    request: {
      instruction,
      format: c.format,
      durationSeconds: lengthFor(c.format, c.seconds),
      ...(c.brandId ? { brandId: c.brandId } : {}),
      budgetUsd: budget,
      narration: narrated,
      ...(characters !== undefined ? { narrationCharacters: characters } : {}),
      ...(narrated && c.localVoice ? { voice: { engine: "local" as const, voiceId: c.localVoice } } : {}),
      ...(c.source ? { collectionId: c.source.collectionId } : {}),
      ...(scoped ? { mediaIds: scoped } : {}),
      ...(title ? { title } : {}),
      ...(c.playbook === false ? { playbook: false as const } : {}),
      ...(balance?.mix ? { mix: balance.mix } : {}),
    },
  };
}
