/**
 * The edit itself as Claude makes it (#622): parts written whole or changed
 * beat by beat, their order, sound under several of them, transitions and
 * effects, and, for anything else, the timeline's own operations.
 */
import { randomUUID } from "node:crypto";
import { creativeLibraryOf } from "@/lib/video/assistant/looks";
import { listTechniques } from "@/lib/video/motion/technique-store";
import { needsPlace } from "@/lib/video/picture/catalogue";
import { layEdit } from "@/lib/video/picture/lay";
import { anchorOf, findEdits, shotsOf } from "@/lib/video/picture/resolve";
import type { ProductionOp } from "@/lib/video/production/changes";
import { STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { sceneSpan } from "@/lib/video/production/scene-span";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import type { EffectEdit, PictureEdit, TransitionEdit } from "@/types/picture";
import { CLOSENESS, STILL_MOVES } from "@/lib/video/still-motion";
import type { MediaRecord } from "@/lib/video/media/registry";
import { NARRATION_TONES, type MediaRole, type Production } from "@/types/production";
import { clipsOf, lengthOf, videoInWords } from "../describe";
import { Desk, type EditOptions } from "../desk";
import { readPart, type PartSpec } from "../parts";
import { clock, isRecord, Reading, ToolRefusal, type Fields } from "@/lib/claude-session/read";
import { arrangeOps, placeOps, tracksFor, type Arranged, type Placed } from "../place";
import { rememberAdjusted, rememberedPart, rememberPart, sinceLaid, theirClips, theirLines } from "../remember";
import { ChangedMeanwhile, partState, prepare, type Written } from "../write";
import { TIMELINE_OPS } from "./help";
import { ASKED, bounded, inputOf, said, words, type Tool } from "./tool";

const secs = (frames: number, doc: Pick<Production, "format">) => (frames / doc.format.fps).toFixed(2);

const readVideo: Tool = {
  name: "read_video",
  description: "The video as it is on the timeline now, whoever changed it last: its parts in order with their times and words. With a part's id, that part in full: the beats it was written as, to change and send again, and every clip with its id. With a clip's id, that clip exactly as it is kept, with every value.",
  input: inputOf({ part: words("One part, in full."), clip: words("One clip, exactly."), loose: { type: "boolean", description: "Instead, every clip outside the parts." } }),
  doing: () => null,
  async run(desk, args) {
    const r = new Reading();
    const part = r.text(args, "part", "the request", 40, false);
    const loose = r.flag(args, "loose", "the request");
    const clipId = r.text(args, "clip", "the request", 120, false);
    r.done();
    const doc = await desk.doc();
    if (clipId) {
      const found = clipsOf(doc).find(({ clip }) => clip.id === clipId);
      if (!found) throw new ToolRefusal(`There is no clip "${clipId}".`);
      return `On ${found.track.id}:\n${JSON.stringify(found.clip)}`;
    }
    const theirs = { clips: await theirClips(desk, doc), lines: await theirLines(desk, doc) };
    if (!part) return bounded(videoInWords(doc, loose ? { loose: true } : null, theirs).split("\n"), () => "More follows; read a part at a time.");
    if (!doc.storyboard?.scenes.some((s) => s.id === part)) throw new ToolRefusal(`There is no part "${part}".`);
    const written = await rememberedPart(desk, doc, part);
    const as = written ? `WRITTEN AS${written.changed ? " (the timeline was changed since: the clips above are what is true)" : ""}\n${JSON.stringify(written.input)}` : "It was made or changed by hand, so there are no beats to show; the clips below are what it is.";
    return `${videoInWords(doc, { part }, theirs)}\n\n${as}`;
  },
};

/** What Claude is told of parts it laid. */
function report(doc: Production, written: readonly Written[], placed: Placed): string {
  const out: string[] = [];
  for (const { spec, laid, voices } of written) {
    const at = placed.spans.get(spec.id)!;
    out.push(`"${spec.id}" is at ${secs(at.from, doc)}-${secs(at.to, doc)} s (${secs(laid.frames, doc)} s).`);
    out.push(...laid.beats.map((b, i) => `  beat ${i + 1}: ${secs(at.from + b.from, doc)}-${secs(at.from + b.to, doc)}${voices.get(i) ? { own: " in the video's voice", draft: " in the draft voice", none: " silent: no voice is set up, its length is a guess" }[voices.get(i)!.voice] : ""}`));
    out.push(...laid.notes.map((n) => `  Note: ${n}.`));
  }
  out.push(...placed.kept.map((k) => `Note: ${k}.`));
  if (placed.across.length > 0) out.push(`These lie across a part that changed its length and were left where they were: ${placed.across.join(", ")}.`);
  out.push(`The video is ${secs(lengthOf(doc), doc)} s now.`);
  return out.join("\n");
}

/** Transitions and effects of the person's that are drawn on nothing because of this change, for the answer. */
function looksLost(before: Production, after: Production): string[] {
  const idle = (doc: Production) => findEdits(doc).idle.filter(({ edit }) => edit.by === "user");
  const already = new Set(idle(before).map(({ edit }) => edit.id));
  return idle(after).filter(({ edit }) => !already.has(edit.id)).map(({ edit, why }) => `the person's ${edit.kind} "${edit.recipe.name}" (${edit.id}) is not seen any more, because ${why}: put it where it belongs now, or tell them`);
}

interface LayOptions {
  after?: string;
  asked?: string;
  replace?: readonly string[];
  whole?: boolean;
}

/** Lays parts as one step and keeps how they were written. */
export async function layParts(desk: Desk, summary: string, written: readonly Written[], inputs: readonly unknown[], options: LayOptions = {}): Promise<string> {
  const { build, edit, placed } = await laying(desk, written, inputs, options);
  let before: Production | null = null;
  const after = await desk.edit(summary, (doc) => build((before = doc)), edit);
  const made = placed();
  made.kept.push(...looksLost(before!, after));
  return report(after, written, made);
}

/** Refuses what laying these parts would refuse, and changes nothing. */
export async function rehearseParts(desk: Desk, written: readonly Written[], options: LayOptions = {}): Promise<void> {
  const { build, edit } = await laying(desk, written, [], options);
  await desk.rehearse("Rehearsed", build, edit);
}

async function laying(desk: Desk, written: readonly Written[], inputs: readonly unknown[], options: LayOptions): Promise<{ build: (doc: Production) => Promise<ProductionOp[]>; edit: EditOptions; placed: () => Placed }> {
  const replace = new Set(options.replace ?? []);
  if (replace.size > 0 && !(options.asked !== undefined && (await desk.saidByPerson(options.asked)))) throw new ToolRefusal("Nothing was changed. What the person made, changed or took out is replaced only when they asked for it: send they_asked with their own words, whole sentences copied exactly.");
  let placed: Placed | null = null;
  const build = async (doc: Production): Promise<ProductionOp[]> => {
    const moved = written.find((w) => partState(doc, w.spec.id) !== w.seen);
    if (moved) throw new ChangedMeanwhile(`Nothing was changed. The part "${moved.spec.id}" was changed by somebody else while you wrote it. See it with read_video, and make your change to what is there now.`);
    placed = placeOps(doc, written, { ...(options.after !== undefined ? { after: options.after } : {}), replace, since: await sinceLaid(desk, doc), theirs: await theirClips(desk, doc), lines: await theirLines(desk, doc), whole: options.whole ?? false });
    return placed.ops;
  };
  const edit: EditOptions = {
    moves: true,
    theirs: () => new Set([...(placed?.again ?? []), ...(placed?.went ?? [])]),
    back: () => placed?.back ?? new Set(),
    released: () => new Set([...replace, ...(placed?.went ?? [])]),
    record: async (before, after) => {
      for (const [i, w] of written.entries()) await rememberPart(desk, after, w.spec.id, inputs[i], placed!.laidAs.get(w.spec.id)!);
      await rememberAdjusted(desk, before, after, { room: true, but: new Set(written.map((w) => w.spec.id)) });
    },
    ...(options.asked !== undefined ? { asked: options.asked } : {}),
  };
  return { build, edit, placed: () => placed! };
}

const PART = `Writes one part of the video and lays it on the timeline: in place of the part with the same id, or as a new one. Everything after it moves along. It is one step the person can undo.

A part is {"id": "cold-open", "title": "...", "intent": "what it does for the viewer", "beats": [...], "graphics": [...], "sounds": [...]}.

A beat is a line the narrator says, with what is seen while it is said:
{"say": "The line.", "pictures": [...], "pause_after": 0.35, "pauses": [{"after": "some words", "seconds": 0.6}], "tone": "${NARRATION_TONES.join("|")}", "energy": "calm|neutral|energetic", "rate": 1, "voice_db": 0, "captions": true}
or something that plays by itself:
{"film": "3f2a9c01", "from": "12:04.10", "to": "12:09.80", "sound": 0, "quote": "the words it is played for", "captions": true, "fade_in": 0, "fade_out": 0, "pictures": []}
{"film": "3f2a9c01", "at": "12:04.10", "seconds": 2, "move": "push-in"} (one held frame), {"image": "9b01c2d3", "seconds": 3}, {"card": "Words on the brand's ground", "subtitle": "", "seconds": 2.5}, {"black": true, "seconds": 1}.

Pictures under a line are the same four things, each coming in on words of the line: {"film": "3f2a9c01", "from": "12:04.10", "on_words": "the words it comes on", "sound": "silent"}. The first needs no on_words. Film plays on until the next picture. A line without pictures keeps what was on screen.
Film that is heard can have "pictures" too, seen in front of it while it goes on speaking: {"film": "3f2a9c01", "at": "13:20", "on_words": "words the film says", "seconds": 2}. Each stays for its "seconds", or to the next one or the beat's end.
"sound" is decibels beside the narrator: 0 as loud, -18 barely there, "silent". Film that has the word is levelled to the narrator for you.
Held frames and images can "move" (${STILL_MOVES.join(", ")}), with "closeness" (${Object.keys(CLOSENESS).join(", ")}) and "focus": [across, down] from 0 to 1.
"quote" is checked against the film's transcript, so the words you build on are the words that are heard.

A graphic is {"graphic": its id, "values": {...}, "at": {"beat": 1, "words": "comes on these", "offset": 0}, "seconds": 4, "speed": 1, "place": {"x": 0, "y": 0, "scale": 1}}. Beats count from 1. Pictures in its values are {"film": name, "at": time} or {"image": name}. At most two are on screen at once.
A sound is {"film": name or "music": name, "from": time, "at": {...}, "seconds": 8, "sound": -14, "fade_in": 1, "fade_out": 1}: the sound of a film without its picture, or music. Music and film sounds under speech are turned down by about 12 dB more by themselves while somebody speaks.

Narration is heard in a draft voice until record_final_voice; the answer says when each beat is.`;

const REPLACE = { type: "array", items: { type: "string" }, description: "With they_asked: the ids of those clips of the person's that they asked to be replaced, or of what they took out and want back. Everything else of theirs stays." };
/** What they asked for of their own clips, as the tools that lay parts take it. */
const askedFor = (r: Reading, args: Fields) => ({ replace: r.list(args, "replace", "the request", 200).map(String), ...(typeof args.they_asked === "string" ? { asked: args.they_asked } : {}) });

const AFTER = words('For a new part: the id of the part it comes after, or "start". At the end when left out.');

const writePart: Tool = {
  name: "write_part",
  changes: true,
  description: PART,
  input: inputOf({ part: { type: "object", description: "The whole part." }, after: AFTER, they_asked: ASKED, replace: REPLACE }, ["part"]),
  doing: (a) => `Writing "${said((a.part as Fields | undefined)?.title, 100) || "a part"}"`,
  async run(desk, args) {
    const r = new Reading();
    const asked = askedFor(r, args);
    r.done();
    const spec = readPart(args.part);
    const after = typeof args.after === "string" ? args.after : undefined;
    const written = await prepare(desk, await desk.doc(), spec);
    return layParts(desk, `Wrote "${spec.title}"`, [written], [args.part], { whole: true, ...(after !== undefined ? { after } : {}), ...asked });
  },
};

/** A part's input with some of its beats changed; what is placed by a beat's number follows the beat. */
export function revised(input: Fields, set: readonly { beat: number; to: unknown }[], add: readonly { after: number; beat: unknown }[], whole: Fields): Fields {
  const beats = [...((input.beats as unknown[]) ?? [])];
  const bad = [...set.map((s) => s.beat), ...add.map((a) => a.after)].find((n) => n < 0 || n > beats.length);
  if (bad !== undefined || set.some((s) => s.beat < 1)) throw new ToolRefusal(`Nothing was changed. The part has ${beats.length} beats, counted from 1.`);
  const changes = new Map(set.map((s) => [s.beat, s.to]));
  const out: unknown[] = [];
  /** Where each old beat is now. */
  const now = new Map<number, number>();
  const put = (after: number) => add.filter((a) => a.after === after).forEach((a) => out.push(a.beat));
  put(0);
  beats.forEach((beat, i) => {
    const to = changes.has(i + 1) ? changes.get(i + 1) : beat;
    if (to !== null) {
      out.push(to);
      now.set(i + 1, out.length);
    }
    put(i + 1);
  });
  const follow = (list: unknown) =>
    (Array.isArray(list) ? list : []).flatMap((item) => {
      if (!isRecord(item)) return [item];
      const at = isRecord(item.at) ? item.at : {};
      const beat = now.get(typeof at.beat === "number" ? at.beat : 1);
      // What belonged to a beat that is gone goes with it.
      return beat === undefined ? [] : [{ ...item, at: { ...at, beat } }];
    });
  return { ...input, beats: out, graphics: whole.graphics ?? follow(input.graphics), sounds: whole.sounds ?? follow(input.sounds), ...(whole.title !== undefined ? { title: whole.title } : {}), ...(whole.intent !== undefined ? { intent: whole.intent } : {}) };
}

const revisePart: Tool = {
  name: "revise_part",
  changes: true,
  description:
    "Changes some beats of a part without sending the whole of it: replaces or takes out beats by their number, adds beats after one, or replaces its graphics, sounds, title or intent. Graphics and sounds follow the beats they are placed by. Numbers are those before this change.",
  input: inputOf(
    {
      part: words("The part's id."),
      set: { type: "array", items: { type: "object", properties: { beat: { type: "integer" }, to: { description: "The whole beat as it is to be, or null to take it out." } }, required: ["beat", "to"] } },
      add: { type: "array", items: { type: "object", properties: { after: { type: "integer", description: "0 for the beginning." }, beat: { type: "object" } }, required: ["after", "beat"] } },
      graphics: { type: "array", items: { type: "object" } },
      sounds: { type: "array", items: { type: "object" } },
      title: { type: "string" },
      intent: { type: "string" },
      they_asked: ASKED,
      replace: REPLACE,
    },
    ["part"]
  ),
  doing: (a) => `Reworking "${said(a.part)}"`,
  async run(desk, args) {
    const r = new Reading();
    const id = r.text(args, "part", "the request", 40);
    const set = r.list(args, "set", "the request", 200).map((v, i) => {
      const o = r.object(v, `set[${i}]`, ["beat", "to"]);
      if (!("to" in o)) r.problem(`set[${i}]`, 'needs "to": the beat, or null');
      return { beat: Math.round(r.number(o, "beat", `set[${i}]`, 1, 200) ?? 1), to: o.to };
    });
    const add = r.list(args, "add", "the request", 200).map((v, i) => {
      const o = r.object(v, `add[${i}]`, ["after", "beat"]);
      return { after: Math.round(r.number(o, "after", `add[${i}]`, 0, 200) ?? 0), beat: o.beat };
    });
    const asked = askedFor(r, args);
    r.done();
    const doc = await desk.doc();
    const was = await rememberedPart(desk, doc, id);
    if (!was) throw new ToolRefusal(`Nothing was changed. The part "${id}" ${doc.storyboard?.scenes.some((s) => s.id === id) ? "was changed by hand, so its beats are not known any more: read it with read_video and write it whole, or change its clips with edit_timeline" : "does not exist"}.`);
    const input = revised(was.input as Fields, set, add, args);
    const spec = readPart(input);
    const written = await prepare(desk, doc, spec);
    return layParts(desk, `Reworked "${spec.title}"`, [written], [input], asked);
  },
};

const arrangeParts: Tool = {
  name: "arrange_parts",
  changes: true,
  description: "Puts the parts in this order, back to back. A part left out of the list is taken out of the video.",
  input: inputOf({ parts: { type: "array", items: { type: "string" }, description: "The parts' ids, in order." }, why: words("In a few words, for the video's history."), they_asked: ASKED }, ["parts"]),
  doing: () => "Rearranging the video",
  async run(desk, args) {
    const r = new Reading();
    const parts = r.list(args, "parts", "the request", 400).map(String);
    const why = r.text(args, "why", "the request", 160, false);
    r.done();
    let made: Arranged | null = null;
    let before: Production | null = null;
    const arranged = async (d: Production) => (made = arrangeOps((before = d), parts, await sinceLaid(desk, d), await theirClips(desk, d))).ops;
    const doc = await desk.edit(why || "Rearranged the parts", arranged, {
      moves: true,
      theirs: () => new Set([...(made?.again ?? []), ...(made?.went ?? [])]),
      released: () => made?.went ?? new Set(),
      named: () => made?.named ?? new Set(),
      record: (was, after) => rememberAdjusted(desk, was, after, { room: true }),
      ...(typeof args.they_asked === "string" ? { asked: args.they_asked } : {}),
    });
    const { left } = made!;
    const kept = [...(made! as Arranged).kept, ...looksLost(before!, doc)];
    return `${videoInWords(doc)}${kept.map((k) => `\nNote: ${k}.`).join("")}${left.length > 0 ? `\n\nThese reach over more than one part and were left where they were: ${left.join(", ")}.` : ""}`;
  },
};

const laySound: Tool = {
  name: "lay_sound",
  changes: true,
  description:
    "Lays music or a film's sound over the video from one moment to another, across parts: not tied to one, so it stays where it is when a part changes, and is put right again with the same id. For sound that belongs to one part use the part's sounds.",
  input: inputOf(
    {
      id: words("A short name of your own, such as main-music; the same id replaces it."),
      music: words("A piece from list_media."),
      film: words("Or a film, for its sound."),
      from: { type: ["string", "number"], description: "Where in the recording it begins; 0 when left out." },
      start: { type: ["number", "string"], description: 'Seconds of the video, or the id of the part it starts with.' },
      end: { type: ["number", "string"], description: "Seconds of the video, or the id of the part it ends with; the video's end when left out." },
      sound: { type: "number", description: "Decibels beside the narrator; -12 when left out. It is turned down by about 12 more while somebody speaks." },
      fade_in: { type: "number" },
      fade_out: { type: "number" },
      remove: { type: "boolean", description: "Takes the sound with this id away." },
      they_asked: ASKED,
    },
    ["id"]
  ),
  doing: () => "Working on the sound",
  async run(desk, args) {
    const r = new Reading();
    const id = r.text(args, "id", "the request", 40);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) r.problem("id", "must be small letters, digits and dashes");
    const remove = r.flag(args, "remove", "the request") ?? false;
    const music = r.text(args, "music", "the request", 80, false);
    const film = r.text(args, "film", "the request", 80, false);
    const from = r.time(args, "from", "the request") ?? 0;
    const level = r.number(args, "sound", "the request", -40, 12) ?? -12;
    const fadeIn = r.number(args, "fade_in", "the request", 0, 60) ?? 1;
    const fadeOut = r.number(args, "fade_out", "the request", 0, 60) ?? 2;
    if (!remove && (music === "") === (film === "")) r.problem("the request", "must name a piece of music or a film");
    r.done();
    const clipId = `sound-${id}`;
    const allowed = typeof args.they_asked === "string" ? { asked: args.they_asked } : {};
    if (remove) {
      const doc = await desk.edit(`Took out the sound "${id}"`, (d) => clipsOf(d).filter(({ clip }) => clip.id === clipId).map(({ clip }): ProductionOp => ({ op: "removeClip", clipId: clip.id, ripple: false })), allowed);
      return `The sound "${id}" is gone. ${videoInWords(doc, { loose: true })}`;
    }
    const record = music ? await desk.own(music, "audio") : await desk.film(film);
    const durationUs = record.facts.durationUs ?? 0;
    if (!record.facts.audio) throw new ToolRefusal("Nothing was changed. That has no sound.");
    if (from >= durationUs) throw new ToolRefusal(`Nothing was changed. The recording is ${clock(durationUs)} long.`);
    const heard = music ? await desk.deps.service.loudness(record.mediaId) : ((await desk.deps.hearing.heard({ mediaId: record.mediaId, inUs: from, outUs: Math.min(durationUs, from + 30_000_000) }, desk.signal))?.lufs ?? null);
    const gain = Math.round(Math.min(Math.max((heard === null ? 0 : Math.min(Math.max(-18 - heard, -30), 14)) + level, -96), 24) * 10) / 10;
    let note = "";
    const doc = await desk.edit(`Laid the sound "${id}"`, (d) => {
      const at = (v: unknown, edge: "start" | "end", usual: number): number => {
        if (v === undefined || v === null) return usual;
        if (typeof v === "number") return Math.round(v * d.format.fps);
        const span = typeof v === "string" ? sceneSpan(d, v) : null;
        if (!span) throw new ToolRefusal(`Nothing was changed. "${edge}" must be seconds of the video or the id of a part, and "${String(v).slice(0, 40)}" is neither.`);
        return span[edge];
      };
      const start = at(args.start, "start", 0);
      const wanted = at(args.end, "end", lengthOf(d)) - start;
      const room = Math.floor(((durationUs - from) * d.format.fps) / 1_000_000);
      const duration = Math.min(wanted, room);
      if (duration < 1) throw new ToolRefusal("Nothing was changed. The sound would have no length there.");
      note = duration < wanted ? ` The recording ends after ${secs(duration, d)} s, before the place you named.` : "";
      const others = clipsOf(d).filter(({ clip }) => clip.id !== clipId);
      const track = (music ? [STUDIO_TRACKS.music, STUDIO_TRACKS.sounds, STUDIO_TRACKS.beside] : [STUDIO_TRACKS.room, STUDIO_TRACKS.beside, STUDIO_TRACKS.sounds]).find((t) => !others.some((o) => o.track.id === t && o.clip.start < start + duration && start < o.clip.start + o.clip.duration));
      if (!track) throw new ToolRefusal("Nothing was changed. There are too many sounds at that place already; take one out or end it sooner.");
      const fade = (s: number) => Math.min(Math.floor(duration / 2), Math.round(s * d.format.fps));
      return [
        ...tracksFor(d, new Set([track])),
        ...desk.listing(d, record, music ? "music" : "a-roll", music ? record.originalName : Desk.title(record)),
        ...clipsOf(d).filter(({ clip }) => clip.id === clipId).map(({ clip }): ProductionOp => ({ op: "removeClip", clipId: clip.id, ripple: false })),
        { op: "insertClip", trackId: track, clip: { id: clipId, kind: "audio", start, duration, source: { mediaId: record.mediaId, inUs: from, outUs: Math.min(durationUs, from + framesToSourceSpanUs(duration, d.format.fps)) }, gainDb: [{ frame: 0, value: gain }], fadeInFrames: fade(fadeIn), fadeOutFrames: fade(fadeOut) } },
      ];
    }, allowed);
    const laid = clipsOf(doc).find(({ clip }) => clip.id === clipId)!.clip;
    return `"${id}" plays ${secs(laid.start, doc)}-${secs(laid.start + laid.duration, doc)} s.${note}`;
  },
};

