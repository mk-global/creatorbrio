/**
 * What the Studio remembers between visits in this browser (#498): the
 * creator's last platform, length, brand for video, narration and dialogue
 * choices, so the next video starts where the last one left off. And the
 * video being set up, kept for the tab, so Back and a reload lose nothing.
 * Storage that cannot be read or written is treated as empty.
 */
import { isRuleForm, type RuleForm } from "@/lib/rules-form";
import { guidesBalance } from "@/lib/video-playbook";
import { durationRange } from "@/lib/video/production/new-production";
import type { Brand } from "@/types/brand";
import type { CreationKind, DialoguePreference } from "./creative-presets";

export type VideoFormat = "youtube" | "instagram-reel";

export interface CreationPrefs {
  format: VideoFormat;
  /** The last length, typed ones included; a range set for one video is only that video's (#558). */
  seconds: number | null;
  brandId: string | null;
  narration: boolean;
  /** The balance last chosen for a video from footage (#514), never `custom`: numbers typed for one video are only that video's. */
  dialogue: DialoguePreference;
  /** The local voice last chosen for a video whose brand voice cannot narrate here (#502). */
  localVoice: string | null;
  /** The brand chosen for new work when they were remembered, so one chosen since is not passed over (#515). */
  chosenBrandId?: string | null;
  /** When they were remembered, so a choice older than the brand's last change is not put over it (#512). */
  savedAt?: string;
}

export interface CreationDraft {
  kind: CreationKind;
  collectionId: string | null;
  /** The chosen media of the collection, in its order. */
  mediaIds: string[];
  /** The person chose or cleared the media themselves, so the collection's default is not chosen again (#507). */
  picked?: boolean;
  presetId: string;
  title: string;
  direction: string;
  additional: string;
  /** The rules for this video only, as typed (#622). */
  rules: RuleForm[];
}

const PREFS_KEY = "creatorbrio.studio.creation-prefs.v1";
const DRAFT_KEY = "creatorbrio.studio.creation-draft.v1";

export const DEFAULT_PREFS: CreationPrefs = { format: "youtube", seconds: null, brandId: null, narration: true, dialogue: "claude", localVoice: null };

function read(storage: () => Storage, key: string): unknown {
  try {
    const raw = storage().getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(storage: () => Storage, key: string, value: unknown): void {
  try {
    storage().setItem(key, JSON.stringify(value));
  } catch {
    // Private browsing or a full store: the creator just chooses again next time.
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The remembered preferences, each field checked, anything unknown or malformed falling back to the default. */
export function readPrefs(storage: () => Storage = () => window.localStorage): CreationPrefs {
  const v = read(storage, PREFS_KEY);
  if (!isObject(v)) return DEFAULT_PREFS;
  const format = v.format === "instagram-reel" ? "instagram-reel" : "youtube";
  const lengths = durationRange(format);
  return {
    format,
    seconds: typeof v.seconds === "number" && Number.isInteger(v.seconds) && v.seconds >= lengths.min && v.seconds <= lengths.max ? v.seconds : null,
    brandId: typeof v.brandId === "string" ? v.brandId : null,
    narration: typeof v.narration === "boolean" ? v.narration : true,
    dialogue: v.dialogue === "more" || v.dialogue === "less" ? v.dialogue : "claude",
    localVoice: typeof v.localVoice === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v.localVoice) ? v.localVoice : null,
    ...(typeof v.chosenBrandId === "string" || v.chosenBrandId === null ? { chosenBrandId: v.chosenBrandId } : {}),
    ...(typeof v.savedAt === "string" ? { savedAt: v.savedAt } : {}),
  };
}

export function writePrefs(prefs: CreationPrefs, storage: () => Storage = () => window.localStorage): void {
  write(storage, PREFS_KEY, prefs);
}

/**
 * The brand a new video opens on before anything else is weighed (#515): the last video's, unless the person has chosen
 * another brand for new work since, by creating or picking one, and then that one. Null when this browser did not note
 * which brand was chosen then.
 */
export function rememberedBrand(prefs: CreationPrefs, chosen: string | null): string | null {
  if (prefs.chosenBrandId === undefined) return null;
  return prefs.chosenBrandId === chosen ? prefs.brandId : chosen;
}

/**
 * What a new video with `brand` starts with (#512). The brand comes first: what its playbook says of dialogue and pictures, in numbers or in words, is how the
 * video divides its time, whatever was last chosen, and narration turned off earlier stays off only for the brand it was turned
 * off with, while that brand has not changed since. A browser's memory never quietly overrides what a brand says now.
 */
export function startingChoices(prefs: CreationPrefs, brand: Pick<Brand, "id" | "updatedAt" | "playbook"> | null, usePlaybook: boolean): Pick<CreationPrefs, "narration" | "dialogue"> {
  const current = brand !== null && prefs.brandId === brand.id && prefs.savedAt !== undefined && prefs.savedAt >= brand.updatedAt;
  return {
    narration: current ? prefs.narration : true,
    dialogue: usePlaybook && guidesBalance(brand?.playbook) ? "brand" : prefs.dialogue === "brand" || prefs.dialogue === "custom" ? "claude" : prefs.dialogue,
  };
}

/** Begins without a kind of video (#642): each other one asks for a structure, which would reach Claude as the person's wish though they chose nothing. */
export function emptyDraft(kind: CreationKind): CreationDraft {
  return { kind, collectionId: null, mediaIds: [], presetId: "custom", title: "", direction: "", additional: "", rules: [] };
}

/** The draft kept for this tab, or a new one when none is kept for this kind of video. */
export function readDraft(kind: CreationKind, storage: () => Storage = () => window.sessionStorage): CreationDraft {
  const v = read(storage, DRAFT_KEY);
  if (!isObject(v) || v.kind !== kind) return emptyDraft(kind);
  const text = (x: unknown) => (typeof x === "string" ? x : "");
  return {
    kind,
    collectionId: typeof v.collectionId === "string" ? v.collectionId : null,
    mediaIds: Array.isArray(v.mediaIds) ? v.mediaIds.filter((m): m is string => typeof m === "string") : [],
    ...(v.picked === true ? { picked: true } : {}),
    presetId: typeof v.presetId === "string" ? v.presetId : emptyDraft(kind).presetId,
    title: text(v.title),
    direction: text(v.direction),
    additional: text(v.additional),
    rules: Array.isArray(v.rules) ? v.rules.filter(isRuleForm) : [],
  };
}

export function writeDraft(draft: CreationDraft, storage: () => Storage = () => window.sessionStorage): void {
  write(storage, DRAFT_KEY, draft);
}

export function clearDraft(storage: () => Storage = () => window.sessionStorage): void {
  try {
    storage().removeItem(DRAFT_KEY);
  } catch {
    // Nothing kept, nothing to clear.
  }
}
