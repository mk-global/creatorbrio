/**
 * A synthetic web font whose glyphs the screen shows but Chromium's native
 * print leaves out of the PDF entirely, text included (#405). It stands in
 * for a fallback font Chromium cannot print, whichever fonts the machine has.
 *
 * How it loses text, measured on Chromium 146 (Skia's PDF backend):
 * - Each glyph's outline lies 20,000 font units (312 em) below its baseline,
 *   and the glyph's TrueType instructions shift it back by the same distance.
 * - The font has a COLR table (for one glyph no character maps to), so Blink
 *   loads it through Skia's Fontations backend, which runs those instructions
 *   whenever hinting is on, as Blink's default font settings have it: the
 *   preview and the PNG export draw every glyph in place.
 * - Skia's PDF backend reads glyphs unhinted, finds each one far outside the
 *   page and drops it before writing it, so the characters are neither drawn
 *   nor in the page's text, while the glyphs of other fonts on the same line
 *   are kept.
 *
 * Every byte is written here: no licensed or installed font is involved.
 */

export const LOST_IN_PRINT_FAMILY = "Lost In Print";

/** The characters the font draws, each as a distinct framed box. */
export const LOST_IN_PRINT_CHARACTERS = "提高效率第一步骤";

const UNITS_PER_EM = 64;
const ASCENT = 56;
const DESCENT = -8;
/** How far below its baseline each outline is stored, in font units. */
const DROP = 20_000;

type Point = [number, number];

/** A frame with a hole and one bar whose height tells the glyphs apart. */
function contours(index: number): Point[][] {
  const bar = 3 + 5 * index;
  return [
    [[6, -6], [6, 51], [58, 51], [58, -6]],
    [[13, 0], [51, 0], [51, 45], [13, 45]],
    [[16, bar], [16, bar + 4], [48, bar + 4], [48, bar]],
  ];
}

/**
 * The glyph program: touch every point on the y axis (in the backward
 * compatible mode Fontations and FreeType run by default, SHPIX moves only
 * touched points), then shift them all up by the control value, which the
 * interpreter has scaled to the size being drawn.
 */
function instructions(points: number): number[] {
  const indices = Array.from({ length: points }, (_, i) => i);
  return [
    0x00, // SVTCA[y]
    0x40, points, ...indices, // NPUSHB the points
    ...indices.map(() => 0x2e), // MDAP[0] each, touching it
    0xb0, points, 0x17, // PUSHB[0] the count, SLOOP
    0x40, points + 1, ...indices, 0, // NPUSHB the points and control value 0
    0x45, // RCVT
    0x38, // SHPIX
  ];
}

class Bytes {
  private readonly parts: number[] = [];
  u8(v: number) { this.parts.push(v & 0xff); return this; }
  u16(v: number) { return this.u8(v >> 8).u8(v); }
  i16(v: number) { return this.u16(v < 0 ? v + 0x10000 : v); }
  u32(v: number) { return this.u16(Math.floor(v / 0x10000)).u16(v % 0x10000); }
  bytes(list: Iterable<number>) { for (const b of list) this.u8(b); return this; }
  get length() { return this.parts.length; }
  done(): Uint8Array { return Uint8Array.from(this.parts); }
}

function simpleGlyph(shape: Point[][], drop: number, program: number[]): { data: Uint8Array; box: number[] } {
  const points = shape.flat().map(([x, y]): Point => [x, y - drop]);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const out = new Bytes().i16(shape.length);
  box.forEach((v) => out.i16(v));
  let end = -1;
  for (const contour of shape) out.u16((end += contour.length));
  out.u16(program.length).bytes(program);
  points.forEach(() => out.u8(0x01)); // on curve, coordinates as 16-bit deltas
  let previous = 0;
  for (const [x] of points) { out.i16(x - previous); previous = x; }
  previous = 0;
  for (const [, y] of points) { out.i16(y - previous); previous = y; }
  return { data: out.done(), box };
}