const setLooks: Tool = {
  name: "set_looks",
  changes: true,
  description:
    'Puts transitions and effects from list_looks in the video, or takes them out. A transition goes "into" a part or a clip: {"look": id, "into": "part-id", "seconds": 0.5}. An effect lies "over" a part, a clip or "all": {"look": id, "over": "clip-id", "strength": 1, "point": [0.5, 0.4]}; "to" names the last of several parts. "point" is the place in the picture it is about, from 0 to 1 across and down: look at the picture to find it. Most cuts need nothing.',
  input: inputOf({ add: { type: "array", items: { type: "object" } }, remove: { type: "array", items: { type: "string" }, description: "Their ids, as read_video shows them." }, why: words("For the video's history."), they_asked: ASKED }),
  doing: () => "Working on transitions and effects",
  async run(desk, args) {
    const r = new Reading();
    const add = r.list(args, "add", "the request", 60).map((v, i) => {
      const where = `add[${i}]`;
      const o = r.object(v, where, ["look", "into", "over", "to", "seconds", "strength", "point", "why"]);
      const into = r.text(o, "into", where, 80, false);
      const over = r.text(o, "over", where, 80, false);
      if ((into === "") === (over === "")) r.problem(where, 'needs "into" for a transition or "over" for an effect');
      const p = o.point;
      const point = Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && n >= 0 && n <= 1) ? { x: p[0] as number, y: p[1] as number } : null;
      if (p !== undefined && p !== null && !point) r.problem(`${where}.point`, "must be [across, down], each from 0 to 1");
      return { look: r.text(o, "look", where, 80), into, over, to: r.text(o, "to", where, 80, false), seconds: r.number(o, "seconds", where, 0.1, 4), strength: r.number(o, "strength", where, 0.1, 2), point, why: r.text(o, "why", where, 200, false) };
    });
    const remove = r.list(args, "remove", "the request", 200).map(String);
    const why = r.text(args, "why", "the request", 160, false);
    r.done();
    const { looks } = creativeLibraryOf(await listTechniques().catch(() => []));
    const doc = await desk.edit(
      why || "Changed transitions and effects",
      (d) => {
        let edits: PictureEdit[] = (d.timeline.picture ?? []).filter((e) => !remove.includes(e.id));
        const problems: string[] = remove.filter((id) => !(d.timeline.picture ?? []).some((e) => e.id === id)).map((id) => `there is no "${id}"`);
        const parts = new Set((d.storyboard?.scenes ?? []).map((s) => s.id));
        const clip = (id: string) => shotsOf(d).find((s) => s.clip.id === id)?.clip;
        for (const a of add) {
          const look = looks.get(a.look);
          if (!look || look.recipe.kind !== (a.into ? "transition" : "effect")) {
            problems.push(`there is no ${a.into ? "transition" : "effect"} "${a.look}"`);
            continue;
          }
          const shot = clip(a.into || a.over);
          if (!shot && !parts.has(a.into || a.over) && a.over !== "all") {
            problems.push(`"${a.into || a.over}" is not a part or a picture on the timeline`);
            continue;
          }
          if (needsPlace(look.recipe) && (!shot || !a.point)) {
            problems.push(`${look.name} is about one place in one picture: give a clip and a "point"`);
            continue;
          }
          const base = { id: `look-${randomUUID().slice(0, 8)}`, by: "agent" as const, from: { id: look.id, name: look.name }, ...(a.why ? { why: a.why } : {}) };
          const edit: PictureEdit = a.into
            ? ({ ...base, kind: "transition", into: shot ? { clip: anchorOf(shot) } : { scene: a.into }, recipe: structuredClone(look.recipe), ...(a.seconds !== undefined ? { seconds: a.seconds } : {}) } as TransitionEdit)
            : ({ ...base, kind: "effect", over: a.over === "all" ? { video: true } : shot ? { clip: anchorOf(shot) } : { scenes: { from: a.over, to: parts.has(a.to) ? a.to : a.over } }, recipe: structuredClone(look.recipe), ...(a.strength !== undefined ? { strength: a.strength } : {}), ...(shot && a.point ? { point: a.point } : {}) } as EffectEdit);
          const laid = layEdit(d, edits, edit);
          if (laid.ok) edits = laid.edits;
          else problems.push(`${look.name}: ${laid.why}`);
        }
        if (problems.length > 0) throw new ToolRefusal(`Nothing was changed. ${problems.join("; ")}.`);
        return [{ op: "setPictureEdits", edits }];
      },
      typeof args.they_asked === "string" ? { asked: args.they_asked } : {}
    );
    return `The video has ${doc.timeline.picture?.length ?? 0} transitions and effects:\n${(doc.timeline.picture ?? []).map((e) => `${e.id}: ${e.kind} "${e.recipe.name}"`).join("\n")}`;
  },
};

