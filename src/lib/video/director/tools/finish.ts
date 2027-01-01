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
import { check, findingsInWords, unanswered } from "../checks";
import { askCritic, CRITICS, narrationDigest } from "../critic";
import { lengthOf } from "../describe";
import { Desk } from "../desk";
import { readPart, type SayBeat } from "../parts";
import { clock, Reading, ToolRefusal } from "../read";
import { excerptOf, render, renderedFile } from "../render";
import { MEASURE_LABELS, sharesOf } from "../rules";
import { DIRECTOR_LIMITS, type Fact } from "../types";
import { Narrator } from "../voice";
import { prepare, rememberedPart, type Written } from "../write";
import { layParts } from "./cut";
import { stretchOnSheets } from "./footage";
import { inputOf, picture, words, type Answer, type Tool } from "./tool";

const secs = (frames: number, doc: Pick<Production, "format">) => (frames / doc.format.fps).toFixed(1);

const recordFinalVoice: Tool = {
  name: "record_final_voice",
  description:
    'Records the narration in the video\'s own voice and lays every part again in its timing. Do it when the words are settled: this voice may be paid for, and each different line is paid once. With "only_price" it says what it would take and records nothing.',
  input: inputOf({ parts: { type: "array", items: { type: "string" }, description: "Only these parts; all of them when left out." }, only_price: { type: "boolean" } }),
  doing: (a) => (a.only_price ? null : "Recording the narration in the video's own voice"),
  async run(desk, args) {
    const r = new Reading();
    const only = r.list(args, "parts", "the request", 400).map(String);
    const price = r.flag(args, "only_price", "the request") ?? false;
    r.done();
    const doc = await desk.doc();
    const narrator = new Narrator(desk);
    const own = await narrator.ownVoice(doc);
    if (!own) throw new ToolRefusal("No voice is set up for this video. Tell the person: a voice is chosen with the brand or in Settings. The draft stands until then.");
    if (!(await desk.record()).brief.narrated) throw new ToolRefusal("The person asked for a video without a narrator's voice.");
    const scenes = (doc.storyboard?.scenes ?? []).filter((s) => only.length === 0 || only.includes(s.id));
    const parts: Array<{ id: string; input: unknown; gone: ReadonlySet<string>; beats: SayBeat[] }> = [];
    const byHand: string[] = [];
    for (const scene of scenes) {
      const was = await rememberedPart(desk, doc, scene.id);
      const narrated = scene.scriptLineIds.some((id) => doc.script?.sections.some((s) => s.lines.some((l) => l.id === id && l.speaker === "narrator")));
      if (was) parts.push({ id: scene.id, input: was.input, gone: was.gone, beats: readPart(was.input).beats.filter((b): b is SayBeat => b.kind === "say") });
      else if (narrated) byHand.push(scene.id);
    }
    const all = parts.flatMap((p) => p.beats);
    const cost = await narrator.cost(doc, all);
    const { narration } = await desk.record();
    const left = narration.cap - narration.used - narration.uncertain;
    const charges = NARRATION_ENGINE_CHARGES[own.engine!];
    if (price) return charges ? `${cost} characters are not recorded yet; the person allows ${Math.max(0, left)} more for this video.` : "This voice costs nothing.";
    if (charges && cost > left) throw new ToolRefusal(`Nothing was recorded. It needs ${cost} characters of the paid voice and the person allows ${Math.max(0, left)} more for this video. Tell them so, or shorten the narration.`);
    for (const [i, beat] of all.entries()) {
      if (desk.signal.aborted) throw new ToolRefusal("The work was stopped. What was recorded is kept.");
      try {
        await narrator.recordOwn(doc, own, beat, all[i - 1]?.text ?? null, all[i + 1]?.text ?? null);
      } catch (error) {
        if (!(error instanceof NarrationError)) throw error;
        throw new ToolRefusal(`The voice service stopped at "${beat.text.slice(0, 80)}": ${error.message}. What was recorded before it is kept and is not paid again.`);
      }
    }
    const written: Written[] = [];
    for (const p of parts) written.push(await prepare(desk, doc, readPart(p.input)));
    const told = written.length > 0 ? await layParts(desk, "Recorded the narration", written, parts.map((p) => p.input), { gone: new Set(parts.flatMap((p) => [...p.gone])) }) : "There is no narration to record.";
    // Heard once, so a word the voice got wrong is known before anybody watches.
    const wrong: string[] = [];
    for (const w of written) {
      for (const [i, v] of w.voices) {
        const beat = w.spec.beats[i];
        if (beat.kind !== "say" || v.voice !== "own" || !v.mediaId) continue;
        const heard = await desk.deps.service.clipWords({ mediaId: v.mediaId, inUs: 0, outUs: v.words.at(-1)?.endUs ?? 1 }, desk.signal).catch(() => null);
        if (heard && heard.length > 0 && wordDifference(beat.text, heard.join(" ")) > 0.34) wrong.push(`"${w.spec.id}" beat ${i + 1}: a listener hears "${heard.join(" ").slice(0, 300)}"`);
      }
    }
    return [told, ...(wrong.length > 0 ? [`Listen to these, they may not say what is written:\n${wrong.join("\n")}`] : []), ...(byHand.length > 0 ? [`These were changed by hand and keep the voice they have: ${byHand.join(", ")}. Write them whole to record them.`] : [])].join("\n");
  },
};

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
    const { renderId } = await render(desk, whole ? doc : excerptOf(doc, ...range), true);
    await desk.deps.files.update(desk.productionId, (rec) => {
      rec.render = { renderId, revision: doc.revision, draft: true, ...(whole ? {} : { fromFrame: range[0] }) };
      if (whole) rec.whole = { renderId, revision: doc.revision, draft: true };
    });
    return `Rendered ${whole ? "all of it" : `${secs(range[0], doc)}-${secs(range[1], doc)} s`}. Watch it with watch, hear it with listen.`;
  },
};

