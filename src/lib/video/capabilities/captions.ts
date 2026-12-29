/**
 * `captions.timed` 1.0.0 (#144): captions typed by hand (or by an agent) as
 * cues of text in clip-relative frames, whose timing is whatever the cues say.
 * A narrated scene's automatic captions are cues of this capability timed from
 * its take's words (#348).
 *
 * Parameters:
 *   preset    "kinetic": words appear one by one, evenly spaced across the
 *             cue, the current word in the accent colour with a short pop;
 *             "sentence": the whole cue fades in over 4 frames (or the cue's
 *             length when shorter).
 *   position  "lower": the box sits at the bottom of the safe zone (the
 *             caption band); "center": the box is centred in the safe zone;
 *             "raised": the box sits on the caption band, clear of what the
 *             film itself prints low in its picture, as its credits (#602).
 *   accent    optional `#rrggbb`, default `#ffd23f` (warm yellow).
 *   voice     optional, in a video that tells the film's own words from its
 *             narrator's (#602): "narrator", drawn as ever, or "film", whose
 *             sentences are in the accent colour. It also says how the cues
 *             were phrased (`spoken-phrases.ts`).
 *   wrap      optional "balanced": lines of about the same length, so a last
 *             word is not left alone on one (#554).
 *   cues      at most 500 cues `{ start, end, text }`: `start` a whole frame
 *             from 0, `end` a whole frame after `start` and at most the
 *             clip's length, `text` 1 to 120 characters (code points) once
 *             trimmed, without control characters, tabs or line breaks.
 *             Cues are sorted by `start` and do not overlap (a cue may start
 *             on the frame the previous one ends). At most 1,500 words in all.
 *
 * Layout: white bold text with a dark outline, centred, at most three lines,
 * in a box spanning the safe width. The font size is the largest that fits
 * the clip's longest cue in three lines at the box's inner width with an
 * average advance of 0.6 em (`fitFontSize`), capped at 76 px (kinetic, weight
 * 800) or 60 px (sentence, weight 700) on a 1080 px canvas. A 120-character
 * cue on a 1080x1920 canvas (safe width 900 px, inner width 852 px) gets
 * 35 px. Text wider than the estimate is clipped at three lines by the box.
 */
import type { JsonValue } from "@/types/production";
import { animation, DEFAULT_ACCENT, escapeHtml, fitFontSize, OUTLINED_TEXT, showKeyframes, showWindow, unit, zoneSize } from "./emit";
import { pointer, Reader, textLength } from "./params";
import { setText } from "@/lib/video/motion/text";
import { CAPTION_LAYOUT, captionBand, safeZoneFor, type Canvas } from "./safe-zone";
import type { CapabilityDefinition, ClipCaptionCue, ClipFrame, EmitContext, Emitted, ParseResult, SafeZone } from "./types";

export const CAPTION_LIMITS = { cues: 500, text: 120, words: 1_500 } as const;
/** The longest phrase a caption cue shows when a scene's lines are split, in characters. */
export const PHRASE_CHARS = 84;
/** Frames over which a sentence cue fades in. */
const SENTENCE_FADE_FRAMES = 4;
/** Seconds a kinetic word takes to pop in, rounded to whole frames (at least one). */
const POP_SECONDS = 0.2;

export interface TimedCaptions {
  preset: "kinetic" | "sentence";
  position: "lower" | "raised" | "center";
  accent: string;
  /** Lines of about the same length, so a last word is never left alone on one; absent, a line is filled before the next begins (#554). */
  wrap?: "balanced";
  /** Who says the words, where a video shows the two apart (#602). */
  voice?: "narrator" | "film";
  cues: ClipCaptionCue[];
}

