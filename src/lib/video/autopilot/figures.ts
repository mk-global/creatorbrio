/**
 * Whether the figures a graphic draws are its sources' (#531). A figure is
 * read the same way from both, in digits of any script or in English words, up
 * to trillions: "eighty-seven percent" is 87%, "4.6 million" is 4,600,000. A
 * drawn one stands only when a source has the same number, no rounder and no
 * finer, and of the same: a percentage is no count, "over 87" as "87+" is not
 * 87, and one end of a range or one side of "4 out of 5" is not the whole of
 * it. What a figure is about is for the check that reads the graphic; that it
 * is another figure is found here.
 *
 * It errs towards refusing: number words of another language are not read, so
 * digits drawn from them are not borne out.
 */

/** Stands in a drawn text for the number of a repeat's item, which no source has to say. */
export const ITEM_NUMBER = "\ue000";

interface Figure {
  /** As it is written, for the reason. */
  shown: string;
  /** Without what multiplies it: 4.6 of "4.6 million". */
  digits: string;
  /** The power of ten that multiplies it. */
  scale: number;
  value: string;
  /** The noughts that end its decimals, which say how exact it is: one in 4.60. */
  noughts: number;
  /** Written with separators, as no year is. */
  grouped: boolean;
  /** Four digits and nothing more, as a year is written. */
  year: boolean;
  /** What it counts in: % or a currency, "th" for an order, "s" for a decade, and "pounds" where money or weight may be meant. */
  unit: string | null;
  /** The signs that change it: +, ~, <. */
  mark: string;
  /** A day of a month, which is written with its ending or without. */
  day: boolean;
  /** What it makes a range or a share with, whether it can be said without that, and whether the two can be drawn together where no source has them so. */
  pair?: { kind: "range" | "share"; other: Figure; first: boolean; apart: boolean; free: boolean };
  /** What a source says it is a part of: 50 for the 40 of "40 came home, of 50 that left". */
  partOf?: Figure;
}
interface Figures {
  figures: Figure[];
  /** Units and multipliers that stand apart from any figure, as "%" beneath a number, and whether each has to be about one. */
  loose: Map<string, boolean>;
}

const table = (words: string, from = 1): Map<string, number> => new Map(words.split(" ").map((w, i) => [w, from + i]));
const ONES = table("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen").set("zero", 0).set("nought", 0);
const ORDINALS = table("first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth");
const TENS = table("twenty thirty forty fifty sixty seventy eighty ninety", 2);
const TENTHS = table("twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth ninetieth", 2);
const DECADES = table("twenties thirties forties fifties sixties seventies eighties nineties", 2);
const PARTS = new Map([["half", 2], ["halves", 2], ["quarter", 4], ["quarters", 4], ...[...ORDINALS].filter(([, n]) => n > 2 && n < 11).flatMap(([w, n]): [string, number][] => [[w, n], [`${w}s`, n]])]);
const SCALES = new Map([["hundred", 2], ["thousand", 3], ["lakh", 5], ["million", 6], ["crore", 7], ["billion", 9], ["trillion", 12]]);
/** Written against a number, where "5 m" is a length. */
const SHORT_SCALES = new Map([["k", 3], ["m", 6], ["mn", 6], ["b", 9], ["bn", 9], ["t", 12], ["tn", 12]]);
const SIGN_SCALES = new Map([["百", 2], ["千", 3], ["천", 3], ["万", 4], ["萬", 4], ["만", 4], ["億", 8], ["亿", 8], ["억", 8], ["兆", 12], ["조", 12]]);
const VAGUE = new Set(["tens", "dozens", "scores", "hundreds", "thousands", "millions", "billions", "trillions"]);
const MONTH = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/;
const UNIT_WORDS = new Map([
  ["percent", "%"], ["pct", "%"], ["percentage", "%"], ["pp", "points"], ["celsius", "°c"], ["fahrenheit", "°f"], ["degree", "°"], ["degrees", "°"], ["times", "×"], ["fold", "×"],
  ["dollar", "$"], ["dollars", "$"], ["usd", "$"], ["euro", "€"], ["euros", "€"], ["eur", "€"], ["pound", "pounds"], ["pounds", "pounds"], ["lb", "lb"], ["lbs", "lb"], ["gbp", "£"], ["yen", "¥"], ["yuan", "¥"], ["rupee", "₹"], ["rupees", "₹"],
]);
/** What a drawn unit may stand for besides itself: what says less, never what says more. "Pounds" are money or weight, so neither £ nor $ comes from them. */
const LESS = new Map([["pounds", ["£", "lb"]], ["lb", ["pounds"]], ["°", ["°c", "°f"]]]);
const bears = (drawn: string, source: string): boolean => drawn === source || LESS.get(drawn)?.includes(source) === true;
/** Words before "one" that make it nobody in particular, and before "second" that make it a time. */
const PRONOUN = new Set(["no", "any", "every", "some", "each", "this", "that", "which"]);
const TIME = new Set(["per", "split", "each", "every", "one"]);
/** What follows "a second" that is a time, where "a second boat" is one more. */
const AFTER_TIME = new Set(["", "ago", "later", "longer", "more", "before", "after", "earlier", "and", "or", "of", "to", "in", "at", "is", "was", "when", "while", "passed", "passes"]);
/** What follows the "5m" that is a length. */
const LENGTH = new Set(["high", "tall", "long", "deep", "wide", "thick", "away", "above", "below"]);

