/**
 * Reading what Claude sends to a tool (#622): strictly, with every problem
 * named by its place, so one answer is enough to put all of it right.
 */

/** A refusal Claude reads and acts on: never an internal error, a path or a secret. */
export class ToolRefusal extends Error {}

export type Fields = Record<string, unknown>;

export const isRecord = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

/** Control and invisible characters other than a line break. */
const UNSEEN = /[\u0000-\u0009\u000b-\u001f\u007f\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u2069]/g;

/** "754.2", "12:34.2" or "1:02:03" as microseconds, or null. */
export function timeUs(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v * 1_000_000) : null;
  if (typeof v !== "string") return null;
  const parts = v.trim().split(":");
  if (parts.length > 3 || !parts.every((p, i) => (i === parts.length - 1 ? /^\d+(\.\d+)?$/ : /^\d+$/).test(p))) return null;
  return Math.round(parts.reduce((sum, p) => sum * 60 + Number(p), 0) * 1_000_000);
}

/** A time as Claude reads and writes it: "12:34.20". */
export function clock(us: number): string {
  const hundredths = Math.max(0, Math.round(us / 10_000));
  const [h, m, s] = [Math.floor(hundredths / 360_000), Math.floor(hundredths / 6_000) % 60, (hundredths % 6_000) / 100];
  return `${h > 0 ? `${h}:${String(m).padStart(2, "0")}` : m}:${s.toFixed(2).padStart(5, "0")}`;
}

/** A field's place in words; the fields of the call itself are named alone. */
const place = (where: string, key: string) => (where === "the request" ? key : `${where}.${key}`);

/** Reads one object's fields, collecting what is wrong; a field nobody knows is a problem too, so a misspelling is never silently lost. */
export class Reading {
  readonly problems: string[] = [];

  object(v: unknown, where: string, known: readonly string[]): Fields {
    if (!isRecord(v)) {
      this.problem(where, "must be an object");
      return {};
    }
    for (const key of Object.keys(v)) if (!known.includes(key)) this.problem(where, `has no "${key}"; it can have ${known.join(", ")}`);
    return v;
  }

  problem(where: string, what: string): void {
    if (this.problems.length < 30) this.problems.push(`${where} ${what}`);
  }

  text(o: Fields, key: string, where: string, max: number, needed = true): string {
    const v = o[key];
    if (v === undefined || v === null) {
      if (needed) this.problem(place(where, key), "is missing");
      return "";
    }
    const text = typeof v === "string" ? v.replace(UNSEEN, " ").trim() : "";
    if (text === "" || [...text].length > max) this.problem(place(where, key), `must be text of at most ${max} characters`);
    return text;
  }

  number(o: Fields, key: string, where: string, min: number, max: number): number | undefined {
    const v = o[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v === "number" && v >= min && v <= max) return v;
    this.problem(place(where, key), `must be a number from ${min} to ${max}`);
    return undefined;
  }

  time(o: Fields, key: string, where: string): number | undefined {
    if (o[key] === undefined || o[key] === null) return undefined;
    const us = timeUs(o[key]);
    if (us === null) this.problem(place(where, key), 'must be a time: seconds, or "12:34.5"');
    return us ?? undefined;
  }

  oneOf<T extends string>(o: Fields, key: string, where: string, values: readonly T[]): T | undefined {
    const v = o[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v === "string" && (values as readonly string[]).includes(v)) return v as T;
    this.problem(place(where, key), `must be one of ${values.join(", ")}`);
    return undefined;
  }

  flag(o: Fields, key: string, where: string): boolean | undefined {
    const v = o[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v === "boolean") return v;
    this.problem(place(where, key), "must be true or false");
    return undefined;
  }

  list(o: Fields, key: string, where: string, max: number): unknown[] {
    const v = o[key];
    if (v === undefined || v === null) return [];
    if (Array.isArray(v) && v.length <= max) return v;
    this.problem(place(where, key), `must be a list of at most ${max}`);
    return [];
  }

  /** Throws everything found at once. */
  done(): void {
    if (this.problems.length > 0) throw new ToolRefusal(`Nothing was changed. ${this.problems.join("; ")}.`);
  }
}
