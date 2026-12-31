/**
 * Techniques of a reference video made into library entries, several at a time
 * (#608). What costs time and allowance is what Claude writes, not what it
 * sees, so:
 *
 * 1. `studySeveral` reads some techniques in one call, each from one sheet of
 *    pictures taken where it moves.
 * 2. `designSeveral` designs some templates in one call, each as simple as its
 *    technique allows. One that cannot be drawn goes back with the reasons, and
 *    only the values that were wrong are written again.
 * 3. `correctSeveral` looks at some of them as they are drawn and answers with
 *    the few values to change (`applyEdits`), never with a design again.
 *
 * The designer never sees the video: it works from the description, which
 * holds none of its words, names or artwork (`technique.ts`).
 */
import type { Brand } from "@/types/brand";
import { LIGHTER_MODEL, copiedBy, drawable, graphicOf, momentsOf, resultOf, warningsOf, type Made, type MotionCaller, type MotionResult } from "./assistant";
import { brandStyle } from "./brand";
import { MATERIAL, NOT_SEEN, sawAll, WHAT_AREAS } from "./catalogue";
import { contactSheet } from "./document";
import type { Sheet } from "./reference";
import type { Area, LeftOut, Technique, TechniqueUse } from "./reference-types";
import { CORRECT_PROMPT, CORRECT_SCHEMA, DESIGN_SCHEMA, KINDS, REPAIR_PROMPT, SEVERAL_PROMPT } from "./prompt";
import { LEAVE_OUT, readTechnique, techniqueBrief } from "./technique";
import type { MotionDesign } from "./types";
import { plainWords } from "./words";

const TEXT = { type: "string" };
const TEXTS = { type: "array", items: TEXT };
const NUMBER = { type: "number" };

const asObject = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** The entries of an answer by the number each names; the first counts. */
function byNumber(value: unknown, count: number): Map<number, Record<string, unknown>> {
  const found = new Map<number, Record<string, unknown>>();
  for (const entry of asList(value).map(asObject)) {
    const n = entry.n;
    if (Number.isInteger(n) && (n as number) >= 1 && (n as number) <= count && !found.has((n as number) - 1)) found.set((n as number) - 1, entry);
  }
  return found;
}

// -- studying --------------------------------------------------------------------------

const STUDY_PROMPT = `You are a motion designer and film editor who can explain how a technique works so that a colleague can make a different one that works the same way.

You are given several moments of a video. Each has one sheet of pictures, in order, with a code printed at its top and the time in seconds from the start of that moment above each picture. The pictures are close together where something moves and far apart where nothing does, so go by the printed times. Read every sheet file you are given before you answer, and give the codes you read in "sheets". With each moment you are told which technique to describe; there may be others in the same pictures, which are described elsewhere. Some are used at other moments too, and what a quick look saw there is told as "ELSEWHERE". An editing technique often lives across the whole video, so that one moment shows only a part of it: describe it from the pictures and from what was seen elsewhere, and say in "notes" what you have only from there.

${WHAT_AREAS}

Give in "techniques" one entry for each moment, "n" being its number:
- "seen": false when the pictures do not show the technique you were told about; an editing technique counts as seen when they show its part of it. Then say in "why" in one short sentence what you see instead, and leave the rest out.
- "summary": two short sentences: what happens, and what it does for the viewer.
- "first" and "last": the printed times of the first and the last picture in which it is seen. "startsBefore" is true when it is already there in the first picture, "endsAfter" when it is still there in the last.
- "steps": what moves or changes, in the order it starts, three to nine of them. "at" is the printed time of the last picture before it starts. "what" is one plain sentence of at most 28 words: what the thing is, how it arrives, changes or leaves, from where and about how far, about how many seconds that takes, and how the movement feels. Only the technique itself: a title, a figure or a scene that merely comes before or after it is no step of it, and neither is the cut or wipe with which the next scene ends it. Then its last step is how it leaves by itself, or that it is cut off. A movement lasts until nothing of it changes any more. For things that come one after another, give the time between two. Of a transition, say what the old picture does, what the new one does, and what hides the moment they are exchanged.
- "look": one or two sentences on the arrangement: where things sit, how large they are against each other, what kind of type, shapes, texture and depth. Colours by what they do, not by their values.
- "over": "footage" when footage is seen around or behind it, "full" when it fills the picture.
- "drawn": true when all of it is something laid over or cut between the footage, so that it can be drawn without touching the footage: a title, a card, tapes that cross the frame, a flash of light. False when the footage itself has to be moved, blurred, cut up, tinted, masked or distorted.
- "settings": what an editor would want to set when using it, at most five: "name" in one to three words, "value" as it is here ("0.4 s", "from the left", "strong"), "range" what else makes sense.
- "useWhen" and "avoidWhen": one short sentence each. "mood": one to three words. "energy".
- "notes": only what you could not tell for certain. Empty when there is nothing.
- "leftOut".

${LEAVE_OUT}

${MATERIAL}`;

