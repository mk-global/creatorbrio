/**
 * Reads the code printed at the top of a sheet of pictures (#529) from its
 * pixels, as Claude has to, so a stand-in for Claude proves it was given the
 * sheets rather than being told what is on them. Plain JavaScript, because the
 * stand-in CLI of the browser tests loads it too.
 */
import sharp from "sharp";

const SIGNS = "ACDEFHJKMNPRTVWXY34679";
const BOX = { left: 0, top: 0, width: 130, height: 26 };
const grey = (image) => image.greyscale().raw().toBuffer();
const drawn = new Map();
const lettered = (text) => {
  if (!drawn.has(text)) {
    const svg = `<svg width="400" height="26"><text x="2" y="19" font-family="Helvetica, Arial, sans-serif" font-size="17" fill="#111">${text}</text></svg>`;
    drawn.set(text, sharp({ create: { width: 400, height: 26, channels: 3, background: "#ffffff" } }).composite([{ input: Buffer.from(svg) }]).png().toBuffer().then((png) => grey(sharp(png).extract(BOX))));
  }
  return drawn.get(text);
};
const edge = (pixels) => {
  for (let x = BOX.width - 1; x >= 0; x--) for (let y = 0; y < BOX.height; y++) if (pixels[y * BOX.width + x] < 200) return x;
  return 0;
};

/** @param {Buffer} bytes a sheet @returns {Promise<string>} its four signs */
export async function codeOn(bytes) {
  const seen = await grey(sharp(bytes).extract({ ...BOX, left: 10, top: 5 }));
  let text = "Sheet ";
  for (let i = 0; i < 4; i++) {
    const from = edge(await lettered(text));
    const tried = await Promise.all(
      [...SIGNS].map(async (sign) => {
        const pixels = await lettered(text + sign);
        // Up to where the widest sign would end, so ink a narrow one does not explain counts against it.
        let off = 0;
        for (let x = from + 1; x <= Math.min(BOX.width - 1, edge(pixels) + 1); x++) for (let y = 0; y < BOX.height; y++) off += (pixels[y * BOX.width + x] - seen[y * BOX.width + x]) ** 2;
        return { sign, off: off / (edge(pixels) + 1 - from) };
      })
    );
    text += tried.sort((a, b) => a.off - b.off)[0].sign;
  }
  return text.slice(6);
}
