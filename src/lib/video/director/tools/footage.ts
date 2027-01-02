/**
 * The footage as Claude works with it (#622): what there is, what the library
 * understands of it, every word said in it, and its pictures and sound
 * themselves. Everything kept by the library is read, never made again.
 */
import { FindFailed, FIND_REQUEST_MAX } from "@/lib/video/library/understanding/find";
import { TOLD_AS, partKind, toWhom } from "@/lib/video/library/understanding/moment-index";
import { asReference, drawnSheet, eachPicture, fittedSize, ReferenceFailure, type Sheet } from "@/lib/video/motion/reference";
import type { SheetCell } from "@/lib/video/motion/document";
import type { MediaRecord } from "@/lib/video/media/registry";
import { spokenWords } from "@/lib/video/production/narration";
import type { MediaAnalysis } from "@/types/source-library";
import type { MediaUnderstanding, Moment } from "@/types/understanding";
import { clipsOf } from "../describe";
import { findWords } from "../parts";
import { Desk } from "../desk";
import { clock, Reading, ToolRefusal, type Fields } from "@/lib/claude-session/read";
import { ANSWER_CHARS, bounded, inputOf, picture, said, TIME, words, type Tool } from "./tool";

const S = 1_000_000;
const FILM = words("The film's name as list_films gives it, such as 3f2a9c01.");

/** One film's library knowledge, each part null when the library has none. */
async function known(desk: Desk, film: MediaRecord): Promise<{ analysis: MediaAnalysis | null; story: MediaUnderstanding | null }> {
  const [library, understood] = await Promise.all([desk.library(), desk.deps.finder.understood([film.mediaId])]);
  return { analysis: library?.analysis(film.mediaId) ?? null, story: understood[0] ?? null };
}

/** Every place a film says the words, by its first and last word. */
function placesOf(analysis: MediaAnalysis, query: string): Array<{ fromWordId: string; toWordId: string; startUs: number; endUs: number }> {
  const words = readable(analysis);
  const texts = words.map((w) => w.text);
  const long = spokenWords(query).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  const out: ReturnType<typeof placesOf> = [];
  for (let from = 0; long > 0 && from < texts.length; ) {
    const at = findWords(texts.slice(from), query);
    if (at < 0) break;
    const [first, last] = [words[from + at], words[from + at + long - 1]];
    out.push({ fromWordId: first.id, toWordId: last.id, startUs: first.startUs, endUs: last.endUs });
    from += at + 1;
  }
  return out;
}

const readable = (a: MediaAnalysis) => a.transcript.words.filter((w) => w.kind !== "breath");

/** What is said in a stretch, a sentence a line, each with who says it where the library knows. */
function dialogue(analysis: MediaAnalysis, story: MediaUnderstanding | null, fromUs: number, toUs: number): Array<{ startUs: number; text: string }> {
  const byId = new Map(readable(analysis).map((w) => [w.id, w]));
  const speakers = new Map<string, Moment["said"][number]>();
  for (const s of story?.moments.flatMap((m) => m.said) ?? []) for (const id of s.wordIds) speakers.set(id, s);
  return analysis.transcript.utterances.flatMap((u) => {
    const own = u.wordIds.flatMap((id) => byId.get(id) ?? []);
    if (own.length === 0 || own.at(-1)!.endUs <= fromUs || own[0].startUs >= toUs) return [];
    const who = speakers.get(own[0].id);
    const name = !who?.by ? "" : `${who.by}${who.sure ? "" : " (not certain)"}${toWhom(who.to)}: `;
    return [{ startUs: own[0].startUs, text: `${clock(own[0].startUs)}-${clock(own.at(-1)!.endUs)} ${name}"${own.map((w) => w.text).join(" ")}"` }];
  });
}

