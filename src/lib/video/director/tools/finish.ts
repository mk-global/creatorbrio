/**
 * Judging the work and bringing it to an end (#622): the video as a file,
 * watched and heard, measured, looked at by a fresh pair of eyes, and the
 * narrator's own voice. Nothing here changes the edit by itself.
 */
import { createHash, randomUUID } from "node:crypto";
import { probeFile } from "@/lib/video/media/facts";
import { asReference, videoSheets } from "@/lib/video/motion/reference";
import { loudnessOf } from "@/lib/video/assistant/watch";
import { locateQuote } from "@/lib/video/autopilot/verification";
import { wordDifference } from "@/lib/video/autopilot/narration-check";
import { hearClip } from "@/lib/video/library/dialogue-check";
import { NARRATION_ENGINE_CHARGES } from "@/lib/video/narration/config";
import { NarrationError } from "@/lib/video/narration/types";
import { sceneSpan } from "@/lib/video/production/scene-span";
import type { Production } from "@/types/production";
import { check, findingsInWords, foundIn, unanswered } from "../checks";
import { askCritic, CRITICS, factInWords, narrationDigest } from "../critic";
import { lengthOf } from "../describe";
import { Desk } from "../desk";
import type { Draft } from "../draft";
import { inOtherWords } from "../parts";
import { sayAgain, type Again } from "../speak";
import { clock, Reading, ToolRefusal } from "@/lib/claude-session/read";
import { SESSION_LIMITS } from "@/lib/claude-session/types";
import { excerptOf, render, renderedFile } from "../render";
import { MEASURE_LABELS, sharesOf } from "../rules";
import { DIRECTOR_LIMITS, type Fact } from "../types";
import { Narrator } from "../voice";
import { knownParts, laidLines, slotsOf, theirClips } from "../remember";
import { partStates } from "../write";
import { sideEffects } from "./cut";
import { stretchOnSheets } from "./footage";
import { inputOf, picture, words, type Answer, type Tool } from "./tool";

const secs = (frames: number, doc: Pick<Production, "format">) => (frames / doc.format.fps).toFixed(1);

/** Every line the narrator has in these parts, as it is to be heard now; `unknown` are those nobody knows how they were laid. */
async function narrated(desk: Desk, doc: Production, only: readonly string[]): Promise<{ lines: Array<Omit<Again, "spoken"> & { was: string | null }>; unknown: string[] }> {
  const known = await knownParts(desk, doc);
  const script = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l]));
  const out: Awaited<ReturnType<typeof narrated>> = { lines: [], unknown: [] };
  for (const scene of (doc.storyboard?.scenes ?? []).filter((s) => only.length === 0 || only.includes(s.id))) {
    const laid = await laidLines(desk, doc, scene.id, known.get(scene.id));
    for (const id of scene.scriptLineIds) {
      const line = script.get(id);
      if (line?.speaker !== "narrator") continue;
      if (laid[id]) out.lines.push({ part: scene.id, line: id, text: line.text, beat: inOtherWords(laid[id].beat, line.text), was: laid[id].beat.text === line.text ? laid[id].mediaId : null });
      else out.unknown.push(`"${line.text.slice(0, 80)}" in "${scene.id}"`);
    }
  }
  return out;
}