/** Operations with the short names of media made whole, and the media they bring in. */
async function withMedia(desk: Desk, ops: readonly Fields[]): Promise<{ named: ProductionOp[]; listed: Array<{ record: MediaRecord; role: MediaRole }> }> {
  const listed: Array<{ record: MediaRecord; role: MediaRole }> = [];
  const named: ProductionOp[] = [];
  for (const op of ops) {
    const clip = op.op === "insertClip" && isRecord(op.clip) ? op.clip : null;
    const source = clip && isRecord(clip.source) ? clip.source : null;
    const name = source ? source.mediaId : clip?.kind === "still" ? clip.mediaId : undefined;
    if (!clip || typeof name !== "string") {
      named.push(op as unknown as ProductionOp);
      continue;
    }
    // A clip's sound may be a film's, and a still one of its frames.
    const own = clip.kind === "audio" ? ("audio" as const) : clip.kind === "still" && clip.frameUs === undefined ? ("image" as const) : null;
    const record = (own && (await desk.own(name, own).catch(() => null))) ?? (await desk.film(name).catch(() => null)) ?? [...(await desk.media()).values()].find((m) => m.mediaId === name) ?? null;
    const held = record !== null && (await desk.doc()).media.some((m) => m.mediaId === record.mediaId);
    if (!record || (!held && !(await desk.films()).includes(record) && !(await desk.ownMedia("image")).includes(record) && !(await desk.ownMedia("audio")).includes(record))) throw new ToolRefusal(`Nothing was changed. "${name.slice(0, 80)}" is no film, picture or sound this video may use; list_films and list_media name them.`);
    listed.push({ record, role: record.kind === "audio" ? "music" : record.kind === "image" ? "b-roll" : "a-roll" });
    named.push({ ...op, clip: { ...clip, ...(source ? { source: { ...source, mediaId: record.mediaId } } : { mediaId: record.mediaId }) } } as unknown as ProductionOp);
  }
  return { named, listed };
}