const MONEY = /^\p{Sc}$/u;
const MARKS = "+~≈<>≤≥±";

type Kind = "name" | "literal" | "number" | "word" | "sign" | "stop";
interface Token {
  kind: Kind;
  text: string;
  /** White space comes before it. */
  gap: boolean;
  at: number;
}
const TOKEN = new RegExp(
  [
    `(?<name>[\\p{Script=Latin}${ITEM_NUMBER}]+\\^?\\d[\\p{L}\\d]*|\\d[\\d.,/:^]*${ITEM_NUMBER}[\\p{L}\\d]*|${ITEM_NUMBER}(?:${ITEM_NUMBER}|[/:^.,]\\d)[\\p{L}\\d]*)`,
    // Two or more numbers that make one: a time, a score, a date, a power.
    "(?<literal>\\d+(?:[.,]\\d+)?(?:[/:^]\\d+(?:[.,]\\d+)?)+|\\d+(?:\\.\\d+){2,})",
    // "4,6" is a decimal as much of Europe writes it, and "4,00,000" a number as India does.
    `(?<number>\\d{1,3}(?:,\\d{2,3})*,\\d{3}(?!\\d)(?:\\.\\d+)?|\\d+(?:\\.\\d+|,\\d{1,2}(?![\\d,]))?|\\.\\d+|${ITEM_NUMBER})`,
    "(?<word>[\\p{L}\\p{M}]+)",
    `(?<sign>[\\p{Sc}%°#×–${MARKS}-])`,
    "(?<stop>\\S)",
  ].join("|"),
  "gu"
);

/** A digit of any script as 0 to 9: each script has its ten in a row, from a multiple of sixteen or six after one. */
function digit(c: string): string {
  const code = c.codePointAt(0)!;
  const row = code & ~15;
  return String(code - (/\p{Nd}/u.test(String.fromCodePoint(row)) ? row : row + 6));
}

const plain = (text: string): string =>
  text
    .replace(/(\d)(?=[\u00bc-\u00be\u2150-\u215e])/gu, "$1 ")
    .replace(/[\u00b2\u00b3\u00b9\u2070-\u2089]+/gu, "^$&")
    .replace(/(?<!\d)\d{1,3}(?:[\u00a0\u202f\u2009]\d{3})+(?!\d)/gu, (n) => n.replace(/\D/gu, ","))
    .replace(/\p{Cf}/gu, "")
    .normalize("NFKC")
    .replace(/\p{Nd}/gu, digit)
    .toLowerCase()
    .replace(/٪/g, "%")
    .replace(/٫/g, ".")
    .replace(/٬/g, ",")
    .replace(/[⁄∕]/g, "/")
    .replace(/[−‐‑]/g, "-")
    // An em dash parts two thoughts, except between two digits.
    .replace(/\u2012|(?<=\d)[\u2014\u2015](?=\d)/g, "–")
    .replace(/’/g, "'");

