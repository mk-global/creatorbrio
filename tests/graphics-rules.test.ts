/**
 * What may be put in a video by itself (#531): figures read alike in digits
 * and words, each rule with a graphic it refuses and a near one it does not,
 * and which graphics are offered. Synthetic people, places and numbers.
 */
import { describe, expect, it } from "vitest";

import { isShare, ITEM_NUMBER, strayFigure } from "@/lib/video/autopilot/figures";
import { judgeGraphic, offeredGraphics, shapesShown, type GraphicSources, type GraphicUse } from "@/lib/video/autopilot/graphics-rules";
import { brandStyle } from "@/lib/video/motion/brand";
import { readMotionGraphic } from "@/lib/video/motion/design";
import type { LibraryGraphic, MotionCategory } from "@/lib/video/motion/library-types";
import { drawnBox, drawnWords, keepsTo, wordArea } from "@/lib/video/motion/measure";
import { STARTERS } from "@/lib/video/motion/starters";
import { OWN_GROUND, REFERENCE, type FieldInput, type Layer, type MotionDesign, type MotionInput, type MotionValues } from "@/lib/video/motion/types";

const WIDE = { ...REFERENCE.wide, fps: 30 as const };
const TALL = { ...REFERENCE.tall, fps: 30 as const };
const design = (id: string): MotionDesign => structuredClone(STARTERS.find((s) => s.id === `starter-${id}`)!.design);

function graphic(content: MotionDesign, category: MotionCategory, rest: Partial<LibraryGraphic> = {}): LibraryGraphic {
  return {
    format: 1, id: "graphic-1", name: "One", description: "", category, tags: [], editorial: { purpose: "Shows it.", useWhen: "It matters.", avoidWhen: "", mood: [], energy: "calm" },
    collection: null, favourite: false, brandId: null, parentId: null, origin: "created", revision: 1, content: { design: content, values: {}, style: {}, speed: 1 }, versions: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...rest,
  };
}
const starter = (id: string) => graphic(design(id), STARTERS.find((s) => s.id === `starter-${id}`)!.category as MotionCategory);
const from = (...lines: string[]): GraphicSources => ({ lines, claims: [] });
const cited = (text: string, ...quotes: string[]): GraphicSources => ({ lines: ["They said it."], claims: [{ text, quotes }] });

/** The number of the rule that refuses it, or null. */
function rule(chosen: LibraryGraphic, values: Record<string, unknown>, sources: GraphicSources, rest: Partial<GraphicUse> = {}): number | null {
  const judged = judgeGraphic({ graphic: chosen, values, sources, format: WIDE, seconds: 60, ...rest });
  return judged.ok ? null : judged.rule;
}

const GROUND: Layer = { type: "rect", name: "Ground", bleed: true, fill: "$background" };
const WORDS = { type: "text", name: "Words", box: { x: 200, y: 300, w: 1400, h: 200 }, font: "body", weight: 500, size: 60, color: "$text" } as const;
const text = (id: string, rest: Partial<MotionInput> = {}): FieldInput => ({ id, type: "text", label: id, default: "", max: 200, ...rest }) as FieldInput;
const number = (id: string, rest: Partial<MotionInput> = {}): FieldInput => ({ id, type: "number", label: id, default: 0, min: 0, max: 1e9, ...rest }) as FieldInput;
/** A plain full-screen design of these layers. */
const made = (inputs: MotionInput[], layers: Layer[]): MotionDesign => ({ ...design("quote"), inputs, layers: [GROUND, ...layers] });
const plain = (category: MotionCategory = "title") => graphic(made([text("words")], [{ ...WORDS, text: "{{words}}" }]), category);
const counter = (layer: Record<string, unknown> = {}, input: Partial<MotionInput> = {}) => graphic(made([number("value", input)], [{ ...WORDS, type: "number", input: "value", ...layer } as Layer]), "statistic");