const STUDY_SCHEMA = {
  type: "object",
  properties: {
    sheets: TEXTS,
    techniques: {
      type: "array",
      items: {
        type: "object",
        properties: {
          n: NUMBER,
          seen: { type: "boolean" },
          why: TEXT,
          summary: TEXT,
          first: NUMBER,
          last: NUMBER,
          startsBefore: { type: "boolean" },
          endsAfter: { type: "boolean" },
          steps: { type: "array", items: { type: "object", properties: { at: NUMBER, what: TEXT }, required: ["at", "what"] } },
          look: TEXT,
          over: { type: "string", enum: ["footage", "full"] },
          drawn: { type: "boolean" },
          settings: { type: "array", items: { type: "object", properties: { name: TEXT, value: TEXT, range: TEXT }, required: ["name", "value", "range"] } },
          useWhen: TEXT,
          avoidWhen: TEXT,
          mood: TEXTS,
          energy: { type: "string", enum: ["calm", "medium", "high"] },
          notes: TEXTS,
          leftOut: { type: "object", properties: { words: TEXTS, marks: TEXTS }, required: ["words", "marks"] },
        },
        required: ["n", "seen"],
      },
    },
  },
  required: ["sheets", "techniques"],
};

/** One technique to be studied. */
export interface Moment {
  id: string;
  area: Area;
  name: string;
  /** What the look through the video saw. */
  seen: string;
  /** What it saw of the same technique at other moments, with the second. */
  elsewhere: readonly string[];
  seconds: number;
  sheet: Sheet;
}
export type StudyOf = { ok: true; technique: Technique; leftOut: LeftOut; use: TechniqueUse } | { ok: false; message: string };

/** Studies some techniques in one call. One the answer says nothing usable of is not in what comes back. */
export async function studySeveral(moments: readonly Moment[], ask: string, caller: MotionCaller, signal: AbortSignal): Promise<Map<string, StudyOf>> {
  const files = new Map(moments.map(({ sheet }, i) => [`moment-${String(i + 1).padStart(2, "0")}.jpg`, sheet.bytes]));
  const input = [...moments.map((m, i) => `MOMENT ${i + 1}, ${m.seconds.toFixed(1)} seconds [${m.area}] ${m.name}. ${m.seen}${m.elsewhere.length > 0 ? `\nELSEWHERE: ${m.elsewhere.join("; ")}` : ""}`), ...(ask ? [`WHAT THE PERSON IS INTERESTED IN: ${ask}`] : [])].join("\n\n");
  const answer = asObject(await caller({ system: STUDY_PROMPT, schema: STUDY_SCHEMA, input, files, effort: "low", signal }));
  if (!sawAll(answer, moments.map((m) => m.sheet))) throw NOT_SEEN();
  const found = byNumber(answer.techniques, moments.length);
  return new Map(
    moments.flatMap((m, i): [string, StudyOf][] => {
      const t = found.get(i);
      if (!t) return [];
      if (t.seen === false) return [[m.id, { ok: false, message: plainWords(t.why, 200) || "A closer look did not show it." }]];
      const read = readTechnique({ ...t, name: m.name }, m.seconds);
      return read ? [[m.id, { ok: true, ...read, use: useIn(t, read.leftOut) }]] : [];
    })
  );
}

/** Some text about a technique read as its description is, so that none of the video's own words and names stay in it. */
export const cleaned = (value: unknown, leftOut: LeftOut, max: number): string => readTechnique({ name: "x", summary: value, steps: [{ at: 0, what: "x" }], leftOut }, 1)?.technique.summary.slice(0, max) ?? "";

function useIn(t: Record<string, unknown>, leftOut: LeftOut): TechniqueUse {
  const clean = (value: unknown, max: number) => cleaned(value, leftOut, max);
  return {
    drawn: t.drawn !== false,
    settings: asList(t.settings).map(asObject).slice(0, 5).map((s) => ({ name: clean(s.name, 40), value: clean(s.value, 80), range: clean(s.range, 120) })).filter((s) => s.name),
    useWhen: clean(t.useWhen, 240),
    avoidWhen: clean(t.avoidWhen, 240),
    mood: asList(t.mood).map((m) => clean(m, 24)).filter(Boolean).slice(0, 3),
    energy: t.energy === "calm" || t.energy === "high" ? t.energy : "medium",
  };
}