/** A number as it is compared, and the noughts its decimals end in. */
function canonical(written: string): { digits: string; noughts: number } {
  const [whole, decimals = ""] = written.split(".");
  const kept = decimals.replace(/0+$/, "");
  return { digits: `${whole.replace(/^0+(?=\d)/, "") || "0"}${kept && `.${kept}`}`, noughts: decimals.length - kept.length };
}

function times(digits: string, scale: number): string {
  if (scale === 0 || !/^[\d.]+$/.test(digits)) return digits;
  const [whole, decimals = ""] = digits.split(".");
  const moved = decimals.padEnd(scale, "0");
  return canonical(`${whole}${moved.slice(0, scale)}.${moved.slice(scale)}`).digits;
}

/** A number as it begins: what multiplies it, its unit and its signs come after. */
interface Core extends Pick<Figure, "digits"> {
  last: number;
  written?: string;
  scale?: number;
  unit?: "th" | "s";
  year?: boolean;
}

class Reading implements Figures {
  readonly figures: Figure[] = [];
  readonly loose = new Map<string, boolean>();
  private readonly text: string;
  private readonly tokens: Token[];
  private readonly used = new Set<number>();

  constructor(text: string) {
    this.text = plain(text);
    this.tokens = [...this.text.matchAll(TOKEN)].map((m) => ({ kind: Object.keys(m.groups!).find((k) => m.groups![k] !== undefined) as Kind, text: m[0], gap: m.index === 0 || /\s/u.test(this.text[m.index - 1]), at: m.index }));
    let before: { figure: Figure; first: number; last: number } | null = null;
    for (let i = 0; i < this.tokens.length; i++) {
      const core = this.used.has(i) ? null : this.core(i);
      if (!core) continue;
      const found = this.figure(i, core);
      if (before) this.join(before, found);
      this.figures.push(found.figure);
      before = found;
      i = found.last;
    }
    const first = this.tokens.findIndex((t) => t.kind !== "stop" && t.kind !== "sign");
    this.tokens.forEach(({ kind, text: t }, i) => {
      if (this.used.has(i)) return;
      const unit = kind === "sign" ? (t === "%" || MONEY.test(t) ? t : null) : kind === "word" ? (UNIT_WORDS.get(t) ?? (SCALES.has(t) ? `e${SCALES.get(t)}` : t === "x" ? "×" : null)) : null;
      // "Hard times" and "a degree in law" count nothing: only a word that begins its text is about the figure above it.
      if (unit) this.loose.set(unit, this.loose.get(unit) || kind === "sign" || unit === "%" || i === first);
    });
  }

  private word(i: number): string {
    const t = this.tokens[i];
    return t?.kind === "word" ? t.text : "";
  }
  private sign(i: number): string {
    const t = this.tokens[i];
    return t?.kind === "sign" ? t.text : "";
  }
  /** The word after one, past the hyphen that joins them. */
  private after(i: number): number {
    return this.sign(i + 1) === "-" && !this.tokens[i + 1].gap && this.tokens[i + 2]?.gap === false ? i + 2 : i + 1;
  }

  // -- numbers in words -----------------------------------------------------------

  private belowHundred(i: number): { n: number; last: number; unit?: "th" | "s" } | null {
    const w = this.word(i);
    const as = (n: number | undefined, unit?: "th" | "s") => (n === undefined ? null : { n, last: i, ...(unit ? { unit } : {}) });
    if (TENS.has(w)) {
      const ten = TENS.get(w)! * 10;
      const next = this.after(i);
      const [one, order] = [ONES.get(this.word(next)) ?? 0, ORDINALS.get(this.word(next)) ?? 0];
      if (one > 0 && one < 10) return { n: ten + one, last: next };
      return order > 0 && order < 10 ? { n: ten + order, last: next, unit: "th" } : as(ten);
    }
    if (w === "one" && (PRONOUN.has(this.word(i - 1)) || this.word(i + 1) === "another")) return null;
    if (w === "second" && (TIME.has(this.word(i - 1)) || this.tokens[i - 1]?.kind === "number" || (this.word(i - 1) === "a" && AFTER_TIME.has(this.word(i + 1))))) return null;
    return as(ONES.get(w)) ?? as(ORDINALS.get(w), "th") ?? as(TENTHS.has(w) ? TENTHS.get(w)! * 10 : undefined, "th") ?? as(DECADES.has(w) ? DECADES.get(w)! * 10 : undefined, "s");
  }

