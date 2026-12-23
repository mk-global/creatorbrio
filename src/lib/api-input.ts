import { isDeepStrictEqual } from "node:util";
import type { AspectRatio, Carousel, Slide } from "@/types/carousel";
import { isBoundedText } from "@/lib/creative-brief";
import type { BrandPlaybook } from "@/types/playbook";
import type { BrandColors, BrandConfig, BrandFonts, BrandNarration, BrandNarrationDirection } from "@/types/brand";
import { LIMITS } from "@/lib/video/production/limits";
import { ID_PATTERN } from "@/lib/video/production/primitives";
import { checkNarrationDirection, isSafePronunciationKey, isSafePronunciationText, NARRATION_MODEL_PATTERN, pronunciationSaidRefusal, pronunciationWordRefusal } from "@/lib/video/production/shape-narration";
import { Issues } from "@/lib/video/production/primitives";
import { NARRATION_ENGINES } from "@/types/production";

/**
 * Field selection for the update endpoints.
 *
 * The data-layer mutators declare narrow contracts, but those are TypeScript
 * types: they are erased at runtime, and a parsed request body is `any`, so
 * nothing stopped a caller from merging arbitrary keys onto a stored entity.
 * These helpers turn an untrusted body into exactly the fields an endpoint
 * defines as mutable, and drop everything else.
 *
 * Unknown fields are ignored rather than rejected, which is how the rest of
 * this API already treats extra input.
 */

export const ASPECT_RATIOS: readonly AspectRatio[] = ["1:1", "4:5", "9:16"];

export function isAspectRatio(value: unknown): value is AspectRatio {
  return (
    typeof value === "string" &&
    (ASPECT_RATIOS as readonly string[]).includes(value)
  );
}

