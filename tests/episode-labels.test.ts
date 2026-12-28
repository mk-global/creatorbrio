import { describe, expect, it } from "vitest";
import { episodeNamer, episodeOf, type NamedScene } from "@/lib/video/autopilot/episode-labels";
import { roomForLabel, type SceneFootage } from "@/lib/video/autopilot/materialize";
import { EPISODE_LABEL, EPISODE_LABEL_LIMIT } from "@/lib/video/capabilities/episode-label";

// Where in a series a scene is, named on screen (#587): when the story moves to another episode, and seldom.
const NAMES: Record<string, string> = { a: "Harbour (2001) - S01E02 - Low Water.mkv", b: "Harbour (2001) - S03E11 - The Quay.mkv", film: "A talk about boats.mp4" };
const source = (mediaId: string, seconds = 5) => ({ mediaId, inUs: 0, outUs: seconds * 1_000_000 });
const says = (mediaId: string): SceneFootage => ({ kind: "dialogue", source: source(mediaId) });
const shows = (...shots: Array<[string | null, number]>): SceneFootage => ({ kind: "shots", shots: shots.map(([id, frames]) => (id === null ? { kind: "card" as const, frames, text: "Then" } : { kind: "film" as const, frames, source: source(id) })) });
type Asked = [footage: SceneFootage | null, seconds: number, more?: { room?: boolean; keeps?: NamedScene["keeps"] }];
/** The label of each scene that is given one, for films with these file names. */
function named(files: Record<string, string>, ...scenes: Asked[]) {
  const name = episodeNamer(new Map(Object.entries(files)));
  return scenes.flatMap(([footage, seconds, { room = true, ...keeps } = {}], i) => {
    const label = name({ footage, seconds, ...keeps } as NamedScene, () => room);
    return label === null ? [] : [[`s${i + 1}`, label.text, ...(label.at > 0 ? [label.at] : [])] as [string, string, number?]];
  });
}
const labels = (...scenes: Asked[]) => named(NAMES, ...scenes);

