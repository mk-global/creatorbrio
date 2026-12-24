/**
 * Measures the advance width of every character the bundled motion graphics
 * fonts hold (#528) and writes `src/lib/video/motion/font-metrics.json`, which
 * the layout breaks lines and fits text with. Run it after changing a font
 * package: `node scripts/motion-font-metrics.mjs`. Development only; the app
 * never runs it.
 *
 * Widths are thousandths of an em, without kerning, in the order of `chars`.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer";

const root = path.resolve(import.meta.dirname, "..");
const FONTS = {
  sans: ["inter", [400, 700, 800]],
  geometric: ["outfit", [400, 600, 800]],
  rounded: ["nunito", [400, 700, 900]],
  condensed: ["oswald", [400, 600, 700]],
  serif: ["playfair-display", [400, 700, 900]],
  elegant: ["cormorant-garamond", [400, 600, 700]],
  mono: ["jetbrains-mono", [400, 700]],
  hand: ["caveat", [400, 700]],
};
const chars = [];
for (let c = 0x20; c <= 0x17f; c++) if (c < 0x7f || c > 0x9f) if (c !== 0xad) chars.push(String.fromCodePoint(c));
for (const c of [0x2013, 0x2014, 0x2018, 0x2019, 0x201a, 0x201c, 0x201d, 0x201e, 0x2022, 0x2026, 0x2032, 0x2033, 0x2039, 0x203a, 0x20ac, 0x20b9, 0x2122, 0x2212]) chars.push(String.fromCodePoint(c));

const browser = await puppeteer.launch({ headless: true });
try {
  const page = await browser.newPage();
  const widths = {};
  for (const [id, [pkg, weights]] of Object.entries(FONTS)) {
    for (const weight of weights) {
      const faces = [];
      for (const subset of ["latin", "latin-ext"]) {
        const bytes = await readFile(path.join(root, "node_modules/@fontsource", pkg, "files", `${pkg}-${subset}-${weight}-normal.woff2`));
        faces.push(bytes.toString("base64"));
      }
      widths[`${id}-${weight}`] = await page.evaluate(
        async (faces, list) => {
          const names = [];
          for (const [i, data] of faces.entries()) {
            const face = new FontFace(`m${Math.random().toString(36).slice(2)}${i}`, `url(data:font/woff2;base64,${data})`);
            await face.load();
            document.fonts.add(face);
            names.push(face.family);
          }
          const ctx = document.createElement("canvas").getContext("2d");
          ctx.font = `1000px ${names.join(",")}, serif`;
          return list.map((c) => Math.round(ctx.measureText(c).width));
        },
        faces,
        chars
      );
    }
  }
  await writeFile(path.join(root, "src/lib/video/motion/font-metrics.json"), `${JSON.stringify({ chars: chars.join(""), widths })}\n`);
} finally {
  await browser.close();
}
