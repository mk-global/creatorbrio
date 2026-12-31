/**
 * One reading of a whole reference video on this computer (#608), before
 * anybody is asked about it: a picture for every second, every change of
 * picture that is more than a bare cut as a strip of close pictures, and the
 * rhythm of its cuts. The file is decoded once, nothing is written, and only
 * the pictures of the sheets being filled are held, however long the video is.
 */
import { drawnSheet, eachPicture, fittedSize, lookEveryForAll, LOOK, type ReferenceFile, type Sheet } from "./reference";
import type { SheetCell } from "./document";
import type { FilmRhythm } from "./reference-types";

/** Pictures a second the video is read at: enough to tell a cut from a change that takes a few frames. */
const READ_RATE = 24;
const BOX = { w: 316, h: 316 } as const;
/** A strip: pictures across, their size, and how many strips go on a sheet. */
const STRIP = { pictures: 8, box: { w: 232, h: 232 }, onSheet: 10 } as const;
/** The coarse grey picture movement is measured on. */
const GRID = { w: 32, h: 18 } as const;
/** Frames looked back over for a change of picture that is no cut, and the pictures kept either side of one. */
const SPAN = 14;
const MARGIN = 4;
/** Of 255: how different the picture must be after a change, and how much one frame must bring to be a cut. */
const CHANGED = 26;
const CUT = 14;
/** A cut is bare when the frames beside it move less than this share of it. */
const BARE = 0.22;

export interface FilmPart {
  /** Seconds of the video. */
  from: number;
  until: number;
  /** A picture for every so many seconds, in order. */
  sheets: Sheet[];
  /** Changes of picture that are no bare cuts, one in each row. */
  strips: Sheet[];
  /** How many strips there are. */
  changes: number;
}
export interface FilmPass {
  parts: FilmPart[];
  every: number;
  /** The second the pictures reach: a file that was cut short ends before the length it states. */
  until: number;
  rhythm: FilmRhythm;
}

interface Frame {
  at: number;
  grid: Uint8Array;
  picture: Buffer;
}
export interface Change {
  /** Seconds of the video: the last picture before it, and the first after it. */
  from: number;
  to: number;
}

/** Tells cuts and longer changes of picture from the frames as they come. Exported for tests. */
export class ChangeFinder {
  readonly cuts: number[] = [];
  readonly changes: Change[] = [];
  private readonly held: { at: number; grid: Uint8Array; step: number }[] = [];
  private busyUntil = -1;

  /** Whether the change that just ended is over, so that its pictures can be taken. */
  add(at: number, grid: Uint8Array): Change | null {
    const last = this.held.at(-1);
    this.held.push({ at, grid, step: last ? difference(last.grid, grid) : 0 });
    if (this.held.length > SPAN + 2 * MARGIN + 1) this.held.shift();
    if (this.held.length < SPAN + 2 * MARGIN + 1) return null;
    // Judged once the frames after it are known: `MARGIN` frames of either side stand outside it.
    const inside = this.held.slice(MARGIN, -MARGIN);
    if (inside[0].at <= this.busyUntil) return null;
    const steps = inside.map((f) => f.step);
    const total = steps.reduce((a, b) => a + b, 0);
    const peak = steps.indexOf(Math.max(...steps));
    const middle = steps.length >> 1;
    // The strongest frame is taken when it stands in the middle, so each change is judged once.
    if (peak !== middle || steps[peak] < 3) return null;
    const before = inside[0].grid;
    const after = inside.at(-1)!.grid;
    const beside = Math.max(steps[peak - 1] ?? 0, steps[peak - 2] ?? 0, steps[peak + 1] ?? 0, steps[peak + 2] ?? 0);
    if (steps[peak] >= CUT) {
      this.cuts.push(inside[peak].at);
      if (beside < BARE * steps[peak]) return null;
    }
    if (difference(before, after) < CHANGED || total < CHANGED) return null;
    // It begins and ends where the movement around its strongest frame falls away.
    const low = Math.max(1, steps[peak] * 0.12);
    let a = peak;
    let b = peak;
    while (a > 0 && (steps[a - 1] > low || (steps[a - 2] ?? 0) > low)) a--;
    while (b < steps.length - 1 && (steps[b + 1] > low || (steps[b + 2] ?? 0) > low)) b++;
    if (b - a < 2) return null;
    this.busyUntil = inside[b].at;
    const change = { from: this.held[MARGIN + a - 1].at, to: inside[b].at };
    this.changes.push(change);
    return change;
  }
}

