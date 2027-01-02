/** Carousels with their slides, the templates made from them, and style presets. Their stores are `carousels.ts`, `templates.ts` and `style-presets.ts`. */
import { brandIdOf, getDefaultBrandId } from "@/lib/brand";
import { changeCarousel, createCarousel, getCarousel, listCarousels, replaceSlideHtml } from "@/lib/carousels";
import { Reading, ToolRefusal, isRecord, type Fields } from "@/lib/claude-session/read";
import { exportAllSlides } from "@/lib/export-slides";
import { FORMATS, formatAllowsSize, formatOf, PROJECT_FORMATS, sizePixels, sizeRefusal, slideLimitOf, type ProjectFormat } from "@/lib/formats";
import { isGenerating } from "@/lib/generation-status";
import { listPresets } from "@/lib/style-presets";
import { isUpload } from "@/lib/upload-files";
import { getTemplate, listTemplates } from "@/lib/templates";
import { generateId } from "@/lib/utils";
import { DIMENSIONS, type AspectRatio, type Carousel, type Slide } from "@/types/carousel";
import { shown } from "../drawing";
import { versionOf } from "../history";
import { stampOf } from "../stamps";
import { item, Stale, type KindOf, type LookOptions, type Savable } from "../types";

const SIZES = Object.keys(DIMENSIONS) as AspectRatio[];
const MAX_HTML = 200_000;

type SlideContent = Pick<Slide, "id" | "html" | "notes">;
interface Content {
  name: string;
  format: ProjectFormat;
  size: AspectRatio;
  caption: string;
  hashtags: string[];
  slides: SlideContent[];
}

const contentOf = (c: Carousel): Content => ({ name: c.name, format: formatOf(c), size: c.aspectRatio, caption: c.caption ?? "", hashtags: c.hashtags ?? [], slides: c.slides.map(({ id, html, notes }) => ({ id, html, notes })) });
/** What is written on slides, without markup, for finding them. */
const wordsOn = (slides: ReadonlyArray<Pick<Slide, "html" | "notes">>): string => slides.map((s) => `${s.notes} ${s.html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]*>/g, " ")}`).join(" ").replace(/\s+/g, " ");

function slideHtml(r: Reading, v: unknown, where: string): string {
  if (typeof v !== "string" || v.trim() === "" || v.length > MAX_HTML) r.problem(where, `must be HTML of at most ${MAX_HTML} characters`);
  else if (/<(script|html|head|body)\b|<!doctype/i.test(v)) r.problem(where, "is what goes inside the page's body: no script, html, head, body or doctype");
  else return v;
  return "";
}