describe("figures", () => {
  const borne = (drawn: string | string[], ...sources: string[]) => strayFigure([drawn].flat(), sources) === null;

  it.each([
    ["87%", "Eighty-seven percent of the boats came home."],
    ["87 percent", "87% came home"],
    ["87 %", "87 per cent came home"],
    ["4,000,000", "four million people"],
    ["4 million", "4,000,000 people"],
    ["4M", "four million people"],
    ["four million", "4 million"],
    ["$4.6 million", "It cost 4.6 million dollars."],
    ["4.6", "It rose 4.6 metres"],
    ["4.6", "four point six metres"],
    ["4,600,000", "4.6 million"],
    ["2.5 million", "two and a half million"],
    ["1,250", "one thousand two hundred and fifty nets"],
    ["400,000", "four hundred thousand nets"],
    ["1867", "In 1867, the harbour froze."],
    ["1867", "the winter of eighteen sixty-seven"],
    ["1905", "in nineteen oh five"],
    ["2024", "in twenty twenty-four"],
    ["1960s", "the nineteen sixties"],
    ["3rd", "the third boat"],
    ["21st", "her twenty-first crossing"],
    ["#1", "the first boat"],
    ["3 May 1961", "on the third of May, 1961"],
    ["May 3", "on May 3rd"],
    ["10-20 knots", "between ten and twenty knots"],
    ["10–20%", "10 to 20 percent"],
    ["4 out of 5", "four of five sailors"],
    ["2 of 3", "two of the three boats"],
    ["2 boats", "two of the three boats"],
    ["12 votes to 1", "twelve votes to one"],
    ["1961-1975", "It stood from 1961 to 1975."],
    ["1961", "It stood between 1961 and 1975."],
    ["60%", "It went from 20% to 60%."],
    ["2/3", "two thirds of the fleet"],
    ["1/2", "half of the fleet"],
    ["10:30", "at 10:30 that night"],
    ["-4°", "minus four degrees"],
    ["3x", "three times as many"],
    ["120-200", "between one hundred and twenty and two hundred"],
    ["Hundreds of boats", "There were hundreds of boats."],
    ["No one came", "Nobody came."],
    ["F-16 and B52", "The F-16 and the B52"],
    ["1", "one boat"],
    ["100", "a hundred boats"],
    ["4\u202f000\u202f000", "4,000,000 people"],
    ["4,6 %", "4.6 percent"],
    ["12 crore", "120,000,000"],
    ["$737,000", "seven hundred thirty-seven thousand dollars"],
    ["120,000", "one hundred and twenty thousand nets"],
    ["250 million", "two hundred fifty million nets"],
    ["500,000", "Half a million people came."],
    ["Half a million", "500,000 people came."],
    ["750,000", "three quarters of a million nets"],
    ["6 boats", "Half a dozen boats came."],
    ["0.5%", "Point five percent of them came."],
    ["0.5%", "half a percent of the boats"],
    ["5 boats", "At this point five boats had left."],
    ["1.5 million", "a million and a half people"],
    ["2.5 million", "2 million and a half people"],
    ["1 million", "a million and half of the fleet"],
    ["200 lbs of ice", "They moved two hundred pounds of ice."],
    ["200 pounds", "They moved 200 lbs of ice."],
    ["200 pounds", "It cost £200."],
    ["87%", "87% of 4,000 sailors came home."],
    ["4,000 sailors", "87% of 4,000 sailors came home."],
    ["87% of 4,000", "87% of 4,000 sailors came home."],
    ["12%", "Sales grew 12% to 4.5 million."],
    ["4.5 million", "Sales grew 12% to 4.5 million."],
    ["12 people charged", "The bill was $40 million \u2014 12 people were charged."],
    ["12 people charged", "The bill was $40 million \u2013 12 people were charged."],
    ["Hard times: 12 boats lost", "Hard times came, and 12 boats were lost."],
    ["A degree in 3 years", "She took a degree in 3 years."],
    ["Lost pounds and 12 boats", "They lost pounds and 12 boats."],
    ["40\u00b0", "It was 40\u00b0C."],
    ["40\u00b0C", "It was forty degrees Celsius."],
    ["5 metres", "The wall is 5 metres high."],
    ["Second boat", "Then a second boat sank."],
    ["1961-75", "It stood from 1961 to 1975."],
    ["1975", "It stood 1961-75."],
  ])("%s is borne out by: %s", (drawn, source) => {
    expect(borne(drawn, source)).toBe(true);
  });

  it.each([
    ["87%", "Most of the boats came home."],
    ["87%", "87 boats came home"],
    ["87", "87% came home"],
    ["4%", "It rose 4 percentage points."],
    ["$87", "87 boats"],
    ["€4 million", "$4 million"],
    ["5", "It rose 4.6 metres"],
    ["4.60", "It rose 4.6 metres"],
    ["4", "4.6 metres"],
    ["4", "four million people"],
    ["4 million", "four people"],
    ["4 million", "four billion people"],
    ["5M", "5 metres"],
    ["2", "two and a half years"],
    ["2", "two thirds of the fleet"],
    ["1,867", "In 1867 the harbour froze"],
    ["1,867", "in eighteen sixty-seven"],
    ["1876", "In 1867 the harbour froze"],
    ["67", "In 1867 the harbour froze"],
    ["1960", "in the 1960s"],
    ["1961", "in the 1960s"],
    ["3", "the third boat"],
    ["3rd", "three boats"],
    ["#4", "four boats"],
    ["20", "between ten and twenty knots"],
    ["20%", "10 to 20 percent"],
    ["10-20", "10 boats and then 20 more"],
    ["4", "four out of five sailors"],
    ["5 in 1", "1 in 5 boats"],
    ["1-5", "1 in 5 boats"],
    ["20%", "1 in 5 boats"],
    ["87+", "87 boats"],
    ["87", "87+ boats"],
    ["5%", "<5% of boats"],
    ["4°", "minus four degrees"],
    ["10:30", "10 men and 30 boats"],
    ["3/4", "3 men and 4 boats"],
    ["100", "102 boats"],
    ["102", "between one hundred and two hundred boats"],
    ["100", "a few hundred boats"],
    ["Thousands", "hundreds of boats"],
    ["Two boats", "One boat came home."],
    ["10²", "10 boats"],
    ["B52", "52 boats"],
    ["12", "The boats came home.[12]"],
    ["871", "87¹ boats"],
    ["$37,000", "seven hundred thirty-seven thousand dollars"],
    ["700", "seven hundred thirty-seven thousand dollars"],
    ["100", "between one hundred and two hundred boats"],
    ["1 million people", "Half a million people came."],
    ["1/2 million", "Half of the fleet came."],
    ["12 boats", "Half a dozen boats came."],
    ["5%", "Point five percent of them came."],
    ["0.5", "At this point five boats had left."],
    ["1 million", "a million and a half people"],
    ["2 million", "2 million and a half people"],
    ["£200 of ice", "They moved two hundred pounds of ice."],
    ["$200", "They moved two hundred pounds of ice."],
    ["200 lbs", "It cost £200."],
    ["87% of 4,000 sailors", "87% came home. There were 4,000 sailors."],
    ["12% to 4.5 million", "It rose 12%. There were 4.5 million."],
    ["10%", "It is between 10% and 20%."],
    ["$40 million and $12", "The bill was $40 million \u2014 12 people were charged."],
    ["$12", "The bill was $40 \u2013 12 people were charged."],
    ["10\u201420 boats", "10 boats and then 20 more"],
    ["40\u00b0F", "It was 40\u00b0C."],
    ["40\u00b0C", "It was forty degrees."],
    ["5 million", "The wall is 5m high."],
    ["2nd", "It took a second."],
    ["1961-75", "It stood from 1961 to 1974."],
  ])("%s is not borne out by: %s", (drawn, source) => {
    expect(borne(drawn, source)).toBe(false);
  });

  it("lets a unit stand in another text, but only one the source gives the number", () => {
    expect(borne(["87", "percent of the boats"], "87% of the boats")).toBe(true);
    expect(borne(["87", "of the boats"], "87% of the boats")).toBe(false);
    expect(borne(["87", "percent of the boats"], "87 boats, 12 percent of the fleet")).toBe(false);
    expect(borne(["4", "million people"], "four million people")).toBe(true);
    expect(borne(["4", "people"], "four million people")).toBe(false);
    expect(borne(["4", "million people"], "four people, not a million")).toBe(false);
    expect(borne(["200", "pounds"], "It cost £200.")).toBe(true);
    expect(borne(["87", "Percentage of boats"], "87 boats")).toBe(false);
    expect(borne(["12", "a small percentage"], "12 boats")).toBe(false);
    expect(borne(["12", "times"], "12 boats")).toBe(false);
    expect(borne(["10", "to", "20 knots"], "10 to 20 knots")).toBe(true);
    expect(borne(["The percentage that came home"], "87 percent came home")).toBe(true);
  });

  it("knows the number of a repeat's item from its content", () => {
    expect(borne([`${ITEM_NUMBER}`, `${ITEM_NUMBER}. The harbour`, `Step ${ITEM_NUMBER}`], "nothing")).toBe(true);
    expect(borne(["1. The harbour"], "nothing")).toBe(false);
    // Drawn together with a figure it makes another.
    for (const together of [`${ITEM_NUMBER}5 boats`, `5${ITEM_NUMBER} boats`, `${ITEM_NUMBER}.5 boats`, `${ITEM_NUMBER}/5`, `${ITEM_NUMBER} of 5`, `${ITEM_NUMBER}% of 5 boats`, `${ITEM_NUMBER} million, 5 boats`]) expect(borne([together], "5 boats, one percent, a million"), together).toBe(false);
  });

  it("reads digits of any script, and what multiplies them in Chinese, Japanese and Korean", () => {
    expect(borne("٨٧٪", "87%")).toBe(true);
    expect(borne("87%", "८७% नावें लौट आईं")).toBe(true);
    expect(borne("８７％", "87 percent")).toBe(true);
    expect(borne("٨٦٪", "87%")).toBe(false);
    expect(borne("400万人", "4,000,000 people")).toBe(true);
    expect(borne("400万人", "400人")).toBe(false);
    expect(borne("400人", "400万人")).toBe(false);
    expect(borne("1867年", "嵐は1867年に来た。")).toBe(true);
    expect(borne("1868年", "嵐は1867年に来た。")).toBe(false);
    expect(borne("в 1867 году", "Гавань замёрзла в 1867 году.")).toBe(true);
    expect(borne("8\u200b7", "8 boats and 7 men")).toBe(false);
  });
});

