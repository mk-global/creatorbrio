/**
 * Steps of edit_timeline that are more than one operation of the engine
 * (#622): several clips moved together, room made for something, and lines the
 * narrator says in a part that is not laid as a whole any more.
 */
import { clipsOf } from "../describe";
import type { Desk } from "../desk";
import type { Draft } from "../draft";
import { inOtherWords, LINE_FIELDS, readLine } from "../parts";
import { Reading, ToolRefusal, type Fields } from "@/lib/claude-session/read";
import { keptByPerson, laidLines, theirClips } from "../remember";
import { sayAgain, sayNew, unsay } from "../speak";
import { shift } from "../timemap";
import { Narrator } from "../voice";

/** What each of them takes. */
const FIELDS = {
  shift: ["op", "from", "by"],
  moveClips: ["op", "clipIds", "by"],
  sayLine: ["op", "lineId", ...LINE_FIELDS],
  newLine: ["op", "part", "at", "room", ...LINE_FIELDS],
  removeLine: ["op", "lineId"],
} as const;
export type Step = keyof typeof FIELDS;
export const STEPS = Object.keys(FIELDS) as Step[];
export const isStep = (name: unknown): name is Step => typeof name === "string" && Object.hasOwn(FIELDS, name);

const MOST_FRAMES = 1_000_000;

/** Makes one of them on the draft. Returns what is worth knowing of it. */
export async function makeStep(desk: Desk, draft: Draft, op: Fields): Promise<string[]> {
  const name = op.op as Step;
  const { doc } = draft;
  const r = new Reading();
  r.object(op, name, FIELDS[name]);
  const whole = (key: string, from: number, needed = true): number => {
    const v = r.number(op, key, name, from, MOST_FRAMES);
    if (v === undefined && needed && (op[key] === undefined || op[key] === null)) r.problem(`${name}.${key}`, "is missing: whole frames");
    return Math.round(v ?? 0);
  };
  if (name === "shift") {
    const [from, by] = [whole("from", 0), whole("by", -MOST_FRAMES)];
    r.done();
    draft.adjusts = true;
    shift(draft, from, by);
    return [];
  }
  if (name === "moveClips") {
    const ids = r.list(op, "clipIds", name, 5_000).map(String);
    const by = whole("by", -MOST_FRAMES);
    r.done();
    draft.adjusts = true;
    for (const id of ids) {
      const found = clipsOf(doc).find(({ clip }) => clip.id === id);
      if (!found) throw new ToolRefusal(`Nothing was changed. moveClips: there is no clip "${id}".`);
      draft.do({ op: "moveClip", clipId: id, start: found.clip.start + by });
    }
    return [];
  }

  const theirs = await theirClips(desk, draft.from, draft.known);
  /** A part that is still laid from its beats says its lines there. */
  const byHand = (part: string) => {
    if (draft.from.storyboard?.scenes.some((s) => s.id === part) && !keptByPerson(draft.from, part, draft.known, draft.slots, theirs)) throw new ToolRefusal(`Nothing was changed. The part "${part}" is laid as you wrote it, so its lines are changed with revise_part.`);
  };
  const narrator = new Narrator(desk);
  if (name === "newLine") {
    const part = r.text(op, "part", name, 40);
    const at = whole("at", 0);
    const room = r.flag(op, "room", name) ?? false;
    const beat = readLine(r, op, name);
    r.done();
    byHand(part);
    return [await sayNew(desk, draft, { part, at, room, beat, spoken: await narrator.line(draft.from, beat, null) })];
  }
  const lineId = r.text(op, "lineId", name, 120);
  const scene = doc.storyboard?.scenes.find((s) => s.scriptLineIds.includes(lineId));
  const line = doc.script?.sections.flatMap((s) => s.lines).find((l) => l.id === lineId);
  if (lineId && (!scene || line?.speaker !== "narrator")) r.problem(`${name}.lineId`, `"${lineId}" is no line of the narrator's; read_video with the part names them`);
  if (name === "removeLine") {
    r.done();
    byHand(scene!.id);
    await unsay(desk, draft, lineId);
    return [];
  }
  const was = scene && (draft.lines.get(scene.id) ?? (await laidLines(desk, draft.from, scene.id, draft.known.get(scene.id))))[lineId]?.beat;
  if (scene && line?.speaker === "narrator" && !was) r.problem(name, `it is not known how "${lineId}" was laid: take it out with removeLine and say it with newLine`);
  const beat = was && readLine(r, op, name, inOtherWords(was, line!.text));
  r.done();
  byHand(scene!.id);
  if (beat!.text !== line!.text) draft.do({ op: "editScriptLine", lineId, text: beat!.text });
  const spoken = await narrator.line(draft.from, beat!, null);
  return (await sayAgain(desk, draft, [{ part: scene!.id, line: lineId, text: beat!.text, beat: beat!, spoken, changes: true, level: op.voice_db !== undefined && op.voice_db !== null }], theirs)).notes;
}