function parse(params: JsonValue, clip: ClipFrame): ParseResult<TimedCaptions> {
  const r = new Reader();
  const o = r.object(params, "", ["preset", "position", "cues"], ["accent", "wrap", "voice"]);
  if (!o) return { ok: false, issues: r.issues };
  const preset = "preset" in o ? r.oneOf(o.preset, "/preset", ["kinetic", "sentence"] as const) : null;
  const position = "position" in o ? r.oneOf(o.position, "/position", ["lower", "raised", "center"] as const) : null;
  const accent = "accent" in o ? r.color(o.accent, "/accent") : DEFAULT_ACCENT;
  const wrap = "wrap" in o ? r.oneOf(o.wrap, "/wrap", ["balanced"] as const) : null;
  const voice = "voice" in o ? r.oneOf(o.voice, "/voice", ["narrator", "film"] as const) : null;
  const cues: ClipCaptionCue[] = [];
  const list = "cues" in o ? r.array(o.cues, "/cues", CAPTION_LIMITS.cues) : null;
  let words = 0;
  let previousEnd = 0;
  list?.forEach((item, i) => {
    const p = pointer("/cues", i);
    const cue = r.object(item, p, ["start", "end", "text"]);
    if (!cue) return;
    const start = "start" in cue ? r.int(cue.start, pointer(p, "start"), 0, clip.durationFrames - 1) : null;
    const end = "end" in cue ? r.int(cue.end, pointer(p, "end"), 1, clip.durationFrames) : null;
    const text = "text" in cue ? r.text(cue.text, pointer(p, "text"), 1, CAPTION_LIMITS.text) : null;
    if (start === null || end === null || text === null) return;
    if (end <= start) return r.add(pointer(p, "end"), "a cue must end after it starts");
    if (start < previousEnd) return r.add(pointer(p, "start"), "cues must be in order and may not overlap");
    previousEnd = end;
    words += wordsOf(text).length;
    cues.push({ startFrame: start, endFrame: end, text });
  });
  if (words > CAPTION_LIMITS.words) r.add("/cues", `at most ${CAPTION_LIMITS.words} words in all are allowed`);
  if (!r.ok || preset === null || position === null || accent === null) return { ok: false, issues: r.issues };
  return { ok: true, value: { preset, position, accent, ...(wrap ? { wrap } : {}), ...(voice ? { voice } : {}), cues } };
}

/**
 * Text as cues across `duration` frames, `start` and `end` as the parameters
 * state them. Text that fits one cue is one cue for the whole clip, exactly as
 * before narrated scripts (#345); longer text is split into phrases of at most
 * PHRASE_CHARS characters that never cross a sentence, each shown for its
 * share of the words: the timing of a scene with no narration (a narrated
 * scene is timed from its take's words, #348). A word longer
 * than a cue is cut into runs that fit, so every cue is one the capability
 * accepts.
 */
export function cuesOfText(text: string, duration: number): Array<{ start: number; end: number; text: string }> {
  if (textLength(text) <= CAPTION_LIMITS.text) return [{ start: 0, end: duration, text }];
  const phrases: string[] = [];
  for (const sentence of text.split(/(?<=[.!?…])\s+/)) {
    let current = "";
    for (const word of sentence.split(/\s+/).filter(Boolean).flatMap(pieces)) {
      const next = current ? `${current} ${word}` : word;
      if (current && textLength(next) > PHRASE_CHARS) {
        phrases.push(current);
        current = word;
      } else current = next;
    }
    if (current) phrases.push(Array.from(current).slice(0, CAPTION_LIMITS.text).join(""));
  }
  const words = phrases.map((p) => p.split(/\s+/).length);
  const total = words.reduce((a, b) => a + b, 0);
  if (phrases.length > duration) return [{ start: 0, end: duration, text: Array.from(phrases.join(" ")).slice(0, CAPTION_LIMITS.text).join("") }];
  const cues: Array<{ start: number; end: number; text: string }> = [];
  let seen = 0;
  phrases.forEach((phrase, i) => {
    const start = i === 0 ? 0 : cues[i - 1].end;
    seen += words[i];
    const end = i === phrases.length - 1 ? duration : Math.max(start + 1, Math.min(duration - (phrases.length - 1 - i), Math.round((seen / total) * duration)));
    cues.push({ start, end, text: phrase });
  });
  return cues;
}

/**
 * A word as the pieces a cue can hold: itself when it fits one cue, otherwise
 * runs of at most CAPTION_LIMITS.text characters (code points), so a pasted
 * address longer than a cue is shown in several instead of making a cue the
 * capability refuses.
 */