describe("the starters with what a video says", () => {
  const sources: GraphicSources = {
    lines: ["In 1961 the harbour wall gave way, and in 1975 it was rebuilt.", "Eighty-seven percent of the boats came home."],
    claims: [{ text: "Ada Voss, the harbour pilot, said the wall was sound. Breathe in, breathe out, she said: slowly now.", quotes: ["The wall is sound, I looked at it myself."] }],
  };
  const values: Record<string, Record<string, unknown>> = {
    timeline: { events: [{ when: "1961", what: "The harbour wall gave way" }, { when: "1975", what: "it was rebuilt" }] },
    "says-does": { leftLabel: "Ada Voss", left: "The wall is sound", rightLabel: "In 1961", right: "The harbour wall gave way" },
    breathing: { inhale: "Breathe in", exhale: "breathe out", note: "slowly now" },
    "lower-third": { name: "Ada Voss", role: "Harbour pilot" },
    quote: { quote: "The wall is sound, I looked at it myself.", speaker: "Ada Voss" },
    statistic: { value: 87, label: "of the boats came home" },
  };
  const fonts = { heading: "Montserrat", body: "Open Sans" };
  const light = { fonts, colors: { primary: "#f5c518", secondary: "#8a6d00", accent: "#e4572e", background: "#ffffff", surface: "#f6f3ea" } };
  const dark = { fonts, colors: { primary: "#1f2937", secondary: "#334155", accent: "#38bdf8", background: "#0b1020", surface: "#111827" } };
  const canvases = [["wide", WIDE], ["tall", TALL], ["portrait", { width: 1080, height: 1350, fps: 30 as const }]] as const;
  it.each(Object.keys(values).flatMap((id) => canvases.map(([canvas, format]) => [id, canvas, format] as const)))("%s, %s: are shown in their own look and in any brand's", (id, _, format) => {
    for (const brand of [undefined, light, dark]) expect(judgeGraphic({ graphic: starter(id), values: values[id], sources, format, brand, seconds: 60 })).toMatchObject({ ok: true });
  });
});

describe("filling a graphic (R4, R5, R7)", () => {
  it("R4: never shows what the design says where nothing was given", () => {
    const boats = from("Eighty-seven percent of the boats came home.");
    expect(rule(starter("statistic"), { label: "of the boats" }, boats)).toBe(4);
    expect(rule(starter("statistic"), { value: 87, label: " " }, boats)).toBe(4);
    expect(rule(starter("statistic"), { value: 87, label: "of the boats", title: "Boats" }, boats)).toBe(4);
    expect(rule(starter("statistic"), { value: 87, label: "of the boats" }, boats)).toBeNull();
  });

  it("R4: asks for each field of a list, as many items as it takes, and no picture", () => {
    const events = [{ when: "1961", what: "The wall gives way" }, { when: "1975", what: "The wall is rebuilt" }];
    const said = from("In 1961 the wall gives way.", "In 1975 the wall is rebuilt.");
    expect(rule(starter("timeline"), { events }, said)).toBeNull();
    // A year is as often written as a number.
    expect(rule(starter("timeline"), { events: events.map((e) => ({ ...e, when: Number(e.when) })) }, said)).toBeNull();
    expect(rule(starter("timeline"), { events: [events[0], { when: "1975" }] }, said)).toBe(4);
    expect(rule(starter("timeline"), { events: [events[0], { ...events[1], where: "North" }] }, said)).toBe(4);
    expect(rule(starter("timeline"), { events: events.slice(0, 1) }, said)).toBe(4);
    expect(rule(starter("timeline"), {}, said)).toBe(4);
    expect(rule(starter("character-intro"), { name: "Ada Voss", photo: null }, from("Ada Voss"))).toBe(4);
  });

  it("R4: shows a picture only when it was offered, and none twice", () => {
    const [one, two] = [1, 2].map((n) => ({ mediaId: String(n).repeat(64), frameUs: n * 1_000_000 }));
    const pictures = new Map([["P1", one], ["P2", two]]);
    const intro = design("character-intro");
    const values = { ...Object.fromEntries(intro.inputs.flatMap((i) => (i.type === "text" && i.optional ? [] : i.type === "text" ? [[i.id, "Ada Voss"]] : []))) };
    const photo = intro.inputs.find((i) => i.type === "image")!.id;
    const said = from("Ada Voss");
    const judged = judgeGraphic({ graphic: starter("character-intro"), values: { ...values, [photo]: "P2" }, sources: said, pictures, format: WIDE, seconds: 60 });
    expect(judged).toMatchObject({ ok: true, graphic: { values: { [photo]: two } } });
    for (const given of ["P3", "", null, one]) expect(rule(starter("character-intro"), { ...values, [photo]: given }, said, { pictures })).toBe(4);
    const both = graphic({ ...intro, inputs: [...intro.inputs, { id: "second", type: "image", label: "Second" }] }, "character-introduction" as MotionCategory);
    expect(rule(both, { ...values, [photo]: "P1", second: "P1" }, said, { pictures })).toBe(4);
    expect(rule(both, { ...values, [photo]: "P1", second: "P2" }, said, { pictures })).toBeNull();
  });

  it("R4: leaves out what may be left out, but has no empty number", () => {
    const judged = judgeGraphic({ graphic: starter("lower-third"), values: { name: "Ada Voss" }, sources: from("Ada Voss was there."), format: WIDE, seconds: 60 });
    expect(judged.ok && judged.graphic.values).toEqual({ name: "Ada Voss", role: "" });
    const optional = graphic(made([text("words"), number("count", { optional: true, default: 12 })], [{ ...WORDS, text: "{{words}}" }, { ...WORDS, type: "number", input: "count", box: { x: 200, y: 700, w: 800, h: 200 } } as Layer]), "statistic");
    expect(rule(optional, { words: "Boats" }, from("Boats"))).toBe(4);
    expect(rule(optional, { words: "Boats", count: 12 }, from("Twelve boats"))).toBeNull();
  });

  it("R5: refuses an example of the design or of the library's copy, unless its lines say it", () => {
    const values = { value: 40, label: "Of the route is  behind us" };
    expect(rule(starter("statistic"), values, from("Forty percent of it is done."))).toBe(5);
    expect(rule(starter("statistic"), values, from("Forty percent of the route is behind us."))).toBeNull();
    const own = plain();
    own.content.values = { words: "The Lantern Trail" };
    expect(rule(own, { words: "The lantern trail" }, from("They walked at night."))).toBe(5);
    expect(rule(own, { words: "The night walk" }, from("They walked at night."))).toBeNull();
  });

  it("R5: refuses words and units the design writes itself and nobody said", () => {
    const literal = graphic(made([text("words")], [{ ...WORDS, text: "Confirmed: {{words}}" }]), "title");
    expect(rule(literal, { words: "The wall held" }, from("The wall held."))).toBe(5);
    expect(rule(literal, { words: "The wall held" }, from("It was confirmed that the wall held."))).toBeNull();
    expect(rule(counter({ suffix: " km" }), { value: 5 }, from("They walked 5 miles."))).toBe(5);
    expect(rule(counter({ suffix: " miles" }), { value: 5 }, from("They walked 5 miles."))).toBeNull();
    // In a word it is not said: "art" is not in "parted".
    const part = graphic(made([text("words")], [{ ...WORDS, text: "Art: {{words}}" }]), "title");
    expect(rule(part, { words: "They left" }, from("They parted and left."))).toBe(5);
    // What a figure counts in is judged with the figure.
    expect(rule(counter({ suffix: " percent" }), { value: 5 }, from("5% of them walked."))).toBeNull();
    expect(rule(counter({ suffix: "K" }), { value: 5 }, from("Five thousand walked."))).toBeNull();
    expect(rule(counter({ suffix: "K" }), { value: 5 }, from("Five walked."))).toBe(9);
    const metres = graphic(made([number("value")], [{ ...WORDS, text: "{{value}} m" }]), "statistic");
    expect(rule(metres, { value: 5 }, from("Five walked."))).toBe(5);
  });

  it("R7: refuses what the design has no room or no kind for", () => {
    expect(rule(plain(), { words: "a".repeat(201) }, from("a".repeat(201)))).toBe(7);
    expect(rule(starter("statistic"), { value: 140, label: "of the boats" }, from("140 percent of the boats"))).toBe(7);
    expect(rule(starter("statistic"), { value: "many", label: "of the boats" }, from("many of the boats"))).toBe(7);
    expect(rule(starter("statistic"), { value: 100, label: "of the boats" }, from("100 percent of the boats"))).toBeNull();
  });
});