/** The file Claude asked for last, with where in the video it begins. */
async function latest(desk: Desk): Promise<{ file: string; from: number; doc: Production; stale: boolean; seconds: number; facts: Awaited<ReturnType<typeof probeFile>>; whole: boolean }> {
  const [record, doc] = [await desk.record(), await desk.doc()];
  if (!record.render) throw new ToolRefusal("Nothing was rendered yet. Use render first.");
  const job = await desk.deps.service.readRender(desk.productionId, record.render.renderId);
  if (job?.state !== "succeeded") throw new ToolRefusal("The last render is not there any more. Render it again.");
  const file = desk.deps.service.renderFile(desk.productionId, record.render.renderId, "video.mp4");
  const facts = await probeFile(file, desk.signal);
  return { file, facts, doc, from: (record.render.fromFrame ?? 0) / doc.format.fps, seconds: (facts.durationUs ?? 0) / 1e6, stale: record.render.revision !== doc.revision, whole: record.render.fromFrame === undefined };
}

const STALE = "The video was changed since this was rendered.";
const MOST_PICTURES = 320;

/** The rendered video on sheets, each picture under its time in the video, with its loudness and what is where. */
async function seen(desk: Desk, from: number | undefined, to: number | undefined, pictures: number): Promise<{ sheets: Buffer[]; text: string; stale: boolean; whole: boolean }> {
  const v = await latest(desk);
  const [start, end] = [Math.max(0, (from ?? v.from) - v.from), Math.min(v.seconds, (to ?? v.from + v.seconds) - v.from)];
  if (end - start < 0.1) throw new ToolRefusal(`The render holds ${v.from.toFixed(1)}-${(v.from + v.seconds).toFixed(1)} s of the video.`);
  const whole = start === 0 && end === v.seconds;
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
  return { sheets, stale: v.stale, whole: whole && v.whole, text: `${v.stale ? `${STALE} ` : ""}Times are the video's own.\nPARTS ${parts.join("; ")}\nHOW LOUD each half second is, in dB:\n${levels.join("\n")}` };
}

