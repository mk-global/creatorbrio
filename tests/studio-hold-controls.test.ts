/**
 * The controls of held frames (#513) as the server renders them, with the
 * workspace given by a stand-in: Freeze frame and what it says will happen,
 * a still's length, motion and moment, the frame picker, and the media bin's
 * "Use a frame". What each control commits is the plan it names, proven in
 * `studio-hold-edits.test.ts`.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { newEditProduction, STUDIO_TRACKS } from "@/lib/video/production/new-production";
import { framesToSourceSpanUs } from "@/lib/video/production/time";
import { framingFor } from "@/lib/video/still-motion";
import { clipFacts } from "@/lib/video/studio/clip-placement";
import type { MediaView } from "@/lib/video/studio/types";
import type { Clip, Production, StillClip, VideoClip } from "@/types/production";

const workspace = vi.hoisted(() => ({ production: null as unknown, media: [] as unknown[], frame: 0, busy: false }));
vi.mock("@/components/studio/workspace", () => ({
  useWorkspace: () => ({
    session: { apply: async () => "applied" },
    state: { busy: workspace.busy, view: { production: workspace.production } },
    playhead: { currentFrame: () => workspace.frame, pause: () => undefined },
    playheadState: { frame: workspace.frame, playing: false },
    media: workspace.media,
    select: () => undefined,
  }),
}));

const { InspectorClip } = await import("@/components/studio/InspectorClip");
const { FramePickerBody } = await import("@/components/studio/FramePicker");
const { MediaBinItem } = await import("@/components/studio/MediaBinItem");
const { TimelineToolbar } = await import("@/components/studio/TimelineToolbar");

const FILM = "a".repeat(64);
const PHOTO = "d".repeat(64);
const PROV = { by: "user", changeSetId: "cs-0" } as const;
const us = (frames: number) => framesToSourceSpanUs(frames, 30);
const PICTURE = { width: 1920, height: 1080 };
const CANVAS = { width: 1080, height: 1920 };

const media = (mediaId: string, kind: MediaView["kind"], files: MediaView["derived"]["files"], state: MediaView["derived"]["state"] = "succeeded"): MediaView =>
  ({
    mediaId,
    kind,
    originalName: kind === "video" ? "Harbour walk.mov" : "photo.png",
    facts: { kind, container: "synthetic", ...(kind === "video" ? { durationUs: 60_000_000, audio: { codec: "aac", sampleRate: 48_000, channels: 2 } } : {}), video: { ...PICTURE, rotation: 0, frameRate: { num: 25, den: 1 } } },
    provenance: { origin: { kind: "local-file" } },
    derived: { state, attempts: 1, files },
  }) as unknown as MediaView;

const shot = (id: string, start: number, duration: number, inFrame: number, silent = true): VideoClip => ({ kind: "video", id, start, duration, source: { mediaId: FILM, inUs: us(inFrame), outUs: us(inFrame) + us(duration) }, ...(silent ? { audio: { gainDb: [{ frame: 0, value: -96 }] } } : {}), provenance: PROV });
const held = (extra: Partial<StillClip> = {}): StillClip => ({ kind: "still", id: "hold", start: 100, duration: 90, mediaId: FILM, frameUs: us(100), provenance: PROV, ...extra });

function show(clips: Clip[], frame = 0): Production {
  const p = newEditProduction({ id: "p1", name: "Holds", at: "2026-01-01T00:00:00.000Z" });
  p.media = [{ mediaId: FILM, role: "a-roll", label: "Harbour walk" }, { mediaId: PHOTO, role: "image", label: "Photo" }];
  (p.timeline.tracks.find((t) => t.id === STUDIO_TRACKS.footage)!.clips as Clip[]) = clips;
  workspace.production = p;
  workspace.frame = frame;
  return p;
}
const inspector = (clipId: string) => renderToStaticMarkup(createElement(InspectorClip, { facts: clipFacts(workspace.production as Production, clipId)!, draft: null, updateDraft: () => undefined, motionDraft: null, setMotionDraft: () => undefined })).replace(/&#x27;/g, "'");
/** The opening tag of the button with this accessible name or text. */
const button = (html: string, name: string) => {
  const found = [...html.matchAll(/<button[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]).find((b) => b.includes(`aria-label="${name}"`) || b.replace(/<[^>]+>/g, "") === name);
  if (!found) throw new Error(`no button ${name}`);
  return /<button[^>]*>/.exec(found)![0];
};
const disabled = (tag: string) => / disabled=""/.test(tag);

beforeEach(() => {
  workspace.media = [media(FILM, "video", ["proxy.mp4", "poster.jpg"]), media(PHOTO, "image", ["proxy.png"])];
  workspace.busy = false;
});

describe("Freeze frame in the Inspector", () => {
  it("says that nothing else moves for silent footage, and to where the hold runs", () => {
    show([shot("shot", 0, 300, 0)], 100);
    const html = inspector("shot");
    expect(disabled(button(html, "Freeze frame"))).toBe(false);
    expect(html).toContain("This clip is silent, so nothing else moves: the picture holds for 3 seconds, then carries on from that frame.");
    workspace.frame = 270;
    expect(inspector("shot")).toContain("the picture holds for 1 second, to the end of the clip.");
  });

  it("says that everything after the playhead moves for a clip that is heard", () => {
    show([shot("talk", 0, 300, 0, false)], 100);
    expect(inspector("talk")).toContain("This clip's own sound is heard, so the hold is added: everything after the playhead moves 3 seconds later.");
  });

  it("is disabled with its reason away from the clip, and while an edit is saved", () => {
    show([shot("shot", 0, 300, 0)], 400);
    const html = inspector("shot");
    expect(disabled(button(html, "Freeze frame"))).toBe(true);
    expect(button(html, "Freeze frame")).toContain('aria-describedby="studio-freeze-hint"');
    expect(html).toContain("Move the playhead inside this clip to hold one of its frames.");
    workspace.frame = 100;
    workspace.busy = true;
    expect(disabled(button(inspector("shot"), "Freeze frame"))).toBe(true);
  });
});

describe("a held frame in the Inspector", () => {
  it("is called a held frame, with its source and the moment, never an image", () => {
    show([shot("a", 0, 100, 0), held(), shot("b", 190, 110, 100)]);
    const html = inspector("hold");
    expect(html).toContain(">Held frame</h2>");
    expect(html).toContain("Harbour walk");
    expect(html).toMatch(/Moment in the source<\/dt><dd[^>]*>0:03\.33/);
    expect(html).not.toContain("Still image");
  });

  it("offers its length with how long it may be, and says nothing else moves", () => {
    show([shot("a", 0, 100, 0), held(), shot("b", 190, 110, 100)]);
    const html = inspector("hold");
    expect(html).toMatch(/<label for="([^"]+)"[^>]*>Length in seconds<\/label>/);
    expect(html).toMatch(/<input type="number"[^>]*max="6\.17"[^>]*value="3"/);
    expect(html).toContain("up to 6.17 s");
    expect(html).toContain("Nothing else on the timeline moves.");
    for (const name of ["Half a second shorter", "Half a second longer"]) expect(disabled(button(html, name))).toBe(false);
    // Where the footage after it is heard, its end takes everything along.
    show([shot("a", 0, 100, 0, false), held(), shot("b", 190, 110, 100, false)]);
    expect(inspector("hold")).toContain("Everything after it moves along with its end.");
    // Between two clips of something else there is no room.
    show([held(), { ...shot("b", 190, 110, 900) }]);
    expect(disabled(button(inspector("hold"), "Half a second longer"))).toBe(true);
  });

  it("shows the motion it has, with how close and where it looks", () => {
    show([held({ framing: framingFor({ move: "pan-left", closeness: "closer", focus: { x: 0.8, y: 0.2 } }, PICTURE, CANVAS, 90) })]);
    const html = inspector("hold");
    expect(html).toContain('<option value="pan-left" selected="">Pan left</option>');
    const checked = [...html.matchAll(/<input type="radio"[^>]*checked=""[^>]*>/g)].map((m) => m[0]);
    expect(checked).toHaveLength(2);
    expect(checked[0]).toContain('value="closer"');
    expect(checked[1]).toContain('aria-label="Top right"');
    expect([...html.matchAll(/aria-label="(Top left|Top|Top right|Left|Centre|Right|Bottom left|Bottom|Bottom right)"/g)]).toHaveLength(9);
    expect(html).not.toContain("Custom");
  });

  it("asks nothing more of a still without motion, and keeps framing of its own as Custom", () => {
    show([held()]);
    expect(inspector("hold")).toContain('<option value="none" selected="">None</option>');
    expect(inspector("hold")).not.toContain("Look at");
    show([held({ framing: [{ frame: 0, value: { x: 11, y: 13, width: 500, height: 700 } }] })]);
    const html = inspector("hold");
    expect(html).toContain('<option value="custom" disabled="" selected="">Custom</option>');
    expect(html).toContain("It is kept until you choose another motion.");
    expect(html).not.toContain("Look at");
  });

  it("steps by a frame inside the video, and says what Return to motion does", () => {
    show([shot("a", 0, 100, 0), held(), shot("b", 190, 110, 100)]);
    let html = inspector("hold");
    for (const name of ["Hold one frame earlier", "Hold one frame later", "Choose another moment", "Return to motion"]) expect(disabled(button(html, name))).toBe(false);
    expect(html).toContain("The clip carries on without the hold. Nothing else on the timeline moves.");
    show([shot("a", 0, 100, 0, false), held(), shot("b", 190, 110, 100, false)]);
    expect(inspector("hold")).toContain("The clip carries on without the hold, and everything after it moves 3 seconds earlier.");
    show([held({ frameUs: 0 })]);
    html = inspector("hold");
    expect(disabled(button(html, "Hold one frame earlier"))).toBe(true);
    expect(html).toContain("Plays the video from this moment, without its sound, in the same place.");
  });

  it("says why nothing about its picture can change while its video is not in the library", () => {
    show([held()]);
    workspace.media = [];
    const html = inspector("hold");
    expect(html).toContain("so its motion cannot be changed");
    expect(html).toContain("so its moment cannot be changed");
    for (const name of ["Choose another moment", "Return to motion"]) expect(disabled(button(html, name))).toBe(true);
  });
});