describe("the episode a scene is from", () => {
  it("reads the season and the episode from a file's name, and nothing from one without", () => {
    expect(episodeOf(NAMES.a)).toEqual({ series: "Harbour (2001)", season: 1, episode: 2 });
    expect(episodeOf("show.s02e10.1080p.mkv")).toEqual({ series: "show", season: 2, episode: 10 });
    // Numbers that can be anything are no episode, also where the library reads one in them.
    for (const name of [NAMES.film, "Relay 4x100 final.mp4", "Session 3x10 squats.mov", "Harbour 1x02 Low Water.mkv", "Relay 4x100 S01E02.mp4"]) expect(episodeOf(name), name).toBeNull();
    // Nor is a file with two, which does not say which one a picture is from.
    for (const name of ["Harbour - S06E01E02 - Two Parts.mkv", "Harbour - S06E01-E02 - Two Parts.mkv", "Harbour S01E01-02.mkv"]) expect(episodeOf(name), name).toBeNull();
    expect(episodeOf("Harbour - S04E03 - 40 Fathoms.mkv")).toMatchObject({ season: 4, episode: 3 });
  });

  it("is never named as season 0, where files keep specials", () => {
    expect(named({ a: NAMES.a, special: "Harbour (2001) - S00E03 - Behind the Quay.mkv" }, [says("special"), 15], [says("a"), 15])).toEqual([["s2", "Season 1, Episode 2"]]);
  });

  it("names the series too where the footage is of more than one, and tells the same numbers of two apart", () => {
    const files = { a: "Harbour - S01E01 - Low Water.mkv", b: "Lighthouse.S01E01.mkv", c: "lighthouse - S01E02 - The Lamp.mkv" };
    expect(named(files, [says("a"), 15], [says("b"), 15], [says("c"), 15])).toEqual([["s1", "Harbour: Season 1, Episode 1"], ["s2", "Lighthouse: Season 1, Episode 1"], ["s3", "Lighthouse: Season 1, Episode 2"]]);
    // One series, however its files write it, needs no name; an episode of nobody knows which series has no label beside others.
    expect(named({ b: files.b, c: files.c }, [says("b"), 15], [says("c"), 15])).toEqual([["s1", "Season 1, Episode 1"], ["s2", "Season 1, Episode 2"]]);
    expect(named({ ...files, d: "S03E04.mkv" }, [says("d"), 15], [says("a"), 15])).toEqual([["s2", "Harbour: Season 1, Episode 1"]]);
  });

  it("fits a series' name to what a label can hold, whatever its file is called", () => {
    const long = `${"The Lighthouse Keepers of the Outer Harbour ".repeat(3)}- S10E104 - Fog.mkv`;
    const [[, label], [, other]] = named({ a: long, b: "Tide\u0007 S01E01.mkv" }, [says("a"), 15], [says("b"), 15]);
    expect(label).toBe("The Lighthouse Keepers of the…: Season 10, Episode 104");
    expect(other).toBe("Tide: Season 1, Episode 1");
    const frame = { canvas: { width: 1920, height: 1080 }, fps: 30, durationFrames: 105 } as never;
    for (const text of [label, other]) expect(EPISODE_LABEL.parse({ text }, frame).ok).toBe(true);
    expect(EPISODE_LABEL.parse({ text: "x".repeat(EPISODE_LABEL_LIMIT + 1) }, frame).ok).toBe(false);
  });

  it("is left to the next scene of the episode when one has no room for it, or is the person's and shows none", () => {
    expect(labels([says("a"), 15, { room: false }], [says("a"), 15], [says("a"), 15])).toEqual([["s2", "Season 1, Episode 2"]]);
    expect(labels([says("a"), 15, { keeps: null }], [says("a"), 15])).toEqual([["s2", "Season 1, Episode 2"]]);
    // One the person took off is not said again by the next scene, but another episode is.
    expect(labels([says("a"), 15, { keeps: { text: null, at: 0, takenOff: true } }], [says("a"), 15], [says("b"), 15])).toEqual([["s3", "Season 3, Episode 11"]]);
    // One the person's scene still shows counts as shown.
    expect(labels([says("a"), 15, { keeps: { text: "Season 1, Episode 2", at: 0 } }], [says("a"), 15], [says("b"), 15])).toEqual([["s3", "Season 3, Episode 11"]]);
    // It is the one that was there, also when its scene opens on another episode, and counts from where it was.
    const opens = shows(["a", 330], ["b", 330]);
    expect(labels([opens, 22, { keeps: { text: "Season 3, Episode 11", at: 11, takenOff: true } }], [says("b"), 15], [says("a"), 15])).toEqual([["s3", "Season 1, Episode 2"]]);
    expect(labels([opens, 22, { keeps: { text: "Season 3, Episode 11", at: 11 } }], [says("a"), 15])).toEqual([]);
  });

  it("is named when the story moves to another one, and not again while it stays", () => {
    expect(labels([says("a"), 15], [shows(["a", 300]), 15], [says("b"), 15], [shows(["a", 300]), 15])).toEqual([["s1", "Season 1, Episode 2"], ["s3", "Season 3, Episode 11"], ["s4", "Season 1, Episode 2"]]);
  });

  it("is not named where no one episode holds the scene, on a scene too short to read it, or where the footage has no numbers", () => {
    expect(labels([shows(["a", 100], ["b", 100]), 15], [says("b"), 3], [says("film"), 15], [null, 15], [shows([null, 200], ["b", 100]), 15])).toEqual([]);
  });

  it("waits for the next scene of an episode when another label was just shown", () => {
    expect(labels([says("a"), 5], [says("b"), 8], [shows(["b", 300]), 10])).toEqual([["s1", "Season 1, Episode 2"], ["s3", "Season 3, Episode 11"]]);
  });

  it("is named where the film settles into it, also when its scene opens on a glance at another, and never for a glance", () => {
    const a = "Season 1, Episode 2";
    const b = "Season 3, Episode 11";
    // Three seconds of one, then twelve of the other.
    expect(labels([shows(["a", 90], ["b", 360]), 15])).toEqual([["s1", b, 3]]);
    // One it holds is named where its label lies over nothing else.
    expect(labels([shows(["a", 60], ["b", 75], ["a", 400]), 17.83])).toEqual([["s1", a, expect.closeTo(4.5, 1)]]);
    // Several shots of one episode are one stay, and a card or another film ends it.
    expect(labels([shows(["a", 90], ["b", 180], ["b", 180]), 15])).toEqual([["s1", b, 3]]);
    expect(labels([shows(["a", 90], ["b", 180], [null, 30], ["b", 180]), 16])).toEqual([]);
    // It stays with the first while the scene is that one's, and names the second when the story goes on there.
    expect(labels([shows(["a", 450], ["b", 150]), 20])).toEqual([["s1", a]]);
    expect(labels([says("a"), 15], [shows(["a", 300], ["b", 360]), 22], [says("a"), 15])).toEqual([["s1", a], ["s2", b, 10], ["s3", a]]);
    // One at most in a scene, where there is room for it, and never too soon after the last.
    expect(labels([shows(["a", 330], ["b", 330]), 22])).toEqual([["s1", a]]);
    expect(labels([shows(["a", 90], ["b", 360]), 15, { room: false }], [says("b"), 15])).toEqual([["s2", b]]);
    expect(labels([says("a"), 5], [shows(["a", 60], ["b", 330]), 13], [says("b"), 15])).toEqual([["s1", a], ["s3", b]]);
  });

  it("has room in a scene where no title or graphic is shown over its start, now or once the scene follows the one before", () => {
    const over = (trackId: string, start: number, duration: number, sceneId?: string) => ({ trackId, clip: { kind: "graphics", id: `${trackId}-${start}`, start, duration, ...(sceneId ? { sceneId } : {}) } });
    /** Scene b, from frame `at` or not laid out yet, after scene a, which ends at 300. */
    const room = (at: number | null, theirs: Array<ReturnType<typeof over>>, own: Array<ReturnType<typeof over>> = [], into = 0) => {
      const film = [["a", 0, 300], ...(at === null ? [] : [["b", at, 300]])].map(([sceneId, start, duration]) => ({ kind: "video", id: `${sceneId}-film`, sceneId, start, duration }));
      const graphics = ["t-titles", "t-labels", "t-captions", "t-motion", "t-graphics"].map((id) => ({ id, kind: "graphics", clips: theirs.filter((c) => c.trackId === id).map((c) => c.clip) }));
      const doc = { format: { fps: 30 }, storyboard: { scenes: [{ id: "a" }, { id: "b" }] }, timeline: { tracks: [{ id: "t-images", kind: "video", clips: film }, ...graphics] } };
      return roomForLabel(doc as never, { id: "b" } as never, own as never, into);
    };
    // Its own card or graphic, from the scene's start; the captions are elsewhere in the picture.
    expect([room(300, []), room(300, [], [over("t-titles", 104, 90)]), room(300, [], [over("t-motion", 0, 90)]), room(300, [], [over("t-titles", 105, 90), over("t-captions", 0, 300)])]).toEqual([true, false, false, true]);
    // What the person placed, on any track of titles and graphics; its own label is no reason against it.
    expect([room(300, [over("t-titles", 390, 60)]), room(300, [over("t-graphics", 200, 101)]), room(300, [over("t-titles", 200, 100), over("t-captions", 300, 60)]), room(300, [over("t-labels", 300, 105, "b")])]).toEqual([false, false, true, true]);
    // Four seconds into the scene, what is over its start is no reason against it, and what is there is.
    expect([room(300, [over("t-titles", 390, 30)], [over("t-motion", 0, 120)], 4), room(300, [], [over("t-motion", 200, 60)], 4), room(300, [over("t-titles", 500, 60)], [], 4)]).toEqual([true, false, false]);
    // A new scene is made at the end and then put after the one before, over whose end their title lies.
    expect([room(null, [over("t-titles", 280, 60)]), room(900, [over("t-titles", 280, 60)]), room(null, [over("t-titles", 300, 60)])]).toEqual([false, false, true]);
  });

  it("is drawn inside the safe zone, and refuses anything but one line of text", () => {
    const frame = { canvas: { width: 1920, height: 1080 }, fps: 30, durationFrames: 105 } as never;
    expect(EPISODE_LABEL.parse({ text: "" }, frame).ok).toBe(false);
    expect(EPISODE_LABEL.parse({ text: "a\nb" }, frame).ok).toBe(false);
    expect(EPISODE_LABEL.parse({ text: "Season 1", color: "#fff" }, frame).ok).toBe(false);
    const { html, css } = EPISODE_LABEL.emit({ text: "Season <1>" }, { canvas: { width: 1920, height: 1080 }, fps: 30, durationFrames: 105, prefix: "c1", startFrame: 0, safeZone: { left: 60, top: 60, right: 1860, bottom: 960 }, fontFamily: "x" } as never);
    expect(html).toContain("Season &lt;1&gt;");
    expect(css).toContain("left: 60px; top: 60px");
  });
});
