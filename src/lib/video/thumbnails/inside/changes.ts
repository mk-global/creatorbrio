/**
 * When the screen of a video shows something new (#613), told from coarse
 * grids of its frames as they come. A cut is new at once, also a brief one. A
 * card that appears beside a presenter is new because it stays where it is,
 * however small; the presenter's own movement is not, or only now and then.
 * A return to a picture that was just shown is that picture again. Pure.
 */

/** Cells along the longer side of the picture. */
const LONG = 32;
/** Of 255: how much a cell must change to count, and how little to be at rest. */
const CHANGED = 24;
const REST = 9;
/** Shares of the picture: a cut, a part that is new and stays, and a picture that has settled. */
const CUT = 0.25;
const PART = 0.018;
const SETTLED = 0.05;
/** Seconds a change may take to settle, and between two pictures of what moves by itself. */
const PATIENCE = 0.6;
const APART = 1.5;
/** At most this many pictures in so many seconds: a camera that is carried about would else be a cut with every step. */
const RUSH = { pictures: 3, seconds: 2 };
/** Pictures looked back over for a return. */
const REMEMBERED = 8;

export interface Size {
  width: number;
  height: number;
}
export const gridSize = ({ width, height }: Size): Size => (width >= height ? { width: LONG, height: Math.max(4, Math.round((LONG * height) / width)) } : { width: Math.max(4, Math.round((LONG * width) / height)), height: LONG });

/** The mean colour of each cell of a raw RGB picture. */
export function gridOf(picture: Buffer, { width, height }: Size): Uint8Array {
  const { width: w, height: h } = gridSize({ width, height });
  const grid = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const [top, bottom] = [Math.floor((y * height) / h), Math.floor(((y + 1) * height) / h)];
    for (let x = 0; x < w; x++) {
      const [left, right] = [Math.floor((x * width) / w), Math.floor(((x + 1) * width) / w)];
      const sum = [0, 0, 0];
      let count = 0;
      // Every other row and column is enough for a mean.
      for (let py = top; py < bottom; py += 2) for (let px = left; px < right; px += 2, count++) for (let c = 0; c < 3; c++) sum[c] += picture[(py * width + px) * 3 + c];
      for (let c = 0; c < 3; c++) grid[(y * w + x) * 3 + c] = sum[c] / Math.max(1, count);
    }
  }
  return grid;
}

/** Whether a cell differs by more than `by`. */
const differs = (a: Uint8Array, b: Uint8Array, cell: number, by: number): boolean => Math.abs(a[cell] - b[cell]) > by || Math.abs(a[cell + 1] - b[cell + 1]) > by || Math.abs(a[cell + 2] - b[cell + 2]) > by;
function share(length: number, is: (cell: number) => boolean): number {
  let n = 0;
  for (let cell = 0; cell < length; cell += 3) if (is(cell)) n++;
  return (n * 3) / length;
}

/** One picture that is worth looking at, and when it was on screen. */
export interface Stretch {
  /** Which kept picture: a new number, or that of one shown before. */
  picture: number;
  from: number;
  until: number;
}

export class ScreenChanges<P> {
  readonly stretches: Stretch[] = [];
  private readonly kept: { picture: number; grid: Uint8Array }[] = [];
  private now: { picture: number; grid: Uint8Array } | null = null;
  private last: { at: number; grid: Uint8Array } | null = null;
  private pending: { since: number; cut: boolean; frame: { at: number; grid: Uint8Array; picture: P } } | null = null;
  /** When the last ones were taken. */
  private taken: number[] = [];
  private count = 0;

  /** `keep` is given each new picture with its number and time; `gap` is the least time between two, for a very long video. */
  constructor(private readonly keep: (picture: P, number: number, at: number) => void, private readonly gap = 0) {}

  add(at: number, grid: Uint8Array, picture: P): void {
    const before = this.last;
    this.last = { at, grid };
    const moved = before ? share(grid.length, (c) => differs(grid, before.grid, c, CHANGED)) : 1;
    const cut = moved >= CUT;
    // A picture that is cut away before it settled was shown all the same.
    if (this.pending && cut && this.pending.cut && this.free(this.pending.frame.at, this.gap)) this.commit();
    // A smaller change is only noticed once it stays: it began with the picture before.
    let since = at;
    if (this.now && !this.pending) {
      const { grid: known } = this.now;
      const changed = share(grid.length, (c) => differs(grid, known, c, CHANGED));
      const stays = before ? share(grid.length, (c) => differs(grid, known, c, CHANGED) && !differs(grid, before.grid, c, REST)) : 0;
      if (changed < CUT && stays < PART) return;
      if (stays >= PART) since = before!.at;
    }
    this.pending = { since: this.pending?.since ?? since, cut: cut || (this.pending?.cut ?? false), frame: { at, grid, picture } };
    if (!this.free(at, this.pending.cut ? this.gap : Math.max(APART, this.gap))) {
      // Still too soon after the last one; what has gone again by then was the presenter moving.
      if (!this.pending.cut) this.pending = null;
      return;
    }
    if (share(grid.length, (c) => before !== null && differs(grid, before.grid, c, REST)) < SETTLED || at - this.pending.since >= PATIENCE) this.commit();
  }

  private free(at: number, gap: number): boolean {
    return at - (this.taken.at(-1) ?? -Infinity) >= gap && at - (this.taken.at(-RUSH.pictures) ?? -Infinity) >= RUSH.seconds;
  }

  /** Ends at the video's last second. */
  end(until: number): Stretch[] {
    if (this.pending) this.commit();
    const last = this.stretches.at(-1);
    if (last) last.until = Math.max(last.until, until);
    return this.stretches;
  }

  private commit(): void {
    const { since, frame } = this.pending!;
    this.pending = null;
    this.taken = [...this.taken.slice(-RUSH.pictures), frame.at];
    const there = this.kept.find((k) => share(frame.grid.length, (c) => differs(frame.grid, k.grid, c, CHANGED)) < PART);
    const last = this.stretches.at(-1);
    if (last) last.until = since;
    if (there) this.now = there;
    else {
      this.now = { picture: this.count++, grid: frame.grid };
      this.kept.push(this.now);
      if (this.kept.length > REMEMBERED) this.kept.shift();
      this.keep(frame.picture, this.now.picture, frame.at);
    }
    if (last?.picture === this.now.picture) last.until = frame.at;
    else this.stretches.push({ picture: this.now.picture, from: since, until: frame.at });
  }
}
