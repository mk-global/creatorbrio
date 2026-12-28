/**
 * Where film has no picture in it (#581): black, a white-out or one flat
 * colour, with the fade that leads into it and the one that leads out.
 *
 * Every frame is made small and grey, and its contrast is how far the
 * brightest cells are from the darkest, on a scale of 0 to 255. Brightness
 * does not tell a dark scene from black: a face that can be read in the dark
 * can be darker on average than the end of a fade. Contrast does, and it is
 * the same number for black, white and any other flat colour.
 *
 * Black bars that are part of the film are left out first, or a white-out
 * between them would have all the contrast there is. Only a pair of them is
 * taken for bars: one dark side, or dark all round, is how a flat bright thing
 * on a dark ground looks, and that is a picture.
 *
 * What it does not find: a frame of black with a logo, a burned-in subtitle or
 * strong noise in it has contrast, and a fade that never reaches a flat
 * picture for `LEAST_BLANK_US` is film like any other.
 */
import type { SourceRange } from "@/types/production";
import { fileUrl, runTool } from "./tools";

/**
 * The most contrast of a frame without a picture. In four whole episodes of a drama (251,000 frames) the count of blank
 * stretches is the same at every limit from 2 to 16 but for one, a dip through black between two exteriors, which 6 finds
 * and 5 misses. Synthetic black with strong noise reaches 4, and the darkest scene found that can still be read falls
 * to 7 for moments shorter than `LEAST_BLANK_US`.
 */
export const BLANK_CONTRAST = 6;
/** The shortest stretch without a picture that counts: a shorter flash of black or white is the film's own effect. */
export const LEAST_BLANK_US = 200_000;
/** The longest a fade beside such a stretch is followed. */
const FADE_US = 3_000_000;
/** How far ahead a fade is looked for, so one that stands still for a moment is followed on. */
const AHEAD_US = 333_333;
/** A frame is still fading while the one `AHEAD_US` on has more contrast than it, by this share and by this much. */
const GROWS = { share: 1.05, by: 2 } as const;
/** The share of the brightest and of the darkest cells left out of a frame's contrast, so a speck is no picture. */
const SPECK = 0.002;
/** Black at the edges is only taken for bars where at least this share of the frame is left between them: a 9:16 picture in a 16:9 frame leaves 0.32. */
const LEAST_BETWEEN_BARS = 0.3;
/** The most by which two bars may differ, as a share of that side of the frame: one cell of a wide picture's height, two of a tall one's. */
const UNEVEN_BARS = 0.019;
/** Film measured on each side of what is asked about: a whole fade and what it is compared with, so a fade that began outside is known. */
export const AROUND_US = FADE_US + 500_000;
/** Frames measured in each second of film. */
const FILM_RATE = 24;
/**
 * How much further than it was measured a stretch reaches when film is laid out clear of it: two frames. Its edges move by
 * up to about one with where the measured film begins, so film put exactly beside it could be found to touch it again.
 */
const EDGE_US = Math.ceil(2_000_000 / FILM_RATE);
/** How long measuring some film may take: this, and as long as the film lasts. */
const MEASURE_MS = 10_000;
/** How much of the film asked about may be missing at its end, which a preview file can lack a few frames of. */
const MISSING_US = 500_000;

/** How small a frame is made, in cells. */
export interface Grid {
  width: number;
  height: number;
}
export const gridFor = (picture: { width: number; height: number }): Grid => (picture.height > picture.width ? { width: 54, height: 96 } : { width: 96, height: 54 });

/** A rectangle of cells, without its right and bottom edges. */
export interface Cells {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A frame made small and grey, with the cells that are not its picture, as those under a caption. */
export interface GreyFrame {
  cells: Uint8Array;
  skip?: Cells | null;
}

/** How much contrast a frame has, and how bright its middle cell is. */
export interface Look {
  contrast: number;
  level: number;
}

const inside = (c: Cells, x: number, y: number) => x >= c.left && x < c.right && y >= c.top && y < c.bottom;

/** The part of the frames between two black bars that stay throughout, above and below or at the sides; the whole frame where there are none. */
function betweenBars(frames: readonly GreyFrame[], { width, height }: Grid): Cells {
  const rows = new Uint8Array(height);
  const columns = new Uint8Array(width);
  for (const { cells, skip } of frames) {
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i++) {
        if (skip && inside(skip, x, y)) continue;
        if (cells[i] > rows[y]) rows[y] = cells[i];
        if (cells[i] > columns[x]) columns[x] = cells[i];
      }
    }
  }
  const within = (brightest: Uint8Array): [number, number] => {
    const lit = (v: number) => v > BLANK_CONTRAST;
    const first = brightest.findIndex(lit);
    const last = brightest.findLastIndex(lit);
    if (first === -1) return [0, brightest.length];
    // The cells beside a bar are part bar and part picture, so they go with it.
    const [before, after] = [first, brightest.length - 1 - last];
    if (Math.abs(before - after) > Math.round(brightest.length * UNEVEN_BARS) || last + 1 - first < brightest.length * LEAST_BETWEEN_BARS) return [0, brightest.length];
    return [before === 0 ? 0 : first + 1, after === 0 ? brightest.length : last];
  };
  const [top, bottom] = within(rows);
  const [left, right] = within(columns);
  if (bottom - top < height && right - left < width) return { left: 0, top: 0, right: width, bottom: height };
  return { left, top, right, bottom };
}