describe("words that fit (R6, R8)", () => {
  it("R6: refuses words that are cut, crowded or too small", () => {
    const small = graphic(made([text("words")], [{ ...WORDS, text: "{{words}}", box: { x: 200, y: 300, w: 300, h: 80 }, maxLines: 1 }]), "title");
    const long = "The harbour lights were left burning";
    expect(rule(small, { words: long }, from(long))).toBe(6);
    expect(rule(small, { words: "The harbour" }, from(long))).toBeNull();
    const event = { when: "1961", what: "The harbour wall gives way", detail: "Two boats are lost" };
    const said = from("In 1961 the harbour wall gives way and two boats are lost.");
    expect(rule(starter("timeline"), { events: Array(6).fill(event) }, said, { format: TALL })).toBe(6);
    expect(rule(starter("timeline"), { events: Array(4).fill(event) }, said, { format: TALL })).toBeNull();
  });

  it("R8: refuses words under what an app draws, by how wide they are set and not by their box", () => {
    const wide = (x: number, words: string) => rule(graphic(made([text("words")], [{ ...WORDS, text: "{{words}}", box: { x, y: 600, w: 940, h: 200 } }]), "title"), { words }, from(words), { format: TALL });
    expect(wide(100, "The harbour lights were left burning all")).toBeNull();
    expect(wide(640, "The boats")).toBeNull();
    expect(wide(850, "Boats")).toBe(8);
    const low = (y: number) => rule(graphic(made([text("words")], [{ ...WORDS, text: "{{words}}", box: { x: 200, y, w: 900, h: 90 } }]), "title"), { words: "The boats" }, from("The boats"));
    expect(low(900)).toBeNull();
    expect(low(980)).toBe(8);
  });
});