function difference(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

/** A picture brought down to the grid, in grey. */
export function gridOf(picture: Buffer, { width, height }: { width: number; height: number }): Uint8Array {
  const grid = new Uint8Array(GRID.w * GRID.h);
  for (let y = 0; y < GRID.h; y++) {
    const [top, bottom] = [Math.floor((y * height) / GRID.h), Math.max(Math.floor((y * height) / GRID.h) + 1, Math.floor(((y + 1) * height) / GRID.h))];
    for (let x = 0; x < GRID.w; x++) {
      const [left, right] = [Math.floor((x * width) / GRID.w), Math.max(Math.floor((x * width) / GRID.w) + 1, Math.floor(((x + 1) * width) / GRID.w))];
      let sum = 0;
      let count = 0;
      // Every other row and column is enough for a mean.
      for (let py = top; py < bottom; py += 2) for (let px = left; px < right; px += 2, count++) {
        const i = (py * width + px) * 3;
        sum += 2 * picture[i] + 5 * picture[i + 1] + picture[i + 2];
      }
      grid[y * GRID.w + x] = sum / (8 * count);
    }
  }
  return grid;
}

/** Seconds as they are printed over a picture: hundredths, so that a strip's own pictures are told apart. */
const stamp = (s: number, places: number) => `${s.toFixed(places)} s`;

export async function readThrough(file: ReferenceFile, partSheets: number, signal: AbortSignal): Promise<FilmPass> {
  const every = lookEveryForAll(file.durationUs);
  const own = file.video.frameRate ? file.video.frameRate.num / file.video.frameRate.den : READ_RATE;
  const rate = Math.min(own, READ_RATE);
  const size = fittedSize(file, BOX);
  const small = fittedSize(file, STRIP.box);
  const each = partSheets * LOOK.onSheet * every;
  const finder = new ChangeFinder();
  const recent: Frame[] = [];
  const parts: { cells: Drawing; rows: Drawing; changes: number }[] = [];
  const partAt = (at: number) => {
    const i = Math.floor(at / each + 1e-6);
    if (!parts[i]) {
      parts[i] = { cells: drawing(LOOK.onSheet, size), rows: drawing(STRIP.onSheet * STRIP.pictures, size, small), changes: 0 };
      // Nothing more is coming for the parts before it; a change that began just before this one still is.
      parts[i - 1]?.cells.draw();
      parts[i - 2]?.rows.draw();
    }
    return parts[i];
  };
  let count = 0;
  let taken = 0;
  await eachPicture(file, { fromUs: 0, rate, count: Math.max(1, Math.ceil((file.durationUs / 1e6) * rate)), ...size, timeoutMs: 60 * 60_000, signal, whole: true }, (picture) => {
    const at = count++ / rate;
    if (at + 1e-6 >= taken * every) {
      partAt(at).cells.add([{ label: stamp(taken * every, 1), picture, raw: true }]);
      taken++;
    }
    const grid = gridOf(picture, size);
    recent.push({ at, grid, picture });
    if (recent.length > SPAN + 3 * MARGIN) recent.shift();
    const change = finder.add(at, grid);
    if (!change) return;
    const from = change.from - MARGIN / 2 / rate;
    const to = change.to + MARGIN / 2 / rate;
    const row = Array.from({ length: STRIP.pictures }, (_, i) => {
      const t = from + ((to - from) * i) / (STRIP.pictures - 1);
      return recent.reduce((best, f) => (Math.abs(f.at - t) < Math.abs(best.at - t) ? f : best));
    });
    const part = partAt(change.from);
    part.changes++;
    part.rows.add(row.map((f) => ({ label: stamp(f.at, 2), picture: f.picture, raw: true })));
  });
  const until = Math.min(file.durationUs / 1e6, taken * every);
  return {
    every,
    until,
    rhythm: rhythmOf(finder, count / rate),
    parts: await Promise.all(
      Array.from(parts, async (part, i) => ({
        from: i * each,
        until: Math.min(until, (i + 1) * each),
        sheets: (await part?.cells.all()) ?? [],
        strips: (await part?.rows.all()) ?? [],
        changes: part?.changes ?? 0,
      }))
    ),
  };
}

interface Drawing {
  add(cells: SheetCell[]): void;
  /** Draws what is held, though its sheet is not full. */
  draw(): void;
  all(): Promise<Sheet[]>;
}
/** Sheets drawn as soon as each is full, so that the pictures of a long video are never held together. */
function drawing(each: number, size: { width: number; height: number }, small?: { width: number; height: number }): Drawing {
  const sheets: Promise<Sheet>[] = [];
  let held: SheetCell[] = [];
  const draw = () => {
    if (held.length === 0) return;
    const sheet = drawnSheet(held, size, small && { ...small, columns: STRIP.pictures });
    // Told by `all`; when the reading fails first, nobody asks for it.
    sheet.catch(() => undefined);
    sheets.push(sheet);
    held = [];
  };
  return {
    add: (cells) => {
      held.push(...cells);
      if (held.length >= each) draw();
    },
    draw,
    all: () => (draw(), Promise.all(sheets)),
  };
}

/** How the video is cut, as far as pictures tell. */
function rhythmOf({ cuts, changes }: ChangeFinder, seconds: number): FilmRhythm {
  const all = [...new Set([0, ...cuts, ...changes.map((c) => c.from), seconds].map((t) => Math.round(t * 10) / 10))].sort((a, b) => a - b);
  const shots = all.slice(1).map((t, i) => t - all[i]).filter((s) => s >= 0.2).sort((a, b) => a - b);
  const share = (q: number) => Math.round((shots[Math.min(shots.length - 1, Math.floor(q * shots.length))] ?? seconds) * 10) / 10;
  return { seconds: Math.round(seconds), shots: shots.length, medianShot: share(0.5), shortShot: share(0.1), longShot: share(0.9), changes: changes.length };
}

// -- one technique, close --------------------------------------------------------------

/** Pictures on the one sheet a technique is studied from, and how often a stretch is read to choose them. */
const CLOSE = { pictures: 36, rate: 24 } as const;

/**
 * One technique on one sheet: pictures taken close together where something
 * moves and far apart where nothing does, each with its time from the start.
 */
export async function closeSheet(file: ReferenceFile, range: { startUs: number; endUs: number }, signal: AbortSignal): Promise<Sheet> {
  const seconds = (range.endUs - range.startUs) / 1e6;
  const own = file.video.frameRate ? file.video.frameRate.num / file.video.frameRate.den : CLOSE.rate;
  const rate = Math.min(own, CLOSE.rate);
  const size = fittedSize(file, BOX);
  const cells: SheetCell[] = [];
  const steps: number[] = [];
  let before: Uint8Array | null = null;
  await eachPicture(file, { fromUs: range.startUs, rate, count: Math.max(1, Math.ceil(seconds * rate - 1e-6)), ...size, timeoutMs: 120_000, signal }, (picture) => {
    const grid = gridOf(picture, size);
    steps.push(before ? difference(before, grid) : 0);
    before = grid;
    cells.push({ label: stamp(cells.length / rate, 2), picture, raw: true });
  });
  return drawnSheet(chosenByMovement(steps, CLOSE.pictures).map((i) => cells[i]), size);
}

/** Which pictures to show of a stretch, given how much each differs from the one before: half of them for the movement, half at even times. Exported for tests. */
export function chosenByMovement(steps: readonly number[], count: number): number[] {
  if (steps.length <= count) return [...steps.keys()];
  // A hard cut would take every picture for itself: what one frame brings is bounded.
  const sorted = [...steps].sort((a, b) => a - b);
  const most = Math.max(0.5, 3 * sorted[Math.floor(sorted.length * 0.8)]);
  const moved = steps.map((s) => Math.min(s, most));
  const total = moved.reduce((a, b) => a + b, 0) || 1;
  const weight = moved.map((s) => s / total + 1 / steps.length);
  const chosen = new Set<number>([0, steps.length - 1]);
  let sum = 0;
  weight.forEach((w, i) => {
    const slot = Math.floor((sum / 2) * (count - 1));
    sum += w;
    if (Math.floor((sum / 2) * (count - 1)) > slot && chosen.size < count) chosen.add(i);
  });
  return [...chosen].sort((a, b) => a - b);
}