const recordFinalVoice: Tool = {
  name: "record_final_voice",
  changes: true,
  description:
    'Records the narration in the video\'s own voice and lays it in place of the draft, with everything else at the words it was at, also in parts the person changed. Do it when the words are settled: this voice may be paid for, and each different line is paid once. With "only_price" it says what it would take and records nothing.',
  input: inputOf({ parts: { type: "array", items: { type: "string" }, description: "Only these parts; all of them when left out." }, only_price: { type: "boolean" } }),
  doing: (a) => (a.only_price ? null : "Recording the narration in the video's own voice"),
  async run(desk, args) {
    const r = new Reading();
    const only = r.list(args, "parts", "the request", 400).map(String);
    const price = r.flag(args, "only_price", "the request") ?? false;
    r.done();
    const narrator = new Narrator(desk);
    const doc = await desk.doc();
    const missing = only.filter((id) => !doc.storyboard?.scenes.some((s) => s.id === id));
    if (missing.length > 0) throw new ToolRefusal(`Nothing was recorded. There is no part ${missing.map((id) => `"${id}"`).join(", ")}.`);
    const own = await narrator.ownVoice(doc);
    if (!own) throw new ToolRefusal("No voice is set up for this video. Tell the person: a voice is chosen with the brand or in Settings. The draft stands until then.");
    if (!(await desk.record()).brief.narrated) throw new ToolRefusal("The person asked for a video without a narrator's voice.");

    /** Lays every line as it can be heard now: in the video's own voice once that is recorded, and else in the draft's. */
    const laid = { notes: [] as string[], unsaid: new Set<string>(), said: [] as Again[], unknown: [] as string[], before: doc };
    const lay = async (draft: Draft) => {
      const { lines, unknown } = await narrated(desk, draft.from, only);
      const said: Again[] = [];
      const anew: Again[] = [];
      for (const [i, { was, ...line }] of lines.entries()) {
        const again = { ...line, spoken: await narrator.line(draft.from, line.beat, lines[i + 1]?.text ?? null) };
        said.push(again);
        if (again.spoken.mediaId !== was || was === null) anew.push(again);
      }
      Object.assign(laid, { said, unknown, before: draft.from }, await sayAgain(desk, draft, anew, await theirClips(desk, draft.from, draft.known)));
    };
    // Nothing is paid for that could not be laid, or that nobody says any more.
    await desk.rehearse("Rehearsed", lay);
    const wanted = laid.said.filter((l) => !laid.unsaid.has(l.line));
    const cost = await narrator.cost(doc, wanted.map((l) => l.beat));
    const { narration } = await desk.record();
    const left = narration.cap - narration.used - narration.uncertain;
    const charges = NARRATION_ENGINE_CHARGES[own.engine!];
    if (price) return charges ? `${cost} characters are not recorded yet; the person allows ${Math.max(0, left)} more for this video.` : "This voice costs nothing.";
    if (charges && cost > left) throw new ToolRefusal(`Nothing was recorded. It needs ${cost} characters of the paid voice and the person allows ${Math.max(0, left)} more for this video. Tell them so, or shorten the narration.`);
    for (const [i, { beat }] of wanted.entries()) {
      if (desk.signal.aborted) throw new ToolRefusal("The work was stopped. What was recorded is kept.");
      try {
        await narrator.recordOwn(doc, own, beat, wanted[i - 1]?.text ?? null, wanted[i + 1]?.text ?? null);
      } catch (error) {
        if (!(error instanceof NarrationError)) throw error;
        throw new ToolRefusal(`The voice service stopped at "${beat.text.slice(0, 80)}": ${error.message}. What was recorded before it is kept and is not paid again.`);
      }
    }
    // The person may have changed the video meanwhile: the lines are laid as it is now.
    const after = await desk.edit("Recorded the narration", lay);
    const heard = laid.said.filter((l) => !laid.unsaid.has(l.line));
    // Heard once, so a word the voice got wrong is known before anybody watches.
    const wrong: string[] = [];
    for (const { part, line, text, spoken } of heard) {
      if (spoken.voice !== "own" || !spoken.mediaId) continue;
      const words = await desk.deps.service.clipWords({ mediaId: spoken.mediaId, inUs: 0, outUs: spoken.words.at(-1)?.endUs ?? 1 }, desk.signal).catch(() => null);
      if (words && words.length > 0 && wordDifference(text, words.join(" ")) > 0.34) wrong.push(`${line} in "${part}": a listener hears "${words.join(" ").slice(0, 300)}"`);
    }
    const waiting = heard.filter((l) => l.spoken.voice !== "own").map((l) => `"${l.text.slice(0, 80)}"`);
    const slots = slotsOf(after, await knownParts(desk, after));
    return [
      heard.length === 0 ? "There is no narration to record." : `${heard.length - waiting.length} of ${heard.length} lines are in the video's own voice. The video is ${secs(lengthOf(after), after)} s now: ${[...slots].map(([id, s]) => `"${id}" ${secs(s.start, after)}-${secs(s.end, after)}`).join(", ")}.`,
      ...(waiting.length > 0 ? [`The person changed these meanwhile, so they are not recorded: ${waiting.join(", ")}.`] : []),
      ...[...laid.notes, ...sideEffects(laid.before, after)].map((n) => `Note: ${n}.`),
      ...(wrong.length > 0 ? [`Listen to these, they may not say what is written:\n${wrong.join("\n")}`] : []),
      ...(laid.unknown.length > 0 ? [`These were not laid here, so they keep the voice they have: ${laid.unknown.join(", ")}.`] : []),
    ].join("\n");
  },
};