  /** What follows a hundred or a thousand, with "and" or without; null when it is a number of its own, as in "between one hundred and two hundred". */
  private rest(last: number, between: boolean, below: number): ReturnType<Reading["belowThousand"]> {
    const next = this.after(last);
    const and = this.word(next) === "and";
    const found = this.belowThousand(and ? next + 1 : next, between, below);
    if (!found || found.unit === "s" || found.n === 0 || (and && between && this.word(found.last + 1) !== "and")) return null;
    const by = SCALES.get(this.word(this.after(found.last))) ?? 0;
    // "Seven hundred thirty-seven thousand" is thousands of all of it; a second hundred begins another number.
    return (below === 2 ? by === 2 : by >= below) ? null : found;
  }

  private belowThousand(i: number, between: boolean, below = Infinity): { n: number; last: number; unit?: "th" | "s" } | null {
    const one = ["a", "an"].includes(this.word(i)) && (SCALES.has(this.word(i + 1)) || this.word(i + 1) === "dozen") ? { n: 1, last: i } : this.belowHundred(i);
    if (!one || ("unit" in one && one.unit)) return one;
    const next = this.after(one.last);
    if (this.word(next) === "dozen") return { n: one.n * 12, last: next };
    if (this.word(next) === "hundredth") return { n: one.n * 100, last: next, unit: "th" };
    if (this.word(next) !== "hundred" || below <= 2) return one;
    const tail = this.rest(next, between, 2);
    return tail ? { ...tail, n: one.n * 100 + tail.n } : { n: one.n * 100, last: next };
  }

  /** A year as it is said: "eighteen sixty-seven", "nineteen oh five", "the nineteen sixties". */
  private saidYear(i: number): Core | null {
    const century = ONES.get(this.word(i)) ?? (this.word(i) === "twenty" ? 20 : 0);
    if (century < 10) return null;
    const next = this.after(i);
    if (["oh", "o"].includes(this.word(next))) {
      const last = this.after(next);
      const one = ONES.get(this.word(last)) ?? 0;
      return one > 0 && one < 10 ? { digits: String(century * 100 + one), last, year: true } : null;
    }
    const rest = this.belowHundred(next);
    return rest && rest.n >= 10 && rest.unit !== "th" ? { digits: String(century * 100 + rest.n), last: rest.last, year: true, ...(rest.unit ? { unit: rest.unit } : {}) } : null;
  }

  /** The digits said after a "point". */
  private decimals(point: number): { decimals: string; last: number } {
    let [decimals, last] = ["", point];
    for (let one; (one = this.word(last + 1) === "oh" ? 0 : ONES.get(this.word(last + 1))) !== undefined && one < 10; last++) decimals += one;
    return { decimals, last };
  }

  private inWords(i: number): Core | null {
    const w = this.word(i);
    if (VAGUE.has(w)) return { digits: w, last: i };
    if (["few", "several", "many"].includes(w) && SCALES.has(this.word(i + 1))) return { digits: `${w} ${this.word(i + 1)}`, last: i + 1 };
    const year = this.saidYear(i);
    if (year) return year;
    const between = this.word(i - 1) === "between";
    // "Point five percent", where "at this point five boats" are five.
    if (w === "point" && !["the", "a", "one"].includes(this.word(i - 1)) && !PRONOUN.has(this.word(i - 1))) {
      const { decimals, last } = this.decimals(i);
      return decimals ? { digits: `0.${decimals}`, last } : null;
    }
    let part = this.belowThousand(i, between);
    if (!part) return null;
    if (part.unit) return { digits: String(part.n), last: part.last, unit: part.unit };
    if (this.word(this.after(part.last)) === "point") {
      const { decimals, last } = this.decimals(this.after(part.last));
      if (decimals) return { digits: `${part.n}.${decimals}`, last };
    }
    let [total, scale, last] = [0, Infinity, part.last];
    let parts = 0;
    for (;;) {
      const next = this.after(part.last);
      const by = SCALES.get(this.word(next)) ?? 0;
      if (this.word(next) === "thousandth" || this.word(next) === "millionth") return { digits: String(total + part.n * (this.word(next) === "millionth" ? 1e6 : 1e3)), last: next, unit: "th" };
      if (by < 3 || by >= scale) return { digits: String(total + part.n), last: part.last };
      parts++;
      [total, scale, last] = [total + part.n * 10 ** by, by, next];
      const more = this.rest(next, between, by);
      if (!more) return parts === 1 ? { digits: String(part.n), scale: by, last } : { digits: String(total), last };
      if (more.unit) return { digits: String(total + more.n), last: more.last, unit: more.unit };
      part = more;
    }
  }