const editTimeline: Tool = {
  name: "edit_timeline",
  changes: true,
  description: 'The timeline\'s own operations, for whatever the other tools do not do: a clip trimmed, moved, split or taken out, its level over time, its framing, its fades, a graphic\'s values, markers, the video\'s name. All of them are one step, and either all are made or none. help("timeline") lists them. Read the part first: clips are named by id, and times are in frames.',
  input: inputOf({ ops: { type: "array", items: { type: "object" } }, why: words("What it does, in a few words, for the video's history."), they_asked: ASKED }, ["ops", "why"]),
  doing: (a) => said(a.why, 160) || "Editing the timeline",
  async run(desk, args) {
    const r = new Reading();
    const ops = r.list(args, "ops", "the request", 1_000);
    const why = r.text(args, "why", "the request", 160);
    for (const [i, op] of ops.entries()) if (!isRecord(op) || typeof op.op !== "string" || !TIMELINE_OPS.includes(op.op)) r.problem(`ops[${i}]`, `is not one of ${TIMELINE_OPS.join(", ")}`);
      else if ("theirs" in op) r.problem(`ops[${i}].theirs`, "is not for you to say");
    if (ops.length === 0) r.problem("the request", "has no operations");
    r.done();
    const { named, listed } = await withMedia(desk, ops as Fields[]);
    let before: Production | null = null;
    const lost = (doc: Production) => looksLost(before!, doc).map((k) => `\nNote: ${k}.`).join("");
    const doc = await desk.edit(why, (d) => ((before = d), [...listed.flatMap(({ record, role }) => desk.listing(d, record, role, record.kind === "video" ? Desk.title(record) : record.originalName)), ...named]), { record: (was, after) => rememberAdjusted(desk, was, after), ...(typeof args.they_asked === "string" ? { asked: args.they_asked } : {}) });
    return `Done. The video is ${secs(lengthOf(doc), doc)} s, revision ${doc.revision}.${lost(doc)}`;
  },
};

export const CUT_TOOLS: readonly Tool[] = [readVideo, writePart, revisePart, arrangeParts, laySound, setLooks, editTimeline];
export type { PartSpec };
