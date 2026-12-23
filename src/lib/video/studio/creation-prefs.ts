/**
 * What the Studio remembers between visits in this browser (#498): the
 * creator's last platform, length, brand for video, narration and dialogue
 * choices, so the next video starts where the last one left off. And the
 * video being set up, kept for the tab, so Back and a reload lose nothing.
 * Storage that cannot be read or written is treated as empty.
 */
import type { CreationKind, DialoguePreference } from "./creative-presets";

export type VideoFormat = "youtube" | "instagram-reel";

export interface CreationPrefs {
  format: VideoFormat;
  seconds: number | null;
  brandId: string | null;
  narration: boolean;
  dialogue: DialoguePreference;
  /** The local voice last chosen for a video whose brand voice cannot narrate here (#502). */
  localVoice: string | null;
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
}

const PREFS_KEY = "creatorbrio.studio.creation-prefs.v1";
const DRAFT_KEY = "creatorbrio.studio.creation-draft.v1";

export const DEFAULT_PREFS: CreationPrefs = { format: "youtube", seconds: null, brandId: null, narration: true, dialogue: "balanced", localVoice: null };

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
  return {
    format: v.format === "instagram-reel" ? "instagram-reel" : "youtube",
    seconds: typeof v.seconds === "number" && Number.isInteger(v.seconds) && v.seconds > 0 ? v.seconds : null,
    brandId: typeof v.brandId === "string" ? v.brandId : null,
    narration: typeof v.narration === "boolean" ? v.narration : true,
    dialogue: v.dialogue === "more" || v.dialogue === "less" ? v.dialogue : "balanced",
    localVoice: typeof v.localVoice === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v.localVoice) ? v.localVoice : null,
  };
}

export function writePrefs(prefs: CreationPrefs, storage: () => Storage = () => window.localStorage): void {
  write(storage, PREFS_KEY, prefs);
}

export function emptyDraft(kind: CreationKind): CreationDraft {
  return { kind, collectionId: null, mediaIds: [], presetId: kind === "source" ? "character-analysis" : "explainer", title: "", direction: "", additional: "" };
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