const watch: Tool = {
  name: "watch",
  description: `The rendered video as it is seen: pictures at even steps with their times, and how loud it is. Watch all of it at least once, then the places you doubt closely. Up to ${MOST_PICTURES} pictures; 120 when left out.`,
  input: inputOf({ from: { type: "number", description: "Seconds of the video." }, to: { type: "number" }, pictures: { type: "integer" } }),
  doing: () => "Watching what was made",
  async run(desk, args) {
    const r = new Reading();
    const from = r.number(args, "from", "the request", 0, 100_000);
    const to = r.number(args, "to", "the request", 0, 100_000);
    const pictures = Math.round(r.number(args, "pictures", "the request", 1, MOST_PICTURES) ?? (from === undefined && to === undefined ? 120 : 32));
    r.done();
    const { sheets, text, whole } = await seen(desk, from, to, pictures);
    if (whole) await desk.deps.files.update(desk.productionId, (rec) => void (rec.watched = rec.render?.revision ?? null));
    return [{ type: "text", text }, ...sheets.map(picture)];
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
    const shown = about === "film" ? await seen(desk, undefined, undefined, 160) : null;
    const digest = narrationDigest(await desk.doc());
    const answer = await askCritic(desk, await desk.record(), about!, question, shown && { text: shown.text, files: new Map(shown.sheets.map((b, i) => [`sheet-${String(i + 1).padStart(2, "0")}.jpg`, b])) });
    if (about === "facts") await desk.deps.files.update(desk.productionId, (rec) => void (rec.factsChecked = digest));
    return answer;
  },
};

const acceptFinding: Tool = {
  name: "accept_finding",
  description: "Keeps something a check found as it is, with your reason, which the person can read. For what is meant, never to be done with it.",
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
      rec.accepted = [...rec.accepted.filter((a) => a.id !== id), { id, about: `${finding.about}: ${finding.evidence}`.slice(0, 600), reason, at: desk.deps.now() }].slice(-DIRECTOR_LIMITS.accepted);
    });
    return "Kept as it is.";
  },
};

const keepEvidence: Tool = {
  name: "keep_evidence",
  description: "Keeps what a statement of the narration rests on: words of a film or of a page you read, copied exactly and found there by the server. The person sees them as the video's sources, and the facts are checked against them.",
  input: inputOf({ statement: words("What the narration states."), quote: words("The words that support it, copied exactly."), film: words("The film they are said in,"), page: words("or the address of the page, as you read it.") }, ["statement", "quote"]),
  doing: () => null,
  async run(desk, args) {
    const r = new Reading();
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
    const text = r.text(args, "text", "the request", DIRECTOR_LIMITS.notes, false);
    const replace = r.flag(args, "replace", "the request") ?? false;
    r.done();
    if (!text) return (await desk.record()).notes || "It is empty.";
    const next = replace ? text : [(await desk.record()).notes, text].filter(Boolean).join("\n\n");
    if (next.length > DIRECTOR_LIMITS.notes) throw new ToolRefusal(`The notebook holds ${DIRECTOR_LIMITS.notes} characters. Write it again, shorter, with "replace".`);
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
  description: "Calls the video finished: renders it in full quality and measures that file. It answers with what still stands in the way, or that it is done. Use it when you would put your name to the video. Afterwards the person may ask for changes; then finish again when they are made.",
  input: inputOf({ summary: words("For the person: what the video is and what they might look at first, in a few sentences.") }, ["summary"]),
  doing: () => "Rendering the finished video and checking it",
  async run(desk, args) {
    const r = new Reading();
    const summary = r.text(args, "summary", "the request", 2_000);
    r.done();
    const record = await desk.record();
    if (record.watched === null) throw new ToolRefusal("Not finished: you have not watched the whole of it once. Render it and watch it first.");
    const before = await checked(desk);
    if (before.open > 0) return `NOT FINISHED. ${before.open} must be fixed, or answered with accept_finding:\n${before.text}`;
    const doc = await desk.doc();
    const { renderId } = await render(desk, doc, false);
    await desk.deps.files.update(desk.productionId, (rec) => void (rec.render = rec.whole = { renderId, revision: doc.revision, draft: false }));
    const { open, text } = await checked(desk);
    if (open > 0) return `NOT FINISHED. The finished file shows ${open} more that must be fixed, or answered with accept_finding:\n${text}`;
    const now = await desk.doc();
    if (now.revision !== doc.revision) return "NOT FINISHED. The video was changed while it was rendered. Look at what changed with read_video, and finish again.";
    await desk.keepVersion(`Finished ${desk.deps.now().slice(0, 16).replace("T", " ")} ${renderId.slice(-4)}`);
    await desk.deps.files.update(desk.productionId, (rec) => void (rec.finished = { revision: doc.revision, at: desk.deps.now(), summary }));
    return `Finished. The person has the video and your summary. What was measured, for your last words to them:\n${text}`;
  },
};

export const FINISH_TOOLS: readonly Tool[] = [recordFinalVoice, renderTool, watch, listen, checkTool, askCriticTool, acceptFinding, keepEvidence, notes, tellPerson, finish];