describe("figures a graphic draws (R9)", () => {
  it("are its sources' as they are drawn, not as they were given", () => {
    expect(rule(starter("statistic"), { value: 87, label: "of the boats" }, from("Most of the boats came home."))).toBe(9);
    expect(rule(starter("statistic"), { value: 87, label: "of the boats" }, from("87 of the boats came home."))).toBe(9);
    // The source has a five as well: it is still not the figure that was given.
    const metres = from("The sea rose 4.6 metres and took five boats.");
    expect(rule(counter(), { value: 4.6 }, metres)).toBe(9);
    expect(rule(counter({ decimals: 1 }), { value: 4.6 }, metres)).toBeNull();
    expect(rule(counter({ decimals: 2 }), { value: 4.6 }, metres)).toBe(9);
    expect(rule(counter(), { value: 1867 }, from("In 1867 the harbour froze."))).toBe(9);
    expect(rule(counter(), { value: 1867 }, from("There were 1,867 boats."))).toBeNull();
    expect(rule(plain(), { words: "1867: the harbour freezes" }, from("In 1867 the harbour froze."))).toBeNull();
    expect(rule(counter(), { value: 4_000_000 }, from("Four million people came."))).toBeNull();
    expect(rule(counter(), { value: 4 }, from("Four million people came."))).toBe(9);
  });

  it("may come from a claim or its evidence", () => {
    expect(rule(counter(), { value: 12 }, cited("Twelve boats were lost."))).toBeNull();
    expect(rule(counter(), { value: 12 }, cited("Boats were lost.", "we lost 12 boats"))).toBeNull();
    expect(rule(counter(), { value: 13 }, cited("Twelve boats were lost.", "we lost 12 boats"))).toBe(9);
  });

  const steps = (template: string) => graphic(made([{ id: "steps", type: "list", label: "Steps", min: 1, max: 6, default: [], item: [text("what")] }], [{ type: "repeat", input: "steps", layout: "column", box: { x: 200, y: 200, w: 1400, h: 600 }, children: [{ ...WORDS, box: { h: 90 }, text: template }] }]), "list");
  it("leave a repeat its own numbers, and nothing that looks like them", () => {
    const said = from("They lit the lamp and rang the bell 5 times.");
    const [lit, rang] = [{ what: "They lit the lamp" }, { what: "rang the bell 5 times" }];
    expect(rule(steps("{{n}}. {{item.what}}"), { steps: [lit, rang] }, said)).toBeNull();
    expect(rule(steps("{{item.what}}"), { steps: [{ what: "1. They lit the lamp" }] }, said)).toBe(9);
    expect(rule(steps("{{n}}{{item.what}}"), { steps: [{ what: "5 times" }] }, said)).toBe(9);
    expect(rule(steps("Rule {{n}}: {{item.what}}"), { steps: [lit, rang] }, said)).toBe(5);
  });

  it("are shown as a part of a whole only when the sources give one", () => {
    const ring = (max: number) => counter({ tracks: [{ prop: "scaleX", by: "value", keys: [[0, 0], [1, 1]] }] }, { max });
    expect(rule(ring(100), { value: 40 }, from("Forty boats came home."))).toBe(9);
    expect(rule(ring(50), { value: 40 }, from("Forty boats came home."))).toBe(9);
    expect(rule(ring(50), { value: 40 }, from("Forty boats came home, of 50 that left."))).toBeNull();
    // Both numbers being said does not make one a part of the other.
    expect(rule(ring(100), { value: 40 }, from("Forty boats came home, a hundred years ago."))).toBe(9);
    expect(rule(ring(10), { value: 4 }, from("Four men left on 10 boats."))).toBe(9);
    expect(rule(ring(10), { value: 4 }, from("Four men left.", "Out of 10 boats, one sank."))).toBe(9);
    expect(rule(ring(10), { value: 4 }, from("Four men left. Out of 10 boats, one sank."))).toBe(9);
    // The ring is allowed; its bare number still needs the other half drawn, as anywhere.
    expect(isShare(4, 10, ["Four out of ten men left."])).toBe(true);
    expect(isShare(4, 10, ["4 million of 10 million left."])).toBe(true);
    expect(isShare(10, 4, ["Four out of ten men left."])).toBe(false);
  });

  it("are compared by length only when they are of one kind", () => {
    const row: Layer[] = [{ ...WORDS, type: "number", input: "item.value", box: { h: 60 } } as Layer, { ...WORDS, text: "{{item.what}}", box: { h: 60 } }, { type: "rect", fill: "$accent", box: { h: 10 }, tracks: [{ prop: "scaleX", by: "item.value", keys: [[0, 0], [1, 1]] }] }];
    const bars = graphic(made([{ id: "bars", type: "list", label: "Bars", min: 1, max: 6, default: [], item: [number("value"), text("what")] }], [{ type: "repeat", input: "bars", layout: "column", box: { x: 200, y: 100, w: 1400, h: 800 }, children: [{ type: "group", layout: "column", children: row }] }]), "comparison");
    const mixed = from("Four million came and 600 thousand stayed.");
    expect(rule(bars, { bars: [{ value: 4, what: "million came" }, { value: 600, what: "thousand stayed" }] }, mixed)).toBe(9);
    expect(rule(bars, { bars: [{ value: 4_000_000, what: "came" }, { value: 600_000, what: "stayed" }] }, mixed)).toBeNull();
    const crew = [{ value: 40, what: "percent of the crew" }, { value: 12, what: "boats" }];
    expect(rule(bars, { bars: crew }, from("40 percent of the crew left, on 12 boats."))).toBe(9);
    expect(rule(bars, { bars: [crew[0], { value: 12, what: "percent of the boats" }] }, from("40 percent of the crew left, and 12 percent of the boats."))).toBeNull();
  });

  it("are told to the reader that checks a graphic, which cannot see a shape", () => {
    const statistic = judgeGraphic({ graphic: starter("statistic"), values: { value: 87, label: "of the boats" }, sources: from("87% of the boats came home."), format: WIDE, seconds: 60 });
    expect(statistic.ok && shapesShown(statistic.graphic, WIDE)).toEqual(["a shape shows 87 as a part of 100"]);
    const label = judgeGraphic({ graphic: starter("lower-third"), values: { name: "Ada Voss" }, sources: from("Ada Voss was there."), format: WIDE, seconds: 60 });
    expect(label.ok && shapesShown(label.graphic, WIDE)).toEqual([]);
  });
});

describe("quotations (R10, R11)", () => {
  const lights = cited("The keeper said the lights were left on.", "We left the lights on for the boats, and nobody came.", "the night watchman, Ada Voss");
  const quote = (words: string, speaker?: string, sources = lights) => rule(starter("quote"), { quote: words, ...(speaker ? { speaker } : {}) }, sources);

  it("R10: are the words of the evidence, every one, and whole", () => {
    expect(quote("We left the lights on for the boats.")).toBeNull();
    expect(quote("\u201cWe left the lights on for the boats\u201d")).toBeNull();
    expect(quote("We kept the lights on for the boats.")).toBe(10);
    expect(quote("We left the lights on for the boat")).toBe(10);
    expect(quote("We left the lights on for the boats?")).toBe(10);
    // A claim's own words are nobody's.
    expect(quote("The lights were left on.")).toBe(10);
    // One word marked in it does not stand for the rest.
    expect(quote("We kept the \u201clights\u201d on for the boats.")).toBe(10);
    expect(quote("He can", undefined, cited("He refused.", "He can't come, and he cannot write."))).toBe(10);
  });

  it("R10: holds for whatever is in quotation marks, in any graphic", () => {
    const sides = (left: string) => rule(starter("says-does"), { leftLabel: "The keeper", left, rightLabel: "The boats", right: "nobody came" }, { ...lights, lines: ["The keeper and the boats."] });
    expect(sides("We left the lights on")).toBeNull();
    expect(sides("The lights were left on")).toBe(10);
    const shown = (words: string) => rule(plain(), { words }, lights);
    for (const [open, close] of ["\u201c\u201d", "\u201e\u201c", "\u00ab\u00bb", '""', "\u2018\u2019", "''", "\u300c\u300d"]) {
      expect(shown(`He said ${open}nobody came${close}`), open).toBeNull();
      expect(shown(`He said ${open}nobody called${close}`), open).toBe(10);
    }
    expect(shown("He said \u201cnobody called")).toBe(10);
    expect(shown("The keepers' lights weren't out")).toBeNull();
  });

  it("R10: knows a quotation by a mark that stands alone", () => {
    const marked = graphic(made([text("words")], [{ ...WORDS, text: "\u201c", box: { x: 200, y: 100, w: 200, h: 150 } }, { ...WORDS, text: "{{words}}" }]), "title");
    expect(rule(marked, { words: "We left the lights on" }, lights)).toBeNull();
    expect(rule(marked, { words: "We put the lights out" }, lights)).toBe(10);
  });

  it("R11: say who spoke only as the sources do", () => {
    expect(quote("nobody came", "Ada Voss")).toBeNull();
    expect(quote("nobody came", "Ada Moss")).toBe(11);
    expect(quote("We left the lights on", "Captain Ada Voss")).toBe(11);
    expect(quote("nobody came", "He can", cited("He can't.", "nobody came"))).toBe(11);
    expect(quote("nobody came", "Ada Voss", cited("It is Ada Voss's log.", "nobody came"))).toBeNull();
    // What they were may follow the name, when one source says both.
    expect(quote("We left the lights on for the boats", "Ada Voss, night watchman")).toBeNull();
    expect(quote("We left the lights on for the boats", "Watchman Ada Voss")).toBeNull();
    expect(quote("We left the lights on for the boats", "Ada Voss, harbour master")).toBe(11);
    expect(quote("We left the lights on for the boats", "Ada Voss, harbour master", cited("The harbour master agreed.", "We left the lights on for the boats", "the night watchman, Ada Voss"))).toBe(11);
    // Under a short quotation the name is the longer text, and stands for none of it.
    expect(quote("nobody came", "the night watchman, Ada Voss")).toBeNull();
    expect(quote("lights were left on", "the night watchman, Ada Voss")).toBe(10);
  });

  it("are read in scripts without spaces, and with accents however they are written", () => {
    const japanese = cited("灯台守の話", "灯りは船のために点けたままにした。");
    expect(quote("船のために点けたまま", undefined, japanese)).toBeNull();
    expect(quote("船のために消したまま", undefined, japanese)).toBe(10);
    expect(quote("la lumière est restée allumée", undefined, cited("Il a parlé.", "Oui, la lumie\u0300re est reste\u0301e allume\u0301e."))).toBeNull();
    expect(quote("свет горел всю ночь", undefined, cited("Он сказал.", "Свет горел всю ночь, и никто не пришёл."))).toBeNull();
    expect(quote("свет горел весь день", undefined, cited("Он сказал.", "Свет горел всю ночь, и никто не пришёл."))).toBe(10);
  });
});

