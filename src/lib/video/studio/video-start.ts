/**
 * What starting a video sends (#498): the start request the creative direction
 * screen builds from the creator's choices. Pure, so exactly what is sent is
 * tested.
 */
import { MAX_BUDGET_USD, MAX_NARRATION_CHARACTERS } from "@/lib/video/autopilot/budget-limits";
import { NEW_PRODUCTION_FORMATS } from "@/lib/video/production/new-production";
import { VIDEO_INSTRUCTION_MAX } from "@/lib/video/production/brief-limits";
import { composeInstruction, storedLength, type CreativeDirection } from "./creative-presets";
import { checkProductionName, nameFromText } from "./production-ids";
import type { VideoFormat } from "./creation-prefs";
import { chosenLength, type LengthChoice } from "./video-length";
import type { PlaybookMix } from "@/types/playbook";

/**
 * The least model spending limit a Studio video starts with. A narrated run reserves each call's whole cap before it
 * makes it, so a short video needs far more room than it spends.
 */
export const STUDIO_BUDGET_USD = 30;
/**
 * What a minute of a longer video needs of it. Videos from footage, with their idea tested, their story edited, their facts
 * checked and their draft watched, spent up to about $3 a minute at API prices (#601), and a limit reached half-way leaves
 * a video unfinished. A limit, never a charge: the calls run on the person's Claude subscription, and a run uses what it needs.
 */
const STUDIO_BUDGET_PER_MINUTE_USD = 3.5;

/** The limit a video of this length starts with, in whole dollars. */
export const studioBudgetUsd = (seconds: number | null): number => Math.min(MAX_BUDGET_USD, Math.max(STUDIO_BUDGET_USD, Math.ceil(((seconds ?? 0) / 60) * STUDIO_BUDGET_PER_MINUTE_USD)));

/** The length the limits of a video are worked out for: the one asked for, or the longest that can be asked for when it is left to Claude (#622), as the server does. */
export const lengthToAllow = (format: VideoFormat, choice: LengthChoice): number | null => (choice.open ? NEW_PRODUCTION_FORMATS[format].askSeconds.max : chosenLength(format, choice).seconds);

export const PLATFORMS: ReadonlyArray<{ id: VideoFormat; label: string; detail: string }> = [
  { id: "youtube", label: "YouTube", detail: "16:9 · 1920 × 1080" },
  { id: "instagram-reel", label: "Instagram Reel", detail: "9:16 · 1080 × 1920" },
];

export interface StartChoices extends LengthChoice {
  direction: CreativeDirection;
  title: string;
  format: VideoFormat;
  brandId: string | null;
  /** Whether the creator wants narration, and whether the chosen voice can narrate here. */
  narration: boolean;
  voiceAvailable: boolean;
  /** The local voice the video is narrated with in place of its brand's, when it is (#502). */
  localVoice: string | null;
  /** Advanced settings, as typed; empty means the default. */
  budgetUsd: string;
  narrationCharacters: string;
  /** False leaves the brand's Video Playbook (#512), and what its videos taught (#531), out of this video. */
  playbook?: boolean;
  /** The balance shown for a video from footage (`balanceFor`, #514), or why its typed numbers are not one. */
  balance?: { ok: true; mix: PlaybookMix | null; unset?: true } | { ok: false; error: string };
  /** A video from footage: the collection, its media and those chosen. */
  source: { collectionId: string; mediaIds: readonly string[]; chosen: readonly string[] } | null;
}

export interface StartRequest {
  instruction: string;
  format: VideoFormat;
  /** Absent when the length is left to Claude (#622). */
  durationSeconds?: number;
  /** Only when the creator set their own (#558). */
  durationRange?: { min: number; max: number };
  brandId?: string;
  budgetUsd: number;
  narration: boolean;
  narrationCharacters?: number;
  collectionId?: string;
  mediaIds?: string[];
  title?: string;
  voice?: { engine: "local"; voiceId: string };
  playbook?: false;
  /** Null leaves the brand's own balance out of this video (#622). */
  mix?: PlaybookMix | null;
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
  const length = c.open ? null : chosenLength(c.format, c);
  if (length?.problem) return { ok: false, message: length.problem.message };
  const budget = c.budgetUsd.trim() === "" ? studioBudgetUsd(lengthToAllow(c.format, c)) : Number(c.budgetUsd);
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
      ...(length ? { durationSeconds: length.seconds } : {}),
      ...(length && c.typedRange ? { durationRange: length.range } : {}),
      ...(c.brandId ? { brandId: c.brandId } : {}),
      budgetUsd: budget,
      narration: narrated,
      ...(characters !== undefined ? { narrationCharacters: characters } : {}),
      ...(narrated && c.localVoice ? { voice: { engine: "local" as const, voiceId: c.localVoice } } : {}),
      ...(c.source ? { collectionId: c.source.collectionId } : {}),
      ...(scoped ? { mediaIds: scoped } : {}),
      ...(title ? { title } : {}),
      ...(c.playbook === false ? { playbook: false as const } : {}),
      ...(balance?.mix ? { mix: balance.mix } : balance?.unset ? { mix: null } : {}),
    },
  };
}