function momentLines(m: Moment, analysis: MediaAnalysis | null, story: MediaUnderstanding): string[] {
  const people = m.people.map((p) => `${p.who}${p.basis === "unknown" ? " (a description)" : ""}`).join(", ");
  return [
    `\n[${m.id}] ${clock(m.startUs)}-${clock(m.endUs)}${m.newScene ? " NEW SCENE" : ""} ${m.place}${m.told === "now" ? "" : ` (${TOLD_AS[m.told]})`}${m.worth === 3 ? " - the story turns on this" : ""}`,
    `  Seen: ${m.seen}`,
    ...(people ? [`  There: ${people}`] : []),
    ...(m.reading ? [`  Reading: ${m.reading}`] : []),
    ...(m.feeling ? [`  Feeling: ${m.feeling}`] : []),
    ...(analysis ? dialogue(analysis, story, m.startUs, m.endUs).filter((d) => d.startUs >= m.startUs && d.startUs < m.endUs).map((d) => `  ${d.text}`) : []),
    ...m.pictures.filter((p) => p.shows).map((p) => `  Picture ${clock(p.atUs)}: ${p.shows}${p.means ? ` (could stand for: ${p.means})` : ""}`),
    ...(m.printed.length > 0 ? [`  Printed over the picture: ${m.printed.map((p) => `${clock(p.startUs)}-${clock(p.endUs)} "${p.words}"`).join("; ")}`] : []),
  ];
}

const listFilms: Tool = {
  name: "list_films",
  description: "The films you may use: the footage chosen for this video, with each one's name for the other tools, its length, what the library knows of it, and what the video uses of it already.",
  input: inputOf({}),
  doing: () => "Looking at which footage there is",
  async run(desk) {
    desk.forget();
    const films = await desk.films();
    if (films.length === 0) return "No footage was chosen for this video. It can be made of narration, graphics, cards and the creator's own pictures (list_media). choose_footage shows what the library has.";
    const [library, understood, away, doc] = await Promise.all([desk.library(), desk.deps.finder.understood(films.map((f) => f.mediaId)), desk.deps.media.unreachable(films.map((f) => f.mediaId)), desk.doc()]);
    const watched = new Set(understood.map((u) => u.mediaId));
    const lines = films.map((f) => {
      const used = clipsOf(doc).flatMap(({ clip }) => (clip.kind === "video" && clip.source.mediaId === f.mediaId ? [`${clock(clip.source.inUs)}-${clock(clip.source.outUs)}`] : clip.kind === "still" && clip.mediaId === f.mediaId ? [`still ${clock(clip.frameUs ?? 0)}`] : []));
      const size = Desk.size(f);
      return `${Desk.short(f.mediaId)}  ${Desk.title(f)}  ${clock(f.facts.durationUs ?? 0)}  ${size.width}x${size.height}${f.facts.audio ? "" : "  no sound"}  ${[library?.analysis(f.mediaId) ? "transcript" : "no transcript", watched.has(f.mediaId) ? "watched" : "not watched"].join(", ")}${away.has(f.mediaId) ? "  DRIVE NOT CONNECTED" : ""}${used.length > 0 ? `  used: ${used.slice(0, 12).join(", ")}${used.length > 12 ? ` and ${used.length - 12} more` : ""}` : ""}`;
    });
    const title = library?.collections().find((c) => films.some((f) => library.collectionOf(f.mediaId)?.id === c.id))?.title;
    return `${title ? `From "${title}". ` : ""}${films.length} films. "Watched" means the library holds its moments and story (read_story, find_moments, read_film).\n${lines.join("\n")}`;
  },
};

const listMedia: Tool = {
  name: "list_media",
  description: "The creator's own pictures and music that may be used in this video, each with its name for write_part (image, music).",
  input: inputOf({}),
  doing: () => null,
  async run(desk) {
    desk.forget();
    const [images, sounds] = await Promise.all([desk.ownMedia("image"), desk.ownMedia("audio")]);
    const list = (all: MediaRecord[], more: (r: MediaRecord) => string) => (all.length > 0 ? all.slice(0, 200).map((r) => `${Desk.short(r.mediaId)}  ${said(r.originalName, 120)}  ${more(r)}`).join("\n") : "none");
    return `PICTURES\n${list(images, (r) => (r.facts.video ? `${Desk.size(r).width}x${Desk.size(r).height}` : ""))}\n\nMUSIC AND SOUND\n${list(sounds, (r) => clock(r.facts.durationUs ?? 0))}`;
  },
};