function cmapTable(codes: number[]): Uint8Array {
  // Format 4 with one segment per character, in code order, then the closing
  // 0xFFFF one.
  const segments = [
    ...codes.map((code, i) => ({ code, glyph: i + 2 })).sort((a, b) => a.code - b.code),
    { code: 0xffff, glyph: 0 },
  ];
  const count = segments.length;
  const search = 2 ** Math.floor(Math.log2(count)) * 2;
  const sub = new Bytes()
    .u16(4).u16(16 + 8 * count).u16(0)
    .u16(count * 2).u16(search).u16(Math.log2(search / 2)).u16(count * 2 - search);
  segments.forEach((s) => sub.u16(s.code));
  sub.u16(0);
  segments.forEach((s) => sub.u16(s.code));
  segments.forEach((s) => sub.u16(s.code === 0xffff ? 1 : (s.glyph - s.code + 0x10000) % 0x10000));
  segments.forEach(() => sub.u16(0));
  return new Bytes().u16(0).u16(1).u16(3).u16(1).u32(12).bytes(sub.done()).done();
}

function nameTable(): Uint8Array {
  const names: [number, string][] = [
    [1, LOST_IN_PRINT_FAMILY],
    [2, "Regular"],
    [4, LOST_IN_PRINT_FAMILY],
    [6, LOST_IN_PRINT_FAMILY.replace(/ /g, "")],
  ];
  const strings = new Bytes();
  const table = new Bytes().u16(0).u16(names.length).u16(6 + 12 * names.length);
  for (const [id, text] of names) {
    table.u16(3).u16(1).u16(0x409).u16(id).u16(text.length * 2).u16(strings.length);
    for (const ch of text) strings.u16(ch.charCodeAt(0));
  }
  return table.bytes(strings.done()).done();
}

function checksum(data: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    sum = (sum + ((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | data[i + 3])) >>> 0;
  }
  return sum;
}

function padded(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(data.length / 4) * 4);
  out.set(data);
  return out;
}

function sfnt(tables: Record<string, Uint8Array>): Uint8Array {
  const tags = Object.keys(tables).sort();
  const count = tags.length;
  const search = 2 ** Math.floor(Math.log2(count)) * 16;
  const header = new Bytes()
    .u32(0x00010000).u16(count).u16(search).u16(Math.log2(search / 16)).u16(count * 16 - search);
  let offset = 12 + 16 * count;
  const bodies: Uint8Array[] = [];
  for (const tag of tags) {
    const body = padded(tables[tag]);
    header.bytes([...tag].map((c) => c.charCodeAt(0))).u32(checksum(body)).u32(offset).u32(tables[tag].length);
    bodies.push(body);
    offset += body.length;
  }
  const font = new Uint8Array(offset);
  font.set(header.done());
  let at = 12 + 16 * count;
  for (const body of bodies) { font.set(body, at); at += body.length; }
  // head.checkSumAdjustment, at offset 8 of the head table.
  const head = 12 + 16 * count + bodies.slice(0, tags.indexOf("head")).reduce((n, b) => n + b.length, 0);
  const adjustment = (0xb1b0afba - checksum(font) + 0x100000000) % 0x100000000;
  new DataView(font.buffer).setUint32(head + 8, adjustment);
  return font;
}

