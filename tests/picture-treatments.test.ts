/**
 * Transitions and effects as data (#615): what a recipe may hold, where an
 * edit lies in a timeline that changes, and which frames of film it shows.
 * What is drawn is proved in Chromium by `picture-export.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { filmFrame, drawingAt, treatedRanges } from "@/lib/video/picture/drawing";
import { pictureEngine } from "@/lib/video/picture/engine";
import { placeTransition } from "@/lib/video/picture/place";
import { channelAt, readRecipe } from "@/lib/video/picture/recipe";
import { anchorOf, besideCut, findEdits, handlesNeeded, shotsOf } from "@/lib/video/picture/resolve";
import { STARTERS } from "@/lib/video/picture/starters";
import type { RenderPlan, VideoLayer } from "@/lib/video/render/plan";
import type { PictureEdit, TransitionEdit, TransitionRecipe } from "@/types/picture";
import type { Production, VideoClip } from "@/types/production";

const FILM = "a".repeat(64);
const recipe = (id: string) => STARTERS.find((s) => s.id === id)!.recipe;
const dissolve = recipe("starter-dissolve") as TransitionRecipe;
const clip = (id: string, sceneId: string, start: number, duration: number, s: number): VideoClip =>
  ({ kind: "video", id, start, duration, sceneId, source: { mediaId: FILM, inUs: s * 1e6, outUs: Math.round((s + duration / 30) * 1e6) }, provenance: { by: "system", changeSetId: "cs" } }) as VideoClip;
const doc = (clips: VideoClip[], picture: PictureEdit[], scenes = ["scene-1", "scene-2"]) =>
  ({ format: { width: 1920, height: 1080, fps: 30 }, storyboard: { scenes: scenes.map((id) => ({ id })) }, timeline: { tracks: [{ id: "t", kind: "video", role: "b-roll", hidden: false, clips }], picture } }) as unknown as Production;

describe("a recipe is data that is read strictly", () => {
  it("accepts every one the library begins with, and changes nothing where nothing has happened", () => {
    for (const { recipe: r, id } of STARTERS) {
      expect(readRecipe(structuredClone(r)), id).toMatchObject({ ok: true });
      if (r.kind === "transition") expect([channelAt(r.mix.channels.mix, 0, 0), channelAt(r.mix.channels.mix, 0, 1)], id).toEqual([0, 1]);
    }
    expect(new Set(STARTERS.map((s) => s.id)).size).toBe(STARTERS.length);
  });

  it("refuses code, addresses, unknown parts and values out of range", () => {
    const bad = (change: (r: Record<string, never>) => void) => {
      const r = structuredClone(dissolve) as never;
      change(r);
      return readRecipe(r).ok;
    };
    expect(bad((r) => void ((r as { shader?: string }).shader = "void main(){}"))).toBe(false);
    expect(bad((r) => void ((r as unknown as TransitionRecipe).mix.light = "url(https://example.com)"))).toBe(false);
    expect(bad((r) => void ((r as unknown as TransitionRecipe).out.channels.zoom = 900))).toBe(false);
    expect(bad((r) => void ((r as unknown as TransitionRecipe).out.channels.constructor = 1 as never))).toBe(false);
    expect(bad((r) => void ((r as unknown as TransitionRecipe).seconds = 60))).toBe(false);
    // It must end on the new picture.
    expect(bad((r) => void ((r as unknown as TransitionRecipe).mix.channels.mix = [{ t: 0, v: 0 }, { t: 1, v: 0.4 }]))).toBe(false);
  });
});

describe("an edit follows its shot", () => {
  const into = clip("b", "scene-2", 60, 60, 200);
  const edit: TransitionEdit = { id: "t1", kind: "transition", into: { clip: anchorOf(into) }, recipe: dissolve, by: "system" };
  const effect: PictureEdit = { id: "e1", kind: "effect", over: { clip: anchorOf(into) }, recipe: recipe("starter-old-film") as never, by: "system" };

  it("when its clips are made again under other names, and never lies on another picture", () => {
    const again = findEdits(doc([clip("x", "scene-1", 0, 90, 100), clip("y", "scene-2", 90, 50, 200.1)], [edit, effect]));
    expect(again.transitions.map((t) => [t.into.clip.id, t.after?.clip.id])).toEqual([["y", "x"]]);
    expect(again.effects.map((e) => [e.shot?.clip.id, e.startFrame, e.durationFrames])).toEqual([["y", 90, 50]]);
    const other = findEdits(doc([clip("a", "scene-1", 0, 60, 100), clip("b", "scene-2", 60, 60, 900)], [edit, effect]));
    expect([other.transitions, other.effects]).toEqual([[], []]);
    expect(other.idle).toHaveLength(2);
  });

  it("asks only for the film its cut needs, and a hard change of picture needs none", () => {
    const at = (r: TransitionRecipe) => handlesNeeded(doc([clip("a", "scene-1", 0, 60, 100), into], [{ ...edit, recipe: r }])).map((h) => [h.side, h.us]);
    expect(at(dissolve)).toEqual([["after", 102_000_000], ["before", 200_000_000]]);
    expect(at(recipe("starter-dip-to-black") as TransitionRecipe)).toEqual([]);
  });
});

describe("a transition moves nothing and shows no film that is not the shot's", () => {
  it("leans to the side that has more film, and always covers the cut", () => {
    const place = (out: number, into: number, shots = { out: 90, in: 90 }) => placeTransition(dissolve, 30, shots, { out, in: into });
    expect(place(Infinity, Infinity)).toEqual({ before: 15, after: 15 });
    expect(place(0, 0)).toEqual({ before: 15, after: 15 });
    expect(place(0, 60)).toEqual({ before: 29, after: 1 });
    expect(place(60, 0)).toEqual({ before: 0, after: 30 });
    // Half of each shot stays untouched.
    expect(place(Infinity, Infinity, { out: 10, in: 90 })).toEqual({ before: 5, after: 25 });
    expect(place(9, 9, { out: 2, in: 2 })).toBeNull();
  });

  it("ends where another shot of its track begins, and begins where one ends (#627)", () => {
    const shot = (id: string, start: number, duration: number) => clip(id, "scene-1", start, duration, 100 + start);
    const laid = (upper: VideoClip[], lower: VideoClip[], into: VideoClip) => {
      const edit: TransitionEdit = { id: "t1", kind: "transition", into: { clip: anchorOf(into) }, recipe: dissolve, by: "user" };
      const d = doc([], [edit], ["scene-1"]);
      d.timeline.tracks = [lower, upper].map((clips, i) => ({ id: `t${i}`, kind: "video", role: "b-roll", hidden: false, clips })) as never;
      const [t] = findEdits(d).transitions;
      return { t, d, edit, beside: besideCut(shotsOf(d), t) };
    };
    // Out of an upper shot into a lower one, with another upper shot six frames on: drawn on the upper track, it must be over by then.
    const [up, low, next] = [shot("up", 0, 60), shot("low", 60, 90), shot("next", 66, 30)];
    const out = laid([up, next], [low], low);
    expect([out.t.after?.clip.id, out.beside]).toEqual(["up", { trackIndex: 1, before: Infinity, after: 6 }]);
    expect(placeTransition(dissolve, 30, { out: 60, in: 90 }, { out: Infinity, in: Infinity }, out.beside)).toEqual({ before: 24, after: 6 });
    // Into an upper shot out of a lower one, with an upper shot that ended four frames before.
    const [early, under, above] = [shot("early", 0, 56), shot("under", 0, 60), shot("above", 60, 60)];
    const entry = laid([early, above], [under], above);
    expect(entry.beside).toEqual({ trackIndex: 1, before: 4, after: Infinity });
    expect(placeTransition(dissolve, 30, { out: 60, in: 60 }, { out: Infinity, in: Infinity }, entry.beside)).toEqual({ before: 4, after: 26 });
    // With a shot right behind the cut there is no room at all, and that is said when it is asked for.
    const none = laid([up, shot("next", 61, 30)], [low], low);
    expect(placeTransition({ ...dissolve, mix: { ...dissolve.mix, shape: "cut" } }, 30, { out: 60, in: 90 }, { out: 0, in: 0 }, { ...none.beside, after: 0 })).toBeNull();
    // Shots of one track one after another are what they always were.
    const plain = laid([], [shot("a", 0, 60), shot("b", 60, 60), shot("c", 120, 60)], shot("b", 60, 60));
    expect(placeTransition(dissolve, 30, { out: 60, in: 60 }, { out: Infinity, in: Infinity }, plain.beside)).toEqual({ before: 15, after: 15 });
  });

  it("lets film run slower where there is no more of it, and never stops or goes back", () => {
    // The last 15 frames of a shot of 60, under a transition of 30.
    const out = Array.from({ length: 30 }, (_, i) => filmFrame(45 + i, { first: 45, last: 74, until: 59 }));
    expect([out[0], out.at(-1)]).toEqual([45, 59]);
    expect(out.every((f, i) => i === 0 || (f >= out[i - 1] && f - out[i - 1] <= 1))).toBe(true);
    expect(Math.max(...out.map((f) => out.filter((g) => g === f).length))).toBeLessThanOrEqual(3);
    const into = Array.from({ length: 30 }, (_, i) => filmFrame(i - 15, { first: -15, last: 14, since: 0 }));
    expect([into[0], into.at(-1)]).toEqual([0, 14]);
    expect(filmFrame(15, { first: -15, last: 14, since: 0 })).toBe(15);
    // With film to spare it plays as it was filmed.
    expect(filmFrame(70, { first: 45, last: 74, until: 74 })).toBe(70);
  });

  it("plays each shot at its own speed up to a hard change of picture, and from it on", () => {
    const layer = (clipId: string, startFrame: number): VideoLayer => ({ clipId, trackIndex: 0, startFrame, durationFrames: 60 }) as VideoLayer;
    for (const id of ["starter-dip-to-black", "starter-whip-pan", "starter-zoom-through"]) {
      const starter = STARTERS.find((s) => s.id === id);
      if (!starter || (starter.recipe as TransitionRecipe).mix.shape !== "cut") continue;
      const r = starter.recipe as TransitionRecipe;
      const { before, after } = placeTransition(r, 20, { out: 60, in: 60 }, { out: 0, in: 0 })!;
      const plan = { canvas: { width: 1920, height: 1080, fps: 30 }, durationFrames: 120, video: [layer("a", 0), layer("b", 60)], picture: { transitions: [{ id: "t", trackIndex: 0, startFrame: 60 - before, durationFrames: before + after, recipe: r, strength: 1, from: { clipId: "a", until: 59 }, to: { clipId: "b", since: 0 } }], effects: [] } } as unknown as RenderPlan;
      for (let f = 60 - before; f < 60 + after; f++) {
        const seen = drawingAt(plan, 0, f)!.layers.find((l) => l !== null)!;
        expect([seen.clipId, seen.frame], `${id} ${f}`).toEqual(f < 60 ? ["a", f] : ["b", f - 60]);
      }
    }
  });

  it("draws only the frames that are treated, so the rest of a video is made as it always was", () => {
    const layer = (clipId: string, startFrame: number): VideoLayer => ({ clipId, trackIndex: 0, startFrame, durationFrames: 60 }) as VideoLayer;
    const plan = { canvas: { width: 1920, height: 1080, fps: 30 }, durationFrames: 120, video: [layer("a", 0), layer("b", 60)], picture: { transitions: [{ id: "t", trackIndex: 0, startFrame: 45, durationFrames: 30, recipe: dissolve, strength: 1, from: { clipId: "a", until: 59 }, to: { clipId: "b", since: 0 } }], effects: [] } } as unknown as RenderPlan;
    expect(treatedRanges(plan)).toEqual([{ trackIndex: 0, startFrame: 45, durationFrames: 30 }]);
    expect(drawingAt(plan, 0, 44)).toBeNull();
    expect(drawingAt(plan, 0, 60)!.layers.map((l) => l?.clipId)).toEqual(["a", "b"]);
    expect(drawingAt({ ...plan, picture: undefined }, 0, 60)).toBeNull();
  });
});

it("does not draw with a shader that did not link, and says why (#627)", () => {
  const made = (linked: boolean, lost = false) => {
    const answers: Record<string, unknown> = { LINK_STATUS: "link", getProgramParameter: (_: unknown, what: string) => (what === "link" ? linked : true), getShaderParameter: () => true, isContextLost: () => lost, getProgramInfoLog: () => "too many uniforms", getExtension: () => null, getParameter: () => "a stand-in" };
    const gl = new Proxy(answers, { get: (t, name: string) => t[name] ?? (() => ({})) });
    return pictureEngine({ getContext: () => gl } as never, { vertex: "", layer: "", mix: "" }, 16, 9);
  };
  expect(() => made(false)).toThrow("a picture shader does not link: too many uniforms");
  expect(made(true)).not.toBeNull();
  // A lost context fails everything and is told of elsewhere.
  expect(made(false, true)).not.toBeNull();
});
