/**
 * What belongs to the creator beyond this one edit (#622): which footage a
 * video may use, their pictures, what their Thumbnail Library learned, the
 * versions they can go back to, and what they ask to be kept for next time.
 * What changes more than the video needs their own words for it.
 */
import { DIRECTOR_RUN_PREFIX } from "../run-ids";
import { randomUUID } from "node:crypto";
import sharp from "sharp";

import { PLAYBOOK_LIMITS } from "@/lib/video-playbook";
import { AUTO_LABEL_PREFIX } from "@/lib/video/production/changes";
import { NEW_PRODUCTION_FORMATS } from "@/lib/video/production/new-production";
import { lessonLine, lessonsFor } from "@/lib/video/thumbnails/lessons";
import { patternWordsOf, ranked } from "@/lib/video/thumbnails/search";
import { all } from "@/lib/video/thumbnails/store";
import { videoInWords } from "../describe";
import { Desk } from "../desk";
import { Reading, ToolRefusal } from "@/lib/claude-session/read";
import { bounded, inputOf, picture, said, words, type Tool } from "./tool";

/** The person's own words asking for something that is theirs to decide. */
const THEIR_WORDS = words("What they said that asks for this: a whole sentence of theirs, copied exactly.");
async function theyAsked(desk: Desk, quote: string, what: string, since = 0): Promise<void> {
  const said = quote === "" ? null : await desk.saidAt(quote);
  if (said !== null && said < since) throw new ToolRefusal("Nothing was changed: the person said that before they changed the video themselves, so it is not about what they made since. Leave theirs, or ask them.");
  if (said === null) throw new ToolRefusal(`Nothing was changed. ${what} is the person's to decide: send they_asked with their own words asking for it, or ask them.`);
}

const chooseFootage: Tool = {
  name: "choose_footage",
  changes: true,
  description:
    "The collections of footage in the creator's library, and which of them this video works with. With nothing it lists them. With a collection, the video works with all its films, or with those you name, from now on: for a video the person makes themselves that has no footage yet you may choose what fits what they ask, otherwise only when they ask for other footage.",
  input: inputOf({ collection: words("The collection's id."), films: { type: "array", items: { type: "string" }, description: "Only these films of it, by the names the list gives; all when left out." }, they_asked: THEIR_WORDS }),
  doing: (a) => (a.collection === undefined ? null : "Choosing footage"),
  async run(desk, args) {
    const r = new Reading();
    const id = r.text(args, "collection", "the request", 80, false);
    const names = r.list(args, "films", "the request", 500).map(String);
    const asked = r.text(args, "they_asked", "the request", 2_000, false);
    r.done();
    desk.forget();
    const [collections, media, { brief }] = [await desk.deps.collections(), await desk.media(), await desk.record()];
    const filmsOf = (mediaIds: readonly string[]) => mediaIds.flatMap((m) => media.get(m) ?? []).filter((m) => m.kind === "video");
    if (!id) {
      if (collections.length === 0) return "The library holds no footage yet. The creator adds it in Media Library.";
      const lines = collections.flatMap((c) => {
        const films = filmsOf(c.mediaIds);
        return [`# ${c.id}: ${c.title}, ${films.length} ${films.length === 1 ? "film" : "films"}${c.rights.use === "internal-only" ? ", for internal use only" : ""}${brief.source?.collectionId === c.id ? ", in use here" : ""}`, ...films.map((f) => `  ${Desk.short(f.mediaId)}  ${Desk.title(f)}`)];
      });
      return bounded(lines, () => "There are more; name the collection you want.");
    }
    const collection = collections.find((c) => c.id === id);
    if (!collection) throw new ToolRefusal(`There is no collection "${id}".`);
    if (brief.task !== "help" || brief.source !== null) await theyAsked(desk, asked, "Which footage it works with");
    const films = filmsOf(collection.mediaIds);
    const chosen = names.length === 0 ? films : names.map((n) => {
      const found = /^[0-9a-f]{8,64}$/.test(n) ? films.filter((f) => f.mediaId.startsWith(n)) : [];
      if (found.length !== 1) throw new ToolRefusal(`Nothing was changed. "${n}" is not a film of "${collection.title}".`);
      return found[0];
    });
    if (chosen.length === 0) throw new ToolRefusal(`Nothing was changed. "${collection.title}" holds no films yet.`);
    await desk.deps.files.update(desk.productionId, (rec) => void (rec.brief.source = { collectionId: id, mediaIds: chosen.map((f) => f.mediaId) }));
    desk.forget();
    return `The video works with ${chosen.length} ${chosen.length === 1 ? "film" : "films"} of "${collection.title}" now. list_films shows them.`;
  },
};