function asRecord(body: unknown): Record<string, unknown> {
  return body !== null && typeof body === "object"
    ? (body as Record<string, unknown>)
    : {};
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

/** Fields `PUT /api/carousels/[id]` may change. */
export type CarouselUpdate = Partial<
  Pick<
    Carousel,
    "name" | "aspectRatio" | "tags" | "chatSessionId" | "caption" | "hashtags"
  >
>;

/**
 * Server-owned and therefore never taken from the request: `id`, `slides`,
 * `referenceImages`, `assets`, `creativeBrief`, `isTemplate`, `brandId`, `createdAt`, `updatedAt`.
 * `brandId` is set when the carousel is created and never changes.
 *
 * Overwriting `slides` deleted a carousel's entire contents, and flipping
 * `isTemplate` hid it from the dashboard while leaving the record on disk.
 */
export function pickCarouselUpdate(body: unknown): CarouselUpdate {
  const input = asRecord(body);
  const update: CarouselUpdate = {};

  if (typeof input.name === "string") update.name = input.name;

  // Validated the same way the create route validates it. An unsupported value
  // has no entry in DIMENSIONS, which the preview, the export viewport and the
  // safe-zone overlay all read.
  if (isAspectRatio(input.aspectRatio)) update.aspectRatio = input.aspectRatio;

  if (isStringArray(input.tags)) update.tags = input.tags;
  if (typeof input.chatSessionId === "string" || input.chatSessionId === null) {
    update.chatSessionId = input.chatSessionId;
  }
  if (typeof input.caption === "string") update.caption = input.caption;
  if (isStringArray(input.hashtags)) update.hashtags = input.hashtags;

  return update;
}

/** Fields `PUT /api/carousels/[id]/slides/[slideId]` may change. */
export type SlideUpdate = Partial<Pick<Slide, "html" | "notes">>;

/**
 * Server-owned and therefore never taken from the request: `id`, `order` and
 * `previousVersions`. `previousVersions` is the per-slide undo history, which a
 * caller could previously empty in the same request that changed the HTML.
 */
export function pickSlideUpdate(body: unknown): SlideUpdate {
  const input = asRecord(body);
  const update: SlideUpdate = {};

  if (typeof input.html === "string") update.html = input.html;
  if (typeof input.notes === "string") update.notes = input.notes;

  return update;
}

/** Fields `PUT /api/brand` may change. Timestamps stay server-owned. */
export type BrandUpdate = Partial<
  Omit<BrandConfig, "createdAt" | "updatedAt" | "narration" | "playbook">
> & {
  /** Set only through `pickBrandNarration`: a new narration default, or null to remove it. */
  narration?: BrandNarration | null;
  /** Set only through `pickBrandPlaybook`: a new playbook, or null to remove it. */
  playbook?: BrandPlaybook | null;
};

const BRAND_COLOR_KEYS: (keyof BrandColors)[] = [
  "primary",
  "secondary",
  "accent",
  "background",
  "surface",
];

const BRAND_FONT_KEYS: (keyof BrandFonts)[] = ["heading", "body"];

export function pickBrandUpdate(body: unknown): BrandUpdate {
  const input = asRecord(body);
  const update: BrandUpdate = {};

  if (typeof input.name === "string") update.name = input.name;

  // Colours and fonts merge onto the stored values, so a partial object is
  // valid here. Only the known keys are carried across.
  const colors = asRecord(input.colors);
  const pickedColors: Partial<BrandColors> = {};
  for (const key of BRAND_COLOR_KEYS) {
    if (typeof colors[key] === "string") pickedColors[key] = colors[key];
  }
  if (Object.keys(pickedColors).length > 0) {
    update.colors = pickedColors as BrandColors;
  }

  const fonts = asRecord(input.fonts);
  const pickedFonts: Partial<BrandFonts> = {};
  for (const key of BRAND_FONT_KEYS) {
    if (typeof fonts[key] === "string") pickedFonts[key] = fonts[key];
  }
  if (Object.keys(pickedFonts).length > 0) {
    update.fonts = pickedFonts as BrandFonts;
  }

  if (
    Array.isArray(input.customFonts) &&
    input.customFonts.every(
      (f) =>
        f !== null &&
        typeof f === "object" &&
        typeof (f as { name?: unknown }).name === "string" &&
        typeof (f as { path?: unknown }).path === "string"
    )
  ) {
    update.customFonts = input.customFonts.map((f) => ({
      name: (f as { name: string }).name,
      path: (f as { path: string }).path,
    }));
  }

  if (typeof input.logoPath === "string" || input.logoPath === null) {
    update.logoPath = input.logoPath;
  }
  if (isStringArray(input.styleKeywords)) {
    update.styleKeywords = input.styleKeywords;
  }

  return update;
}

/** The longest name a creator gives a voice (#512). */
export const VOICE_NAME_MAX = 80;
export const BRAND_PRONUNCIATIONS_MAX = LIMITS.count.pronunciations;

/**
 * The brand's narration default from a request body (#342): absent when the
 * body does not mention it, null to remove it, or a validated value. Unlike
 * the other brand fields, a malformed one is refused with a reason rather
 * than dropped, because a voice that silently did not save would only show
 * as a wrong voice much later.
 *
 * The rules apply to narration the request changes. The Brands screen posts
 * the whole stored brand back on every edit, so a narration equal to the
 * `stored` one is no change: it is left as it is and not checked again, which
 * keeps a brand that stored a word a stricter rule has since refused editable.
 */
export function pickBrandNarration(body: unknown, stored?: BrandNarration): { ok: true; narration?: BrandNarration | null } | { ok: false; error: string } {
  const input = asRecord(body);
  if (!("narration" in input) || input.narration === undefined) return { ok: true };
  if (input.narration === null) return { ok: true, narration: null };
  if (stored !== undefined && isDeepStrictEqual(input.narration, stored)) return { ok: true };
  const n = asRecord(input.narration);
  const keys = Object.keys(n);
  if (typeof input.narration !== "object" || Array.isArray(input.narration) || keys.some((k) => !["engine", "voiceId", "voiceName", "model", "pronunciations", "direction"].includes(k))) {
    return { ok: false, error: "narration must be { engine, voiceId, voiceName?, model?, pronunciations?, direction? }" };
  }
  // One of the production's own engines.
  const engine = NARRATION_ENGINES.find((e) => e === n.engine);
  if (!engine) return { ok: false, error: `narration.engine must be ${NARRATION_ENGINES.join(" or ")}` };
  // The production's own rules, so a brand default can always become a production's voice.
  if (typeof n.voiceId !== "string" || !ID_PATTERN.test(n.voiceId)) return { ok: false, error: "narration.voiceId must be a voice identifier of letters, digits, '-' or '_' (at most 64 characters)" };
  const narration: BrandNarration = { engine, voiceId: n.voiceId };
  if (n.voiceName !== undefined) {
    if (!isBoundedText(n.voiceName, VOICE_NAME_MAX) || /[\t\n]/.test(n.voiceName)) return { ok: false, error: `narration.voiceName is one line of at most ${VOICE_NAME_MAX} characters` };
    narration.voiceName = n.voiceName.trim();
  }
  if (n.model !== undefined) {
    if (typeof n.model !== "string" || !NARRATION_MODEL_PATTERN.test(n.model)) return { ok: false, error: "narration.model must be a model name of letters, digits, '.', '-' or '_' (at most 64 characters)" };
    narration.model = n.model;
  }
  if (n.pronunciations !== undefined) {
    const p = n.pronunciations;
    if (p === null || typeof p !== "object" || Array.isArray(p)) return { ok: false, error: "narration.pronunciations must map words to how they are said" };
    const entries = Object.entries(p as Record<string, unknown>);
    if (entries.length > BRAND_PRONUNCIATIONS_MAX) return { ok: false, error: `narration.pronunciations has at most ${BRAND_PRONUNCIATIONS_MAX} words` };
    for (const [word, said] of entries) {
      if (!isSafePronunciationKey(word, LIMITS.text.short)) return { ok: false, error: `narration.pronunciations: ${pronunciationWordRefusal(word)}` };
      if (!isSafePronunciationText(said, LIMITS.text.pronunciation)) return { ok: false, error: `narration.pronunciations: ${pronunciationSaidRefusal(word)}` };
    }
    if (entries.length > 0) narration.pronunciations = Object.fromEntries(entries) as Record<string, string>;
  }
  if (n.direction !== undefined) {
    const direction = pickBrandDirection(n.direction);
    if (!direction.ok) return direction;
    if (Object.keys(direction.direction).length > 0) narration.direction = direction.direction;
  }
  return { ok: true, narration };
}

/**
 * A brand's default delivery (#347): rate, energy and pitch shift only, held
 * to the production's own direction rule, so a brand default always becomes a
 * valid voice and the two rules cannot drift apart.
 */
function pickBrandDirection(value: unknown): { ok: true; direction: BrandNarrationDirection } | { ok: false; error: string } {
  const allowed = ["rate", "energy", "tone", "pitchShift"];
  if (value === null || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((k) => !allowed.includes(k))) {
    return { ok: false, error: "narration.direction must be { rate?, energy?, tone?, pitchShift? }" };
  }
  const d = value as Record<string, unknown>;
  const issues = new Issues();
  checkNarrationDirection(issues, { rate: 1, ...d }, "narration.direction");
  if (issues.list.length > 0) {
    return { ok: false, error: "narration.direction needs a rate from 0.8 to 1.25, an energy of calm, neutral or energetic, and a pitch shift from -12 to 12 semitones" };
  }
  const direction: BrandNarrationDirection = {};
  if (d.rate !== undefined) direction.rate = d.rate as number;
  if (d.energy !== undefined) direction.energy = d.energy as BrandNarrationDirection["energy"];
  if (d.tone !== undefined) direction.tone = d.tone as BrandNarrationDirection["tone"];
  if (d.pitchShift !== undefined) direction.pitchShift = d.pitchShift as number;
  return { ok: true, direction };
}
