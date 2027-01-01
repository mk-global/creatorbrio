/**
 * Which lines are asked about for motion graphics, and what an answer makes of
 * the plan (#531). The ledger keeps one record for each scene: the lines it
 * was asked about, as they read then, and every graphic chosen for them. Set
 * beside the plan, it says what is still wanted, what the plan has lost and
 * takes back without a call, and what it no longer holds. Pure.
 *
 * A record is final once it is bought, so a graphic missing from the plan was
 * undone or never committed, and is put back: a person says no to one by
 * deleting its clip, which the plan remembers (`removed`). A line that changes
 * buys something only when it had a graphic, which then no longer fits it.
 */
import { createHash } from "node:crypto";

import { readMotionGraphic } from "@/lib/video/motion/design";
import { CATEGORIES } from "@/lib/video/motion/library-types";
import { heldBy } from "@/lib/video/production/changes";
import { canonicalJson } from "@/lib/video/production/changes/realization";
import { LIMITS } from "@/lib/video/production/limits";
import { graphicBasis, sameWords } from "@/lib/video/production/planned-graphics";
import { isPlanned } from "@/lib/video/production/scene-span";
import type { Clip, GraphicWish, PlannedGraphic, Production } from "@/types/production";
import { sameSubject } from "./earlier-work";
import type { Finding } from "./types";

/** A line as it was asked about; `basis` is what it and the claims it cites said (`graphicBasis`). */
export interface AskedLine {
  lineId: string;
  text: string;
  basis: string;
}

/** What a line is known by with a creator's wish on it (#615): one asked about before is asked about again for the wish, once. */
const wished = (basis: string, wish: GraphicWish | undefined): string => (wish ? createHash("sha256").update(canonicalJson([basis, wish.id, wish.what])).digest("hex") : basis);

/** The wish for a motion graphic each line has, the latest one. */
export const wishesOn = (doc: Production): Map<string, GraphicWish> =>
  new Map(
    (doc.storyboard?.structure?.wishes ?? []).flatMap((wish) => {
      const ids = doc.storyboard!.scenes.find((s) => s.scriptLineIds.includes(wish.fromLineId))?.scriptLineIds ?? [];
      const [from, to] = [ids.indexOf(wish.fromLineId), ids.indexOf(wish.toLineId)];
      return from >= 0 && to >= from ? ids.slice(from, to + 1).map((id) => [id, wish] as const) : [];
    })
  );

/** The wishes that were answered without a graphic, while their lines say what they said then. */
export function wishesRefused(doc: Production, records: ReadonlyMap<string, GraphicsRecord>): GraphicWish[] {
  const on = wishesOn(doc);
  const shown = new Set((doc.storyboard?.structure?.graphics ?? []).map((g) => g.id));
  return [...new Set(on.values())].filter((wish) => {
    const scene = doc.storyboard!.scenes.find((s) => s.scriptLineIds.includes(wish.fromLineId))!;
    const record = records.get(scene.id);
    const lines = scene.scriptLineIds.filter((id) => on.get(id) === wish);
    const entries = lines.map((id) => record?.asked.findLast((a) => a.lineId === id && a.basis === wished(graphicBasis(doc, id, id) ?? "", wish)));
    return entries.every((e) => e !== undefined) && !(record?.graphics ?? []).some((g) => shown.has(g.id) && entries.some((e) => e!.chosen.includes(g.id)) && (lines.includes(g.fromLineId) || lines.includes(g.toLineId)));
  });
}

/**
 * The plan's graphics and wishes once some wishes got no graphic: what a wish was to take the place of comes back, for a
 * request that finds nothing never costs the viewer what was there. Once, so one a person takes away after that stays away.
 */
export function withGivenBack(graphics: readonly PlannedGraphic[], wishes: readonly GraphicWish[], refused: readonly GraphicWish[]): { graphics: PlannedGraphic[]; wishes: GraphicWish[] } {
  const none = new Set(refused.map((w) => w.id));
  const back = new Set(wishes.filter((w) => none.has(w.id)).flatMap((w) => w.instead ?? []));
  return {
    graphics: graphics.map((g) => {
      if (!back.has(g.id) || !g.removed) return g;
      const { removed: _, ...shown } = g;
      return shown;
    }),
    wishes: wishes.map((w) => {
      if (!none.has(w.id) || !w.instead) return w;
      const { instead: _, ...rest } = w;
      return rest;
    }),
  };
}

/** What the ledger keeps for a scene. What was asked and chosen before stays, so going back to earlier words buys nothing. */
export interface GraphicsRecord {
  /** The latest last; `chosen` are the graphics its scene was given by the same answer. */
  asked: Array<AskedLine & { chosen: string[] }>;
  graphics: PlannedGraphic[];
}