/** Renders all of the video as it is now and makes that what is watched and heard next. */
async function renderWhole(desk: Desk, doc: Production, draft: boolean): Promise<string> {
  const { renderId } = await render(desk, doc, draft);
  await desk.deps.files.update(desk.productionId, (rec) => {
    rec.render = { renderId, revision: doc.revision, draft, parts: partStates(doc) };
    // The finished file stays the one to download while another look is taken at the same video.
    if (!draft || !rec.whole || rec.whole.draft || rec.whole.revision !== doc.revision) rec.whole = { renderId, revision: doc.revision, draft };
  });
  return renderId;
}

const renderTool: Tool = {
  name: "render",
  description: 'Makes the video a file, so it can be watched: a small quick draft of all of it, or of one stretch, which is much quicker. The finished export is made by finish. The same video is never rendered twice.',
  input: inputOf({ parts: { type: "array", items: { type: "string" }, description: "Only from the first to the last of these parts." }, from: { type: "number", description: "Or from these seconds," }, to: { type: "number", description: "to these." } }),
  doing: () => "Rendering a draft to look at",
  async run(desk, args) {
    const r = new Reading();
    const parts = r.list(args, "parts", "the request", 400).map(String);
    const from = r.number(args, "from", "the request", 0, 100_000);
    const to = r.number(args, "to", "the request", 0, 100_000);
    r.done();
    const doc = await desk.doc();
    const end = lengthOf(doc);
    let range: [number, number] = [Math.round((from ?? 0) * doc.format.fps), to === undefined ? end : Math.round(to * doc.format.fps)];
    if (parts.length > 0) {
      const spans = parts.flatMap((id) => sceneSpan(doc, id) ?? []);
      if (spans.length !== parts.length) throw new ToolRefusal("One of these parts does not exist or has nothing in it.");
      range = [Math.min(...spans.map((s) => s.start)), Math.max(...spans.map((s) => s.end))];
    }
    range = [Math.max(0, range[0]), Math.min(end, range[1])];
    if (range[1] - range[0] < 1) throw new ToolRefusal(`The video is ${secs(end, doc)} s long.`);
    const whole = range[0] === 0 && range[1] === end;
    if (whole) await renderWhole(desk, doc, true);
    else {
      const { renderId } = await render(desk, excerptOf(doc, ...range), true);
      await desk.deps.files.update(desk.productionId, (rec) => void (rec.render = { renderId, revision: doc.revision, draft: true, fromFrame: range[0], parts: partStates(doc) }));
    }
    return `Rendered ${whole ? "all of it" : `${secs(range[0], doc)}-${secs(range[1], doc)} s`}. Watch it with watch, hear it with listen.`;
  },
};

/** The file Claude asked for last, with where in the video it begins. */
async function latest(desk: Desk): Promise<{ file: string; from: number; doc: Production; stale: boolean; seconds: number; facts: Awaited<ReturnType<typeof probeFile>>; parts: Parts }> {
  const [record, doc] = [await desk.record(), await desk.doc()];
  if (!record.render) throw new ToolRefusal("Nothing was rendered yet. Use render first.");
  const job = await desk.deps.service.readRender(desk.productionId, record.render.renderId);
  if (job?.state !== "succeeded") throw new ToolRefusal("The last render is not there any more. Render it again.");
  const file = desk.deps.service.renderFile(desk.productionId, record.render.renderId, "video.mp4");
  const facts = await probeFile(file, desk.signal);
  return { file, facts, doc, from: (record.render.fromFrame ?? 0) / doc.format.fps, seconds: (facts.durationUs ?? 0) / 1e6, stale: record.render.revision !== doc.revision, parts: record.render.parts };
}

const STALE = "The video was changed since this was rendered.";
const MOST_PICTURES = 320;
/** Pictures further apart than this do not show what a part looks like. */
const WATCHED_EVERY_S = 10;
type Parts = ReturnType<typeof partStates>;