  /** A part of a whole: "half", "a third of", "two thirds", "3/4". */
  private part(i: number): { of: [number, number]; last: number } | null {
    const written = this.tokens[i]?.kind === "literal" ? /^(\d+)\/(\d+)$/.exec(this.tokens[i].text) : null;
    if (written) return { of: [Number(written[1]), Number(written[2])], last: i };
    const w = this.word(i);
    if (w === "half") return { of: [1, 2], last: i };
    const [many, next] = [w === "a" ? 1 : (ONES.get(w) ?? 0), this.after(i)];
    const name = this.word(next);
    const whole = PARTS.get(name);
    if (many === 0 || !whole || name.endsWith("s") !== many > 1) return null;
    // "A third boat" is one more, "a third of" a part.
    return w === "a" && whole !== 2 && whole !== 4 && this.word(next + 1) !== "of" ? null : { of: [many, whole], last: next };
  }

  /** Half or a quarter of a number that is one by itself: "half a million", "a quarter of a percent", "half a dozen". */
  private partOfOne({ of: [some, whole], last }: { of: [number, number]; last: number }): Core | null {
    if ((whole !== 2 && whole !== 4) || some >= whole) return null;
    let next = last + 1;
    if (this.word(next) === "of") next++;
    if (["a", "an", "one"].includes(this.word(next))) next++;
    if (this.word(next) === "dozen") return { digits: String((some / whole) * 12), last: next };
    return SCALES.has(this.word(next)) || this.word(next) === "percent" || (this.word(next) === "per" && this.word(next + 1) === "cent") ? { digits: String(some / whole), last: next - 1 } : null;
  }

  private core(i: number): Core | null {
    const token = this.tokens[i];
    if (token.kind === "name") return { digits: token.text, last: i };
    const part = this.part(i);
    const ofOne = part && this.partOfOne(part);
    if (ofOne) return ofOne;
    if (part) return { digits: part.of.join("/"), last: part.last };
    if (token.kind === "literal") return { digits: token.text, last: i };
    const core = token.kind === "number" ? { digits: token.text, written: token.text, last: i } : token.kind === "word" ? this.inWords(i) : null;
    if (!core || core.unit || core.scale || !/^[\d,]+$/.test(core.digits)) return core;
    // "Two and a half", "2 1/2": never two.
    const next = this.word(core.last + 1) === "and" ? core.last + 2 : core.last + 1;
    const more = next === core.last + 2 || this.tokens[next]?.kind === "literal" ? this.part(next) : null;
    if (!more || more.of[0] >= more.of[1] || this.word(i - 1) === "between") return core;
    const [some, whole] = more.of;
    return { digits: whole === 2 || whole === 4 ? `${core.digits}${String(some / whole).slice(1)}` : `${core.digits} ${some}/${whole}`, last: more.last };
  }

  // -- what comes with a number ---------------------------------------------------

