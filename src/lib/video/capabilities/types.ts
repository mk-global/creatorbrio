/**
 * Native graphics capabilities (#144): captions, lower thirds and title cards
 * that a graphics clip names through its `CapabilityCall`.
 *
 * A capability is code, not user markup. It validates its own parameters and
 * emits the CSS and HTML for one clip of the script-free overlay document
 * (ADR decision 3). The overlay document is the only thing the export browser
 * and the preview iframe ever load, so every capability must:
 *   - escape every user string it puts into HTML (`escapeHtml`),
 *   - put only values it validated against a strict pattern into CSS,
 *   - emit no `<script>`, `<link>`, `<meta>`, `<base>`, `<iframe>`, `<object>`,
 *     `<embed>`, `url(...)`, `@import` or `@font-face`, and an `<img>` only for
 *     an address the document gave it (`EmitContext.imageSrc`, #528),
 *   - time every animation from the shared `--t` variable, as
 *     `calc(<seconds>s - var(--t, 0s))` delays, so the export can seek with
 *     `document.getAnimations()` and the preview with the variable alone,
 *   - keep everything it draws inside the safe zone it is given, except a
 *     motion graphic (#528), which can be the whole picture, and a fade (#554).
 */
import type { MotionFontId } from "@/lib/video/motion/fonts";
import type { JsonValue } from "@/types/production";

/** A problem with a capability call's parameters, with a JSON-pointer-like path inside `params`. */
export interface CapabilityIssue {
  path: string;
  message: string;
}

export type ParseResult<P> = { ok: true; value: P } | { ok: false; issues: CapabilityIssue[] };

/** What a capability knows about the clip it is validating or drawing. */
export interface ClipFrame {
  /** The clip's length in timeline frames. */
  durationFrames: number;
  fps: number;
  canvas: { width: number; height: number };
}

/** A rectangle in canvas pixels that platform UI does not cover. */
export interface SafeZone {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** One caption cue in clip-relative frames, `[startFrame, endFrame)`. */
export interface ClipCaptionCue {
  startFrame: number;
  endFrame: number;
  text: string;
}

export interface EmitContext extends ClipFrame {
  /**
   * A class-name prefix unique to this clip in the document, matching
   * `^c[0-9]+$`, which the capability must use for every class and keyframe
   * name it defines so clips never collide.
   */
  prefix: string;
  /** The clip's first timeline frame; animation delays are absolute timeline seconds. */
  startFrame: number;
  safeZone: SafeZone;
  /** The CSS `font-family` value of the bundled font, already safe to emit. */
  fontFamily: string;
  /** Where the document finds a picture of the media registry (#528); undefined when it has none, and the capability then draws its own stand-in. */
  imageSrc?(ref: MediaPicture): string | undefined;
}

/** A picture a graphic shows: an image of the media registry, or one frame of a video (#528). */
export interface MediaPicture {
  mediaId: string;
  /** The source time of the frame, in microseconds; only for a video. */
  frameUs?: number;
}

export interface Emitted {
  /** Rules for `<style>`; selectors and keyframes use only `prefix`. */
  css: string;
  /** Body markup, already escaped. */
  html: string;
}

export interface CapabilityDefinition<P = unknown> {
  /** Matches `CAPABILITY_ID_PATTERN`. */
  id: string;
  /** The exact semver version this definition implements. */
  version: string;
  kind: "captions" | "graphic";
  /** One sentence for agents and the Studio's picker. */
  describe: string;
  /** Validates `params` strictly: unknown fields, wrong types and out-of-range values are issues. */
  parse(params: JsonValue, clip: ClipFrame): ParseResult<P>;
  /** Caption capabilities: the cues the sidecar files carry. */
  captionCues?(params: P): ClipCaptionCue[];
  /**
   * Caption capabilities: the parameters of the same captions showing `text`
   * over `durationFrames` instead, as the compiler shows a scene's lines that
   * may be narrated in place of a clip that still holds one that may not (#345).
   */
  recaption?(params: P, text: string, durationFrames: number): JsonValue;
  /**
   * Caption capabilities: the parameters of the same captions showing exactly
   * these cues (clip-relative frames), as the compiler shows a narrated
   * scene's words at the frames its take says them (#348).
   */
  retime?(params: P, cues: ReadonlyArray<{ start: number; end: number; text: string }>): JsonValue;
  /** The pictures it shows, each once (#528): the compiler checks them and the plan lists their media. */
  pictures?(params: P): MediaPicture[];
  /** The bundled font families it uses beside the overlay's own (#528). */
  fonts?(params: P): MotionFontId[];
  /** The clip's frames, `[fromFrame, toFrame)`, on which nothing under it can be seen (#528), for the usage report. */
  covers?(params: P, clip: ClipFrame): { fromFrame: number; toFrame: number } | null;
  /** The words a graphic writes over the whole picture, which a caption under it need not say again (#595); null when it lies over a part of it or writes none. */
  writesOver?(params: P, clip: ClipFrame): string | null;
  emit(params: P, context: EmitContext): Emitted;
}

/** The capabilities a process knows, looked up by id and exact version. */
export interface CapabilityCatalog {
  get(id: string, version: string): CapabilityDefinition | undefined;
  /** Every definition, for listing and for docs. */
  list(): readonly CapabilityDefinition[];
}