const readStory: Tool = {
  name: "read_story",
  description:
    "What the library understands of whole films: what happens, who the people are and how they change, the stories told, which moments mean more together than alone, relationships, themes, and statements that matter later. Moments are named with their times. This is a reading by a careful viewer, good for finding a subject and where to look; check anything you state against the film itself.",
  input: inputOf({ films: { type: "array", items: { type: "string" }, description: "Which films; all of them when left out." }, short: { type: "boolean", description: "Only what happens and the stories told: for an overview of many films." }, from: { type: "integer", description: "Go on from this film's place in the list, from 1." } }),
  doing: (a) => (Array.isArray(a.films) && a.films.length === 1 ? "Reading the story of one film" : "Reading the stories of the footage"),
  async run(desk, args) {
    const r = new Reading();
    const names = r.list(args, "films", "the request", 300).map(String);
    const short = r.flag(args, "short", "the request") ?? false;
    const from = Math.round(r.number(args, "from", "the request", 1, 1_000) ?? 1);
    r.done();
    const films = names.length > 0 ? await Promise.all(names.map((n) => desk.film(n))) : await desk.films();
    const told = films.slice(from - 1);
    const understood = new Map((await desk.deps.finder.understood(told.map((f) => f.mediaId))).map((u) => [u.mediaId, u]));
    const blocks = told.map((f) => {
      const u = understood.get(f.mediaId);
      if (!u) return `# ${Desk.short(f.mediaId)} ${Desk.title(f)}\nNot watched by the library. read_film gives its words, look_at_film its pictures.`;
      const at = (ids: readonly string[]) => ids.flatMap((id) => u.moments.find((m) => m.id === id) ?? []).map((m) => `${m.id} ${clock(m.startUs)}`).join(", ");
      const { story } = u;
      return [
        `# ${Desk.short(f.mediaId)} ${Desk.title(f)}`,
        story.synopsis,
        ...story.threads.map((t) => `STORY ${t.title}: ${t.story} [${at(t.moments)}]`),
        ...(short
          ? []
          : [
              ...story.people.map((p) => `PERSON ${p.name}${p.named ? "" : " (a description)"}: ${[p.role, p.arc, p.look].filter(Boolean).join(" ")}${p.faceUs === null ? "" : ` Face at ${clock(p.faceUs)}.`}`),
              ...story.links.map((l) => `LINK ${l.kind}: ${l.why} [${at(l.moments)}]`),
              ...story.relationships.map((l) => `RELATIONSHIP ${l.between.join(" and ")}: ${l.what} [${at(l.moments)}]`),
              ...story.themes.map((t) => `THEME ${t.theme}: ${t.note} [${at(t.moments)}]`),
              ...story.statements.map((s) => `SAID ${s.kind} by ${s.who}${toWhom(s.to)}: ${s.says}${s.serious ? "" : " (not meant seriously)"}${s.sure ? "" : " (speaker not certain)"} [${at(s.moments)}]`),
            ]),
      ].join("\n");
    });
    return bounded(blocks, (n) => `\n${blocks.length - n} more films; go on with "from": ${from + n}${short ? "" : ', or ask for "short"'}.`);
  },
};