  private figure(at: number, core: Core): { figure: Figure; first: number; last: number } {
    let { last } = core;
    const written = core.written ?? "";
    // A comma before one or two last digits is a decimal's; any other parts thousands.
    const number = /^\d+,\d{1,2}$/.test(written) ? written.replace(",", ".") : core.digits.replaceAll(",", "");
    const read = /^[\d.]+$/.test(number) && this.tokens[at].kind !== "literal" ? canonical(number) : { digits: number, noughts: 0 };
    const { noughts } = read;
    let { digits } = read;
    let scale = core.scale ?? 0;
    const glued = (i: number) => this.tokens[i]?.gap === false;
    if (scale === 0 && !core.unit && !VAGUE.has(digits)) {
      const next = this.after(last);
      const length = this.word(last + 1) === "m" && LENGTH.has(this.word(last + 2));
      const by = SCALES.get(this.word(next)) ?? (length ? undefined : glued(last + 1) ? SHORT_SCALES.get(this.word(last + 1)) : ["bn", "mn", "tn"].includes(this.word(last + 1)) ? SHORT_SCALES.get(this.word(last + 1)) : undefined);
      if (by) [scale, last] = [by, by === SCALES.get(this.word(next)) ? next : last + 1];
      else if (glued(last + 1)) {
        const signs = /^[百千천万萬만億亿억兆조]+/u.exec(this.word(last + 1).normalize("NFC"))?.[0] ?? "";
        if (signs) [scale, last] = [Array.from(signs).reduce((sum, s) => sum + SIGN_SCALES.get(s)!, 0), last + 1];
      }
    }
    // "A million and a half": never one million.
    if (scale > 0 && /^\d+$/.test(digits) && this.word(last + 1) === "and" && this.word(last + 2) !== "half" && this.word(at - 1) !== "between") {
      const more = this.part(last + 2);
      if (more && (more.of[1] === 2 || more.of[1] === 4) && more.of[0] < more.of[1] && this.word(more.last + 1) !== "of" && !SCALES.has(this.word(more.last + 1))) [digits, last] = [`${digits}${String(more.of[0] / more.of[1]).slice(1)}`, more.last];
    }
    let unit: string | null = core.unit ?? null;
    let mark = "";
    let minus = "";
    const after = unit ? null : this.unitAfter(last, digits);
    if (after) ({ unit, last } = after);
    if (this.sign(last + 1) === "+" && glued(last + 1) && !(glued(last + 2) && this.tokens[last + 2].kind === "number")) {
      mark = "+";
      last++;
    }
    let first = at;
    for (let i = at - 1; i >= 0 && !this.used.has(i); i--) {
      const sign = this.sign(i);
      const free = i === 0 || this.tokens[i].gap || this.tokens[i - 1].kind === "stop" || MONEY.test(this.sign(i - 1));
      if (MONEY.test(sign) && !unit) unit = sign;
      else if (sign === "#" && !unit && glued(first)) unit = "th";
      else if (sign && MARKS.includes(sign) && glued(first)) mark = `${sign}${mark}`;
      else if ((sign === "-" || sign === "–") && glued(first) && free) minus = "-";
      else if (["minus", "negative"].includes(this.word(i))) minus = "-";
      else break;
      first = i;
    }
    for (let i = first; i <= last; i++) this.used.add(i);
    const day = scale === 0 && Number(digits) <= 31 && (unit === null || unit === "th") && [this.word(first - 1), this.word(first - (this.word(first - 1) === "the" ? 2 : 1)), this.word(last + 1), this.word(last + 1) === "of" ? this.word(last + 2) : ""].some((w) => MONTH.test(w));
    const year = scale === 0 && !unit && !minus && (core.year === true || /^\d{4}$/.test(written));
    const end = this.tokens[last];
    return { figure: { shown: this.text.slice(this.tokens[first].at, end.at + end.text.length), digits: minus + digits, scale, value: minus + times(digits, scale), noughts, grouped: /,\d{3}/.test(written), year, unit, mark, day }, first, last };
  }