/** The rendered video on sheets, each picture under its time in the video, with its loudness and what is where. */
async function seen(desk: Desk, from: number | undefined, to: number | undefined, wanted: number | undefined): Promise<{ sheets: Buffer[]; text: string; parts: Parts }> {
  const v = await latest(desk);
  const [start, end] = [Math.max(0, (from ?? v.from) - v.from), Math.min(v.seconds, (to ?? v.from + v.seconds) - v.from)];
  if (end - start < 0.1) throw new ToolRefusal(`The render holds ${v.from.toFixed(1)}-${(v.from + v.seconds).toFixed(1)} s of the video.`);
  const whole = start === 0 && end === v.seconds;
  const pictures = wanted ?? Math.min(MOST_PICTURES, Math.max(whole ? 120 : 32, Math.ceil((end - start) / 6)));
  const film = await asReference(v.file, "render", v.facts);
  const loud = loudnessOf(v.file, desk.signal);
  let sheets: Buffer[];
  if (whole) {
    const every = Math.max(0.5, v.seconds / pictures);
    sheets = (await videoSheets(film, { every, most: pictures, onSheet: 16, box: { w: 380, h: 380 }, label: (s) => clock((s + v.from) * 1e6).slice(0, -1) }, desk.signal)).map((s) => s.bytes);
  } else {
    sheets = (await stretchOnSheets(v.file, { facts: v.facts }, start * 1e6, end * 1e6, pictures, desk.signal, v.from * 1e6)).map((s) => s.bytes);
  }
  const { db, everyS } = await loud;
  const inside = db.slice(Math.floor(start / everyS), Math.ceil(end / everyS));
  const parts = (v.doc.storyboard?.scenes ?? []).flatMap((s) => {
    const span = sceneSpan(v.doc, s.id);
    return span ? [`${secs(span.start, v.doc)}-${secs(span.end, v.doc)} ${s.id}`] : [];
  });
  const perLine = 20;
  const levels = Array.from({ length: Math.ceil(inside.length / perLine) }, (_, i) => `${(v.from + start + i * perLine * everyS).toFixed(0)} s: ${inside.slice(i * perLine, (i + 1) * perLine).join(" ")}`);
  const inView = Object.entries(v.parts).filter(([, p]) => p.to > v.from + start && p.from < v.from + end);
  const apart = (end - start) / pictures > WATCHED_EVERY_S;
  const shown = apart ? [] : inView.filter(([, p]) => p.from >= v.from + start - 0.25 && p.to <= v.from + end + 0.25);
  const not = inView.filter(([id]) => !shown.some(([other]) => other === id)).map(([id]) => (id ? `"${id}"` : "the video"));
  const partly = not.length === 0 ? "" : `\nNot counted as watched, because ${apart ? `the pictures are more than ${WATCHED_EVERY_S} s apart` : "this is only a piece of it"}: ${not.join(", ")}. A part counts when one look covers all of it.`;
  return { sheets, parts: Object.fromEntries(shown), text: `${v.stale ? `${STALE} ` : ""}Times are the video's own.\nPARTS ${parts.join("; ")}\nHOW LOUD each half second is, in dB:\n${levels.join("\n")}${partly}` };
}

const HEARD_AT_ONCE_S = 60;
/** What is heard in the whole file, a minute at a time. */
async function wordsHeard(desk: Desk): Promise<string> {
  const v = await latest(desk);
  if (!v.facts.audio) return "nothing: the file has no sound";
  const out: string[] = [];
  for (let at = 0; at < v.seconds; at += HEARD_AT_ONCE_S) {
    const to = Math.min(v.seconds, at + HEARD_AT_ONCE_S);
    const heard = await hearClip(v.file, v.facts.audio, { mediaId: "", inUs: Math.round(at * 1e6), outUs: Math.round(to * 1e6) }, desk.signal);
    if (!heard) return "nothing here can listen for words, so judge them from the script";
    out.push(`${clock(at * 1e6)}-${clock(to * 1e6)}: ${heard.join(" ") || "no words"}`);
  }
  return out.join("\n");
}

const watch: Tool = {
  name: "watch",
  description: `The rendered video as it is seen: pictures at even steps with their times, and how loud it is. Every part has to be watched as it finally is before the video can be finished: all of it once, then what you changed since, and the places you doubt closely. Up to ${MOST_PICTURES} pictures; as many as it needs when left out.`,
  input: inputOf({ from: { type: "number", description: "Seconds of the video." }, to: { type: "number" }, pictures: { type: "integer" } }),
  doing: () => "Watching what was made",
  async run(desk, args) {
    const r = new Reading();
    const from = r.number(args, "from", "the request", 0, 100_000);
    const to = r.number(args, "to", "the request", 0, 100_000);
    const pictures = r.number(args, "pictures", "the request", 1, MOST_PICTURES);
    r.done();
    const { sheets, text, parts } = await seen(desk, from, to, pictures === undefined ? undefined : Math.round(pictures));
    await desk.deps.files.update(desk.productionId, (rec) => {
      for (const [id, { state }] of Object.entries(parts)) rec.watched[id] = state;
    });
    return [{ type: "text", text }, ...sheets.map((s) => picture(s))];
  },
};