/** How each of some frames looks, inside the black bars all of them have. One with next to nothing left to look at counts as a picture. */
export function looksOf(frames: readonly GreyFrame[], grid: Grid): Look[] {
  const part = betweenBars(frames, grid);
  const count = new Uint32Array(256);
  return frames.map(({ cells, skip }) => {
    count.fill(0);
    let all = 0;
    for (let y = part.top; y < part.bottom; y++) {
      for (let x = part.left; x < part.right; x++) {
        if (skip && inside(skip, x, y)) continue;
        count[cells[y * grid.width + x]]++;
        all++;
      }
    }
    if (all < cells.length * SPECK * 10) return { contrast: 255, level: 128 };
    const at = (share: number) => {
      let seen = 0;
      for (let v = 0; v < 256; v++) if ((seen += count[v]) > share * all) return v;
      return 255;
    };
    return { contrast: at(1 - SPECK) - at(SPECK), level: at(0.5) };
  });
}

/** A stretch without a picture, in frames, without the last one: the stretch itself, and from where to where film fades into it and out of it. */
export interface BlankStretch {
  from: number;
  to: number;
  blankFrom: number;
  blankTo: number;
  /** How bright it is, 0 to 255. */
  level: number;
}

/** The fewest frames of a stretch without a picture, at `rate` a second. */
export const leastBlank = (rate: number): number => Math.ceil((LEAST_BLANK_US * rate) / 1_000_000 - 1e-6);

/** The stretches without a picture among frames shown `rate` a second. A null is a frame nobody asks about, which ends a stretch as a picture does. */
export function blankStretches(looks: ReadonlyArray<Look | null>, rate: number): BlankStretch[] {
  const frames = (us: number) => Math.max(1, Math.round((us * rate) / 1_000_000));
  const least = leastBlank(rate);
  const blank = (i: number) => (looks[i]?.contrast ?? 255) <= BLANK_CONTRAST;
  /** The last frame that is still fading, from the blank frame `at`; the first frame of a picture after a hard cut is taken with it. */
  const faded = (at: number, way: 1 | -1) => {
    let k = at;
    for (let n = 0; n < frames(FADE_US); n++) {
      const here = looks[k];
      const ahead = looks[Math.max(0, Math.min(looks.length - 1, k + way * frames(AHEAD_US)))];
      if (!here || !ahead || ahead.contrast <= Math.max(here.contrast * GROWS.share, here.contrast + GROWS.by)) break;
      k += way;
    }
    return k;
  };
  const out: BlankStretch[] = [];
  for (let i = 0; i < looks.length; i++) {
    if (!blank(i)) continue;
    let end = i;
    while (blank(end + 1)) end++;
    if (end + 1 - i >= least) out.push({ from: faded(i, -1), to: faded(end, 1) + 1, blankFrom: i, blankTo: end + 1, level: looks[(i + end) >> 1]!.level });
    i = end;
  }
  return out;
}

/** The width and height of the picture a video is made in. */
export interface Canvas {
  width: number;
  height: number;
}

/** Reads a file's picture as small grey frames, each handed over once; `span` in microseconds, the whole file without it. With `canvas`, only the middle of the picture that covers it, which is what a video shows of its film. */
export async function readGrey(file: string, grid: Grid, each: (cells: Uint8Array) => void, options: { span?: Pick<SourceRange, "inUs" | "outUs">; canvas?: Canvas; rate?: number; most: number; timeoutMs: number; signal?: AbortSignal }): Promise<void> {
  const { span, canvas, rate, most, timeoutMs, signal } = options;
  const size = grid.width * grid.height;
  let frame = new Uint8Array(size);
  let filled = 0;
  const seconds = (us: number) => (us / 1_000_000).toFixed(6);
  const shown = canvas ? [`crop=w='min(iw,ih*${canvas.width}/${canvas.height})':h='min(ih,iw*${canvas.height}/${canvas.width})'`] : [];
  await runTool(
    "ffmpeg",
    [
      "-nostdin", "-v", "error",
      ...(span ? ["-ss", seconds(span.inUs), "-t", seconds(span.outUs - span.inUs)] : []),
      "-i", fileUrl(file), "-map", "0:v:0", "-an", "-sn", "-dn",
      "-vf", [...(rate ? [`fps=${rate}`] : []), ...shown, `scale=${grid.width}:${grid.height}:flags=area:out_range=pc`, "format=gray"].join(","),
      "-fps_mode", "passthrough", "-frames:v", String(most), "-f", "rawvideo", "-",
    ],
    {
      timeoutMs,
      signal,
      maxStdout: (most + 1) * size,
      onStdout: (chunk) => {
        for (let at = 0; at < chunk.length; ) {
          const part = chunk.subarray(at, at + size - filled);
          frame.set(part, filled);
          filled += part.length;
          at += part.length;
          if (filled < size) break;
          each(frame);
          frame = new Uint8Array(size);
          filled = 0;
        }
      },
    }
  );
}

