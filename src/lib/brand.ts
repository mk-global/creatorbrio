import { readDataSafe, mutateData } from "./data";
import { generateId, now } from "./utils";
import { brandIdOf } from "./brand-ownership";
import type { Brand, BrandConfig, BrandNarration, BrandsData, BrandThumbnails } from "@/types/brand";
import type { BrandPlaybook, LessonNote, PlaybookLesson } from "@/types/playbook";
import { PLAYBOOK_LIMITS } from "./video-playbook";
import { forgetAll } from "./workspace/history";
import { DEFAULT_BRAND } from "@/types/brand";
import type { Carousel } from "@/types/carousel";

const FILE = "brands.json";

/**
 * The single brand file written before multiple brands existed. It is read
 * once, to create brands.json, and is never written again: it stays on disk
 * as the backup of the original brand.
 */
const LEGACY_FILE = "brand.json";

/**
 * The migrated default brand's id. Fixed rather than random so that if
 * brands.json is ever lost and recreated from brand.json, carousels stamped
 * with the default brand still resolve to it instead of becoming orphans.
 */
export const DEFAULT_BRAND_ID = "default";

/** Fields a caller may set on a brand. `id` and the timestamps are server-owned. */
export type BrandUpdate = Partial<Omit<BrandConfig, "createdAt" | "updatedAt" | "narration" | "playbook" | "thumbnails">> & {
  /** A new narration default, or null to remove it. */
  narration?: BrandNarration | null;
  /** What it wants of its thumbnails (#609), or null to remove it. */
  thumbnails?: BrandThumbnails | null;
  /** A new playbook, or null to remove it. Its lessons are the stored ones either way (`addBrandLesson`), unless `lessons` says otherwise. */
  playbook?: BrandPlaybook | null;
  /** Every lesson the brand keeps from now on, in place of the stored ones (#522). */
  lessons?: LessonNote[];
};

const defaultBrand = (): BrandConfig => ({
  ...DEFAULT_BRAND,
  colors: { ...DEFAULT_BRAND.colors },
  fonts: { ...DEFAULT_BRAND.fonts },
  customFonts: [...DEFAULT_BRAND.customFonts],
  styleKeywords: [...DEFAULT_BRAND.styleKeywords],
});

/** A carousel or request names a brand that does not exist. */
export class BrandNotFoundError extends Error {
  readonly brandId: string;

  constructor(brandId: string) {
    super(`Brand not found: ${brandId}`);
    this.name = "BrandNotFoundError";
    this.brandId = brandId;
  }
}

/**
 * Reads brands.json, creating it on first use.
 *
 * Creation copies brand.json as it is into the default brand record, with a
 * new stable id, so the original brand reaches the design agent exactly as it
 * did before. It happens only while brands.json is absent, under that file's
 * lock, so concurrent first requests create one record and later calls change
 * nothing. A brand.json that does not parse rejects with DataFileCorruptError
 * and brands.json is not created.
 */
async function load(): Promise<BrandsData> {
  const existing = await readDataSafe<BrandsData | null>(FILE, null);
  if (existing) return existing;

  // Read outside the lock: nothing writes brand.json any more.
  const legacy = await readDataSafe<BrandConfig>(LEGACY_FILE, defaultBrand());
  return mutateData<BrandsData, BrandsData>(
    FILE,
    () => {
      return { defaultBrandId: DEFAULT_BRAND_ID, brands: [{ id: DEFAULT_BRAND_ID, ...legacy }] };
    },
    (data) => data
  );
}

/** Every change to brands.json goes through here, under the file's lock. */
async function mutate<R>(fn: (data: BrandsData) => R): Promise<R> {
  await load();
  return mutateData<BrandsData, R>(
    FILE,
    () => {
      throw new Error(`${FILE} disappeared while it was being updated`);
    },
    fn
  );
}

function applyUpdate(brand: Brand, updates: BrandUpdate): void {
  const { narration, playbook, lessons, thumbnails, ...rest } = updates;
  if (narration === null) delete brand.narration;
  else if (narration) brand.narration = narration;
  if (thumbnails === null) delete brand.thumbnails;
  else if (thumbnails) brand.thumbnails = thumbnails;
  if (playbook !== undefined || lessons !== undefined) {
    const stored = brand.playbook?.lessons;
    // A lesson the brand has already is the same lesson, with its id and its date.
    const kept = lessons ? lessons.map((l) => stored?.find((s) => s.text === l.text && s.example === l.example) ?? { id: generateId(), ...l, at: now() }) : stored;
    const next: BrandPlaybook = { ...(playbook === undefined ? brand.playbook : playbook), ...(kept ? { lessons: kept } : {}) };
    if (next.lessons?.length === 0) delete next.lessons;
    if (Object.keys(next).length > 0) brand.playbook = next;
    else delete brand.playbook;
  }
  // Mutated in place so the object the lock persists is the object returned.
  Object.assign(brand, rest, {
    colors: { ...brand.colors, ...updates.colors },
    fonts: { ...brand.fonts, ...updates.fonts },
    createdAt: brand.createdAt || now(),
    updatedAt: now(),
  });
}