const findMoments: Tool = {
  name: "find_moments",
  description:
    "Describe in ordinary words what you are looking for, an event, a feeling, a look, a contradiction, how something changes over time, and get the moments of the footage that answer, with why. Costs a little and is kept, so the same question is free again. For exact words use search_words.",
  input: inputOf({ looking_for: words(`At most ${FIND_REQUEST_MAX} characters.`), films: { type: "array", items: { type: "string" }, description: "Only these films; all of them when left out." } }, ["looking_for"]),
  doing: (a) => `Looking for: ${said(a.looking_for, 140)}`,
  async run(desk, args) {
    const r = new Reading();
    const request = r.text(args, "looking_for", "the request", FIND_REQUEST_MAX);
    const names = r.list(args, "films", "the request", 300).map(String);
    r.done();
    const films = names.length > 0 ? await Promise.all(names.map((n) => desk.film(n))) : await desk.films();
    const ids = films.map((f) => f.mediaId);
    try {
      const answer = await desk.deps.finder.find(request, ids);
      if (!answer.kept) await desk.spend(answer.costUsd);
      if (answer.found.length === 0) return "Nothing in the footage answers that.";
      const library = await desk.library();
      const understood = new Map((await desk.deps.finder.understood([...new Set(answer.found.map((f) => f.mediaId))])).map((u) => [u.mediaId, u]));
      return answer.found
        .map((f, i) => {
          const u = understood.get(f.mediaId)!;
          const film = films.find((x) => x.mediaId === f.mediaId)!;
          const moments = f.momentIds.flatMap((id) => u.moments.find((m) => m.id === id) ?? []);
          const best = f.picture === null ? "" : `\nBest picture: ${clock(moments[0]?.pictures[f.picture - 1]?.atUs ?? moments[0]?.startUs ?? 0)}`;
          return `## ${i + 1}. ${Desk.short(f.mediaId)} ${Desk.title(film)}${f.part ? ` (${partKind(u.story, f.part)})` : ""}\nWhy: ${f.why}${best}${moments.slice(0, 6).flatMap((m) => momentLines(m, library?.analysis(f.mediaId) ?? null, u)).join("\n")}${moments.length > 6 ? `\nAlso part of it: ${moments.slice(6).map((m) => `${m.id} ${clock(m.startUs)}-${clock(m.endUs)}`).join(", ")}` : ""}`;
        })
        .join("\n\n");
    } catch (error) {
      if (!(error instanceof FindFailed)) throw error;
      await desk.spend(error.costUsd ?? 0);
      const why = { nothing_watched: "none of these films was watched by the library; use search_words, read_film and look_at_film", busy: "other searches are under way; try again in a moment", no_answer: "the search did not answer", unusable_answer: "the search did not answer usably", stopped: "the search was stopped" }[error.code];
      throw new ToolRefusal(`Nothing was found: ${why}.`);
    }
  },
};

const searchWords: Tool = {
  name: "search_words",
  description: "Every place where the footage says these words, one after another as written (case and punctuation are ignored), with the sentence and its time. Try a few distinctive words rather than a whole sentence.",
  input: inputOf({ say: words("The words."), films: { type: "array", items: { type: "string" } }, most: { type: "integer", description: "At most this many places, up to 100; 30 when left out." } }, ["say"]),
  doing: (a) => `Looking for where the footage says "${said(a.say)}"`,
  async run(desk, args) {
    const r = new Reading();
    const query = r.text(args, "say", "the request", 300);
    const names = r.list(args, "films", "the request", 300).map(String);
    const most = Math.round(r.number(args, "most", "the request", 1, 100) ?? 30);
    r.done();
    const library = await desk.library();
    if (!library) return "This video has no footage chosen for it.";
    const films = new Map((names.length > 0 ? await Promise.all(names.map((n) => desk.film(n))) : await desk.films()).map((f) => [f.mediaId, f]));
    const hits = [...films.values()].flatMap((f) => {
      const analysis = library.analysis(f.mediaId);
      return analysis ? placesOf(analysis, query).map((p) => ({ film: f, ...p })) : [];
    });
    if (hits.length === 0) return `Nobody says "${query}" in these films, as far as their transcripts go.`;
    const shown = hits.slice(0, most).map((h) => {
      const around = library.contextOf({ mediaId: h.film.mediaId, fromWordId: h.fromWordId, toWordId: h.toWordId }, { sentences: 1 });
      const text = [...(around?.before ?? []), ...(around?.at ?? []), ...(around?.after ?? [])].map((s) => s.text).join(" ") || query;
      return `${Desk.short(h.film.mediaId)} ${Desk.title(h.film)} ${clock(h.startUs)}-${clock(h.endUs)}: ${text}`;
    });
    return `${hits.length} ${hits.length === 1 ? "place" : "places"}${hits.length > shown.length ? `, the first ${shown.length}` : ""}\n${shown.join("\n")}`;
  },
};