const listen: Tool = {
  name: "listen",
  description: "What a listener makes out in up to two minutes of the rendered video, with how loud it is: whether every word comes through, where sound stops or jumps.",
  input: inputOf({ from: { type: "number", description: "Seconds of the video." }, to: { type: "number" } }, ["from", "to"]),
  doing: () => "Listening to what was made",
  async run(desk, args) {
    const r = new Reading();
    const from = r.number(args, "from", "the request", 0, 100_000) ?? 0;
    const to = r.number(args, "to", "the request", 0, 100_000) ?? 0;
    if (to <= from || to - from > 120) r.problem("the request", "must be a stretch of at most 120 seconds");
    r.done();
    const v = await latest(desk);
    const range = { mediaId: "", inUs: Math.round(Math.max(0, from - v.from) * 1e6), outUs: Math.round(Math.min(v.seconds, to - v.from) * 1e6) };
    if (range.outUs <= range.inUs) throw new ToolRefusal(`The render holds ${v.from.toFixed(1)}-${(v.from + v.seconds).toFixed(1)} s of the video.`);
    const [heard, { db, everyS }] = await Promise.all([v.facts.audio ? hearClip(v.file, v.facts.audio, range, desk.signal) : null, loudnessOf(v.file, desk.signal)]);
    return `${v.stale ? `${STALE} ` : ""}${heard ? `A listener hears: "${heard.join(" ") || "no words"}"` : "Nothing here can listen for words; only how loud it is was measured."}\nHow loud each half second is from ${from} s, in dB: ${db.slice(Math.floor(range.inUs / 1e6 / everyS), Math.ceil(range.outUs / 1e6 / everyS)).join(" ")}`;
  },
};

/** Measures the video as it is now and keeps what was found. */
export async function checked(desk: Desk): Promise<{ text: string; open: number; file: boolean }> {
  const [doc, record] = [await desk.doc(), await desk.record()];
  const there = await renderedFile(desk, doc);
  const { findings, report, file } = await check(desk, doc, record, there?.file ?? null);
  const after = await desk.deps.files.update(desk.productionId, (r) => void (r.findings = { revision: doc.revision, renderId: there?.renderId ?? null, at: desk.deps.now(), list: findings }));
  const shares = report ? sharesOf(report) : null;
  const balance = shares ? `MEASURED, in percent of the video: ${Object.entries(shares).map(([k, v]) => `${MEASURE_LABELS[k as keyof typeof shares]} ${v.toFixed(0)}%`).join("; ")}.\n` : "";
  return { open: unanswered(findings, after.accepted).length, file, text: `${balance}${findingsInWords(findings, after.accepted)}` };
}

const checkTool: Tool = {
  name: "check",
  description:
    "Measures the video: what was asked for, the creator's rules, footage shown again, words cut, graphics too quick to read, lines without their voice, and on a render of it black pictures, silence and jumps in loudness. It changes nothing. A MUST is fixed or answered with accept_finding before the video can be finished; the others are yours to judge.",
  input: inputOf({}),
  doing: () => "Checking the video",
  run: async (desk) => (await checked(desk)).text,
};

const askCriticTool: Tool = {
  name: "ask_critic",
  description:
    'A fresh pair of eyes that has not seen how the video was made: "facts" checks every statement against the evidence, "story" reads the script as an editor, "film" watches the last render as a viewer. It costs some of the plan; ask when its answer could change something. You decide what to do with it.',
  input: inputOf({ about: { type: "string", enum: [...CRITICS] }, question: words("Something you want judged in particular.") }, ["about"]),
  doing: (a) => ({ facts: "Having the facts checked by a fresh pair of eyes", story: "Having the story read by a fresh pair of eyes", film: "Having the video watched by a fresh pair of eyes" })[String(a.about)] ?? "Asking for a second opinion",
  async run(desk, args): Promise<Answer> {
    const r = new Reading();
    const about = r.oneOf(args, "about", "the request", CRITICS);
    const question = r.text(args, "question", "the request", 2_000, false);
    if (!about) r.problem("about", "is missing");
    r.done();
    const doc = await desk.doc();
    const digest = narrationDigest(doc);
    let shown: { sheets: Buffer[]; text: string } | null = null;
    if (about === "film") {
      // Always the whole video as it is now, whatever was rendered last.
      await renderWhole(desk, doc, true);
      const [pictures, heard] = await Promise.all([seen(desk, undefined, undefined, 160), wordsHeard(desk)]);
      shown = { sheets: pictures.sheets, text: `${pictures.text}\nWHAT A LISTENER HEARS IN IT\n${heard}` };
    }
    const answer = await askCritic(desk, await desk.record(), about!, question, shown && { text: shown.text, files: new Map(shown.sheets.map((b, i) => [`sheet-${String(i + 1).padStart(2, "0")}.jpg`, b])) });
    if (about === "facts") await desk.deps.files.update(desk.productionId, (rec) => void (rec.factsChecked = digest));
    return answer;
  },
};