// -- designing -------------------------------------------------------------------------

/** One template to be made. */
export interface Order {
  id: string;
  technique: Technique;
  leftOut: LeftOut;
  purpose: string;
}
export type Designed = { ok: true; result: MotionResult } | { ok: false; problems: string[]; /** The answer that could not be used. */ answer: Record<string, unknown> };
type Refused = Extract<Designed, { ok: false }>;

const SEVERAL_SCHEMA = {
  type: "object",
  properties: { graphics: { type: "array", items: { ...DESIGN_SCHEMA, properties: { n: NUMBER, ...DESIGN_SCHEMA.properties, category: { type: "string", enum: KINDS } }, required: ["n", ...DESIGN_SCHEMA.required] } } },
  required: ["graphics"],
};

type ForBrand = Pick<Brand, "name" | "colors" | "fonts" | "styleKeywords"> | null;

/** Designs some templates in one call. */
export async function designSeveral(orders: readonly Order[], brand: ForBrand, caller: MotionCaller, signal: AbortSignal): Promise<Map<string, Designed>> {
  const input = [
    `Design ${orders.length === 1 ? "one graphic" : `${orders.length} graphics, one for each technique`}.`,
    ...(brand ? [`THE BRAND they are for: ${brand.name || "unnamed"}${brand.styleKeywords.length > 0 ? `, ${brand.styleKeywords.join(", ")}` : ""}\nUse this style: ${JSON.stringify(brandStyle(brand))}.`] : []),
    ...orders.map((o, i) => `===== GRAPHIC ${i + 1}: ${o.technique.name} =====\n${o.purpose ? `WHAT IT IS FOR: ${o.purpose}\n\n` : ""}${techniqueBrief(o.technique)}`),
  ].join("\n\n");
  const answer = asObject(await caller({ system: SEVERAL_PROMPT, schema: SEVERAL_SCHEMA, input, files: new Map(), effort: "low", model: LIGHTER_MODEL, signal }));
  const found = byNumber(answer.graphics, orders.length);
  return new Map(
    orders.flatMap((o, i): [string, Designed][] => {
      const given = found.get(i);
      return given ? [[o.id, judged(given, o, brand)]] : [];
    })
  );
}

/** Whether an answer can be used as it is: it can be drawn, and holds nothing of the video. */
function judged(answer: Record<string, unknown>, { technique, leftOut }: Order, brand: ForBrand): Designed {
  const request = { instruction: technique.name, brand, from: null, reference: { technique, leftOut } };
  const read = drawable(answer.design);
  const copied = copiedBy(answer, request);
  return read.ok && copied.length === 0 ? { ok: true, result: resultOf(answer, read, request) } : { ok: false, problems: [...(read.ok ? [] : read.problems), ...copied], answer };
}

/** Puts right what an answer had wrong, by the values that are wrong and not by another design. */
export async function repairOne(order: Order, refused: Refused, brand: ForBrand, caller: MotionCaller, signal: AbortSignal): Promise<Designed> {
  const { n, ...whole } = refused.answer;
  void n;
  const input = `===== GRAPHIC 1: ${order.technique.name} =====\nIT SHOULD: ${order.technique.summary}\n\nWHAT IS WRONG WITH IT:\n${refused.problems.join("\n")}\n\nIT IS:\n${JSON.stringify(whole)}`;
  const answer = asObject(await caller({ system: REPAIR_PROMPT, schema: CORRECT_SCHEMA, input, files: new Map(), effort: "low", model: LIGHTER_MODEL, signal }));
  const edits = asList(byNumber(answer.graphics, 1).get(0)?.edits).map(asObject);
  return judged(applyEdits(whole, edits), order, brand);
}

// -- looking ---------------------------------------------------------------------------

export interface Drawn {
  id: string;
  result: MotionResult;
  order: Order;
  /** The original at the same moments, too coarse to read. */
  reference?: Buffer | null;
}
export interface Corrected {
  /** The design put right; null when it stands as it is. */
  made: Made | null;
  /** Its parts still do not fit after that. */
  warned: boolean;
}