/** The stretches without a picture in or beside some film of a file, as a video of this canvas shows it, in microseconds and with their fades. Fails where the film cannot be measured. */
export type FilmMeasurer = (file: string, film: Pick<SourceRange, "inUs" | "outUs">, signal: AbortSignal, canvas: Canvas) => Promise<Array<Pick<SourceRange, "inUs" | "outUs">>>;

export const measureBlank: FilmMeasurer = async (file, film, signal, canvas) => {
  const span = { inUs: Math.max(0, film.inUs - AROUND_US), outUs: film.outUs + AROUND_US };
  const seconds = (span.outUs - span.inUs) / 1_000_000;
  const grid = gridFor(canvas);
  const frames: GreyFrame[] = [];
  await readGrey(file, grid, (cells) => frames.push({ cells }), { span, canvas, rate: FILM_RATE, most: Math.ceil(seconds * FILM_RATE) + 1, timeoutMs: MEASURE_MS + seconds * 1000, signal });
  const at = (frame: number) => span.inUs + Math.round((frame * 1_000_000) / FILM_RATE);
  if (frames.length === 0 || at(frames.length) < film.outUs - MISSING_US) throw new Error("the film ends before what is asked about");
  return blankStretches(looksOf(frames, grid), FILM_RATE).map(({ from, to }) => ({ inUs: at(from), outUs: at(to) }));
};

export const touches = (a: Pick<SourceRange, "inUs" | "outUs">, b: Pick<SourceRange, "inUs" | "outUs">): boolean => a.inUs < b.outUs && b.inUs < a.outUs;

/** A stretch as film laid out from now on keeps clear of it: a little further on each side than it was measured. */
export const keptClear = (stretch: SourceRange): SourceRange => ({ ...stretch, inUs: Math.max(0, stretch.inUs - EDGE_US), outUs: stretch.outUs + EDGE_US });

/** What is left of some film without other stretches of it, in order. */
export function without<T extends Pick<SourceRange, "inUs" | "outUs">>(film: T, stretches: ReadonlyArray<Pick<SourceRange, "inUs" | "outUs">>): T[] {
  const out: T[] = [];
  let from = film.inUs;
  for (const s of stretches.filter((r) => touches(r, film)).sort((a, b) => a.inUs - b.inUs)) {
    if (s.inUs > from) out.push({ ...film, inUs: from, outUs: s.inUs });
    from = Math.max(from, s.outUs);
  }
  if (from < film.outUs) out.push({ ...film, inUs: from });
  return out;
}

/** Measures film on its preview files as a video of one canvas shows it, each piece once, and once more when it could not be measured. */
export class FilmLooks {
  private readonly known = new Map<string, Promise<SourceRange[] | null>>();
  constructor(
    private readonly fileOf: (mediaId: string) => Promise<string | null>,
    private readonly canvas: () => Canvas,
    private readonly signal: AbortSignal,
    private readonly measure: FilmMeasurer = measureBlank
  ) {}

  /** The stretches without a picture that some film shows any of, whole and with their fades; null when it could not be measured. */
  blankIn(film: SourceRange): Promise<SourceRange[] | null> {
    const key = `${film.mediaId}:${film.inUs}:${film.outUs}`;
    const known = this.known.get(key);
    if (known) return known;
    const measuring = this.read(film);
    this.known.set(key, measuring);
    return measuring;
  }

  private async read(film: SourceRange): Promise<SourceRange[] | null> {
    for (let tries = 0; tries < 2 && !this.signal.aborted; tries++) {
      try {
        const file = await this.fileOf(film.mediaId);
        if (file !== null) return (await this.measure(file, film, this.signal, this.canvas())).filter((r) => touches(r, film)).map(({ inUs, outUs }) => ({ mediaId: film.mediaId, inUs, outUs }));
      } catch {
        // Tried once more, then said to be unmeasured by whoever asked.
      }
    }
    return null;
  }
}