describe("reading it in the video (R12 to R15)", () => {
  const said = from("Ada Voss, harbour pilot, came home with 40 percent of the boats.");
  const label = (change: (d: MotionDesign) => void) => {
    const d = design("lower-third");
    change(d);
    return graphic(d, "lower-third");
  };
  const group = (d: MotionDesign) => (d.layers[0] as unknown as { children: Record<string, unknown>[] }).children;
  const values = { name: "Ada Voss", role: "harbour pilot" };

  it("R12: refuses words that cannot be told from their ground in any look", () => {
    const dim = (color: string) => graphic(made([text("words")], [{ ...WORDS, text: "{{words}}", color }]), "title");
    expect(rule(dim("#24202b"), { words: "Ada Voss" }, said)).toBe(12);
    expect(rule(dim("#d0c8d8"), { words: "Ada Voss" }, said)).toBeNull();
  });

  it("takes the brand's look, put right where its colours hide words, and leaves the design and a brand's own graphic alone", () => {
    const brand = { fonts: { heading: "Montserrat", body: "Open Sans" }, colors: { primary: "#1f2937", secondary: "#334155", accent: "#38bdf8", background: "#0b1020", surface: "#111827" } };
    const use = { values: { value: 40, label: "of the boats" }, sources: said, format: WIDE, brand, seconds: 60 };
    const block = starter("says-does");
    const judged = judgeGraphic({ ...use, graphic: block, values: { leftLabel: "Ada", left: "came home", rightLabel: "harbour pilot", right: "came home" }, sources: cited("Ada, harbour pilot", "came home") });
    expect(judged).toMatchObject({ ok: true, graphic: { design: block.content.design, style: { palette: { background: "#0b1020" } } } });
    expect(judged.ok && judged.graphic.style.palette!.accent).not.toBe("#38bdf8");
    const theirs = { ...starter("statistic"), brandId: "north" };
    theirs.content.style = { palette: { accent: "#ffcc00" } };
    expect(judgeGraphic({ ...use, graphic: theirs })).toMatchObject({ ok: true, graphic: { style: { palette: { accent: "#ffcc00" } }, from: { id: "graphic-1", name: "One" } } });
    // What is given back is what a plan stores.
    const stored = judgeGraphic({ ...use, graphic: starter("statistic") });
    expect(stored.ok && readMotionGraphic(stored.graphic)).toEqual({ ok: true, value: stored.ok && stored.graphic });
  });

  it("dims film in the graphic's own colours where the brand's ground would wash it out, and keeps the brand's accent and fonts", () => {
    const pale = { fonts: { heading: "Montserrat", body: "Open Sans" }, colors: { primary: "#1f2937", secondary: "#334155", accent: "#b3261e", background: "#ffffff", surface: "#f6f3ea" } };
    const veiled = graphic({ ...made([text("words")], []), layers: [{ type: "rect", bleed: true, fill: "$background/50" }, { ...WORDS, text: "{{words}}" } as Layer, { type: "rect", box: { x: 200, y: 520, w: 200, h: 8 }, fill: "$accent" } as Layer] }, "title");
    const judged = judgeGraphic({ graphic: veiled, values: { words: "Ada Voss" }, sources: said, format: WIDE, brand: pale, seconds: 60 });
    expect(judged).toMatchObject({ ok: true, graphic: { style: { fonts: brandStyle(pale).fonts } } });
    const palette = judged.ok ? judged.graphic.style.palette! : {};
    expect([palette.background, palette.surface, palette.accent !== undefined]).toEqual([undefined, undefined, true]);
  });

  it("R13: refuses words over the film with nothing under them", () => {
    expect(rule(starter("lower-third"), values, said)).toBeNull();
    expect(rule(label((d) => void group(d).shift()), values, said)).toBe(13);
    expect(rule(label((d) => group(d).splice(0, 1) && group(d).forEach((l) => "text" in l && Object.assign(l, { shadow: { x: 0, y: 2, blur: 14, color: "#000000/85" } }))), values, said)).toBeNull();
  });

  it("R14: refuses one that dims the film until the captions are lost, or too little for its own words, or has no room above the captions", () => {
    const veiled = (...over: Array<Partial<Layer>>) => graphic({ ...made([text("words")], []), layers: [...over.map((l) => ({ type: "rect", bleed: true, ...l }) as Layer), { ...WORDS, text: "{{words}}", color: "#ffffff", shadow: { x: 0, y: 0, blur: 20, color: "#000000/60" } } as Layer] }, "title");
    const onFilm = (...over: Array<Partial<Layer>>) => rule(veiled(...over), { words: "Ada Voss" }, said);
    expect([onFilm({ fill: "#000000/50" }), onFilm({ fill: "#000000/10" })]).toEqual([null, 14]);
    for (const fill of ["#000000/95", "#ffffff/70"]) expect([onFilm({ fill }), onFilm({ fill, only: "tall" })]).toEqual([14, null]);
    // What cannot be worked out is refused, over the captions and right under the words.
    const dim = { fill: "#000000/50" };
    const more: Array<Partial<Layer>> = [
      { fill: { type: "stripes", color: "#ffffff", size: 20, angle: 45 } } as Partial<Layer>,
      { stroke: { color: "#ffffff", width: 400 } } as Partial<Layer>,
      { fill: "#000000", revealFrom: "bottom", tracks: [{ prop: "reveal", keys: [[0, 0], [1, 0.45]] }] } as Partial<Layer>,
      { fill: { type: "linear", angle: 180, stops: [{ color: "#000000/95", at: 0 }, { color: "#000000/0", at: 60 }] }, rotate: 180 } as Partial<Layer>,
      { bleed: undefined, type: "ellipse", box: { x: 100, y: 200, w: 1200, h: 500 }, fill: "#ffd9a0", blend: "screen" } as Partial<Layer>,
      { bleed: undefined, type: "path", d: "M0 0H100V100H0Z", view: [100, 100], box: { x: 100, y: 200, w: 1200, h: 500 }, fill: "#ffffff" } as Partial<Layer>,
    ];
    for (const layer of more) expect(onFilm(dim, layer), JSON.stringify(layer)).toBe(14);
    // It dims the film all the while its words are there, and never hides the captions for a time.
    const whileShown = (keys: unknown[]) => onFilm({ fill: "#000000", tracks: [{ prop: "opacity", keys }] } as Partial<Layer>);
    expect([[[0, 0.5]], [[0, 1], [1.5, 0.5, "hold"]], [[0, 0.5], [2.4, 0.5], [2.6, 0.98]], [[0, 0.5], [2.4, 0.5], [2.6, 0]]].map(whileShown)).toEqual([null, 14, 14, 14]);
    // It keeps its size and place: smaller or moved, it would leave an edge of the picture bright.
    const small = judgeGraphic({ graphic: veiled(dim), values: { words: "Ada Voss" }, sources: said, format: WIDE, size: "smaller", seconds: 60 });
    expect(small).toMatchObject({ ok: true, graphic: { place: { x: 0, y: 0, scale: 1 } } });
    expect(rule(label((d) => void d.layers.unshift({ type: "rect", bleed: true, fill: "#000000/40" })), values, said)).toBe(14);
    const tall = (h: number) => label((d) => void d.layers.unshift({ type: "rect", box: { x: 120, y: 950 - h, w: 760, h }, fill: "$surface" }));
    expect(rule(tall(600), values, said)).toBeNull();
    expect(rule(tall(700), values, said)).toBe(14);
  });

  it("R15: refuses one there is no time to read", () => {
    const use = { value: 40, label: "of the boats" };
    expect(rule(starter("statistic"), use, said, { seconds: 3 })).toBe(15);
    expect(rule(starter("statistic"), use, said, { seconds: 5 })).toBeNull();
  });
});