const save: Savable<Content> = {
  guide: async () => `{ "name": "...", "format": ${PROJECT_FORMATS.map((f) => `"${f}"`).join(" | ")}, "size": "4:5" | "1:1" | "9:16", "slides": [ { "html": "...", "notes": "what this slide is for" } ], "caption": "...", "hashtags": ["..."] }
- format and size are chosen when it is made; ${PROJECT_FORMATS.map((f) => `${FORMATS[f].name}: ${FORMATS[f].sizes.join(", ")}, at most ${FORMATS[f].maxSlides}`).join("; ")}. ${SIZES.map((s) => `${s} is ${sizePixels(s)} pixels`).join(", ")}.
- A slide's html is what goes inside the page's body, drawn at exactly the size above: inline styles or a <style>, no script, nothing loaded from elsewhere. Any Google Font is loaded by naming it in font-family. Pictures are "/uploads/....png" addresses: open a picture to get its address, and save a picture first when it is not one yet.
- To change one, give only what changes. "slides" is then the whole order: { "id": "..." } keeps a slide as it is, { "id": "...", "html": "..." } changes it, { "html": "..." } is a new one, and one that is not named is taken out.
- A carousel always belongs to a brand: the one that is named, or the person's default one.`,
  async state(_desk, id) {
    const c = await getCarousel(id);
    return c && !c.isTemplate ? { version: versionOf(contentOf(c)), name: c.name, brandId: brandIdOf(c, await getDefaultBrandId()), content: contentOf(c) } : null;
  },
  async complete(_desk, given: Fields, now) {
    const r = new Reading();
    const o = r.object(given, "content", ["name", "format", "size", "slides", "caption", "hashtags"]);
    const was = now?.content;
    const name = o.name === undefined && was ? was.name : r.text(o, "name", "content", 200);
    const asked = r.oneOf(o, "format", "content", PROJECT_FORMATS);
    const format = was?.format ?? asked ?? "instagram-carousel";
    if (was && asked && asked !== was.format) r.problem("content.format", "cannot change; make another carousel");
    const size = r.oneOf(o, "size", "content", SIZES) ?? was?.size ?? FORMATS[format].defaultSize;
    if (!formatAllowsSize(format, size)) r.problem("content.size", `is refused: ${sizeRefusal(format)}`);
    const caption = o.caption === undefined ? (was?.caption ?? "") : o.caption === "" ? "" : r.text(o, "caption", "content", 5_000);
    const hashtags = o.hashtags === undefined ? (was?.hashtags ?? []) : r.list(o, "hashtags", "content", 60).filter((h): h is string => typeof h === "string" && h.trim() !== "").map((h) => h.trim().slice(0, 100));
    const limit = slideLimitOf({ format });
    const old = new Map(was?.slides.map((s) => [s.id, s]));
    if (Array.isArray(o.slides) && o.slides.length > limit) r.problem("content.slides", `are too many: ${FORMATS[format].name} has at most ${limit}`);
    const slides = o.slides === undefined && was ? was.slides : r.list(o, "slides", "content", limit).map((v, i): SlideContent => {
      const where = `slides[${i}]`;
      const s = r.object(v, where, ["id", "html", "notes"]);
      const kept = typeof s.id === "string" ? old.get(s.id) : undefined;
      if (s.id !== undefined && !kept) r.problem(`${where}.id`, "is not a slide of this carousel; leave it out for a new one");
      if (kept) old.delete(kept.id);
      return { id: kept?.id ?? generateId(), html: s.html === undefined && kept ? kept.html : slideHtml(r, s.html, `${where}.html`), notes: typeof s.notes === "string" ? s.notes.slice(0, 2_000) : (kept?.notes ?? "") };
    });
    if (slides.length === 0) r.problem("content.slides", "must have at least one slide");
    // Of what is written now; a picture that an older slide lost is no reason to refuse another one.
    const written = slides.filter((s) => was?.slides.find((w) => w.id === s.id)?.html !== s.html);
    for (const address of new Set(written.flatMap((s) => [...s.html.matchAll(/["'(=]\s*(\/uploads\/[\w./-]+)/g)].map((m) => m[1])))) if (!(await isUpload(address))) r.problem(address, "is not there; open or save a picture to get its address");
    r.done();
    return { name, format, size, caption, hashtags, slides };
  },
  async write(_desk, id, content, { expected, brandId }) {
    if (id !== null && isGenerating(id)) throw new ToolRefusal("Nothing was saved. The app is designing this carousel just now; wait until it is done.");
    const own = id ?? (await createCarousel(content.name, content.size, brandId ?? undefined, content.format)).id;
    const done = await changeCarousel(own, (c) => {
      if (id !== null && versionOf(contentOf(c)) !== expected) throw new Stale();
      const old = new Map(c.slides.map((s) => [s.id, s]));
      c.slides = content.slides.map((s, order) => {
        const slide: Slide = old.get(s.id) ?? { id: s.id, html: s.html, previousVersions: [], order, notes: s.notes };
        replaceSlideHtml(slide, s.html);
        return Object.assign(slide, { order, notes: s.notes });
      });
      Object.assign(c, { name: content.name, aspectRatio: content.size, ...(content.caption || c.caption !== undefined ? { caption: content.caption } : {}), ...(content.hashtags.length > 0 || c.hashtags ? { hashtags: content.hashtags } : {}) });
      return true;
    });
    if (!done) throw new Stale();
    return own;
  },
};

/** The slides that were asked for by number, or all of them. */
async function drawn(slides: ReadonlyArray<Pick<Slide, "html">>, size: AspectRatio, { at }: LookOptions, signal: AbortSignal) {
  const wanted = at.length === 0 ? slides.map((_, i) => i) : [...new Set(at.map((n) => Number(n) - 1))];
  if (!wanted.every((i) => slides[i])) throw new ToolRefusal(`It has slides 1 to ${slides.length}; name them by number.`);
  const files = await exportAllSlides(wanted.map((i, order) => ({ id: String(i), html: slides[i].html, previousVersions: [], order, notes: "" })), size, { signal });
  return shown(files.map(({ buffer }, k) => ({ label: `Slide ${wanted[k] + 1}`, bytes: buffer })));
}

const slidesInWords = (slides: ReadonlyArray<Pick<Slide, "id" | "html" | "notes">>): string => slides.map((s, i) => `--- slide ${i + 1}, id ${s.id}${s.notes ? `, for: ${s.notes}` : ""}\n${s.html}`).join("\n\n");

export const carousels: KindOf = {
  kind: "carousel",
  what: "Designed slides: Instagram carousels, LinkedIn documents and Reel covers.",
  stamp: () => stampOf("carousels.json", "brands.json"),
  async items() {
    const fallback = await getDefaultBrandId();
    return (await listCarousels()).map((c) => item("carousel", c.id, { name: c.name, note: `${FORMATS[formatOf(c)].name}, ${c.slides.length} ${c.slides.length === 1 ? "slide" : "slides"}. ${c.caption ?? ""}`, text: `${c.tags.join(" ")} ${wordsOn(c.slides)}`, brandId: brandIdOf(c, fallback), at: c.updatedAt }));
  },
  async open(_desk, id) {
    const c = await getCarousel(id);
    if (!c) return null;
    const pictures = [...(c.referenceImages ?? []).map((i) => `reference picture "${i.name}": ${i.url}`), ...(c.assets ?? []).map((a) => `picture made for it: ${a.url}`)];
    return { name: c.name, text: [`format: ${formatOf(c)}, size: ${c.aspectRatio}`, `caption: ${c.caption ?? ""}`, `hashtags: ${(c.hashtags ?? []).join(" ")}`, ...pictures, ...(c.research?.confirmed ? [`researched: ${c.research.confirmed.topic}`] : []), "", slidesInWords(c.slides)].join("\n") };
  },
  async look(desk, id, options) {
    const c = await getCarousel(id);
    return c && drawn(c.slides, c.aspectRatio, options, desk.signal);
  },
  draw: (desk, content, options) => drawn((content as Content).slides, (content as Content).size, options, desk.signal),
  save,
};

export const slideTemplates: KindOf = {
  kind: "slide_template",
  what: "Carousels kept to begin others from.",
  stamp: () => stampOf("templates.json", "brands.json"),
  async items() {
    const fallback = await getDefaultBrandId();
    return (await listTemplates()).map((t) => item("slide_template", t.id, { name: t.name, note: `${t.description} ${t.slides.length} slides, ${t.aspectRatio}`, text: `${t.tags.join(" ")} ${wordsOn(t.slides)}`, brandId: brandIdOf(t, fallback), at: t.createdAt }));
  },
  async open(_desk, id) {
    const t = await getTemplate(id);
    return t && { name: t.name, text: `format: ${formatOf(t)}, size: ${t.aspectRatio}\n${t.description}\n\n${slidesInWords(t.slides)}` };
  },
  async look(desk, id, options) {
    const t = await getTemplate(id);
    return t && drawn(t.slides, t.aspectRatio, options, desk.signal);
  },
};

export const styles: KindOf = {
  kind: "style",
  what: "Design directions for slides: rules, colours, type and an example.",
  stamp: () => stampOf("style-presets.json"),
  items: async () => (await listPresets()).map((p) => item("style", p.id, { name: p.name, note: p.description, text: `${p.tags.join(" ")} ${p.designRules}`, at: p.createdAt })),
  async open(_desk, id) {
    const p = (await listPresets()).find((x) => x.id === id);
    return p ? { name: p.name, text: `${p.description}\n\nRules:\n${p.designRules}\n\nColours: ${JSON.stringify(p.brand.colors)}\nFonts: ${JSON.stringify(p.brand.fonts)}\n\nExample slide:\n${p.exampleSlideHtml}` } : null;
  },
  async look(desk, id) {
    const p = (await listPresets()).find((x) => x.id === id);
    return p && isRecord(p) && p.exampleSlideHtml ? drawn([{ html: p.exampleSlideHtml }], p.aspectRatio, { at: [] }, desk.signal) : null;
  },
};
