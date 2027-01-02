/** Brands, and the lessons the person keeps for each. Their store is `src/lib/brand.ts`. */
import { addBrandLesson, getBrandById, listBrands } from "@/lib/brand";
import { Reading, ToolRefusal } from "@/lib/claude-session/read";
import { brandDisplayName } from "@/lib/brand-display";
import type { PlaybookLesson } from "@/types/playbook";
import { PLAYBOOK_GROUPS, PLAYBOOK_LIMITS } from "@/lib/video-playbook";
import { versionOf } from "../history";
import { stampOf } from "../stamps";
import { item, type KindOf, type Savable } from "../types";

const stamp = () => stampOf("brands.json");

export const brands: KindOf = {
  kind: "brand",
  what: "Who the work is for: colours, type, voice, and how its videos and thumbnails are made.",
  stamp,
  items: async () => (await listBrands()).brands.map((b) => item("brand", b.id, { name: brandDisplayName(b), note: b.styleKeywords.join(", "), text: JSON.stringify(b.playbook ?? {}), brandId: b.id, at: b.updatedAt })),
  async open(_desk, id) {
    const b = await getBrandById(id);
    if (!b) return null;
    const p = b.playbook;
    const fields = PLAYBOOK_GROUPS.flatMap((g) => g.fields).flatMap((f) => (p?.[f.key] ? [`${f.label}: ${p[f.key]}`] : []));
    const { mix, music, graphics, lessons } = p ?? {};
    return {
      name: brandDisplayName(b),
      text: [
        `colours: ${JSON.stringify(b.colors)}`, `fonts: ${JSON.stringify(b.fonts)}`, `style: ${b.styleKeywords.join(", ")}`, `logo: ${b.logoPath ?? "none"}`,
        ...(b.narration ? [`narrator: ${b.narration.voiceName ?? b.narration.voiceId}, ${b.narration.engine}`] : []),
        ...(fields.length > 0 ? ["", "HOW ITS VIDEOS ARE MADE", ...fields] : []),
        ...(mix || music || graphics ? [JSON.stringify({ mix, music, graphics })] : []),
        ...(b.thumbnails ? ["", `its thumbnails: ${JSON.stringify(b.thumbnails)}`] : []),
        ...(lessons?.length ? ["", "LESSONS", ...lessons.map((l) => `- lesson:${b.id}/${l.id} ${l.text}${l.example ? ` For example: ${l.example}` : ""}`)] : []),
      ].join("\n"),
    };
  },
};

interface Content {
  text: string;
  example: string;
}
const lessonOf = async (own: string): Promise<{ brandId: string; lesson: PlaybookLesson } | null> => {
  const [brandId, id] = own.split("/");
  const lesson = (await getBrandById(brandId))?.playbook?.lessons?.find((l) => l.id === id);
  return lesson ? { brandId, lesson } : null;
};

const save: Savable<Content> = {
  guide: async () => `{ "text": "one rule, in the person's own sense", "example"?: "words that show it done well" }, with a brand
- A lesson shapes every next video of its brand, so keep one only when the person asks for it or agrees to it. At most ${PLAYBOOK_LIMITS.lessons} for a brand.
- It cannot be changed from here: the person changes and removes lessons under Brands.`,
  async state(_desk, own) {
    const found = await lessonOf(own);
    if (!found) return null;
    const content = { text: found.lesson.text, example: found.lesson.example ?? "" };
    return { version: versionOf(content), name: found.lesson.text.slice(0, 120), brandId: found.brandId, content };
  },
  async complete(_desk, given, now) {
    if (now) throw new ToolRefusal("Nothing was saved. A lesson is changed by the person, under Brands.");
    const r = new Reading();
    const o = r.object(given, "content", ["text", "example"]);
    const content = { text: r.text(o, "text", "content", PLAYBOOK_LIMITS.lesson), example: r.text(o, "example", "content", PLAYBOOK_LIMITS.example, false) };
    r.done();
    return content;
  },
  async write(_desk, own, content, { brandId }) {
    if (own !== null) throw new ToolRefusal("Nothing was saved. A lesson is changed by the person, under Brands.");
    if (!brandId) throw new ToolRefusal("Nothing was saved. Name the brand the lesson is for.");
    const made = await addBrandLesson(brandId, { text: content.text, ...(content.example ? { example: content.example } : {}) });
    if (made === null || made === "full") throw new ToolRefusal(made === "full" ? `Nothing was saved. This brand has ${PLAYBOOK_LIMITS.lessons} lessons already; the person can take one away under Brands.` : "Nothing was saved. This brand is not there.");
    return `${brandId}/${made.id}`;
  },
};

export const lessons: KindOf = {
  kind: "lesson",
  what: "What the person wants kept in mind for a brand's next videos.",
  stamp,
  items: async () => (await listBrands()).brands.flatMap((b) => (b.playbook?.lessons ?? []).map((l) => item("lesson", `${b.id}/${l.id}`, { name: l.text.slice(0, 120), note: l.example ?? "", text: l.text, brandId: b.id, at: l.at }))),
  async open(_desk, own) {
    const found = await lessonOf(own);
    return found && { name: found.lesson.text.slice(0, 120), text: `for brand:${found.brandId}\n${found.lesson.text}${found.lesson.example ? `\nFor example: ${found.lesson.example}` : ""}` };
  },
  save,
};