export async function listBrands(): Promise<BrandsData> {
  return load();
}

export async function getBrandById(id: string): Promise<Brand | null> {
  const data = await load();
  return data.brands.find((b) => b.id === id) ?? null;
}

export async function getDefaultBrandId(): Promise<string> {
  return (await load()).defaultBrandId;
}

/** The default brand: the original brand, for installations that had one. */
export async function getBrand(): Promise<Brand> {
  const data = await load();
  const brand = data.brands.find((b) => b.id === data.defaultBrandId);
  if (!brand) throw new BrandNotFoundError(data.defaultBrandId);
  return brand;
}

/** Updates the default brand. */
export async function updateBrand(updates: BrandUpdate): Promise<Brand> {
  return mutate((data) => {
    const brand = data.brands.find((b) => b.id === data.defaultBrandId);
    if (!brand) throw new BrandNotFoundError(data.defaultBrandId);
    applyUpdate(brand, updates);
    return brand;
  });
}

export async function updateBrandById(
  id: string,
  updates: BrandUpdate
): Promise<Brand | null> {
  return mutate((data) => {
    const brand = data.brands.find((b) => b.id === id);
    if (!brand) return null;
    applyUpdate(brand, updates);
    return brand;
  });
}

/** Keeps one lesson for the brand's next videos (#512), newest last; null when there is no such brand, "full" when it holds as many as it may. */
export async function addBrandLesson(id: string, lesson: { text: string; example?: string }): Promise<PlaybookLesson | "full" | null> {
  return mutate((data) => {
    const brand = data.brands.find((b) => b.id === id);
    if (!brand) return null;
    const lessons = brand.playbook?.lessons ?? [];
    // Saved twice, for example by a second press, it is one lesson.
    const same = lessons.find((l) => l.text === lesson.text && l.example === lesson.example);
    if (same) return same;
    if (lessons.length >= PLAYBOOK_LIMITS.lessons) return "full";
    const kept: PlaybookLesson = { id: generateId(), ...lesson, at: now() };
    brand.playbook = { ...brand.playbook, lessons: [...lessons, kept] };
    brand.updatedAt = now();
    return kept;
  });
}

/** Forgets one lesson; false when the brand or the lesson does not exist. Videos already made keep their own copy. */
export async function removeBrandLesson(id: string, lessonId: string): Promise<boolean> {
  const removed = await mutate((data) => {
    const brand = data.brands.find((b) => b.id === id);
    const lessons = brand?.playbook?.lessons;
    if (!brand?.playbook || !lessons?.some((l) => l.id === lessonId)) return false;
    const left = lessons.filter((l) => l.id !== lessonId);
    const next: BrandPlaybook = { ...brand.playbook, lessons: left };
    if (left.length === 0) delete next.lessons;
    if (Object.keys(next).length > 0) brand.playbook = next;
    else delete brand.playbook;
    brand.updatedAt = now();
    return true;
  });
  if (removed) await forgetAll([`lesson:${id}/${lessonId}`]);
  return removed;
}

export async function createBrand(updates: BrandUpdate): Promise<Brand> {
  return mutate((data) => {
    const brand: Brand = { id: generateId(), ...defaultBrand() };
    applyUpdate(brand, updates);
    brand.createdAt = brand.updatedAt;
    data.brands.push(brand);
    return brand;
  });
}

/** The brand a carousel or template belongs to; none means the default brand. */
export { brandIdOf };

/**
 * The brand the design agent works with for a carousel: the one it was created
 * in, or the default brand for carousels made before brands existed and for a
 * chat without a carousel.
 */
export async function resolveBrandForCarousel(
  carousel: Pick<Carousel, "brandId"> | null
): Promise<Brand> {
  const data = await load();
  const id = carousel ? brandIdOf(carousel, data.defaultBrandId) : data.defaultBrandId;
  const brand = data.brands.find((b) => b.id === id);
  if (!brand) throw new BrandNotFoundError(id);
  return brand;
}

export function isBrandConfigured(brand: BrandConfig): boolean {
  return brand.name.trim().length > 0;
}