const MOST_IMAGES = 6;
const lookAtImages: Tool = {
  name: "look_at_images",
  description: `The creator's own pictures themselves, up to ${MOST_IMAGES} at a time, by the names list_media gives. Look before you show one.`,
  input: inputOf({ images: { type: "array", items: { type: "string" }, maxItems: MOST_IMAGES } }, ["images"]),
  doing: () => "Looking at pictures",
  async run(desk, args) {
    const r = new Reading();
    const names = r.list(args, "images", "the request", MOST_IMAGES).map(String);
    if (names.length === 0) r.problem("the request", "names no picture");
    r.done();
    const records = await Promise.all(names.map((n) => desk.own(n, "image")));
    const shown = await Promise.all(
      records.map((m) => sharp(desk.deps.media.originalPath(m), { limitInputPixels: 100_000_000 }).rotate().resize({ width: 1000, height: 1000, fit: "inside", withoutEnlargement: true }).flatten({ background: "#808080" }).jpeg({ quality: 80 }).toBuffer())
    ).catch(() => {
      throw new ToolRefusal("One of these pictures cannot be opened.");
    });
    return records.flatMap((m, i) => [{ type: "text" as const, text: `${Desk.short(m.mediaId)} ${said(m.originalName, 120)}, ${Desk.size(m).width}x${Desk.size(m).height}` }, picture(shown[i])]);
  },
};

const thumbnailIdeas: Tool = {
  name: "thumbnail_ideas",
  description:
    "What the creator's Thumbnail Library learned of thumbnails and the titles beside them: techniques and lessons that fit what you describe. Useful when you settle the video's title and what its opening has to keep of that promise. The thumbnail itself is made by the person in Thumbnails, from the finished video.",
  input: inputOf({ for: words("The video's idea, in a sentence or two.") }, ["for"]),
  doing: () => "Looking at what the thumbnail library knows",
  async run(_desk, args) {
    const r = new Reading();
    const want = r.text(args, "for", "the request", 600);
    r.done();
    const [patterns, lessons] = await Promise.all([all("patterns"), all("lessons")]);
    const usable = patterns.filter((p) => p.preference !== "avoided");
    const fitting = ranked(usable, patternWordsOf, want);
    // Few words of an idea fit a technique's own, so what the creator prefers makes up the rest.
    const shown = [...new Set([...fitting, ...usable.filter((p) => p.preference === "preferred"), ...usable])].slice(0, 12);
    const taught = lessonsFor(lessons, shown.map((p) => p.id), want);
    if (shown.length === 0 && taught.length === 0) return "The Thumbnail Library is empty.";
    return [
      ...shown.map((p) => `- ${p.name}${p.preference === "preferred" ? " (the creator prefers it)" : ""}: ${p.what} Why it may work: ${p.why} Title: ${p.title} Not when: ${p.avoid}`),
      ...(taught.length > 0 ? ["LESSONS", ...taught.map((l) => `- ${lessonLine(l)}`)] : []),
      "None of this says how any thumbnail performed.",
    ].join("\n");
  },
};

const versions: Tool = {
  name: "versions",
  changes: true,
  description:
    "The video as it was kept at earlier moments. With nothing it lists them. \"keep\" keeps it as it is now under a name, for example before you try something large. \"back_to\" makes the video what it was then, as one step that can be undone: only when the person asks for it, or to return to a version you kept yourself when they changed nothing since.",
  input: inputOf({ keep: words("A short name for the video as it is now, such as before-the-new-ending."), back_to: words("The name of a kept version."), they_asked: THEIR_WORDS }),
  doing: (a) => (a.back_to !== undefined ? `Going back to "${said(a.back_to, 60)}"` : a.keep !== undefined ? "Keeping this version" : null),
  async run(desk, args) {
    const r = new Reading();
    const keep = r.text(args, "keep", "the request", 60, false);
    const back = r.text(args, "back_to", "the request", 120, false);
    const asked = r.text(args, "they_asked", "the request", 2_000, false);
    const name = keep.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    if (keep !== "" && name === "") r.problem("keep", "needs letters or digits");
    if (keep !== "" && back !== "") r.problem("the request", "can keep a version or go back to one, not both");
    r.done();
    const state = await desk.loaded();
    const { labels, current } = state.history;
    const shown = (name: string) => (name.startsWith(AUTO_LABEL_PREFIX) ? name.slice(AUTO_LABEL_PREFIX.length) : name);
    if (keep !== "") {
      if (Object.keys(labels).some((n) => shown(n) === name)) throw new ToolRefusal(`There is a version "${name}" already; choose another name.`);
      if (!(await desk.keepVersion(name))) throw new ToolRefusal("It was not kept. Go on; every step can be undone by itself.");
      return `Kept as "${name}".`;
    }
    if (back === "") return Object.entries(labels).map(([name, l]) => `"${shown(name)}", revision ${l.revision}${l.revision === current.revision ? " (as it is now)" : ""}`).join("\n") || "No version was kept yet.";
    const label = Object.keys(labels).find((n) => shown(n) === back);
    if (!label) throw new ToolRefusal(`There is no version "${back}".`);
    const theirs = await desk.othersSince(labels[label].revision);
    if (theirs !== null) await theyAsked(desk, asked, "Going back over what they changed since", theirs);
    await desk.restore(label, `${DIRECTOR_RUN_PREFIX}back-${randomUUID()}`, state);
    return `The video is what it was as "${back}".\n\n${videoInWords(await desk.doc())}`;
  },
};

