/**
 * When things happen (#528). A design's times become a clip's: its opening and
 * closing keep their pace, and the middle takes what is left, so one graphic
 * serves a three-second and a ten-second place without its entrance dragging.
 */
import type { Ease, MotionDesign } from "./types";

export class TimeMap {
  private readonly intro: number;
  private readonly outro: number;
  private readonly middle: number;

  constructor(private readonly design: Pick<MotionDesign, "duration" | "intro" | "outro">, readonly seconds: number, readonly speed: number) {
    const intro = design.intro / speed;
    const outro = design.outro / speed;
    // A clip too short for both keeps them in proportion.
    const fit = Math.min(1, seconds / Math.max(1e-6, intro + outro));
    this.intro = intro * fit;
    this.outro = outro * fit;
    this.middle = Math.max(0, seconds - this.intro - this.outro);
  }

  /** Where the closing starts, in the design's own time. */
  get closing(): number {
    return this.design.duration - this.design.outro;
  }

  /** The clip's second for a moment of the design. */
  at(time: number): number {
    const { intro, duration } = this.design;
    if (time <= intro && intro > 0) return (time / intro) * this.intro;
    if (time >= this.closing) return this.design.outro > 0 ? this.seconds - ((duration - Math.min(time, duration)) / this.design.outro) * this.outro : this.seconds;
    return this.intro + ((time - intro) / Math.max(1e-6, this.closing - intro)) * this.middle;
  }

  /**
   * A moment of an item that starts `delay` later than its design says. The
   * closing is shared: items leave together, and none is still arriving then.
   */
  later(time: number, delay: number): number {
    return this.at(time >= this.closing ? time : Math.min(time + delay, this.closing));
  }
}

/** A damped spring from 0 to 1, as the points of a CSS `linear()` easing. */
function spring(damping: number, turns: number): string {
  const steps = 32;
  const points = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return i === steps ? 1 : 1 - Math.exp(-damping * t) * Math.cos(2 * Math.PI * turns * t);
  });
  return `linear(${points.map((p) => p.toFixed(4)).join(", ")})`;
}

function bounce(): string {
  const at = (t: number): number => {
    const [n, d] = [7.5625, 2.75];
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) return n * (t - 1.5 / d) ** 2 + 0.75;
    if (t < 2.5 / d) return n * (t - 2.25 / d) ** 2 + 0.9375;
    return n * (t - 2.625 / d) ** 2 + 0.984375;
  };
  return `linear(${Array.from({ length: 33 }, (_, i) => at(i / 32).toFixed(4)).join(", ")})`;
}

const NAMED: Record<Exclude<Ease, readonly number[]>, string> = {
  linear: "linear",
  in: "cubic-bezier(0.5, 0, 0.9, 0.6)",
  out: "cubic-bezier(0.2, 0.7, 0.2, 1)",
  "in-out": "cubic-bezier(0.6, 0, 0.3, 1)",
  "out-strong": "cubic-bezier(0.12, 1, 0.24, 1)",
  "in-strong": "cubic-bezier(0.76, 0, 0.9, 0.2)",
  "in-out-strong": "cubic-bezier(0.83, 0, 0.17, 1)",
  "out-back": "cubic-bezier(0.3, 1.5, 0.5, 1)",
  "in-back": "cubic-bezier(0.5, 0, 0.7, -0.5)",
  spring: spring(6, 1.5),
  "spring-soft": spring(5.5, 0.75),
  bounce: bounce(),
  sine: "cubic-bezier(0.37, 0, 0.63, 1)",
  hold: "steps(1, end)",
};

export const easing = (ease: Ease | undefined, otherwise: Ease = "out"): string => {
  const chosen = ease ?? otherwise;
  return typeof chosen === "string" ? NAMED[chosen] : `cubic-bezier(${chosen.join(", ")})`;
};