function pieces(word: string): string[] {
  const points = Array.from(word);
  if (points.length <= CAPTION_LIMITS.text) return [word];
  const runs: string[] = [];
  for (let at = 0; at < points.length; at += CAPTION_LIMITS.text) runs.push(points.slice(at, at + CAPTION_LIMITS.text).join(""));
  return runs;
}

function wordsOf(text: string): string[] {
  return text.split(/\s+/).filter((w) => w.length > 0);
}

/** A text as a caption shows its words: every run of white space one space, as `cuesOfText` and the cues' words see it. */
export function captionWords(text: string): string {
  return wordsOf(text).join(" ");
}

/** What decides where captions are: their parameters, as stored or as read. */
type CaptionShape = Pick<TimedCaptions, "preset" | "position"> & { cues: readonly { text: string }[] };

/** The type of a clip's captions, sized for its longest cue, and the box of three lines that holds each. */
function captionType(canvas: Canvas, safeZone: SafeZone, params: CaptionShape) {
  const zone = zoneSize(safeZone);
  const kinetic = params.preset === "kinetic";
  const padX = unit(canvas, CAPTION_LAYOUT.padX);
  const padY = unit(canvas, CAPTION_LAYOUT.padY);
  const longest = params.cues.reduce((max, cue) => Math.max(max, textLength(cue.text)), 1);
  const maxPx = unit(canvas, kinetic ? CAPTION_LAYOUT.kineticMaxPx : CAPTION_LAYOUT.sentenceMaxPx);
  const size = fitFontSize(longest, CAPTION_LAYOUT.lines, zone.width - 2 * padX, maxPx);
  const lineHeight = Math.ceil(size * CAPTION_LAYOUT.lineHeight);
  const boxHeight = CAPTION_LAYOUT.lines * lineHeight + 2 * padY;
  // Lower captions sit on the band's bottom edge, raised ones a whole box above it; centred ones in the middle of the safe zone.
  const boxTop = params.position !== "center" ? captionBand(canvas, safeZone).bottom - boxHeight * (params.position === "raised" ? 2 : 1) : safeZone.top + Math.floor((zone.height - boxHeight) / 2);
  return { padX, padY, size, weight: kinetic ? 800 : 700, lineHeight, boxHeight, boxTop, inner: zone.width - 2 * padX };
}

/**
 * Where a clip's captions are drawn while these of its cues are shown (#531),
 * so a graphic over the film can keep clear of them: as many lines as the
 * longest of them needs, with the space around them, and never fewer: words
 * that only just fit may be given a line more. Null when none is shown.
 */
export function captionBox(canvas: Canvas, params: CaptionShape, cues: readonly { text: string }[]): SafeZone | null {
  if (cues.length === 0) return null;
  const zone = safeZoneFor(canvas);
  const { padY, size, weight, lineHeight, boxHeight, boxTop, inner } = captionType(canvas, zone, params);
  const lines = Math.max(...cues.map((cue) => setText(cue.text, { font: "sans", weight, tracking: 0 }, { width: inner, maxLines: CAPTION_LAYOUT.lines, lineHeight: CAPTION_LAYOUT.lineHeight, size, minSize: size }).lines.length));
  const height = lines * lineHeight + 2 * padY;
  const top = boxTop + (params.position !== "center" ? boxHeight - height : Math.floor((boxHeight - height) / 2));
  return { left: zone.left, top, right: zone.right, bottom: top + height };
}