/** A narrated scene graphics may be chosen for, with the lines said in it now, in order. */
export interface OpenScene {
  sceneId: string;
  lineIds: readonly string[];
}

/** A scene to ask about. */
export interface SceneAsk {
  sceneId: string;
  lines: AskedLine[];
  /** Its graphics that no longer fit their lines: they stay in the plan, not shown, until the answer replaces them. */
  lapsed: PlannedGraphic[];
  /** Its script was rewritten, so what a person changed of a graphic before is not meant for this one. */
  anew: boolean;
  record: GraphicsRecord | null;
}

export interface GraphicsPlan {
  /** The plan's graphics as they are without a call. */
  graphics: PlannedGraphic[];
  asks: SceneAsk[];
  /** The lines that have a graphic, or whose graphic the person deleted: no other goes there. */
  taken: ReadonlySet<string>;
  /** Those that say the person's own words about lines that changed since. */
  wordsKept: PlannedGraphic[];
}

const texts = (value: object | null, keys: readonly string[]): boolean => value !== null && keys.every((k) => typeof (value as Record<string, unknown>)[k] === "string");

/** Whether what the ledger kept is a record in this shape, with graphics that can still be drawn. */
export function isGraphicsRecord(value: unknown): value is GraphicsRecord {
  const { asked, graphics } = (value ?? {}) as Partial<GraphicsRecord>;
  return (
    Array.isArray(asked) &&
    asked.every((a) => texts(a, ["lineId", "text", "basis"]) && Array.isArray(a.chosen)) &&
    Array.isArray(graphics) &&
    graphics.every((g) => texts(g, ["id", "fromLineId", "toLineId", "basis", "why"]) && CATEGORIES.includes(g.kind) && [g.graphic, ...(g.changed?.graphic ? [g.changed.graphic] : [])].every((graphic) => readMotionGraphic(graphic).ok))
  );
}

/** What is still wanted of the scenes a pass may change, and the plan as far as nothing has to be bought for it. */
export function planGraphics(doc: Production, scenes: readonly OpenScene[], records: ReadonlyMap<string, GraphicsRecord>): GraphicsPlan {
  const planned = doc.storyboard?.structure?.graphics ?? [];
  const said = new Map(scenes.map((s) => [s.sceneId, new Set(s.lineIds)]));
  const text = new Map((doc.script?.sections ?? []).flatMap((s) => s.lines).map((l) => [l.id, l.text]));
  const sceneOf = new Map((doc.storyboard?.scenes ?? []).flatMap((s) => s.scriptLineIds.map((id) => [id, s] as const)));
  const linesOf = ({ fromLineId, toLineId }: PlannedGraphic): string[] => {
    const ids = sceneOf.get(fromLineId)?.scriptLineIds ?? [];
    return ids.slice(ids.indexOf(fromLineId), ids.indexOf(toLineId) + 1);
  };
  const current = (g: PlannedGraphic) => graphicBasis(doc, g.fromLineId, g.toLineId) === g.basis;
  const wishes = wishesOn(doc);
  const asked = (lineId: string): AskedLine => ({ lineId, text: text.get(lineId)!, basis: wished(graphicBasis(doc, lineId, lineId)!, wishes.get(lineId)) });
  const isAnswered = (sceneId: string, lineId: string) => records.get(sceneId)?.asked.some((a) => a.lineId === lineId && a.basis === asked(lineId).basis) ?? false;

  const taken = new Set<string>();
  const take = (g: PlannedGraphic) => linesOf(g).forEach((id) => taken.add(id));
  const wordsKept: PlannedGraphic[] = [];
  const lapsed: PlannedGraphic[] = [];
  const kept = planned.filter((entry) => {
    if (entry.removed) {
      // Asked for there since: the no was to the one that was taken away.
      const scene = sceneOf.get(entry.fromLineId);
      if (current(entry) && !(scene && linesOf(entry).some((id) => wishes.has(id)))) take(entry);
      return true;
    }
    const scene = sceneOf.get(entry.fromLineId);
    if (!scene) return false;
    const open = said.get(scene.id);
    if (open && graphicBasis(doc, entry.fromLineId, entry.toLineId) === null) return false;
    // One whose lines are not all said now waits: they may be again.
    if (open && !current(entry)) {
      if (!sameWords(entry, entry.changed?.graphic ?? entry.graphic)) wordsKept.push(entry);
      else if (linesOf(entry).every((id) => open.has(id))) {
        lapsed.push(entry);
        return true;
      }
    }
    take(entry);
    return true;
  });

  const ids = new Set([...planned.map((g) => g.id), ...doc.timeline.tracks.flatMap((t) => t.clips.map((c) => c.id))]);
  // One the person deleted also says no to those chosen before it for its lines.
  const refused = planned.filter((g) => g.removed);
  const back = scenes.flatMap(({ sceneId }) =>
    (records.get(sceneId)?.graphics ?? []).filter((g, i, all) => {
      if (refused.some((r) => all.findIndex((o) => o.id === r.id) > i && linesOf(r).some((id) => linesOf(g).includes(id)))) return false;
      if (ids.has(g.id) || sceneOf.get(g.fromLineId)?.id !== sceneId || !current(g) || linesOf(g).some((id) => taken.has(id))) return false;
      take(g);
      return true;
    })
  );

  const asks: SceneAsk[] = [];
  const answered = new Set<PlannedGraphic>();
  for (const { sceneId, lineIds } of scenes) {
    const record = records.get(sceneId) ?? null;
    const anew = record !== null && !record.asked.some((a) => sceneOf.get(a.lineId)?.id === sceneId && sameSubject(a.text, text.get(a.lineId) ?? ""));
    const free = lineIds.filter((id) => !taken.has(id));
    const unasked = new Set(free.filter((id) => !record?.asked.some((a) => a.lineId === id && a.basis === asked(id).basis)));
    const own = lapsed.filter((g) => sceneOf.get(g.fromLineId)!.id === sceneId);
    // One whose lines were asked about as they are now has had its answer: another graphic, or none.
    const open = own.filter((g) => linesOf(g).some((id) => unasked.has(id)));
    for (const g of own) if (!open.includes(g)) answered.add(g);
    // One whose lines changed before it was in the plan, or after it was undone, is still to be answered for as they are now.
    const lost = (record?.graphics ?? []).filter((g) => {
      if (ids.has(g.id) || sceneOf.get(g.fromLineId)?.id !== sceneId || graphicBasis(doc, g.fromLineId, g.toLineId) === null) return false;
      const own = linesOf(g);
      return own.every((id) => lineIds.includes(id)) && own.some((id) => unasked.has(id) && record!.asked.findLast((a) => a.lineId === id)?.chosen.includes(g.id));
    });
    const about = new Set([...[...open, ...lost].flatMap(linesOf), ...free.filter((id) => wishes.has(id) && !isAnswered(sceneId, id))]);
    const lines = record && !anew ? free.filter((id) => about.has(id)) : free;
    if (lines.length > 0) asks.push({ sceneId, lines: lines.map(asked), lapsed: open, anew, record });
  }
  return { graphics: [...kept.filter((g) => !answered.has(g)), ...back].slice(0, LIMITS.count.graphics), asks, taken, wordsKept };
}