describe("an image in the Inspector", () => {
  it("has a length and a motion, and nothing of a video's", () => {
    show([{ kind: "still", id: "pic", start: 0, duration: 90, mediaId: PHOTO, provenance: PROV }]);
    const html = inspector("pic");
    expect(html).toContain(">Still image</h2>");
    expect(html).toContain("Length in seconds");
    expect(html).toContain("Gentle push-in");
    for (const text of ["Moment held", "Return to motion", "Freeze frame", "Moment in the source"]) expect(html).not.toContain(text);
  });
});

describe("the frame picker", () => {
  const picker = (item: MediaView, startUs = 0) => renderToStaticMarkup(createElement(FramePickerBody, { media: item, fps: 30, confirmLabel: "Hold this frame", startUs, busy: false, onChoose: () => undefined }));

  it("scrubs the preview copy in the video's own frames, from the moment it was given", () => {
    const html = picker(media(FILM, "video", ["proxy.mp4"]), 2_000_000);
    expect(html).toContain(`src="/api/video/media/${FILM}/files/proxy.mp4"`);
    // 60 seconds at the film's 25 frames per second, not the timeline's 30.
    expect(html).toMatch(/<input type="range" min="0" max="1499" step="1" aria-label="Moment" aria-valuetext="0:02\.00"[^>]*value="50"/);
    for (const name of ["Ten seconds back", "One second back", "One frame back", "One frame forward", "One second forward", "Ten seconds forward", "Play", "Hold this frame"]) expect(disabled(button(html, name))).toBe(false);
    const first = picker(media(FILM, "video", ["proxy.mp4"]));
    expect(disabled(button(first, "One frame back"))).toBe(true);
  });

  it("waits for the preview copy, and says so", () => {
    expect(picker(media(FILM, "video", [], "running"))).toContain("Its preview is still being prepared.");
    expect(picker(media(FILM, "video", [], "failed"))).toContain("Its preview could not be made.");
  });
});