const keepLesson: Tool = {
  name: "keep_lesson",
  description:
    "Keeps something for all of this brand's next videos, when the person asks for that: not what they want changed here, but what they say should hold from now on. Word it so that it makes sense in another video. They see it with the brand, and can change or forget it there.",
  input: inputOf({ lesson: words("In one or two sentences."), example: words("What in this video it came from."), they_asked: THEIR_WORDS }, ["lesson", "they_asked"]),
  doing: (a) => `Keeping for your next videos: ${said(a.lesson, 140)}`,
  async run(desk, args) {
    const r = new Reading();
    const text = r.text(args, "lesson", "the request", PLAYBOOK_LIMITS.lesson);
    const example = r.text(args, "example", "the request", PLAYBOOK_LIMITS.example, false);
    const asked = r.text(args, "they_asked", "the request", 2_000);
    r.done();
    await theyAsked(desk, asked, "What holds for their next videos");
    const kept = await desk.deps.keepLesson((await desk.doc()).brandId, { text, ...(example ? { example } : {}) });
    if (kept === null) throw new ToolRefusal("Nothing was kept: this video's brand does not exist any more.");
    if (kept === "full") throw new ToolRefusal(`Nothing was kept: the brand holds ${PLAYBOOK_LIMITS.lessons} lessons already. The person can take some out with the brand.`);
    return "Kept for the brand's next videos.";
  },
};

const setLength: Tool = {
  name: "set_length",
  description: "Changes how long this video is to be, when the person asks for another length. Without seconds the length is yours to decide.",
  input: inputOf({ seconds: { type: "number" }, from: { type: "number", description: "The shortest it may be; a tenth less than seconds when left out." }, to: { type: "number", description: "The longest; a tenth more when left out." }, they_asked: THEIR_WORDS }, ["they_asked"]),
  doing: () => "Changing how long the video is to be",
  async run(desk, args) {
    const { brief } = await desk.record();
    const most = NEW_PRODUCTION_FORMATS[brief.format].format.maxDurationMs / 1000;
    const r = new Reading();
    const seconds = r.number(args, "seconds", "the request", 1, most);
    const from = r.number(args, "from", "the request", 1, most);
    const to = r.number(args, "to", "the request", 1, most);
    const asked = r.text(args, "they_asked", "the request", 2_000);
    if (seconds === undefined && (from !== undefined || to !== undefined)) r.problem("the request", 'has no "seconds"');
    if (seconds !== undefined && ((from ?? 0) > seconds || (to ?? most) < seconds)) r.problem("the request", 'needs "from" before "seconds" and "to" after it');
    r.done();
    await theyAsked(desk, asked, "How long it is to be");
    const length = seconds === undefined ? null : { seconds: Math.round(seconds), min: Math.floor(from ?? seconds * 0.9), max: Math.ceil(Math.min(most, to ?? seconds * 1.1)), asked: true };
    await desk.deps.files.update(desk.productionId, (rec) => void (rec.brief.length = length));
    return length ? `It is to be about ${length.seconds} seconds, from ${length.min} to ${length.max}.` : "Its length is yours to decide.";
  },
};

export const CREATOR_TOOLS: readonly Tool[] = [chooseFootage, lookAtImages, thumbnailIdeas, versions, keepLesson, setLength];