/** How a graphic looks and where it is, as a person may have set it, apart from what it says. */
const SETTINGS = ["style", "speed", "place"] as const;

/** A graphic chosen in place of one of the same design, with what the person had changed of that one but its words. */
function inheriting(entry: PlannedGraphic, before: PlannedGraphic): PlannedGraphic {
  if (!before.changed) return entry;
  const { graphic: edited, ...changed } = before.changed;
  const theirs = edited ? SETTINGS.filter((key) => canonicalJson(edited[key]) !== canonicalJson(before.graphic[key])) : [];
  const graphic = { ...entry.graphic, ...Object.fromEntries(theirs.map((key) => [key, edited![key]])) };
  if (theirs.length === 0 && Object.keys(changed).length === 0) return entry;
  return { ...entry, changed: { ...changed, ...(theirs.length > 0 ? { graphic } : {}) } };
}

/** The chosen graphics, by scene, each with what the person had changed of the one of its design that it takes the place of: that is also where it is shown, so what it lies over is read after this. */
export function withTheirChanges({ asks }: Pick<GraphicsPlan, "asks">, chosen: ReadonlyMap<string, readonly PlannedGraphic[]>): Map<string, PlannedGraphic[]> {
  return new Map(
    asks.map(({ sceneId, lapsed, anew }) => {
      const before = anew ? [] : [...lapsed];
      const entries = (chosen.get(sceneId) ?? []).map((entry) => {
        const same = before.filter((g) => g.graphic.from !== undefined && g.graphic.from.id === entry.graphic.from?.id);
        const was = same.find((g) => g.fromLineId === entry.fromLineId || g.toLineId === entry.toLineId) ?? same[0];
        if (!was) return entry;
        before.splice(before.indexOf(was), 1);
        return inheriting(entry, was);
      });
      return [sceneId, entries];
    })
  );
}

/**
 * The plan's graphics and each asked scene's record once `chosen`, by scene, has passed every check. A scene with none
 * was answered too: its record says so, and it is not asked again.
 */