  private unitAfter(last: number, digits: string): { unit: string; last: number } | null {
    const next = this.after(last);
    const [sign, word] = [this.sign(last + 1), this.word(next)];
    const glued = this.tokens[last + 1]?.gap === false;
    const points = (at: number) => /^points?$/.test(this.word(at));
    if (sign === "%") return points(last + 2) ? { unit: "points", last: last + 2 } : { unit: "%", last: last + 1 };
    // A sign before the next number is that number's.
    if (MONEY.test(sign) && (glued || this.tokens[last + 2]?.kind !== "number")) return { unit: sign, last: last + 1 };
    if (sign === "°") return /^[cf]$/.test(this.word(last + 2)) ? { unit: `°${this.word(last + 2)}`, last: last + 2 } : { unit: sign, last: last + 1 };
    if (glued && (sign === "×" || this.word(last + 1) === "x") && this.tokens[last + 2]?.kind !== "number") return { unit: "×", last: last + 1 };
    if (glued && /^(?:st|nd|rd|th)$/.test(this.word(last + 1))) return { unit: "th", last: last + 1 };
    if (glued && this.word(last + 1) === "s") return { unit: "s", last: last + 1 };
    if (glued && this.tokens[last + 1].text === "'" && this.word(last + 2) === "s" && /^\d{3}0$/.test(digits)) return { unit: "s", last: last + 2 };
    if (word === "per" && this.word(next + 1) === "cent") return { unit: "%", last: next + 1 };
    if (word === "percentage" || word === "percent") return points(next + 1) ? { unit: "points", last: next + 1 } : { unit: "%", last: next };
    if (UNIT_WORDS.get(word) === "°" && UNIT_WORDS.get(this.word(next + 1))?.startsWith("°")) return { unit: UNIT_WORDS.get(this.word(next + 1))!, last: next + 1 };
    return UNIT_WORDS.has(word) ? { unit: UNIT_WORDS.get(word)!, last: next } : null;
  }

  /** Two numbers that say one thing: "10-20", "between ten and twenty", "4 out of 5". */
  private join(a: { figure: Figure; first: number; last: number }, b: { figure: Figure; first: number; last: number }): void {
    const [x, y] = [a.figure, b.figure];
    const joined = this.tokens.slice(a.last + 1, b.first).map((t) => t.text).join(" ");
    const spaced = this.tokens[b.first].gap;
    // "$40 million – 12 people were charged" is two thoughts.
    const dash = (joined === "-" || joined === "–") && !(x.scale > 0 && y.scale === 0 && Number(x.value) > Number(y.value));
    const between = joined === "and" && this.word(a.first - 1) === "between";
    const range = dash || joined === "to" || joined === "or" || between;
    // "Two of the three boats" are two boats, where "two of three" says how many of any.
    const known = joined === "of the" || joined === "out of the";
    const share = known || ["in", "of", "out of", "in every"].includes(joined);
    if (x.unit === "th" || y.unit === "th") return;
    if (share || (/(?:out of|, of)(?: the)?$/.test(joined) && !/[.!?;]/.test(joined))) x.partOf = y;
    if (!range && !share) return;
    // "87% of 4,000 sailors" and "grew 12% to 4.5 million" say two things, each true by itself.
    const percent = x.unit === "%" && (share || (y.unit !== "%" && !dash && !between));
    const from = this.word(a.first - 1) === "from";
    if (range && !percent) {
      if (x.unit === null && y.unit && !x.year) x.unit = y.unit;
      else if (dash && !spaced && y.unit === null && x.unit && MONEY.test(x.unit)) y.unit = x.unit;
      if (!from && x.scale === 0 && y.scale > 0 && !x.year) Object.assign(x, { scale: y.scale, value: times(x.digits, y.scale) });
      // "1961-75" ends in 1975.
      if (dash && !spaced && x.year && /^\d{2}$/.test(y.digits) && y.scale === 0 && !y.unit && Number(y.digits) > Number(x.digits.slice(2))) {
        const digits = x.digits.slice(0, 2) + y.digits;
        Object.assign(y, { digits, value: digits, year: true });
      }
    }
    const free = known || x.year || y.year || (from && range);
    const pair = { kind: range ? ("range" as const) : ("share" as const), apart: free || percent, free };
    x.pair = { ...pair, other: y, first: true };
    y.pair = { ...pair, other: x, first: false };
  }
}

const sameNumber = (a: Figure, b: Figure): boolean => a.value === b.value || a.digits === b.digits;