const readFilm: Tool = {
  name: "read_film",
  description:
    'A film from one time to another. "moments" gives what is seen, who is there, what is said and by whom, and its strongest pictures; "dialogue" only what is said; "words" the exact time of every word, for cutting. A speaker marked as not certain must never be named as having said it.',
  input: inputOf({ film: FILM, from: TIME, to: TIME, as: { type: "string", enum: ["moments", "dialogue", "words"], description: "moments when left out" } }, ["film"]),
  doing: () => "Reading a film closely",
  async run(desk, args) {
    const r = new Reading();
    const name = r.text(args, "film", "the request", 80);
    const from = r.time(args, "from", "the request") ?? 0;
    const to = r.time(args, "to", "the request") ?? Number.MAX_SAFE_INTEGER;
    const as = r.oneOf(args, "as", "the request", ["moments", "dialogue", "words"] as const) ?? "moments";
    r.done();
    const film = await desk.film(name);
    const { analysis, story } = await known(desk, film);
    const head = `${Desk.short(film.mediaId)} ${Desk.title(film)}, ${clock(film.facts.durationUs ?? 0)} long`;
    if (as === "moments" && story) {
      const moments = story.moments.filter((m) => m.endUs > from && m.startUs < to);
      return `${head}\n${bounded(moments.map((m) => momentLines(m, analysis, story).join("\n")), (n) => `\nMore follows; go on with "from": "${clock(moments[n].startUs)}".`)}`;
    }
    if (!analysis) throw new ToolRefusal(`The library has no transcript of "${name}". look_at_film shows its pictures and listen_to_film tells what is heard.`);
    if (as === "words") {
      const own = readable(analysis).filter((w) => w.endUs > from && w.startUs < to);
      return `${head}${analysis.transcriptOrigin === "subtitles" ? " (times are from its subtitles: give or take a few tenths; listen_to_film hears them)" : ""}\n${bounded(own.map((w) => `${clock(w.startUs)}-${clock(w.endUs)} ${w.text}`), (n) => `More follows; go on with "from": "${clock(own[n].startUs)}".`, ANSWER_CHARS / 2)}`;
    }
    const lines = dialogue(analysis, story, from, to);
    return `${head}${as === "moments" ? "\nNot watched by the library, so this is only what is said." : ""}\n${bounded(lines.map((l) => l.text), (n) => `More follows; go on with "from": "${clock(lines[n].startUs)}".`)}`;
  },
};

/** The most pictures one look holds, and the most beside one another on a sheet. */
const MOST_PICTURES = 96;
const ON_SHEET = 16;

/** Pictures of a film at even steps through a stretch, on sheets, each under its time in the film, which begins at `labelledFromUs`. */
export async function stretchOnSheets(file: string, record: Pick<MediaRecord, "facts">, fromUs: number, toUs: number, count: number, signal: AbortSignal, labelledFromUs = 0): Promise<Sheet[]> {
  const film = await asReference(file, "film", record.facts);
  const seconds = (toUs - fromUs) / S;
  const own = film.video.frameRate ? film.video.frameRate.num / film.video.frameRate.den : 30;
  const rate = Math.min(own, count / seconds);
  const size = fittedSize(film, count <= 6 ? { w: 640, h: 640 } : { w: 380, h: 380 });
  const cells: SheetCell[] = [];
  await eachPicture(film, { fromUs, rate, count, ...size, timeoutMs: 180_000, signal }, (raw) => void cells.push({ label: clock(labelledFromUs + fromUs + (cells.length / rate) * S), picture: raw, raw: true }));
  const sheets: Sheet[] = [];
  for (let at = 0; at < cells.length; at += ON_SHEET) sheets.push(await drawnSheet(cells.slice(at, at + ON_SHEET), size));
  return sheets;
}

const lookAtFilm: Tool = {
  name: "look_at_film",
  description: `The film's pictures themselves: from one time to another in even steps, or single moments large. Look before you use footage: whose face it is, what the picture says by itself, where a shot really begins and ends, words printed over it. Up to ${MOST_PICTURES} pictures at once; 24 over a few seconds shows movement, 24 over minutes shows what is there.`,
  input: inputOf({ film: FILM, from: TIME, to: TIME, pictures: { type: "integer", description: "How many, 24 when left out." }, moments: { type: "array", items: TIME, description: "Instead of from and to: up to 8 single moments, large." } }, ["film"]),
  doing: () => "Looking at footage",
  async run(desk, args) {
    const r = new Reading();
    const name = r.text(args, "film", "the request", 80);
    const moments = r.list(args, "moments", "the request", 8);
    const from = r.time(args, "from", "the request");
    const to = r.time(args, "to", "the request");
    const count = Math.round(r.number(args, "pictures", "the request", 1, MOST_PICTURES) ?? 24);
    const times = moments.flatMap((m, i) => r.time({ m } as Fields, "m", `moments[${i}]`) ?? []);
    if (moments.length === 0 && (from === undefined || to === undefined || to <= from)) r.problem("the request", 'needs "from" and a later "to", or "moments"');
    r.done();
    const film = await desk.film(name);
    const file = desk.deps.media.originalPath(film);
    const length = film.facts.durationUs ?? 0;
    if (Math.max(from ?? 0, ...times) >= length) throw new ToolRefusal(`The film is ${clock(length)} long.`);
    try {
      const sheets = times.length > 0 ? (await Promise.all(times.map((t) => stretchOnSheets(file, film, t, t + 40_000, 1, desk.signal)))).flat() : await stretchOnSheets(file, film, from!, Math.min(to!, length), count, desk.signal);
      return [{ type: "text", text: `${Desk.title(film)}, each picture under its time in the film, left to right and down.` }, ...sheets.map((s) => picture(s.bytes))];
    } catch (error) {
      if (error instanceof ReferenceFailure) throw new ToolRefusal(error.message);
      throw error;
    }
  },
};