export function withChosen({ graphics, asks }: Pick<GraphicsPlan, "graphics" | "asks">, chosen: ReadonlyMap<string, readonly PlannedGraphic[]>): { graphics: PlannedGraphic[]; records: Map<string, GraphicsRecord> } {
  const records = new Map<string, GraphicsRecord>();
  let plan = graphics;
  for (const { sceneId, lines, lapsed, record } of asks) {
    const added = chosen.get(sceneId) ?? [];
    const own = added.map((g) => g.id);
    const replaced = new Set([...lapsed, ...added].map((g) => g.id));
    plan = [...plan.filter((g) => !replaced.has(g.id)), ...added];
    records.set(sceneId, {
      asked: [...(record?.asked ?? []).filter((a) => !lines.some((l) => l.lineId === a.lineId && l.basis === a.basis)), ...lines.map((l) => ({ ...l, chosen: own }))],
      // Those replaced are kept as the person left them, for when their lines say the same again.
      graphics: [...(record?.graphics ?? []).filter((g) => !replaced.has(g.id)), ...lapsed, ...added],
    });
  }
  return { graphics: plan.slice(0, LIMITS.count.graphics), records };
}

/** A checked graphic as an entry of the plan, about its lines as `doc` has them; null when they are no longer a run of one scene. Its id is no clip's. */
export function plannedEntry(doc: Production, chosen: Omit<PlannedGraphic, "id" | "basis" | "changed" | "removed">): PlannedGraphic | null {
  const basis = graphicBasis(doc, chosen.fromLineId, chosen.toLineId);
  if (basis === null) return null;
  const clips = new Set(doc.timeline.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const own = `graphic-${createHash("sha256").update(canonicalJson([basis, chosen])).digest("hex").slice(0, 16)}`;
  let id = own;
  for (let n = 2; clips.has(id); n++) id = `${own}-${n}`;
  return { ...chosen, id, basis };
}

/** What is said of a graphic with the person's own words whose lines changed: only they can say whether it still fits. */
export const wordsKeptFinding = (doc: Production, { fromLineId, toLineId, graphic }: PlannedGraphic): Finding => ({
  code: "graphic_words_kept",
  severity: "info",
  sceneId: doc.storyboard?.scenes.find((s) => s.scriptLineIds.includes(fromLineId))?.id,
  lineIds: [...new Set([fromLineId, toLineId])],
  message: `the motion graphic "${graphic.from?.name ?? "without a name"}" keeps the words you gave it, and what the narrator says there has changed since: check that it still fits`,
});

/** What is said of a graphic the creator asked for and did not get. */
export const wishRefusedFinding = (doc: Production, { fromLineId, toLineId, what }: GraphicWish): Finding => ({
  code: "graphic_wish_refused",
  severity: "info",
  sceneId: doc.storyboard?.scenes.find((s) => s.scriptLineIds.includes(fromLineId))?.id,
  lineIds: [...new Set([fromLineId, toLineId])],
  message: `the motion graphic you asked for (${what.length > 120 ? `${what.slice(0, 120)}...` : what}) was not made: no graphic of the library could show it with only what the lines and their sources say; ask for something else there, or add one from Motion Graphics`,
});

/** Why a graphic read again over other film is left out: what the reader said was wrong, which need not be the film. A verdict kept before reasons were has none. */
export const notPassed = (problem: unknown): string =>
  `the film under it changed, and it was not passed when it was read again${typeof problem === "string" && problem ? ` (${problem.replace(/[.\s]+$/, "")})` : ""}`;

/** What is said of a graphic a person changed when the film under it did: what they changed is never taken away. */
export const filmChangedFinding = ({ fromLineId, toLineId, graphic }: PlannedGraphic): Finding => ({
  code: "graphic_film_changed",
  severity: "info",
  lineIds: [...new Set([fromLineId, toLineId])],
  message: `the film under the motion graphic "${graphic.from?.name ?? "without a name"}", which you changed, is not the film it was checked over: check that it still fits what is seen`,
});

/** The graphics whose clip stayed in a scene the person edited by hand when their lines moved to another: they are not drawn there, and nothing but the person takes them out. */
export const leftBehind = (doc: Production): Finding[] =>
  doc.timeline.tracks.flatMap((t) => t.clips as Clip[]).flatMap((clip): Finding[] => {
    const entry = isPlanned(clip) ? doc.storyboard?.structure?.graphics?.find((g) => g.id === clip.id) : undefined;
    const scene = entry && doc.storyboard!.scenes.find((s) => s.scriptLineIds.includes(entry.fromLineId));
    const held = doc.storyboard?.scenes.find((s) => s.id === clip.sceneId);
    if (!entry || !scene || !held || scene === held || heldBy(doc, held) === null) return [];
    return [{ code: "graphic_not_shown", severity: "info", sceneId: held.id, lineIds: [...new Set([entry.fromLineId, entry.toLineId])], message: `the motion graphic "${entry.graphic.from?.name ?? "without a name"}" is not shown: its lines moved to another scene, and it stayed in one you edited by hand; delete it there, or move its lines back` }];
  });
