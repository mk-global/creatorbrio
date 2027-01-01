/**
 * What a brand wants of its thumbnails (#609), beside its own colours, fonts
 * and style words, which stay where they are. A preferred or avoided pattern
 * is named as well as pointed at, so a brand file still says what was meant on
 * a computer whose library does not have it. Pure, with no server imports.
 */
import type { BrandPattern, BrandThumbnails } from "@/types/brand";

export const THUMBNAIL_LIMITS = { direction: 1_000, patterns: 60, id: 60, name: 80, kept: 20, keptText: 240 } as const;
type Picked = { ok: true; thumbnails?: BrandThumbnails | null } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const plain = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length <= max && !/[\p{Cc}\u2028\u2029]/u.test(v.replace(/[\n\t]/g, ""));

function patternsFrom(value: unknown, name: string): BrandPattern[] | string {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > THUMBNAIL_LIMITS.patterns) return `thumbnails.${name} must be a list of at most ${THUMBNAIL_LIMITS.patterns}`;
  const patterns = new Map<string, BrandPattern>();
  for (const p of value) {
    if (!isObject(p) || Object.keys(p).some((k) => k !== "id" && k !== "name") || !plain(p.id, THUMBNAIL_LIMITS.id) || !/^[\w-]+$/.test(p.id) || !plain(p.name, THUMBNAIL_LIMITS.name) || p.name.trim() === "") return `thumbnails.${name} must be a list of { "id", "name" }`;
    patterns.set(p.id, { id: p.id, name: p.name.trim() });
  }
  return [...patterns.values()];
}

/** The body's `thumbnails`: absent leaves them alone, null or nothing set removes them. */
export function pickBrandThumbnails(body: unknown): Picked {
  const value = isObject(body) ? body.thumbnails : undefined;
  if (value === undefined) return { ok: true };
  if (value === null) return { ok: true, thumbnails: null };
  if (!isObject(value)) return { ok: false, error: "thumbnails must be a group of settings" };
  const unknown = Object.keys(value).find((k) => !["direction", "prefer", "avoid", "kept", "automatic"].includes(k));
  if (unknown) return { ok: false, error: `thumbnails has no setting "${unknown}"` };
  const { direction = "" } = value;
  if (!plain(direction, THUMBNAIL_LIMITS.direction)) return { ok: false, error: `thumbnails.direction must be text of at most ${THUMBNAIL_LIMITS.direction} characters` };
  const prefer = patternsFrom(value.prefer, "prefer");
  if (typeof prefer === "string") return { ok: false, error: prefer };
  const avoid = patternsFrom(value.avoid, "avoid");
  if (typeof avoid === "string") return { ok: false, error: avoid };
  const both = prefer.find((p) => avoid.some((a) => a.id === p.id));
  if (both) return { ok: false, error: `thumbnails both prefers and avoids "${both.name}"` };
  const { kept = [], automatic = false } = value;
  if (!Array.isArray(kept) || kept.length > THUMBNAIL_LIMITS.kept || !kept.every((k) => plain(k, THUMBNAIL_LIMITS.keptText) && k.trim() !== "")) return { ok: false, error: `thumbnails.kept must be a list of at most ${THUMBNAIL_LIMITS.kept} texts of at most ${THUMBNAIL_LIMITS.keptText} characters` };
  if (typeof automatic !== "boolean") return { ok: false, error: "thumbnails.automatic must be true or false" };
  const decided = [...new Set((kept as string[]).map((k) => k.trim()))];
  const thumbnails: BrandThumbnails = { ...(direction.trim() ? { direction: direction.trim() } : {}), ...(prefer.length > 0 ? { prefer } : {}), ...(avoid.length > 0 ? { avoid } : {}), ...(decided.length > 0 ? { kept: decided } : {}), ...(automatic ? { automatic } : {}) };
  return { ok: true, thumbnails: Object.keys(thumbnails).length > 0 ? thumbnails : null };
}

/** A brand's settings with one pattern preferred, avoided, or neither. */
export function withPattern(thumbnails: BrandThumbnails | undefined, pattern: BrandPattern, as: "prefer" | "avoid" | null): BrandThumbnails {
  const others = (list: BrandPattern[] | undefined) => (list ?? []).filter((p) => p.id !== pattern.id);
  const { id, name } = pattern;
  return { ...thumbnails, direction: thumbnails?.direction ?? "", prefer: [...others(thumbnails?.prefer), ...(as === "prefer" ? [{ id, name }] : [])], avoid: [...others(thumbnails?.avoid), ...(as === "avoid" ? [{ id, name }] : [])] };
}

/** A brand's settings with one more decision kept, the oldest going when there are too many. */
export const withKept = (thumbnails: BrandThumbnails | undefined, text: string): BrandThumbnails => ({ ...thumbnails, kept: [...(thumbnails?.kept ?? []).filter((k) => k !== text), text].slice(-THUMBNAIL_LIMITS.kept) });