describe("Use a frame in the media bin", () => {
  const item = (m: MediaView, busy = false) => renderToStaticMarkup(createElement(MediaBinItem, { media: m, fps: 30, inProduction: false, busy, retrying: false, onAdd: () => undefined, onUseFrame: () => undefined, onRetry: () => undefined }));
  const NAME = "Use a frame of Harbour walk.mov at the playhead";

  it("is offered on videos once their preview is ready", () => {
    expect(disabled(button(item(media(FILM, "video", ["proxy.mp4"])), NAME))).toBe(false);
    expect(disabled(button(item(media(FILM, "video", ["proxy.mp4"]), true), NAME))).toBe(true);
    const preparing = button(item(media(FILM, "video", [], "running")), NAME);
    expect(disabled(preparing)).toBe(true);
    expect(preparing).toContain("Ready once its preview is");
    expect(item(media(PHOTO, "image", ["proxy.png"]))).not.toContain("Use a frame");
  });
});

describe("Freeze frame in the timeline's toolbar", () => {
  const toolbar = (freeze: { ok: boolean; hint: string }, notice: string | null = null) =>
    renderToStaticMarkup(createElement(TimelineToolbar, { can: { split: false, earlier: false, later: false, delete: false }, freeze, notice, busy: false, selectedLabel: "Harbour walk", onCommand: () => undefined, zoom: { canIn: true, canOut: true, onIn: () => undefined, onOut: () => undefined } }));

  it("carries what it will do, stays pressable to say why it cannot, and shows the reason", () => {
    const ready = button(toolbar({ ok: true, hint: "Nothing else moves." }), "Freeze frame");
    expect(ready).toContain('title="Nothing else moves."');
    expect(ready).not.toContain("aria-disabled");
    const refused = button(toolbar({ ok: false, hint: "Select a moving clip." }), "Freeze frame");
    expect(refused).toContain('aria-disabled="true"');
    expect(disabled(refused)).toBe(false);
    expect(toolbar({ ok: false, hint: "x" })).toContain("Selected: Harbour walk");
    const told = toolbar({ ok: false, hint: "x" }, "Select a moving clip.");
    expect(told).toMatch(/aria-live="polite"[^>]*>Select a moving clip\.</);
    expect(told).not.toContain("Selected:");
  });
});