/** What else has to be drawn for a source's figure to bear a drawn one out, as the "million" of a bare 4; null when it does not. */
function needed(drawn: Figure, source: Figure, all: readonly Figure[]): string[] | null {
  const needs: string[] = [];
  if (drawn.mark !== source.mark || drawn.noughts !== source.noughts || (drawn.grouped && source.year)) return null;
  if (drawn.value !== source.value) {
    if (drawn.scale !== 0 || source.scale === 0 || drawn.digits !== source.digits) return null;
    needs.push(`e${source.scale}`);
  }
  if (drawn.unit !== source.unit && !(drawn.unit && source.unit && bears(drawn.unit, source.unit)) && !(source.day && (drawn.unit ?? "th") === "th")) {
    if (drawn.unit !== null || source.unit === "th" || source.unit === "s") return null;
    needs.push(source.unit!);
  }
  const [shown, said] = [drawn.pair, source.pair];
  if (shown && !shown.free && !(said && said.kind === shown.kind && said.first === shown.first && sameNumber(shown.other, said.other))) return null;
  if (said && !said.apart && !all.some((f) => f !== drawn && sameNumber(f, said.other))) return null;
  return needs;
}

/**
 * The first figure in a graphic's drawn texts that no source has, as it is
 * written there; null when every one is borne out. The number of a repeat's
 * item, `ITEM_NUMBER` in its text, is its own.
 */
export function strayFigure(drawn: readonly string[], sources: readonly string[]): string | null {
  const texts = drawn.map((t) => new Reading(t));
  // The number of a note in a source is not one of its figures.
  const said = sources.map((t) => new Reading(t.replace(/\[\d+(?:\s*[,–-]\s*\d+)*\]/g, " ")));
  const [figures, known] = [texts.flatMap((t) => t.figures), said.flatMap((t) => t.figures)];
  const loose = [...new Set(texts.flatMap((t) => [...t.loose.keys()]))];
  const taken = new Set<string>();
  let bare = false;
  for (const figure of figures) {
    if (figure.digits === ITEM_NUMBER && figure.scale === 0 && !figure.mark && !figure.pair && (figure.unit ?? "th") === "th") continue;
    const borne = known.flatMap((source) => {
      const needs = needed(figure, source, figures);
      const met = needs?.map((n) => loose.filter((l) => bears(l, n)));
      return met?.every((m) => m.length > 0) ? [met.flat()] : [];
    });
    if (borne.length === 0) return figure.shown.replaceAll(ITEM_NUMBER, "1");
    borne.flat().forEach((n) => taken.add(n));
    bare ||= figure.unit === null && !figure.year;
  }
  // A "%" beside a number that is no percentage makes it one.
  const spoken = [...new Set([...said.flatMap((t) => [...t.loose.keys()]), ...known.flatMap((f) => [f.unit ?? "", `e${f.scale}`])])];
  for (const unit of loose) {
    if (!texts.some((t) => t.loose.get(unit)) || taken.has(unit) || (!bare && spoken.some((s) => bears(unit, s)))) continue;
    return unit.startsWith("e") ? [...SCALES].find(([, by]) => `e${by}` === unit)![0] : unit;
  }
  return null;
}

/** Whether a design's own word only says what a figure counts in or multiplies it, which `strayFigure` judges with the figure. `glued`: it is written against one. */
export function isFigureWord(word: string, glued: boolean): boolean {
  const w = word.toLowerCase();
  return UNIT_WORDS.has(w) || SCALES.has(w) || (glued && (SHORT_SCALES.has(w) || /^(?:x|s|st|nd|rd|th)$/.test(w)));
}

/** Whether a source gives this number as a share of a hundred. */
export const isPercentage = (value: number, sources: readonly string[]): boolean => sources.some((t) => new Reading(t).figures.some((f) => f.unit === "%" && f.value === String(value)));

/** Whether a source says one number is a part of the other, as in "4 of 5"; that it has both is not enough. */
export const isShare = (value: number, whole: number, sources: readonly string[]): boolean =>
  sources.some((t) => new Reading(t).figures.some(({ partOf, ...f }) => partOf !== undefined && ((f.value === String(value) && partOf.value === String(whole)) || (f.digits === String(value) && partOf.digits === String(whole) && f.scale === partOf.scale))));

/** What this number counts in where a source has it, and the power of ten it is multiplied by there; empty when no source has it. */
export const kindsOf = (value: number, sources: readonly string[]): Set<string> => new Set(sources.flatMap((t) => new Reading(t).figures.flatMap((f) => (f.value === String(value) ? [`0 ${f.unit}`] : f.digits === String(value) ? [`${f.scale} ${f.unit}`] : []))));