const acceptFinding: Tool = {
  name: "accept_finding",
  description: "Keeps something a check found as it is, with your reason, which the person can read. For what is meant, never to be done with it. It holds for what was found: when that becomes something else, it is asked again.",
  input: inputOf({ id: words("The finding's id."), reason: words("Why the video is better this way, or why it cannot be helped.") }, ["id", "reason"]),
  doing: () => null,
  async run(desk, args) {
    const r = new Reading();
    const id = r.text(args, "id", "the request", 20);
    const reason = r.text(args, "reason", "the request", 600);
    r.done();
    const finding = (await desk.record()).findings?.list.find((f) => f.id === id);
    if (!finding) throw new ToolRefusal(`The last check found nothing called "${id}".`);
    await desk.deps.files.update(desk.productionId, (rec) => {
      rec.accepted = [...rec.accepted.filter((a) => a.id !== id), { id, about: foundIn(finding), reason, at: desk.deps.now() }].slice(-DIRECTOR_LIMITS.accepted);
    });
    return "Kept as it is.";
  },
};

const keepEvidence: Tool = {
  name: "keep_evidence",
  description: "Keeps what a statement of the narration rests on: words of a film or of a page you read, copied exactly and found there by the server. The person sees them as the video's sources, and the facts are checked against them. With nothing it reads you what is kept; with remove it takes one out that the video does not rest on any more.",
  input: inputOf({ statement: words("What the narration states."), quote: words("The words that support it, copied exactly."), film: words("The film they are said in,"), page: words("or the address of the page, as you read it."), remove: words("Instead: the id of one to take out.") }),
  doing: () => null,
  async run(desk, args) {
    const r = new Reading();
    if (Object.keys(args).length === 0) return (await desk.record()).facts.map(factInWords).join("\n") || "Nothing is kept yet.";
    const remove = r.text(args, "remove", "the request", 20, false);
    if (remove) {
      const { facts } = await desk.record();
      if (!facts.some((f) => f.id === remove)) throw new ToolRefusal(`Nothing is kept as "${remove}".`);
      await desk.deps.files.update(desk.productionId, (rec) => void (rec.facts = rec.facts.filter((f) => f.id !== remove)));
      return "Taken out.";
    }
    const statement = r.text(args, "statement", "the request", 600);
    const quote = r.text(args, "quote", "the request", 1_200);
    const film = r.text(args, "film", "the request", 80, false);
    const page = r.text(args, "page", "the request", 2_000, false);
    if ((film === "") === (page === "")) r.problem("the request", "must name a film or a page");
    r.done();
    let from: Fact["from"];
    if (film) {
      const record = await desk.film(film);
      const span = (await desk.library())?.resolveQuote(record.mediaId, quote);
      if (!span) throw new ToolRefusal(`The film "${film}" does not say that, as far as its transcript goes. Copy the words as read_film gives them.`);
      from = { kind: "film", mediaId: record.mediaId, inUs: span.range.inUs, outUs: span.range.outUs };
    } else {
      const read = (await desk.deps.files.readPage(desk.productionId, page)) as { title: string; text: string } | null;
      if (!read) throw new ToolRefusal("That page was not read with read_page.");
      if (!locateQuote(read.text, quote)) throw new ToolRefusal("The page does not say that. Copy the words as they are on it.");
      from = { kind: "page", url: page, title: read.title };
    }
    const id = createHash("sha256").update(JSON.stringify([statement, quote, from])).digest("hex").slice(0, 8);
    await desk.deps.files.update(desk.productionId, (rec) => {
      if (rec.facts.some((f) => f.id === id)) return false;
      rec.facts = [...rec.facts, { id, statement, quote, from }].slice(-DIRECTOR_LIMITS.facts);
    });
    return `Kept as ${id}.`;
  },
};