function emit(params: TimedCaptions, ctx: EmitContext): Emitted {
  const { prefix: c, fps, startFrame } = ctx;
  const zone = zoneSize(ctx.safeZone);
  const kinetic = params.preset === "kinetic";
  const { padX, padY, size, weight, lineHeight, boxHeight, boxTop } = captionType(ctx.canvas, ctx.safeZone, params);
  const box = `top: ${boxTop}px; height: ${boxHeight}px; justify-content: ${params.position !== "center" ? "flex-end" : "center"}`;

  const css: string[] = [
    showKeyframes(`${c}-show`),
    `.${c} { position: absolute; left: 0; top: 0; width: ${ctx.canvas.width}px; height: ${ctx.canvas.height}px; visibility: hidden; animation: ${showWindow(`${c}-show`, startFrame, ctx.durationFrames, fps)} }`,
    `.${c}-q { position: absolute; left: ${ctx.safeZone.left}px; width: ${zone.width}px; ${box}; box-sizing: border-box; padding: ${padY}px ${padX}px; display: flex; flex-direction: column; align-items: center; visibility: hidden }`,
    `.${c}-l { max-height: ${CAPTION_LAYOUT.lines * lineHeight}px; overflow: hidden; width: 100%; text-align: center; font-family: ${ctx.fontFamily}; font-weight: ${weight}; font-size: ${size}px; line-height: ${lineHeight}px; overflow-wrap: anywhere;${params.wrap ? " text-wrap: balance;" : ""} ${OUTLINED_TEXT}${params.voice === "film" && !kinetic ? `; color: ${params.accent}` : ""} }`,
  ];
  if (kinetic) {
    css.push(
      `@keyframes ${c}-pop { 0% { opacity: 0; transform: scale(0.6) } 60% { opacity: 1; transform: scale(1.08) } 100% { opacity: 1; transform: scale(1) } }`,
      `@keyframes ${c}-lit { from { color: ${params.accent} } to { color: ${params.accent} } }`,
      // A popping word is always the rightmost one shown, so it grows to the right, into space no word occupies yet, never over the word before it.
      `.${c}-w { display: inline-block; transform-origin: 0% 60% }`
    );
  } else {
    css.push(`@keyframes ${c}-fade { from { opacity: 0 } to { opacity: 1 } }`);
  }

  const pop = Math.max(1, Math.round(fps * POP_SECONDS));
  const html: string[] = [`<div class="${c}">`];
  params.cues.forEach((cue, i) => {
    const at = startFrame + cue.startFrame;
    const length = cue.endFrame - cue.startFrame;
    const window = showWindow(`${c}-show`, at, length, fps);
    const q = `${c}-q${i}`;
    if (!kinetic) {
      css.push(`.${q} { animation: ${window}, ${animation(`${c}-fade`, at, Math.min(SENTENCE_FADE_FRAMES, length), fps, "ease-out", "both")} }`);
      html.push(`<div class="${c}-q ${q}"><div class="${c}-l">${escapeHtml(cue.text)}</div></div>`);
      return;
    }
    css.push(`.${q} { animation: ${window} }`);
    const words = wordsOf(cue.text);
    // Word k appears on frame floor(k * length / n) of the cue and is the current word until the next one appears.
    const reveal = words.map((_, k) => at + Math.floor((k * length) / words.length));
    const spans = words.map((word, k) => {
      const w = `${q}w${k}`;
      const current = (k + 1 < words.length ? reveal[k + 1] : at + length) - reveal[k];
      const lit = current > 0 ? `, ${animation(`${c}-lit`, reveal[k], current, fps, "linear", "none")}` : "";
      css.push(`.${w} { animation: ${animation(`${c}-pop`, reveal[k], Math.max(1, Math.min(pop, current)), fps, "cubic-bezier(0.2, 1.4, 0.4, 1)", "both")}${lit} }`);
      return `<span class="${c}-w ${w}">${escapeHtml(word)}</span>`;
    });
    html.push(`<div class="${c}-q ${q}"><div class="${c}-l">${spans.join(" ")}</div></div>`);
  });
  html.push("</div>");
  return { css: css.join("\n"), html: html.join("") };
}

export const TIMED_CAPTIONS: CapabilityDefinition<TimedCaptions> = {
  id: "captions.timed",
  version: "1.0.0",
  kind: "captions",
  describe: "Captions from timed cues of text, word by word (kinetic) or a sentence at a time, inside the safe zone.",
  parse,
  captionCues: (params) => params.cues.map((cue) => ({ ...cue })),
  recaption: (params, text, durationFrames) => ({ preset: params.preset, position: params.position, accent: params.accent, ...(params.wrap ? { wrap: params.wrap } : {}), ...(params.voice ? { voice: params.voice } : {}), cues: cuesOfText(text, durationFrames) }),
  retime: (params, cues) => ({ preset: params.preset, position: params.position, accent: params.accent, ...(params.wrap ? { wrap: params.wrap } : {}), ...(params.voice ? { voice: params.voice } : {}), cues: cues.map((c) => ({ start: c.start, end: c.end, text: c.text })) }),
  emit,
};
