/**
 * Structural checks for the storyboard (spec 04 §2): scenes, visual and audio
 * plans, asset slots, approvals, realisation records and frames.
 *
 * References inside one scene (a layer naming one of the scene's slots) are
 * checked here; references to other sections (script lines, clips, comments,
 * media) are checked in `invariants.ts`.
 */

import {
  CAMERA_MOVES,
  FILM_SOUNDS,
  MUSIC_LEVELS,
  SCENE_PURPOSES,
  SCENE_STATUSES,
  SLOT_KINDS,
  SOURCING_ROUTES,
  STORY_PATTERNS,
  SUBJECT_FRAMINGS,
  TEXT_ROLES,
  VISUAL_MODES,
  GRAPHICS_LAYERS,
} from "@/types/production";
import { storyPlanProblem } from "@/lib/story-plan";
import { CATEGORIES } from "@/lib/video/motion/library-types";
import { LIMITS } from "./limits";
import {
  array,
  at,
  bool,
  has,
  id,
  int,
  isPlainObject,
  jsonValue,
  num,
  oneOf,
  pattern,
  sha256,
  shape,
  text,
  timestamp,
  type Issues,
  type Rec,
} from "./primitives";
import { checkNarrationDirection } from "./shape-narration";
import { checkCapabilityCall, checkProvenance, checkTransition } from "./shape-timeline";
import { MAX_PRODUCTION_DURATION_MS, MAX_SOURCE_US } from "./time";

const T = LIMITS.text;
const C = LIMITS.count;

export function checkStoryboard(issues: Issues, value: unknown, path: string): void {
  const o = shape(issues, value, path, ["id", "scenes", "structure", "status"]);
  if (!o) return;
  id(issues, o.id, at(path, "id"));
  array(issues, o.scenes, at(path, "scenes"), C.scenes)?.forEach((s, i) => checkScene(issues, s, at(at(path, "scenes"), i)));
  if (o.structure !== null) {
    const sp = at(path, "structure");
    const st = shape(issues, o.structure, sp, ["pattern", "hookSceneId", "targetDurationMs", "rationale"], ["plan", "direction", "music", "graphics", "wishes"]);
    if (st) {
      oneOf(issues, st.pattern, at(sp, "pattern"), STORY_PATTERNS);
      id(issues, st.hookSceneId, at(sp, "hookSceneId"));
      int(issues, st.targetDurationMs, at(sp, "targetDurationMs"), 1, MAX_PRODUCTION_DURATION_MS);
      text(issues, st.rationale, at(sp, "rationale"), T.rationale);
      if (has(st, "plan")) {
        const problem = storyPlanProblem(st.plan);
        if (problem) issues.add(at(sp, "plan"), "invalid_value", problem);
      }
      if (has(st, "direction")) checkDirection(issues, st.direction, at(sp, "direction"));
      if (has(st, "music")) checkMusic(issues, st.music, at(sp, "music"));
      if (has(st, "wishes")) {
        array(issues, st.wishes, at(sp, "wishes"), C.graphics)?.forEach((v, i) => {
          const p = at(at(sp, "wishes"), i);
          const w = shape(issues, v, p, ["id", "fromLineId", "toLineId", "what"], ["instead"]);
          if (!w) return;
          for (const key of ["id", "fromLineId", "toLineId"] as const) id(issues, w[key], at(p, key));
          text(issues, w.what, at(p, "what"), 400);
          if (has(w, "instead")) array(issues, w.instead, at(p, "instead"), C.graphics)?.forEach((g, n) => id(issues, g, at(at(p, "instead"), n)));
        });
      }
      if (has(st, "graphics")) array(issues, st.graphics, at(sp, "graphics"), C.graphics)?.forEach((g, i) => checkPlannedGraphic(issues, g, at(at(sp, "graphics"), i)));
    }
  }
  oneOf(issues, o.status, at(path, "status"), ["draft", "in-review", "approved", "locked"]);
}

/** A motion graphic as far as every reader of it needs; its design is checked in full by the capability (`invariants.ts`). */
function checkGraphic(issues: Issues, value: unknown, path: string): void {
  if (!jsonValue(issues, value, path)) return;
  const g = isPlainObject(value) ? value : {};
  if (!isPlainObject(g.design) || !Array.isArray(g.design.inputs) || !g.design.inputs.every(isPlainObject) || (has(g, "values") && !isPlainObject(g.values))) issues.add(path, "invalid_value", "expected a motion graphic with its design");
}

