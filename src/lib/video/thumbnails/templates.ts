/** Templates (#609): a pattern's layout opened as something to edit. Pure. */
import type { ImageValue } from "@/lib/video/motion/types";
import { hasWords, LIMITS, SLOT_ROLES, type Pattern, type SlotRole, type Template, type TemplatePart } from "./types";

export const PLAIN = { ground: "#14161a", ink: "#ffffff", accent: "#ffd23f" };
export const PLAIN_FONT = "Inter";
/** The smallest a part may be, in percent. */
export const SMALLEST = 4;

const FIRST_WORDS: Partial<Record<SlotRole, string>> = { headline: "Your words", number: "42", label: "Label" };
const COLOUR: Record<SlotRole, TemplatePart["colour"]> = { background: "ground", subject: "ink", second: "ink", object: "ink", headline: "ink", number: "accent", label: "accent", mark: "accent" };

/** What a template begins as: the pattern's parts, or one subject and a headline without one. */
export function begin(pattern: Pattern | null, brand: { id: string; colors: { background: string; surface: string; accent: string }; fonts: { heading: string } } | null): Omit<Template, "id" | "createdAt" | "updatedAt"> {
  const slots = pattern?.layout.length
    ? pattern.layout
    : [
        { role: "subject" as const, x: 50, y: 5, w: 46, h: 90, note: "Whoever or whatever it is about" },
        { role: "headline" as const, x: 5, y: 30, w: 42, h: 36, note: "Up to three words" },
      ];
  const ground = brand?.colors.background ?? PLAIN.ground;
  return {
    name: pattern?.name ?? "New template",
    patternId: pattern?.id ?? null,
    brandId: brand?.id ?? null,
    colours: { ground, ink: readableOn(ground), accent: brand?.colors.accent ?? PLAIN.accent },
    font: brand?.fonts.heading || PLAIN_FONT,
    parts: slots.map((s, i) => ({ ...s, id: `p${i + 1}`, text: hasWords(s.role) ? (FIRST_WORDS[s.role] ?? "") : "", colour: COLOUR[s.role], picture: null })),
  };
}

const light = (hex: string): number => [0, 2, 4].reduce((sum, i, k) => sum + parseInt(hex.slice(1 + i, 3 + i), 16) * [0.299, 0.587, 0.114][k], 0);
export const readableOn = (hex: string): string => (/^#[0-9a-f]{6}$/i.test(hex) && light(hex) > 150 ? "#14161a" : "#ffffff");

/** A part kept inside the picture and no smaller than can be taken hold of. */
export function within<T extends { x: number; y: number; w: number; h: number }>(part: T): T {
  const r = (n: number) => Math.round(n * 10) / 10;
  const w = Math.min(100, Math.max(SMALLEST, part.w));
  const h = Math.min(100, Math.max(SMALLEST, part.h));
  return { ...part, w: r(w), h: r(h), x: r(Math.min(100 - w, Math.max(0, part.x))), y: r(Math.min(100 - h, Math.max(0, part.y))) };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(v.replace(/\n/g, "")) ? v : null);
const HEX = /^#[0-9a-f]{6}$/i;

/** What a person changed of a template, or what is wrong with it. */
export function readTemplate(value: unknown): Pick<Template, "name" | "colours" | "font" | "parts"> | string {
  if (!isObject(value)) return "the template must be a group of settings";
  const name = text(value.name, LIMITS.name)?.trim();
  if (!name) return `the name must be text of at most ${LIMITS.name} characters`;
  const c = value.colours;
  if (!isObject(c) || ![c.ground, c.ink, c.accent].every((x) => typeof x === "string" && HEX.test(x))) return "each colour must be # and six digits";
  if (typeof value.font !== "string" || !/^[A-Za-z0-9]+( [A-Za-z0-9]+)*$/.test(value.font) || value.font.length > 60) return "the font must be a Google Fonts family name";
  if (!Array.isArray(value.parts) || value.parts.length > LIMITS.parts) return `a template has at most ${LIMITS.parts} parts`;
  const parts: TemplatePart[] = [];
  for (const p of value.parts) {
    if (!isObject(p)) return "a part must be a group of settings";
    const role = SLOT_ROLES.find((r) => r === p.role);
    const colour = (["ground", "ink", "accent"] as const).find((k) => k === p.colour);
    const words = text(p.text, 120);
    const note = text(p.note, 200);
    const at = [p.x, p.y, p.w, p.h];
    const id = typeof p.id === "string" && /^p\d{1,4}$/.test(p.id) && !parts.some((q) => q.id === p.id) ? p.id : null;
    const picture = p.picture === null || p.picture === undefined ? null : pictureFrom(p.picture);
    if (!role || !colour || words === null || note === null || !id || picture === undefined || !at.every((n) => typeof n === "number" && Number.isFinite(n))) return "a part of the template is not usable";
    const [x, y, w, h] = at as number[];
    parts.push({ ...within({ x, y, w, h }), id, role, colour, text: hasWords(role) ? words : "", note, picture: hasWords(role) ? null : picture });
  }
  return { name, colours: { ground: c.ground as string, ink: c.ink as string, accent: c.accent as string }, font: value.font, parts };
}

/** `undefined` for what is no picture. */
function pictureFrom(value: unknown): ImageValue | undefined {
  if (!isObject(value) || typeof value.mediaId !== "string" || !/^[\w-]{1,120}$/.test(value.mediaId)) return undefined;
  const { mediaId, frameUs, focus } = value;
  if (frameUs !== undefined && !(typeof frameUs === "number" && Number.isSafeInteger(frameUs) && frameUs >= 0)) return undefined;
  if (focus !== undefined && !(Array.isArray(focus) && focus.length === 2 && focus.every((n) => typeof n === "number" && n >= 0 && n <= 100))) return undefined;
  return { mediaId, ...(frameUs !== undefined ? { frameUs } : {}), ...(focus !== undefined ? { focus: focus as [number, number] } : {}) } as ImageValue;
}