const listenToFilm: Tool = {
  name: "listen_to_film",
  description:
    "What is heard in up to 60 seconds of a film: whether it is only a room, effects or music, how loud, sudden sounds, how loud speech is over time, and the words a listener makes out. Use it before film is played with its own sound: for a clean beginning and end, and for whether music or another voice would be cut off.",
  input: inputOf({ film: FILM, from: TIME, to: TIME }, ["film", "from", "to"]),
  doing: () => "Listening to footage",
  async run(desk, args) {
    const r = new Reading();
    const name = r.text(args, "film", "the request", 80);
    const from = r.time(args, "from", "the request") ?? 0;
    const to = r.time(args, "to", "the request") ?? 0;
    if (to <= from || to - from > 60 * S) r.problem("the request", "must be a stretch of at most 60 seconds");
    r.done();
    const film = await desk.film(name);
    if (!film.facts.audio) return "This film has no sound.";
    const range = { mediaId: film.mediaId, inUs: from, outUs: Math.min(to, film.facts.durationUs ?? to) };
    const { hearing, service } = desk.deps;
    const [heard, cues, voice, heardWords] = await Promise.all([hearing.heard(range, desk.signal), hearing.cues(range, desk.signal), hearing.voice?.(range, desk.signal) ?? null, service.clipWords(range, desk.signal)]);
    if (!heard) throw new ToolRefusal("This stretch cannot be listened to here.");
    const kinds = { silence: "nothing", room: "only the room, or speech in it", effects: "sounds and effects", music: "music" };
    // Ten steps of 10 ms: a tenth of a second is as fine as a cut needs to be found.
    const tenths = voice ? Array.from({ length: Math.ceil(voice.length / 10) }, (_, i) => Math.round(Math.max(...voice.slice(i * 10, i * 10 + 10)))) : null;
    return [
      `${Desk.title(film)} ${clock(range.inUs)}-${clock(range.outUs)}: ${kinds[heard.kind]}${heard.lufs === null ? "" : `, ${heard.lufs.toFixed(1)} LUFS`}.`,
      ...(heard.onsets?.length ? [`Suddenly loud at ${heard.onsets.slice(0, 40).map(clock).join(", ")}.`] : []),
      ...(heardWords ? [`A listener hears: "${heardWords.join(" ") || "no words"}"`] : []),
      ...(cues?.length ? [`Its subtitles: ${cues.map((c) => `${clock(c.startUs)}-${clock(c.endUs)} ${c.kind === "sung" ? "(sung) " : c.kind === "sound" ? "(a sound) " : ""}${c.text ?? ""}`).join("; ")}`] : []),
      ...(tenths ? [`How loud speech is, in dB, each tenth of a second from ${clock(range.inUs)}; low values are where a cut is clean:\n${Array.from({ length: Math.ceil(tenths.length / 10) }, (_, i) => `${clock(range.inUs + i * S)} ${tenths.slice(i * 10, i * 10 + 10).join(" ")}`).join("\n")}`] : []),
    ].join("\n");
  },
};

export const FOOTAGE_TOOLS: readonly Tool[] = [listFilms, listMedia, readStory, findMoments, searchWords, readFilm, lookAtFilm, listenToFilm];