describe("the size a brand likes", () => {
  const said = from("Ada Voss, harbour pilot, came home with 40 percent of the boats.");
  const shown = (chosen: LibraryGraphic, size: GraphicUse["size"], rest: Partial<GraphicUse> = {}) => {
    const judged = judgeGraphic({ graphic: chosen, values: { name: "Ada Voss", role: "harbour pilot" }, sources: said, format: WIDE, seconds: 60, size, ...rest });
    if (!judged.ok) throw new Error(judged.why);
    return judged.graphic;
  };
  const text = (x: number, size: number) => {
    const d = design("lower-third");
    const [group] = d.layers as unknown as [{ box: unknown; children: Array<Record<string, unknown>> }];
    group.box = { x, y: 60, w: 760, h: 170 };
    group.children[3].size = size;
    return graphic(d, "lower-third");
  };

  it.each([["wide", WIDE], ["tall", TALL]] as const)("changes a graphic over the film and nothing of its design, on the edges it stands on, %s", (_, format) => {
    const label = starter("lower-third");
    const plain = shown(label, undefined, { format });
    expect(shown(label, "as-designed", { format })).toEqual(plain);
    const was = drawnBox(plain, format)!;
    for (const [size, scale] of [["smaller", 0.85], ["larger", 1.15]] as const) {
      const now = shown(label, size, { format });
      expect(now).toEqual({ ...plain, place: { ...now.place, scale } });
      const box = drawnBox(now, format)!;
      expect(box.right - box.left).toBeCloseTo((was.right - was.left) * scale, 0);
      // Still at the left and at the bottom, where it was made to stand.
      expect(Math.abs(box.left - was.left)).toBeLessThan(3);
      expect(Math.abs(box.bottom - was.bottom)).toBeLessThan(3);
      expect(drawnWords(now, format).every((w) => keepsTo(w.box, wordArea(format, false)))).toBe(true);
    }
  });
  it("keeps one at the right and the top there, and one in the middle there", () => {
    const at = (x: number, size: GraphicUse["size"]) => drawnBox(shown(text(x, 40), size), WIDE)!;
    expect(Math.abs(at(1040, "larger").right - at(1040, undefined).right)).toBeLessThan(3);
    expect(Math.abs(at(1040, "larger").top - at(1040, undefined).top)).toBeLessThan(3);
    const [middle, smaller] = [at(580, undefined), at(580, "smaller")];
    expect(Math.abs(smaller.left + smaller.right - middle.left - middle.right)).toBeLessThan(6);
  });

  it("stays as designed when it would no longer fit or be read, and when it covers the film", () => {
    // Its role is 32 as designed, so 27 when smaller; one of 28 would be under what can be read.
    expect(shown(text(120, 32), "smaller").place.scale).toBe(0.85);
    expect(shown(text(120, 28), "smaller").place).toEqual({ x: 0, y: 0, scale: 1 });
    // Larger is easier to read, also for one whose own text is small.
    expect(shown(text(120, 21), "larger").place.scale).toBe(1.15);
    const wide = text(60, 32);
    Object.assign((wide.content.design.layers[0] as unknown as { children: Array<{ box: object }> }).children[2].box, { x: 1000 });
    (wide.content.design.layers[0] as unknown as { children: Array<{ box: { w: number } }> }).children[0].box.w = 1790;
    expect(shown(wide, undefined).place.scale).toBe(1);
    expect(shown(wide, "larger").place.scale).toBe(1);
    // Taller, it would have no room above the captions.
    const tall = (h: number) => {
      const own = structuredClone(starter("lower-third"));
      (own.content.design.layers as unknown[]).unshift({ type: "rect", box: { x: 120, y: 950 - h, w: 760, h }, fill: "$surface" });
      return shown(own, "larger").place.scale;
    };
    expect([tall(400), tall(590)]).toEqual([1.15, 1]);
    const full = shown(starter("statistic"), "larger", { values: { value: 40, label: "of the boats" } });
    expect(full.place).toEqual({ x: 0, y: 0, scale: 1 });
  });
});

