/** What there is to work with (#622): short, so Claude knows where everything is without reading it all. */
import { MIX_SECONDS, narrationSeconds, playbookParts } from "@/lib/video-playbook";
import { NARRATION_ENGINE_CHARGES } from "@/lib/video/narration/config";
import { libraryGraphics } from "@/lib/video/motion/store";
import { listTechniques } from "@/lib/video/motion/technique-store";
import { looksOf } from "@/lib/video/picture/catalogue";
import type { Brand } from "@/types/brand";
import type { Production } from "@/types/production";
import { Desk } from "../desk";
import { measureInWords, STRENGTH_LABELS } from "../rules";
import type { DirectorRecord } from "../types";
import { Narrator } from "../voice";
import { inputOf, type Tool } from "./tool";

/** How the video is told: its own copy, or, for a video made by hand, which has none, the brand's as it is now. */
const playbookOf = (doc: Production, brand: Brand | null, record: DirectorRecord) => doc.brief.playbook ?? (record.brief.task === "help" ? brand?.playbook : undefined);

/** The brand and what it asks of its videos, in the order of how binding it is. */
export async function brandInWords(desk: Desk, doc: Production, record: DirectorRecord): Promise<string> {
  const brand = await desk.deps.brand(doc.brandId);
  const book = playbookOf(doc, brand, record);
  const mix = book?.mix;
  const graphics = book?.graphics;
  const out = [
    brand ? `Brand: ${brand.name}. ${brand.styleKeywords?.length ? `Style: ${brand.styleKeywords.join(", ")}. ` : ""}Colours ${Object.entries(brand.colors).map(([k, v]) => `${k} ${v}`).join(", ")}; fonts ${Object.values(brand.fonts).join(", ")}.` : "No brand.",
    ...(record.brief.rules.length > 0 ? [`RULES\n${record.brief.rules.map((r) => `- ${STRENGTH_LABELS[r.strength].toUpperCase()}: ${r.text}${r.measure ? ` (${measureInWords(r.measure)})` : ""}`).join("\n")}`] : []),
    ...(book && playbookParts(book).length > 0 ? [`HOW ITS VIDEOS ARE TOLD\n${playbookParts(book).map((p) => `- ${p.label}: ${p.text}`).join("\n")}`] : []),
    ...(mix ? [`The balance it usually wants, of each ${MIX_SECONDS} seconds: the narrator ${narrationSeconds(mix)}, the film's own dialogue ${mix.dialogueSeconds}, nobody speaking ${mix.breathingSeconds}. A preference, not a quota.`] : []),
    ...(mix?.pictures ? [`Of the pictures, in percent: ${Object.entries(mix.pictures).map(([k, v]) => `${k} ${v}`).join(", ")}. A preference too.`] : []),
    ...(book?.music ? [`Its music: "${book.music.name}" (${Desk.short(book.music.mediaId)}), ${book.music.level}.`] : []),
    ...(graphics ? [`Motion graphics it likes: ${JSON.stringify(graphics)}. A preference.`] : []),
  ];
  return out.join("\n");
}

export const overview: Tool = {
  name: "studio_overview",
  description: "Where everything is: the brand and its rules, lessons from its earlier videos, the footage, the voice, the creative library, and what this video may still spend. Start here.",
  input: inputOf({}),
  doing: () => "Getting to know the brief and what there is to work with",
  async run(desk) {
    const [record, doc] = [await desk.record(), await desk.doc()];
    const [films, images, sounds, graphics, techniques] = await Promise.all([desk.films(), desk.ownMedia("image"), desk.ownMedia("audio"), libraryGraphics(), listTechniques().catch(() => [])]);
    const narrator = new Narrator(desk);
    const own = await narrator.ownVoice(doc);
    const draft = await narrator.draftVoice(own);
    const watched = (await desk.deps.finder.understood(films.map((f) => f.mediaId))).length;
    const lessons = playbookOf(doc, await desk.deps.brand(doc.brandId), record)?.lessons ?? [];
    const { narration, spent, brief } = record;
    const left = Math.max(0, narration.cap - narration.used - narration.uncertain);
    const looks = [...looksOf(techniques).values()];
    return [
      await brandInWords(desk, doc, record),
      ...(lessons.length > 0 ? [`WHAT THE CREATOR SAID OF EARLIER VIDEOS\n${lessons.map((l) => `- ${l.text}${l.example ? ` (for example: ${l.example})` : ""}`).join("\n")}`] : []),
      `FOOTAGE: ${films.length === 0 ? "none chosen; choose_footage lists what the library has" : `${films.length} ${films.length === 1 ? "film" : "films"}, ${watched} watched by the library with moments and stories. list_films, read_story, find_moments, search_words, read_film, look_at_film, listen_to_film.`}`,
      `THE CREATOR'S OWN: ${images.length} pictures, ${sounds.length} pieces of music or sound. list_media, look_at_images.`,
      `LIBRARY: ${graphics.length} motion graphics (list_graphics, make_graphic), ${looks.filter((l) => l.recipe.kind === "transition").length} transitions, ${looks.filter((l) => l.recipe.kind === "effect").length} effects and ${techniques.filter((t) => t.works?.how).length} editing techniques (list_looks). thumbnail_ideas for the title and its promise.`,
      "THE WEB: you can search it, and read_page reads a page in full.",
      `VOICE: ${!brief.narrated ? "the person asked for no narrator's voice" : own ? `${own.voiceId} (${own.engine})${NARRATION_ENGINE_CHARGES[own.engine!] ? (narration.cap === 0 ? ", paid, and the person has allowed nothing for it yet: tell them how many characters it needs (record_final_voice with only_price), and that they allow it under What Claude may use" : `, paid: ${left} of ${narration.cap} characters left`) : ", free"}. Drafts ${draft ? "are spoken by a free voice" : "are silent, with estimated times, because no free voice is set up"}.` : draft ? "none was chosen for this video or its brand. A free voice of this computer speaks it, and stays unless the person chooses another" : "none is set up, so lines are silent with estimated times. Tell the person."}`,
      `PLAN: about $${spent.usd.toFixed(2)} of $${spent.allowanceUsd.toFixed(0)} used, as it would cost outside the person's Claude plan. When it is used up the work waits for the person.`,
    ].join("\n\n");
  },
};