/** The font file: a TrueType font of 2 + LOST_IN_PRINT_CHARACTERS.length glyphs. */
export function lostInPrintFont(): Uint8Array {
  const codes = [...LOST_IN_PRINT_CHARACTERS].map((c) => c.codePointAt(0)!);
  const pointsPerGlyph = contours(0).flat().length;
  const program = instructions(pointsPerGlyph);
  // Glyph 0 is .notdef (empty), glyph 1 the COLR glyph (in place, unhinted),
  // then one glyph per character.
  const glyphs = [
    { data: new Uint8Array(0), box: [0, 0, 0, 0] },
    simpleGlyph(contours(0), 0, []),
    ...codes.map((_, i) => simpleGlyph(contours(i), DROP, program)),
  ];
  const numGlyphs = glyphs.length;
  const glyf = new Bytes();
  const loca = new Bytes();
  for (const g of glyphs) {
    loca.u32(glyf.length);
    glyf.bytes(g.data);
    while (glyf.length % 4) glyf.u8(0);
  }
  loca.u32(glyf.length);
  const drawn = glyphs.slice(1).map((g) => g.box);
  const bounds = [
    Math.min(...drawn.map((b) => b[0])), Math.min(...drawn.map((b) => b[1])),
    Math.max(...drawn.map((b) => b[2])), Math.max(...drawn.map((b) => b[3])),
  ];

  const head = new Bytes()
    .u32(0x00010000).u32(0x00010000).u32(0).u32(0x5f0f3cf5)
    .u16(0x0003).u16(UNITS_PER_EM)
    .u32(0).u32(0).u32(0).u32(0); // created, modified
  bounds.forEach((v) => head.i16(v));
  head.u16(0).u16(8).i16(2).i16(1).i16(0); // macStyle, lowestRecPPEM, direction, long loca, glyf format

  const hhea = new Bytes()
    .u32(0x00010000).i16(ASCENT).i16(DESCENT).i16(0)
    .u16(UNITS_PER_EM).i16(0).i16(0).i16(bounds[2])
    .i16(1).i16(0).i16(0).i16(0).i16(0).i16(0).i16(0).i16(0)
    .u16(numGlyphs);

  const maxp = new Bytes()
    .u32(0x00010000).u16(numGlyphs)
    .u16(pointsPerGlyph).u16(contours(0).length).u16(0).u16(0)
    .u16(2).u16(0).u16(0).u16(0).u16(0) // zones, twilight points, storage, function and instruction defs
    .u16(32).u16(program.length).u16(0).u16(0); // stack, instructions, component elements and depth

  const os2 = new Bytes()
    .u16(4).i16(UNITS_PER_EM).u16(400).u16(5).u16(0) // version, avg width, weight, width, fsType: installable
    .bytes(new Array(20).fill(0)) // sub/superscript sizes and offsets, strikeout
    .i16(0).bytes(new Array(10).fill(0)) // family class, panose
    .u32(0).u32(1 << 27).u32(0).u32(0) // unicode ranges: CJK Unified Ideographs
    .bytes([..."NONE"].map((c) => c.charCodeAt(0)))
    .u16(0x40).u16(Math.min(...codes)).u16(Math.max(...codes))
    .i16(ASCENT).i16(DESCENT).i16(0).u16(ASCENT).u16(-DESCENT)
    .u32(1 << 18).u32(0) // code pages: simplified Chinese
    .i16(0).i16(0).u16(0).u16(0x20).u16(0);

  const hmtx = new Bytes();
  for (const g of glyphs) hmtx.u16(g.data.length ? UNITS_PER_EM : 0).i16(g.box[0]);

  const post = new Bytes().u32(0x00030000).u32(0).i16(0).i16(0).u32(0).u32(0).u32(0).u32(0).u32(0);
  const cvt = new Bytes().i16(DROP);
  const colr = new Bytes().u16(0).u16(1).u32(14).u32(20).u16(1).u16(1).u16(0).u16(1).u16(1).u16(0);
  const cpal = new Bytes().u16(0).u16(1).u16(1).u16(1).u32(14).u16(0).bytes([0x2d, 0x62, 0xc4, 0xff]);

  return sfnt({
    COLR: colr.done(),
    CPAL: cpal.done(),
    "OS/2": os2.done(),
    cmap: cmapTable(codes),
    "cvt ": cvt.done(),
    glyf: glyf.done(),
    head: head.done(),
    hhea: hhea.done(),
    hmtx: hmtx.done(),
    loca: loca.done(),
    maxp: maxp.done(),
    name: nameTable(),
    post: post.done(),
  });
}

/** A `<style>` declaring the font from a `data:` URL, as a slide may. */
export function lostInPrintFontFace(): string {
  const data = Buffer.from(lostInPrintFont()).toString("base64");
  return `<style>@font-face{font-family:'${LOST_IN_PRINT_FAMILY}';src:url(data:font/ttf;base64,${data})}</style>`;
}