describe("what is offered (F1 to F8)", () => {
  const ids = (library: LibraryGraphic[], rest: Partial<Parameters<typeof offeredGraphics>[1]> = {}) => offeredGraphics(library, { brandId: "north", footage: true, format: WIDE, ...rest }).map((g) => g.id);
  const one = (id: string, rest: Partial<LibraryGraphic> = {}, from = starter("statistic")) => ({ ...from, id, ...rest });

  it("F1 to F5: leaves out another brand's, one without words to choose by, one that needs a picture, and kinds a video never shows", () => {
    const blank = { purpose: "", useWhen: "", avoidWhen: "", mood: [], energy: "calm" as const };
    const portraits = (optional: boolean) => {
      const d = design("timeline");
      (d.inputs[1] as Extract<MotionInput, { type: "list" }>).item.push({ id: "photo", type: "image", label: "Photograph", ...(optional ? { optional } : {}) });
      return graphic(d, "timeline");
    };
    const library = [one("all"), one("ours", { brandId: "north" }), one("theirs", { brandId: "south" }), one("blank", { editorial: blank }), one("old", { editorial: undefined }), one("intro", {}, starter("character-intro")), one("faces", {}, portraits(true)), one("needs-faces", {}, portraits(false)), one("cut", { category: "transition" }), one("glow", { category: "effect" }), one("quote", {}, starter("quote"))];
    expect(ids(library)).toEqual(["ours", "all", "faces", "quote"]);
    expect(ids(library, { never: ["quote", "timeline"] })).toEqual(["ours", "all"]);
    // One that needs pictures is offered where there are as many: one of the introduction, one for each event.
    expect(ids(library, { pictures: 1 })).toEqual(["ours", "all", "faces", "intro", "quote"]);
  });

  it("F6: leaves out one whose own words do not fit this canvas", () => {
    const low = graphic(made([text("words", { default: "The boats" })], [{ ...WORDS, text: "{{words}}", box: { x: 200, y: 1300, w: 800, h: 100 } }]), "title", { id: "low" });
    const broken = one("broken");
    broken.content = { ...broken.content, values: { value: 900 } as MotionValues };
    expect(ids([low, broken, one("fits")], { format: TALL })).toEqual(["fits"]);
    expect(ids([one("lower", {}, starter("lower-third")), ...["timeline", "quote", "says-does", "breathing"].map((id) => one(id, {}, starter(id)))], { format: TALL })).toHaveLength(5);
  });

  it("leaves out one that could never be shown or read, whatever it is filled with", () => {
    const words = (id: string, rest: Partial<Layer>, extra: Layer[] = []) => graphic(made([text("words", { default: "The boats" })], [...extra, { ...WORDS, text: "{{words}}", ...rest } as Layer]), "title", { id });
    const dim = words("dim", { color: "#24202b" } as Partial<Layer>);
    const brief = words("brief", { tracks: [{ prop: "opacity", keys: [[0, 1], [0.1, 0]] }] });
    const held = words("held", { tracks: [{ prop: "opacity", keys: [[0, 1], [4, 0, "hold"]] }] });
    const veil = one("veil", {}, starter("lower-third"));
    veil.content.design.layers.unshift({ type: "rect", bleed: true, fill: "#ffffff/70" });
    expect(ids([dim, brief, held, veil])).toEqual(["held"]);
  });

  it("offers one that cannot be read as it was made on a ground of its own or a little smaller, when the run may, and never changes what it says (#615)", () => {
    const words = (id: string, rest: Partial<Layer>) => graphic(made([text("words", { default: "The boats" })], [{ ...WORDS, text: "{{words}}", ...rest } as Layer]), "title", { id });
    // Pale words with nothing under them, over film.
    const bare = words("bare", {});
    bare.content.design.layers = bare.content.design.layers.filter((l) => l.type === "text");
    const hopeless = words("hopeless", { tracks: [{ prop: "opacity", keys: [[0, 1], [0.1, 0]] }] });
    const before = structuredClone([bare, hopeless]);
    const without = ids([bare, hopeless]);
    const suited = ids([bare, hopeless], { suits: true });
    expect([without, suited]).toEqual([[], ["bare"]]);
    expect([bare, hopeless]).toEqual(before);
    for (const g of [bare]) {
      const use = { graphic: g, values: { words: "Four boats" }, sources: { lines: ["Four boats came."], claims: [] }, format: WIDE, seconds: 6 };
      expect(judgeGraphic(use).ok).toBe(false);
      const judged = judgeGraphic({ ...use, suits: true });
      if (!judged.ok) throw new Error(judged.why);
      expect(judged.graphic.values).toEqual({ words: "Four boats" });
      expect(judged.graphic.design.layers[0].name).toBe(OWN_GROUND);
      // What its sources do not say is refused as ever.
      expect(judgeGraphic({ ...use, values: { words: "Nine boats" }, suits: true })).toMatchObject({ ok: false, rule: 9 });
    }
  });

  it("reads of a large library those that answer the script, with some of every kind, and not the newest (#615)", () => {
    const library = Array.from({ length: 90 }, (_, i) => one(`g${String(i).padStart(2, "0")}`, { updatedAt: `2026-12-${String(30 - Math.floor(i / 4)).padStart(2, "0")}T00:00:00.000Z`, category: i % 9 === 0 ? "timeline" : "title", name: i === 88 ? "Ledger of tides" : `Plain ${i}`, editorial: { ...starter("statistic").editorial!, purpose: i === 88 ? "Shows a tide table filling, hour by hour." : "Shows a thing.", useWhen: i === 88 ? "The tides are counted." : "A thing is shown." } }));
    const newest = ids(library);
    expect(newest).toHaveLength(40);
    expect(newest).not.toContain("g88");
    const asked = ids(library, { about: "At night the tide comes in, and the tides were written down hour by hour." });
    expect(asked).toHaveLength(40);
    expect(asked).toContain("g88");
    expect(asked.filter((id) => library.find((g) => g.id === id)!.category === "timeline").length).toBeGreaterThan(3);
  });

  it("leaves a damaged one out alone", () => {
    const damaged = [one("no-design", { content: { ...starter("statistic").content, design: {} as MotionDesign } }), one("no-content", { content: undefined }), one("no-date", { updatedAt: undefined })];
    expect(ids([...damaged, one("fine")])).toEqual(["fine"]);
  });

  it("F7: offers one that lies over film only where there is film", () => {
    const library = [one("covers"), one("over", {}, starter("lower-third"))];
    expect(ids(library)).toEqual(["covers", "over"]);
    expect(ids(library, { footage: false })).toEqual(["covers"]);
  });

  it("moves at the pace the video's brand likes, as a step from its own, within what can be drawn, and leaves the library's alone", () => {
    const at = (speed: number) => ({ ...one(`at-${speed}`), content: { ...starter("statistic").content, speed } });
    const library = [at(0.25), at(1), at(1.15), at(4)];
    const before = structuredClone(library);
    const speeds = (pace?: "slower" | "as-designed" | "faster") => Object.fromEntries(offeredGraphics(library, { brandId: "north", footage: true, format: WIDE, pace }).map((g) => [g.id, g.content.speed]));
    expect(speeds("slower")).toEqual({ "at-0.25": 0.25, "at-1": 0.85, "at-1.15": 0.98, "at-4": 3.4 });
    expect(speeds("faster")).toEqual({ "at-0.25": 0.3, "at-1": 1.2, "at-1.15": 1.38, "at-4": 4 });
    for (const pace of [undefined, "as-designed"] as const) expect(speeds(pace)).toEqual({ "at-0.25": 0.25, "at-1": 1, "at-1.15": 1.15, "at-4": 4 });
    expect(library).toEqual(before);
  });

  it("F8: puts favourites first, then the brand's own, then the newest, and offers at most forty", () => {
    const at = (day: number) => ({ updatedAt: `2026-02-${String(day).padStart(2, "0")}T00:00:00.000Z` });
    expect(ids([one("old", at(1)), one("new", at(9)), one("ours", { ...at(2), brandId: "north" }), one("liked", { ...at(3), favourite: true })])).toEqual(["liked", "ours", "new", "old"]);
    expect(ids(Array.from({ length: 45 }, (_, i) => one(`g${i}`)))).toHaveLength(40);
  });
});