const notes: Tool = {
  name: "notes",
  description: "Your notebook for this video: the idea, decisions and why, what you found and where, what is left to do. It outlives this conversation, so write down what you would need to go on without it. The person can read it. Without text it is read to you.",
  input: inputOf({ text: words("What to keep."), replace: { type: "boolean", description: "Instead of all that is there; otherwise it is added." } }),
  doing: () => null,
  async run(desk, args) {
    const r = new Reading();
    const text = r.text(args, "text", "the request", SESSION_LIMITS.notes, false);
    const replace = r.flag(args, "replace", "the request") ?? false;
    r.done();
    if (!text) return (await desk.record()).notes || "It is empty.";
    const next = replace ? text : [(await desk.record()).notes, text].filter(Boolean).join("\n\n");
    if (next.length > SESSION_LIMITS.notes) throw new ToolRefusal(`The notebook holds ${SESSION_LIMITS.notes} characters. Write it again, shorter, with "replace".`);
    await desk.deps.files.update(desk.productionId, (rec) => void (rec.notes = next));
    return "Kept.";
  },
};

const tellPerson: Tool = {
  name: "tell_person",
  description: "Says something to the person while you work, in the conversation they see: a decision they would want to know of, or a question. Going on without an answer is usual; end your turn when you cannot. What you write as your answer at the end of a turn reaches them too, so do not say it twice.",
  input: inputOf({ text: words("In plain words, short.") }, ["text"]),
  doing: () => null,
  async run(desk, args) {
    const r = new Reading();
    const text = r.text(args, "text", "the request", DIRECTOR_LIMITS.message);
    r.done();
    await desk.deps.files.update(desk.productionId, (rec) => void rec.messages.push({ id: randomUUID(), from: "claude", text, at: desk.deps.now() }));
    return "Said.";
  },
};

const finish: Tool = {
  name: "finish",
  changes: true,
  description: "Calls the video finished: renders it in full quality and measures that file. It answers with what still stands in the way, or that it is done. Use it when you would put your name to the video. Afterwards the person may ask for changes; then finish again when they are made.",
  input: inputOf({ summary: words("For the person: what the video is and what they might look at first, in a few sentences.") }, ["summary"]),
  doing: () => "Rendering the finished video and checking it",
  async run(desk, args) {
    const r = new Reading();
    const summary = r.text(args, "summary", "the request", 2_000);
    r.done();
    const { watched } = await desk.record();
    const unseen = Object.entries(partStates(await desk.doc())).filter(([id, p]) => watched[id] !== p.state).map(([id, p]) => `${id ? `"${id}" ` : ""}${p.from.toFixed(1)}-${p.to.toFixed(1)} s`);
    if (unseen.length > 0) throw new ToolRefusal(`Not finished: you have not watched this as it is now: ${unseen.slice(0, 30).join(", ")}. Render it and watch it first; a stretch is enough for what you changed.`);
    const before = await checked(desk);
    if (before.open > 0) return `NOT FINISHED. ${before.open} must be fixed, or answered with accept_finding:\n${before.text}`;
    const doc = await desk.doc();
    const renderId = await renderWhole(desk, doc, false);
    const { open, text } = await checked(desk);
    if (open > 0) return `NOT FINISHED. The finished file shows ${open} more that must be fixed, or answered with accept_finding:\n${text}`;
    const now = await desk.doc();
    if (now.revision !== doc.revision) return "NOT FINISHED. The video was changed while it was rendered. Look at what changed with read_video, and finish again.";
    const kept = await desk.keepVersion(`finished-${doc.revision}-${renderId.slice(-4)}`);
    await desk.deps.files.update(desk.productionId, (rec) => void (rec.finished = { revision: doc.revision, at: desk.deps.now(), summary }));
    return `Finished. The person has the video and your summary.${kept ? "" : " It could not be kept as a version to go back to; undo still reaches it."} What was measured, for your last words to them:\n${text}`;
  },
};

export const FINISH_TOOLS: readonly Tool[] = [recordFinalVoice, renderTool, watch, listen, checkTool, askCriticTool, acceptFinding, keepEvidence, notes, tellPerson, finish];