/** Looks at some graphics as they are drawn, in one call, and puts right what a careful designer would not let through. One the answer says nothing of was not looked at, and is not in what comes back. */
export async function correctSeveral(drawn: readonly Drawn[], sheet: typeof contactSheet, caller: MotionCaller, signal: AbortSignal): Promise<Map<string, Corrected>> {
  const files = new Map<string, Buffer>();
  const parts: string[] = [];
  for (const [i, { result, order, reference }] of drawn.entries()) {
    const graphic = { ...graphicOf(result.design), values: result.values };
    const at = momentsOf(result.design);
    const [wide, tall] = await Promise.all([sheet(graphic, { layout: "wide", at, columns: 4, width: 460, signal }), sheet(graphic, { layout: "tall", at: at.filter((_, k) => k % 2 === 1), columns: 5, width: 250, signal })]);
    files.set(`${i + 1}-wide.png`, wide);
    files.set(`${i + 1}-tall.png`, tall);
    if (reference) files.set(`${i + 1}-reference.jpg`, reference);
    const warnings = warningsOf(graphic, false);
    parts.push(`===== GRAPHIC ${i + 1}: ${result.name} =====\nIT SHOULD: ${order.technique.summary}\n${order.technique.steps.map((s) => `- ${s}`).join("\n")}\n\nITS DESIGN:\n${JSON.stringify(result.design)}${warnings.length > 0 ? `\n\nMEASURED BY THE STUDIO:\n${warnings.join("\n")}` : ""}`);
  }
  const answer = asObject(await caller({ system: CORRECT_PROMPT, schema: CORRECT_SCHEMA, input: parts.join("\n\n"), files, effort: "low", signal }));
  const found = byNumber(answer.graphics, drawn.length);
  return new Map(
    drawn.flatMap(({ id, result, order }, i): [string, Corrected][] => {
      const said = found.get(i);
      if (!said) return [];
      const edits = asList(said.edits).map(asObject);
      const made = edits.length === 0 ? null : put(result, edits, order);
      const now = made ?? result;
      return [[id, { made, warned: warningsOf({ ...graphicOf(now.design), values: now.values }, false).length > 0 }]];
    })
  );
}

/** The design with its edits; those that would leave it undrawable, or bring in words of the video, are left out one after the other. */
function put(result: MotionResult, edits: Record<string, unknown>[], order: Order): Made | null {
  const good = (design: MotionDesign): Made | null => {
    const read = drawable(design);
    return read.ok && copiedBy({ design: read.design }, { instruction: "", brand: null, from: null, reference: order }).length === 0 ? { design: read.design, values: { ...result.values, ...read.values } } : null;
  };
  const change = (design: MotionDesign, some: Record<string, unknown>[]) => applyEdits({ design }, some.map((e) => ({ ...e, at: `design/${String(e.at ?? "").replace(/^\/?(design\/)?/, "")}` }))).design;
  const all = good(change(result.design, edits));
  if (all) return all;
  // Places are those of the design as it was looked at, so the ones that are kept are always made in that one, together.
  const kept: Record<string, unknown>[] = [];
  let made: Made | null = null;
  for (const edit of edits) {
    const next = good(change(result.design, [...kept, edit]));
    if (!next) continue;
    kept.push(edit);
    made = next;
  }
  return made;
}

/**
 * Some values of an answer set, added or taken out: `at` is where, as
 * "design/layers/2/tracks/0/keys", and `to` the new value as JSON text, or empty to
 * take it out. One place past the end of a list adds to it. An edit that names
 * no place there is changes nothing. Places are those of the answer as given,
 * so what is taken out goes last.
 */
export function applyEdits<T extends object>(whole: T, edits: readonly Record<string, unknown>[]): T {
  const next = structuredClone(whole) as unknown;
  const removed: { from: unknown[]; index: number }[] = [];
  for (const edit of edits) {
    const path = String(edit.at ?? "").split("/").filter(Boolean);
    const last = path.pop();
    if (last === undefined || ["__proto__", "constructor", "prototype"].some((k) => k === last || path.includes(k))) continue;
    let holder: unknown = next;
    for (const key of path) holder = typeof holder === "object" && holder !== null && Object.prototype.hasOwnProperty.call(holder, key) ? (holder as Record<string, unknown>)[key] : undefined;
    if (typeof holder !== "object" || holder === null) continue;
    const text = String(edit.to ?? "").trim();
    let value: unknown;
    try {
      value = text === "" ? undefined : JSON.parse(text);
    } catch {
      continue;
    }
    if (Array.isArray(holder)) {
      const index = Number(last);
      if (!Number.isInteger(index) || index < 0 || index > holder.length) continue;
      if (value !== undefined) holder[index] = value;
      else if (index < holder.length) removed.push({ from: holder, index });
    } else if (value === undefined) delete (holder as Record<string, unknown>)[last];
    else (holder as Record<string, unknown>)[last] = value;
  }
  for (const { from, index } of removed.sort((a, b) => b.index - a.index)) from.splice(index, 1);
  return next as T;
}