/** A motion graphic in the plan (#531). Lines it names that are gone are no error: it is passed over. */
function checkPlannedGraphic(issues: Issues, value: unknown, path: string): void {
  const o = shape(issues, value, path, ["id", "fromLineId", "toLineId", "basis", "kind", "graphic", "why"], ["landsOn", "changed", "removed"]);
  if (!o) return;
  for (const field of ["id", "fromLineId", "toLineId"]) id(issues, o[field], at(path, field));
  sha256(issues, o.basis, at(path, "basis"));
  oneOf(issues, o.kind, at(path, "kind"), CATEGORIES);
  checkGraphic(issues, o.graphic, at(path, "graphic"));
  if (has(o, "landsOn")) text(issues, o.landsOn, at(path, "landsOn"), T.line);
  text(issues, o.why, at(path, "why"), T.intent);
  if (has(o, "changed")) {
    const cp = at(path, "changed");
    const changed = shape(issues, o.changed, cp, [], ["graphic", "placed", "offset", "duration"]);
    if (changed) {
      if (has(changed, "graphic")) checkGraphic(issues, changed.graphic, at(cp, "graphic"));
      if (has(changed, "placed") && changed.placed !== true) issues.add(at(cp, "placed"), "invalid_value", "expected true, or no placed");
      if (has(changed, "offset")) int(issues, changed.offset, at(cp, "offset"), -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
      if (has(changed, "duration")) int(issues, changed.duration, at(cp, "duration"), 1, Number.MAX_SAFE_INTEGER);
    }
  }
  if (has(o, "removed") && o.removed !== true) issues.add(at(path, "removed"), "invalid_value", "expected true, or no removed");
}

const SCENE_REQUIRED = [
  "id",
  "title",
  "purpose",
  "scriptLineIds",
  "durationTargetMs",
  "visual",
  "audio",
  "captions",
  "slots",
  "status",
  "approvals",
  "comments",
  "frames",
  "provenance",
] as const;

function idList(issues: Issues, value: unknown, path: string, max: number): void {
  array(issues, value, path, max)?.forEach((v, i) => id(issues, v, at(path, i)));
}

function checkScene(issues: Issues, value: unknown, path: string): void {
  const o = shape(issues, value, path, SCENE_REQUIRED, ["transitionIn", "cut", "realization", "advance"]);
  if (!o) return;
  id(issues, o.id, at(path, "id"));
  text(issues, o.title, at(path, "title"), T.title);
  oneOf(issues, o.purpose, at(path, "purpose"), SCENE_PURPOSES);
  idList(issues, o.scriptLineIds, at(path, "scriptLineIds"), C.scriptLineIdsPerScene);

  const dp = at(path, "durationTargetMs");
  const d = shape(issues, o.durationTargetMs, dp, ["min", "max"]);
  if (d) {
    const ok =
      int(issues, d.min, at(dp, "min"), 1, MAX_PRODUCTION_DURATION_MS) &&
      int(issues, d.max, at(dp, "max"), 1, MAX_PRODUCTION_DURATION_MS);
    if (ok && (d.min as number) > (d.max as number)) issues.add(dp, "inconsistent", "min must not exceed max");
  }

  const slotIds = checkSlots(issues, o.slots, at(path, "slots"));
  checkVisual(issues, o.visual, at(path, "visual"), slotIds);
  checkAudioPlan(issues, o.audio, at(path, "audio"), slotIds);

  const cp = at(path, "captions");
  const captions = shape(issues, o.captions, cp, ["emphasisWordIds"], ["presetId", "hidden"]);
  if (captions) {
    if (has(captions, "presetId")) id(issues, captions.presetId, at(cp, "presetId"));
    idList(issues, captions.emphasisWordIds, at(cp, "emphasisWordIds"), C.wordIds);
    if (has(captions, "hidden")) bool(issues, captions.hidden, at(cp, "hidden"));
  }

  if (has(o, "transitionIn")) checkTransition(issues, o.transitionIn, at(path, "transitionIn"));
  if (has(o, "cut")) checkCut(issues, o.cut, at(path, "cut"));
  oneOf(issues, o.status, at(path, "status"), SCENE_STATUSES);

  array(issues, o.approvals, at(path, "approvals"), C.approvals)?.forEach((a, i) => {
    const p = at(at(path, "approvals"), i);
    const ap = shape(issues, a, p, ["by", "at", "revision", "scope"]);
    if (!ap) return;
    oneOf(issues, ap.by, at(p, "by"), ["user"]);
    timestamp(issues, ap.at, at(p, "at"));
    int(issues, ap.revision, at(p, "revision"), 0, Number.MAX_SAFE_INTEGER);
    oneOf(issues, ap.scope, at(p, "scope"), ["plan", "realization"]);
  });

  idList(issues, o.comments, at(path, "comments"), C.commentsPerScene);

  if (has(o, "advance")) checkAdvance(issues, o.advance, at(path, "advance"));

  if (has(o, "realization")) {
    const rp = at(path, "realization");
    const r = shape(issues, o.realization, rp, ["clipIds", "materializedAtRevision", "fingerprint", "diverged"], ["take"]);
    if (r) {
      if (has(r, "take")) checkLaidTake(issues, r.take, at(rp, "take"));
      idList(issues, r.clipIds, at(rp, "clipIds"), C.realizationClips);
      int(issues, r.materializedAtRevision, at(rp, "materializedAtRevision"), 0, Number.MAX_SAFE_INTEGER);
      text(issues, r.fingerprint, at(rp, "fingerprint"), T.fingerprint);
      bool(issues, r.diverged, at(rp, "diverged"));
    }
  }

  array(issues, o.frames, at(path, "frames"), C.frames)?.forEach((f, i) => {
    const p = at(at(path, "frames"), i);
    const fr = shape(issues, f, p, ["id", "atMs", "assetId"]);
    if (!fr) return;
    id(issues, fr.id, at(p, "id"));
    int(issues, fr.atMs, at(p, "atMs"), 0, MAX_PRODUCTION_DURATION_MS);
    if (fr.assetId !== null) sha256(issues, fr.assetId, at(p, "assetId"));
  });

  checkProvenance(issues, o.provenance, at(path, "provenance"));
}

/** Checks the scene's slots and returns the ids they declare, for references within the scene. */
function checkSlots(issues: Issues, value: unknown, path: string): Set<string> {
  const ids = new Set<string>();
  array(issues, value, path, C.slots)?.forEach((s, i) => {
    const p = at(path, i);
    const slot = shape(issues, s, p, ["id", "need", "kind", "sourcing", "candidates", "selectedAssetId"]);
    if (!slot) return;
    if (id(issues, slot.id, at(p, "id"))) ids.add(slot.id as string);
    text(issues, slot.need, at(p, "need"), T.need);
    oneOf(issues, slot.kind, at(p, "kind"), SLOT_KINDS);
    const routes = array(issues, slot.sourcing, at(p, "sourcing"), C.sourcingRoutes);
    routes?.forEach((r, j) => oneOf(issues, r, at(at(p, "sourcing"), j), SOURCING_ROUTES));
    if (routes && routes.length === 0) issues.add(at(p, "sourcing"), "invalid_value", "a slot needs at least one sourcing route");
    array(issues, slot.candidates, at(p, "candidates"), C.candidates)?.forEach((c, j) => {
      const cp = at(at(p, "candidates"), j);
      const cand = shape(issues, c, cp, ["assetId", "score", "reason"]);
      if (!cand) return;
      sha256(issues, cand.assetId, at(cp, "assetId"));
      num(issues, cand.score, at(cp, "score"), 0, 1);
      text(issues, cand.reason, at(cp, "reason"), T.reason);
    });
    if (slot.selectedAssetId !== null) sha256(issues, slot.selectedAssetId, at(p, "selectedAssetId"));
  });
  return ids;
}

function slotRef(issues: Issues, value: unknown, path: string, slotIds: Set<string>): void {
  if (id(issues, value, path) && !slotIds.has(value)) {
    issues.add(path, "dangling_reference", "refers to a slot this scene does not declare");
  }
}

const LAYER_FIELDS: Record<string, { required: readonly string[]; optional: readonly string[] }> = {
  "a-roll": { required: ["kind", "take"], optional: [] },
  media: { required: ["kind", "slotId", "fit"], optional: ["kenBurns"] },
  capability: { required: ["kind", "capability", "layer"], optional: [] },
  "scene-spec": { required: ["kind", "specId"], optional: [] },
  text: { required: ["kind", "role", "text"], optional: ["claimIds"] },
};

/** The longest pause, room around dialogue and ending a plan may ask for, in milliseconds (#554). */
export const CUT_LIMITS = { pauseMs: 8_000, roomMs: 3_000, holdMs: 8_000, fadeMs: 4_000, momentMs: 60_000, voiceDb: { min: -18, max: 6 } } as const;

function checkDirection(issues: Issues, value: unknown, path: string): void {
  const o = shape(issues, value, path, ["filmSound", "dialogueCaptions", "ending"], ["episodes"]);
  if (!o) return;
  if (has(o, "episodes") && o.episodes !== true) issues.add(at(path, "episodes"), "invalid_value", "must be true or absent");
  oneOf(issues, o.filmSound, at(path, "filmSound"), FILM_SOUNDS);
  bool(issues, o.dialogueCaptions, at(path, "dialogueCaptions"));
  if (o.ending === null) return;
  const p = at(path, "ending");
  const ending = shape(issues, o.ending, p, ["holdMs", "fadeMs"]);
  if (!ending) return;
  int(issues, ending.holdMs, at(p, "holdMs"), 0, CUT_LIMITS.holdMs);
  int(issues, ending.fadeMs, at(p, "fadeMs"), 0, CUT_LIMITS.fadeMs);
}

/** The plan's music (#559). A scene it names, like a line a cut names, is not checked to exist. */
function checkMusic(issues: Issues, value: unknown, path: string): void {
  const o = shape(issues, value, path, ["mediaId", "level", "scenes"]);
  if (!o) return;
  sha256(issues, o.mediaId, at(path, "mediaId"));
  oneOf(issues, o.level, at(path, "level"), MUSIC_LEVELS);
  if (o.scenes !== null) array(issues, o.scenes, at(path, "scenes"), C.scenes)?.forEach((s, i) => id(issues, s, at(at(path, "scenes"), i)));
}

function checkFilm(issues: Issues, value: unknown, path: string): { inUs: number; outUs: number } | null {
  const o = shape(issues, value, path, ["mediaId", "inUs", "outUs"]);
  if (!o) return null;
  sha256(issues, o.mediaId, at(path, "mediaId"));
  const whole = int(issues, o.inUs, at(path, "inUs"), 0, MAX_SOURCE_US) && int(issues, o.outUs, at(path, "outUs"), 1, MAX_SOURCE_US);
  if (!whole) return null;
  const range = { inUs: o.inUs as number, outUs: o.outUs as number };
  if (range.inUs < range.outUs) return range;
  issues.add(path, "inconsistent", "it must start before it ends");
  return null;
}

/** How a realization laid its take (#554). */
export function checkLaidTake(issues: Issues, value: unknown, path: string): void {
  const o = shape(issues, value, path, ["mediaId", "pieces"]);
  if (!o) return;
  sha256(issues, o.mediaId, at(path, "mediaId"));
  array(issues, o.pieces, at(path, "pieces"), C.realizationClips)?.forEach((v, i) => {
    const p = at(at(path, "pieces"), i);
    const piece = shape(issues, v, p, ["at", "inUs", "outUs"]);
    if (!piece) return;
    int(issues, piece.at, at(p, "at"), 0, Number.MAX_SAFE_INTEGER);
    if (int(issues, piece.inUs, at(p, "inUs"), 0, MAX_SOURCE_US) && int(issues, piece.outUs, at(p, "outUs"), 1, MAX_SOURCE_US) && (piece.inUs as number) >= (piece.outUs as number)) issues.add(p, "inconsistent", "it must start before it ends");
  });
}

/** A scene's cut (#554). As with pictures, a line it names is not checked to exist. */
function checkCut(issues: Issues, value: unknown, path: string): void {
  const o = shape(issues, value, path, [], ["pauses", "moment", "room", "filmSound", "voiceDb", "footage"]);
  if (!o) return;
  /** A line named once at most. */
  const once = (list: unknown, name: string, check: (item: Rec, p: string) => void, required: readonly string[], optional: readonly string[] = []) => {
    const seen = new Set<unknown>();
    array(issues, list, at(path, name), C.scriptLineIdsPerScene)?.forEach((v, i) => {
      const p = at(at(path, name), i);
      const item = shape(issues, v, p, required, optional);
      if (!item) return;
      if (id(issues, item.lineId, at(p, "lineId")) && seen.has(item.lineId)) issues.add(at(p, "lineId"), "duplicate_id", "this line is named already");
      seen.add(item.lineId);
      check(item, p);
    });
  };
  if (has(o, "pauses")) once(o.pauses, "pauses", (item, p) => int(issues, item.ms, at(p, "ms"), 0, CUT_LIMITS.pauseMs), ["lineId", "ms"]);
  if (has(o, "moment")) {
    const range = checkFilm(issues, o.moment, at(path, "moment"));
    if (range && range.outUs - range.inUs > CUT_LIMITS.momentMs * 1000) issues.add(at(path, "moment"), "out_of_range", "a moment of film is at most a minute long");
  }
  if (has(o, "room")) {
    const p = at(path, "room");
    const room = shape(issues, o.room, p, ["beforeMs", "afterMs"]);
    if (room) for (const side of ["beforeMs", "afterMs"]) int(issues, room[side], at(p, side), 0, CUT_LIMITS.roomMs);
  }
  if (has(o, "filmSound")) oneOf(issues, o.filmSound, at(path, "filmSound"), FILM_SOUNDS);
  if (has(o, "voiceDb")) num(issues, o.voiceDb, at(path, "voiceDb"), CUT_LIMITS.voiceDb.min, CUT_LIMITS.voiceDb.max);
  if (has(o, "footage")) {
    once(
      o.footage,
      "footage",
      (item, p) => {
        const range = checkFilm(issues, item.source, at(p, "source"));
        if (int(issues, item.atUs, at(p, "atUs"), 0, MAX_SOURCE_US) && range && ((item.atUs as number) < range.inUs || (item.atUs as number) >= range.outUs)) issues.add(at(p, "atUs"), "inconsistent", "the picture must lie in its stretch of film");
        if (has(item, "hold") && item.hold !== true) issues.add(at(p, "hold"), "invalid_value", "expected true, or no hold");
      },
      ["lineId", "source", "atUs"],
      ["hold"]
    );
  }
}

function checkVisual(issues: Issues, value: unknown, path: string, slotIds: Set<string>): void {
  const o = shape(issues, value, path, ["mode", "description", "layers"], ["camera", "framing", "pictures"]);
  if (!o) return;
  oneOf(issues, o.mode, at(path, "mode"), VISUAL_MODES);
  text(issues, o.description, at(path, "description"), T.description);
  array(issues, o.layers, at(path, "layers"), C.layers)?.forEach((l, i) => {
    const p = at(at(path, "layers"), i);
    if (!isPlainObject(l)) {
      issues.add(p, "not_object", "expected an object");
      return;
    }
    if (!oneOf(issues, l.kind, at(p, "kind"), Object.keys(LAYER_FIELDS))) return;
    const fields = LAYER_FIELDS[l.kind as string];
    const layer = shape(issues, l, p, fields.required, fields.optional) as Rec;
    switch (layer.kind) {
      case "a-roll":
        oneOf(issues, layer.take, at(p, "take"), ["selected"]);
        break;
      case "media":
        slotRef(issues, layer.slotId, at(p, "slotId"), slotIds);
        oneOf(issues, layer.fit, at(p, "fit"), ["cover", "contain"]);
        if (has(layer, "kenBurns")) bool(issues, layer.kenBurns, at(p, "kenBurns"));
        break;
      case "capability":
        checkCapabilityCall(issues, layer.capability, at(p, "capability"));
        oneOf(issues, layer.layer, at(p, "layer"), GRAPHICS_LAYERS);
        break;
      case "scene-spec":
        id(issues, layer.specId, at(p, "specId"));
        break;
      case "text":
        oneOf(issues, layer.role, at(p, "role"), TEXT_ROLES);
        text(issues, layer.text, at(p, "text"), T.line);
        if (has(layer, "claimIds")) idList(issues, layer.claimIds, at(p, "claimIds"), C.claimIdsPerLine);
        break;
    }
  });
  if (has(o, "camera")) {
    const cp = at(path, "camera");
    const camera = shape(issues, o.camera, cp, ["move"], ["onWordIds"]);
    if (camera) {
      oneOf(issues, camera.move, at(cp, "move"), CAMERA_MOVES);
      if (has(camera, "onWordIds")) idList(issues, camera.onWordIds, at(cp, "onWordIds"), C.wordIds);
    }
  }
  if (has(o, "framing")) oneOf(issues, o.framing, at(path, "framing"), SUBJECT_FRAMINGS);
  if (has(o, "pictures")) array(issues, o.pictures, at(path, "pictures"), C.pictures)?.forEach((p, i) => checkPicture(issues, p, at(at(path, "pictures"), i)));
}

const PICTURE_FIELDS: Record<string, readonly string[]> = {
  hold: ["kind", "lineId", "mediaId", "frameUs", "move", "purpose"],
  card: ["kind", "lineId", "text"],
};

/** A picture chosen for a line (#513). The line is not checked to exist: a picture outlives an edit that removes its line, and is then not shown. */
function checkPicture(issues: Issues, value: unknown, path: string): void {
  if (!isPlainObject(value)) {
    issues.add(path, "not_object", "expected an object");
    return;
  }
  if (!oneOf(issues, value.kind, at(path, "kind"), Object.keys(PICTURE_FIELDS))) return;
  const p = shape(issues, value, path, PICTURE_FIELDS[value.kind as string]);
  if (!p) return;
  id(issues, p.lineId, at(path, "lineId"));
  if (p.kind === "card") {
    text(issues, p.text, at(path, "text"), T.short);
    return;
  }
  sha256(issues, p.mediaId, at(path, "mediaId"));
  int(issues, p.frameUs, at(path, "frameUs"), 0, MAX_SOURCE_US);
  oneOf(issues, p.move, at(path, "move"), ["none", "push-in", "pull-out"]);
  text(issues, p.purpose, at(path, "purpose"), T.reason);
}

function checkAudioPlan(issues: Issues, value: unknown, path: string, slotIds: Set<string>): void {
  const o = shape(issues, value, path, ["sfx"], ["musicCue", "ambience", "voiceDirection"]);
  if (!o) return;
  if (has(o, "musicCue")) {
    const mp = at(path, "musicCue");
    const m = shape(issues, o.musicCue, mp, ["mood", "intensity"], ["trackSlotId"]);
    if (m) {
      text(issues, m.mood, at(mp, "mood"), T.short);
      oneOf(issues, m.intensity, at(mp, "intensity"), ["low", "medium", "high"]);
      if (has(m, "trackSlotId")) slotRef(issues, m.trackSlotId, at(mp, "trackSlotId"), slotIds);
    }
  }
  array(issues, o.sfx, at(path, "sfx"), C.sfxCues)?.forEach((s, i) => {
    const p = at(at(path, "sfx"), i);
    const cue = shape(issues, s, p, ["at", "intent"], ["slotId"]);
    if (!cue) return;
    const anchor = cue.at;
    if (anchor !== "scene-start") {
      const ap = at(p, "at");
      if (isPlainObject(anchor) && has(anchor, "wordId")) {
        const a = shape(issues, anchor, ap, ["wordId"]);
        if (a) id(issues, a.wordId, at(ap, "wordId"));
      } else if (isPlainObject(anchor) && has(anchor, "layerEvent")) {
        const a = shape(issues, anchor, ap, ["layerEvent"]);
        if (a) id(issues, a.layerEvent, at(ap, "layerEvent"));
      } else {
        issues.add(ap, "invalid_value", 'expected "scene-start", { wordId } or { layerEvent }');
      }
    }
    text(issues, cue.intent, at(p, "intent"), T.intent);
    if (has(cue, "slotId")) slotRef(issues, cue.slotId, at(p, "slotId"), slotIds);
  });
  if (has(o, "ambience")) {
    const ap = at(path, "ambience");
    const a = shape(issues, o.ambience, ap, ["intent"], ["slotId"]);
    if (a) {
      text(issues, a.intent, at(ap, "intent"), T.intent);
      if (has(a, "slotId")) slotRef(issues, a.slotId, at(ap, "slotId"), slotIds);
    }
  }
  if (has(o, "voiceDirection")) checkNarrationDirection(issues, o.voiceDirection, at(path, "voiceDirection"));
}

/** The most evidence fingerprints one automatic advance may cite. */
export const MAX_ADVANCE_EVIDENCE = 200;

/** An automatic-advance record (#281): policy, run, time and evidence fingerprints. */
export function checkAdvance(issues: Issues, value: unknown, path: string): void {
  const a = shape(issues, value, path, ["policy", "runId", "at", "evidence"]);
  if (!a) return;
  pattern(issues, a.policy, at(path, "policy"), ADVANCE_POLICY_PATTERN, "a policy name such as autopilot.realize@1");
  id(issues, a.runId, at(path, "runId"));
  timestamp(issues, a.at, at(path, "at"));
  array(issues, a.evidence, at(path, "evidence"), MAX_ADVANCE_EVIDENCE)?.forEach((e, i) => sha256(issues, e, at(at(path, "evidence"), i)));
}

/** Policy names: dotted lower-case words and a version, e.g. `autopilot.realize@1`. */
export const ADVANCE_POLICY_PATTERN = /^[a-z][a-z0-9-]{0,31}(\.[a-z0-9][a-z0-9-]{0,31}){1,3}@\d{1,4}$/;
