/**
 * A production's plan as something to work on (#556): the assistant's edits
 * change a copy of the script and the storyboard, and `draftOps` says, as one
 * change set's operations, how to get from the stored plan to it. Only the
 * plan is written. A scene automatic production made is made again from its
 * plan, so nothing here touches its clips; one the person changed by hand is
 * left alone unless they agreed to have it made again (`replace`).
 */
import { heldBy, type HistoryStep, type ProductionOp, type ScenePatch } from "@/lib/video/production/changes";
import { layoutOps, shownLabel, type Layout } from "../autopilot/materialize";
import type { PictureEdit } from "@/types/picture";
import type { Clip, Production, Scene, Script, ScriptLine, StoryStructure } from "@/types/production";

export interface Draft {
  readonly doc: Production;
  sections: Script["sections"];
  chapters: NonNullable<Script["chapters"]>;
  scenes: Scene[];
  structure: StoryStructure | null;
  /** Clips the person made that they asked to take away. */
  clips: Set<string>;
  /** The transitions and effects on the picture (#615). */
  picture: PictureEdit[];
  /** Media the plan now needs in the production, with its label (#559). */
  media: Map<string, string>;
}

export function draftOf(doc: Production): Draft {
  return {
    doc,
    sections: structuredClone(doc.script?.sections ?? []),
    chapters: structuredClone(doc.script?.chapters ?? []),
    scenes: structuredClone(doc.storyboard?.scenes ?? []),
    structure: structuredClone(doc.storyboard?.structure ?? null),
    clips: new Set(),
    picture: structuredClone(doc.timeline.picture ?? []),
    media: new Map(),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const linesOf = (sections: Script["sections"]): Map<string, ScriptLine> => new Map(sections.flatMap((s) => s.lines.map((l) => [l.id, l])));
const clipsOf = (doc: Production, sceneId: string): string[] => doc.timeline.tracks.flatMap((t) => (t.clips as Clip[]).filter((c) => c.sceneId === sceneId).map((c) => c.id));

/** The parts of a scene's plan a creator's words can change. */
const PLANNED = ["title", "scriptLineIds", "durationTargetMs", "visual", "captions", "cut"] as const;

/** The scenes whose plan or words differ from the stored ones, by id; new ones are not among them. */
export function changedScenes(draft: Draft): Set<string> {
  const before = new Map((draft.doc.storyboard?.scenes ?? []).map((s) => [s.id, s]));
  const was = linesOf(draft.doc.script?.sections ?? []);
  const now = linesOf(draft.sections);
  const after = new Map(draft.scenes.map((s) => [s.id, s]));
  const out = new Set<string>();
  for (const [id, scene] of before) {
    const next = after.get(id);
    if (!next || PLANNED.some((k) => !same(scene[k], next[k])) || next.scriptLineIds.some((l) => !same(was.get(l), now.get(l)))) out.add(id);
  }
  return out;
}

/** The changed scenes that hold work done by hand, with what holds each. The video's ending is made in its last scene. */
export function handmade(draft: Draft): Array<{ scene: Scene; why: string }> {
  const changed = changedScenes(draft);
  const last = draft.doc.storyboard?.scenes.at(-1);
  if (last && !same(draft.doc.storyboard?.structure?.direction?.ending, draft.structure?.direction?.ending)) changed.add(last.id);
  return (draft.doc.storyboard?.scenes ?? []).flatMap((scene) => {
    const why = changed.has(scene.id) ? heldBy(draft.doc, scene) : null;
    return why ? [{ scene, why }] : [];
  });
}

/** Words from the production on one line, so nothing in them can stand as a section of what the model reads. */
export const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The lines a creator wrote in the script themselves: decided by them, and in no change of the assistant's. */
export function typedLines(doc: Production, assistants: ReadonlySet<string>): Set<string> {
  return new Set([...linesOf(doc.script?.sections ?? []).values()].filter((l) => !l.spoken && l.author?.by === "user" && !assistants.has(l.author.changeSetId)).map((l) => l.id));
}

/** How a scene's title stands among the words a creator typed. */
export const titleOf = (sceneId: string): string => `title of ${sceneId}`;

/**
 * The scenes whose title a creator wrote themselves (`titleOf`), as the video's history has it: a title says nothing of
 * who wrote it. One that came back with an earlier version is theirs when those are words they gave that scene.
 */
export function typedTitles(history: readonly HistoryStep[], assistants: ReadonlySet<string>): Set<string> {
  const typed = new Set<string>();
  const given = new Set<string>();
  const titles = (doc: Production) => new Map((doc.storyboard?.scenes ?? []).map((s) => [s.id, s.title]));
  for (const step of history) {
    const was = titles(step.before);
    const back = step.label.startsWith("Restore ");
    const byHand = step.runId === null && !back && !step.changeSetIds.some((id) => assistants.has(id));
    for (const [id, title] of titles(step.after)) {
      if (!was.has(id) || was.get(id) === title) continue;
      const words = JSON.stringify([id, title]);
      if (byHand) given.add(words);
      if (byHand || (back && given.has(words))) typed.add(titleOf(id));
      else typed.delete(titleOf(id));
    }
  }
  return typed;
}

/**
 * The words a creator wrote themselves that the draft would change or take away without their having asked about them:
 * a request about one line or title they pointed at (`only`), or that highlighted most of a line, is about that; an idea of a review never is.
 */
export function typedLost(draft: Draft, typed: ReadonlySet<string>, about: { only?: string | null; highlighted?: string }): string[] {
  const now = linesOf(draft.sections);
  const lost = [...linesOf(draft.doc.script?.sections ?? []).values()].filter((l) => now.get(l.id)?.text !== l.text);
  const meant = (l: ScriptLine) => l.id === about.only || (!!about.highlighted && (about.highlighted.includes(l.text) || (l.text.includes(about.highlighted) && about.highlighted.length * 2 >= l.text.length)));
  const titles = new Map(draft.scenes.map((s) => [s.id, s.title]));
  const scenes = (draft.doc.storyboard?.scenes ?? []).filter((s) => typed.has(titleOf(s.id)) && about.only !== titleOf(s.id) && titles.get(s.id) !== s.title);
  return [...lost.filter((l) => typed.has(l.id) && !meant(l)).map((l) => l.text), ...scenes.map((s) => s.title)];
}

/** What a change to the whole video leaves as it is, because the creator edited it by hand: said, never lost without asking. */
export function keptByHand(draft: Draft): string[] {
  const [was, now] = [draft.doc.storyboard?.structure?.direction, draft.structure?.direction];
  if (!now) return [];
  const changed = changedScenes(draft);
  const lines = linesOf(draft.sections);
  return (draft.doc.storyboard?.scenes ?? []).flatMap((scene) => {
    if (changed.has(scene.id) || !heldBy(draft.doc, scene)) return [];
    const quoted = scene.scriptLineIds.some((id) => lines.get(id)?.spoken);
    const what = quoted ? (was?.dialogueCaptions !== now.dialogueCaptions ? "the captions" : null) : was?.filmSound !== now.filmSound && !scene.cut?.filmSound ? "the film's sound" : null;
    const label = was?.episodes && !now.episodes ? shownLabel(draft.doc, scene.id)?.text : null;
    return [
      ...(what ? [`${what} in “${flat(scene.title)}” ${what === "the captions" ? "stay" : "stays"} as they were, because you edited it by hand`.replace("stays as they were", "stays as it was")] : []),
      ...(label ? [`“${flat(label)}” stays on screen in “${flat(scene.title)}”, because you edited it by hand; delete it on the timeline to take it off`] : []),
    ];
  });
}

/** The clips that go with the draft: those asked to go, and those of the scenes that go. */
function clipsRemoved(draft: Draft): Set<string> {
  const kept = new Set(draft.scenes.map((s) => s.id));
  return new Set([...draft.clips, ...(draft.doc.storyboard?.scenes ?? []).filter((s) => !kept.has(s.id)).flatMap((s) => clipsOf(draft.doc, s.id))]);
}

/**
 * How the scenes follow one another once some go or change places, and with them what a person placed outside them; null
 * when neither happens. Done with the change itself: afterwards nothing says where a scene that is gone was.
 */
export function relaid(draft: Draft): Layout | null {
  const before = (draft.doc.storyboard?.scenes ?? []).map((s) => s.id);
  const order = draft.scenes.map((s) => s.id);
  const stays = new Set(order);
  const was = new Set(before);
  if (before.every((id) => stays.has(id)) && same(before, order.filter((id) => was.has(id)))) return null;
  return layoutOps(draft.doc, { order, without: clipsRemoved(draft) });
}

/**
 * The operations that make the stored plan the drafted one. `replace` names the scenes whose hand edits the person agreed
 * to give up: each is handed back to automatic production as it stands, its clips recorded as the scene's realization, so
 * it keeps its place, and what lies over or after it, until it is made again.
 */
export function draftOps(draft: Draft, replace: ReadonlySet<string> = new Set()): ProductionOp[] {
  const { doc } = draft;
  const ops: ProductionOp[] = [];
  const before = doc.storyboard?.scenes ?? [];
  const kept = new Set(draft.scenes.map((s) => s.id));
  const gone = before.filter((s) => !kept.has(s.id));
  for (const clipId of clipsRemoved(draft)) ops.push({ op: "removeClip", clipId, ripple: false });
  for (const s of before) {
    if (!kept.has(s.id) || !replace.has(s.id)) continue;
    const { take } = s.realization ?? {};
    ops.push({ op: "setSceneRealization", sceneId: s.id, realization: { clipIds: clipsOf(doc, s.id).filter((id) => !draft.clips.has(id)), ...(take ? { take } : {}) } });
  }

  // Footage quoted for the first time joins the production before the line that quotes it.
  const present = new Set(doc.media.map((m) => m.mediaId));
  for (const { spoken } of linesOf(draft.sections).values()) {
    if (!spoken || present.has(spoken.mediaId)) continue;
    present.add(spoken.mediaId);
    ops.push({ op: "addMedia", media: { mediaId: spoken.mediaId, role: "a-roll", label: "Quoted footage" } });
  }

  const was = linesOf(doc.script?.sections ?? []);
  const sections = new Set((doc.script?.sections ?? []).map((s) => s.id));
  draft.sections.forEach((section, i) => {
    if (!sections.has(section.id)) ops.push({ op: "addScriptSection", section: { ...section, lines: [] }, afterSectionId: draft.sections[i - 1]?.id ?? null });
    section.lines.forEach((line, k) => {
      const old = was.get(line.id);
      if (!old) ops.push({ op: "insertScriptLine", sectionId: section.id, afterLineId: section.lines[k - 1]?.id ?? null, line });
      else if (!same(old, line)) {
        ops.push({
          op: "editScriptLine",
          lineId: line.id,
          ...(old.text !== line.text ? { text: line.text } : {}),
          ...(!same(old.claimIds, line.claimIds) ? { claimIds: line.claimIds } : {}),
          ...(!same(old.delivery, line.delivery) ? { delivery: line.delivery ?? null } : {}),
          ...(old.estimatedMs !== line.estimatedMs ? { estimatedMs: line.estimatedMs ?? null } : {}),
        });
      }
    });
  });

  const stored = new Map(before.map((s) => [s.id, s]));
  draft.scenes.forEach((scene, i) => {
    const old = stored.get(scene.id);
    if (!old) {
      const { id, title, purpose, scriptLineIds, durationTargetMs, visual, audio, captions, slots, frames, cut } = scene;
      ops.push({ op: "addScene", scene: { id, title, purpose, scriptLineIds, durationTargetMs, visual, audio, captions, slots, frames, ...(cut ? { cut } : {}) }, afterSceneId: draft.scenes[i - 1]?.id ?? null });
      return;
    }
    const changed = PLANNED.filter((k) => !same(old[k], scene[k]));
    // Planned again even when only its words change, so a scene the person had marked is automatic production's to make.
    if (changed.length === 0 && replace.has(scene.id)) changed.push("title");
    if (changed.length > 0) ops.push({ op: "editScene", sceneId: scene.id, patch: Object.fromEntries(changed.map((k) => [k, scene[k] ?? null])) as ScenePatch });
  });
  for (const s of gone) ops.push({ op: "removeScene", sceneId: s.id });
  const now = linesOf(draft.sections);
  for (const lineId of was.keys()) if (!now.has(lineId)) ops.push({ op: "removeScriptLine", lineId });

  // Where each scene is after the operations above, to say only when the order still differs.
  const order = before.filter((s) => kept.has(s.id)).map((s) => s.id);
  draft.scenes.forEach((s, i) => {
    if (!stored.has(s.id)) order.splice(i === 0 ? 0 : order.indexOf(draft.scenes[i - 1].id) + 1, 0, s.id);
  });
  const wanted = draft.scenes.map((s) => s.id);
  if (!same(order, wanted)) ops.push({ op: "reorderScenes", sceneIds: wanted });
  if (!same(doc.script?.chapters ?? [], draft.chapters)) ops.push({ op: "setScriptChapters", chapters: draft.chapters });
  for (const [mediaId, label] of draft.media) if (!doc.media.some((m) => m.mediaId === mediaId)) ops.push({ op: "addMedia", media: { mediaId, role: "music", label } });
  if (!same(doc.storyboard?.structure ?? null, draft.structure)) ops.push({ op: "setStoryStructure", structure: draft.structure });
  if (!same(doc.timeline.picture ?? [], draft.picture)) ops.push({ op: "setPictureEdits", edits: draft.picture });
  return ops;
}
