/** Media Library's own rules (#507): seasons, a new collection, what it says of scene summaries, and what the footage step no longer does. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CollectionCard, collectionStatus } from "@/components/studio/library/CollectionCard";
import { FoundMoments } from "@/components/studio/create/MomentResults";
import type { MediaReadiness } from "@/components/studio/create/useLibrary";
import { SECTIONS, sectionOf, StudioNav } from "@/components/studio/StudioNav";
import { refusesCollectionText } from "@/lib/video/media/collections";
import { isCollectionId } from "@/lib/video/library/collection-id";
import { collectionIdFor, collectionProblem, collectionRequest, EMPTY_COLLECTION, type CollectionForm } from "@/lib/video/studio/collection-form";
import { mediaLabel } from "@/lib/video/studio/media-labels";
import { sceneCounts, scenesMoving, scenesStatus, scenesTrouble } from "@/lib/video/studio/scene-summaries";
import { bySeason } from "@/lib/video/studio/seasons";
import type { CollectionScenesView, FindView, FolderIndexView, MediaView, SourceCollectionView } from "@/lib/video/studio/types";

describe("the Studio's sections", () => {
  it("are Overview, My Videos, Media Library, Creative Library and Thumbnails, each a link that says which one is open", () => {
    expect(SECTIONS.map((s) => s.label)).toEqual(["Overview", "My Videos", "Media Library", "Creative Library", "Thumbnails"]);
    expect(["videos", "library", "motion", "thumbnails", null, "nowhere"].map(sectionOf)).toEqual(["videos", "library", "motion", "thumbnails", "overview", "overview"]);
    const markup = renderToStaticMarkup(createElement(StudioNav, { current: "library", onSection: () => {}, onCreate: () => {} }));
    expect(markup.match(/<a [^>]*aria-current="page"/g)).toHaveLength(1);
    expect(markup).toMatch(/href="\/studio\?section=library" aria-current="page"/);
    expect(markup).toMatch(/href="\/studio"/);
    expect(markup).toContain('aria-label="Create video"');
  });
});

describe("what a described moment finds", () => {
  const view: FindView = { collectionId: "film", request: "x", found: [], inOrder: false, watched: 3, videos: 3 };
  const markup = (more: Partial<FindView>) => renderToStaticMarkup(createElement(FoundMoments, { view: { ...view, ...more }, media: new Map(), playing: null, onPlay: () => {} }));
  const moment = { id: "m0002", startUs: 60_000_000, endUs: 70_000_000, place: "a hall", told: "now" as const, kinds: [], seen: "The bearded man waits.", reading: "", people: ["Omar Vane"] };
  const found = { mediaId: "a", moments: [moment], why: "He waits alone.", picture: null, part: null };

  it("says how many videos were searched when not all were, without claiming why", () => {
    expect(markup({ watched: 2 })).toContain("2 of 3 videos were searched; the others have not been watched yet, or their drive is away.");
    expect(markup({})).not.toContain("searched");
  });

  it("shows and opens the picture that answers, names who is there and says when it is a dream", () => {
    const html = markup({ found: [{ ...found, moments: [{ ...moment, told: "dreamed" }], picture: { n: 3, atUs: 65_000_000, shows: "an empty chair" } }] });
    for (const has of ["/pictures/m0002-3", "from 1:05", "Picture: an empty chair", "Play from 1:00", "With Omar Vane", "A dream"]) expect(html).toContain(has);
    const plain = markup({ found: [found] });
    for (const has of ["/pictures/m0002-1", "from 1:00"]) expect(plain).toContain(has);
    expect(plain).not.toContain("Picture:");
  });

  it("shows a part of the story with what it says and each of its moments, and says when results follow the story", () => {
    const part = { ...found, part: { of: "relationships" as const, says: "Omar and Ana: they stop talking." }, moments: [moment, { ...moment, id: "m0009", startUs: 90_000_000 }] };
    const html = markup({ found: [part, found], inOrder: true });
    for (const has of ["Omar and Ana: they stop talking.", "Play from 1:30", "2 moments together", "In the order of the story."]) expect(html).toContain(has);
    expect(markup({ found: [part, found] })).not.toContain("In the order");
  });
});

describe("a collection's seasons", () => {
  const group = (names: string[]) => bySeason(names, (n) => n).map((s) => [s.title, s.items]);

  it("puts seasons and episodes in order whatever order they were added in, then specials, then what has no code", () => {
    const names = ["Show S10E01 Ten.mkv", "Show S02E10 B.mkv", "Trailer.mp4", "Show S02E09 A.mkv", "Show S00E01 Special.mkv", "Show S01E01 One.mkv"];
    expect(group(names)).toEqual([
      ["Season 1", [names[5]]],
      ["Season 2", [names[3], names[1]]],
      ["Season 10", [names[0]]],
      ["Specials", [names[4]]],
      ["Other videos", [names[2]]],
    ]);
  });

  it("is one plain group when no name has an episode code, and none for an empty collection", () => {
    expect(group(["b.mp4", "a 10.mp4", "a 2.mp4"])).toEqual([["Videos", ["a 2.mp4", "a 10.mp4", "b.mp4"]]]);
    expect(group([])).toEqual([]);
  });

  it("reads 1x05 as an episode code and a frame size or shape as none", () => {
    expect(mediaLabel("Show 1x05 The Door.mkv")).toEqual({ series: "Show", episode: "S01E05", title: "The Door" });
    for (const name of ["Show S02E01E02 Both.mkv", "Show.S02E01-E02.Both.mkv", "Show S02E01v2 Both.mkv"]) expect(mediaLabel(name), name).toEqual({ series: "Show", episode: "S02E01", title: "Both" });
    for (const name of ["Clip 1920x1080.mkv", "promo_9x16.mp4", "Launch teaser 9x16 v2.mov", "16x10 test.mp4", "Movie.2004.DD5.1x264.mkv", "Film.AAC2.0x265.mkv"]) expect(mediaLabel(name).episode, name).toBeNull();
  });
});

describe("a new collection", () => {
  const form = (over: Partial<CollectionForm> = {}): CollectionForm => ({ ...EMPTY_COLLECTION, title: "The Signal", basis: "third-party-exception", use: "publishable", ...over });

  it("chooses none of the rights for the person, and says what is still missing", () => {
    expect([EMPTY_COLLECTION.basis, EMPTY_COLLECTION.use]).toEqual([null, null]);
    expect(collectionProblem(form({ title: " " }), [])).toMatch(/name/);
    expect(collectionProblem(form({ basis: null }), [])).toMatch(/why/);
    expect(collectionProblem(form({ use: null }), [])).toMatch(/published/);
    expect(collectionProblem(form({ basis: "open-licence" }), [])).toMatch(/licence/);
    expect(collectionProblem(form(), ["the signal "])).toMatch(/already/);
    expect(collectionProblem(form(), ["Another"])).toBeNull();
  });

  it("becomes the request the server takes: a valid free id, credits by line or the title, and a licence only where it is the basis", () => {
    expect(collectionRequest(form({ credits: " One \n\nTwo\n", licence: "left over", note: " why " }), new Set(["the-signal"]))).toEqual({
      id: "the-signal-2",
      title: "The Signal",
      rights: { basis: "third-party-exception", licence: null, credits: ["One", "Two"], use: "publishable", note: "why" },
    });
    expect(collectionRequest(form({ basis: "open-licence", licence: " CC BY 4.0 " }), new Set()).rights).toMatchObject({ licence: "CC BY 4.0", credits: ["The Signal"], note: null });
    for (const title of ["Amélie & Co. (2001)", "東京物語", "--", "x".repeat(200), `${"a".repeat(59)} b`]) {
      const id = collectionIdFor(title, new Set([collectionIdFor(title, new Set())]));
      expect(isCollectionId(id), title).toBe(true);
    }
    expect(refusesCollectionText("The Signal")).toBe(false);
  });
});

describe("scene summaries in Media Library", () => {
  const media = (...states: CollectionScenesView["media"][number]["state"][]) => states.map((state, i) => ({ mediaId: `m${i}`, state, scenes: state === "summarised" ? 4 : null, message: null }));
  const view = (over: Partial<CollectionScenesView> = {}): CollectionScenesView => ({ collectionId: "c", enabled: true, ready: true, media: media("summarised", "running", "pending", "attention", "waiting"), trouble: null, spentUsd: 2.5, ...over });
  const status = (over: Partial<CollectionScenesView>, held = false) => scenesStatus(view(over), (id) => `S01E0${Number(id.slice(1)) + 1}`, held);

  it("counts what is done, left and needs a look, of the videos that are ready", () => {
    expect(sceneCounts(view())).toEqual({ done: 1, left: 2, attention: 1, indexed: 4 });
  });

  it("says what is happening, and reads the state again only while it changes by itself", () => {
    expect(status({})).toBe("Summarising S01E02.");
    expect(status({ media: media("summarised", "pending") })).toBe("Waiting for its turn.");
    expect(status({ media: media("summarised", "pending") }, true)).toBe("Paused with the folder.");
    expect(status({ media: media("summarised", "attention") })).toBe("Finished, except the videos listed below.");
    expect(status({ media: media("summarised", "waiting") })).toBe("Every ready video is summarised.");
    expect(status({ media: media("waiting") })).toBe("Each video is summarised once it is ready.");
    expect(status({ ready: false })).toBe("Checking which videos are summarised.");
    expect(status({ enabled: false, media: media("pending") })).toBe("Summaries are turned off on this server.");
    expect([view(), view({ ready: false }), view({ media: media("summarised", "attention") }), view({ enabled: false })].map(scenesMoving)).toEqual([true, true, false, false]);
  });

  it("says why nothing is written for now and that it goes on by itself, only while something is left", () => {
    const trouble = { message: "Claude did not answer", nextAttemptAt: "2026-12-23T10:00:00.000Z" };
    expect(scenesTrouble(view())).toBeNull();
    expect(scenesTrouble(view({ trouble }), Date.parse("2026-12-23T09:00:00Z"))).toMatch(/^Claude did not answer\. CreatorBrio tries again by itself at \d+:00.[AP]M\.$/);
    expect(scenesTrouble(view({ trouble }), Date.parse("2026-12-23T10:00:01Z"))).toBe("Claude did not answer. CreatorBrio tries again by itself now.");
    expect(scenesTrouble(view({ trouble, media: media("summarised") }))).toBeNull();
  });
});

describe("a collection's card", () => {
  const collection: SourceCollectionView = { id: "c", title: "The Signal", mediaIds: ["a"], createdAt: "", rights: { use: "internal-only" } };
  const folder = (over: Partial<FolderIndexView>): FolderIndexView => ({ id: "f", collectionId: "c", path: "/Volumes/D/S", indexPath: "/Volumes/D/S - CreatorBrio index", state: "running", message: null, total: 3, ready: 1, failed: [], waiting: ["S01E02.mkv", "S01E03.mkv"], scenes: { done: 0, left: 0, attention: 0 }, current: null, ...over });
  const card = (folders: FolderIndexView[]) => renderToStaticMarkup(createElement(CollectionCard, { collection, media: new Map(), readiness: new Map(), folders, onOpen: () => {} }));

  it("counts the videos still waiting, and shows a folder that stopped by itself before one that is running", () => {
    expect(card([])).toMatch(/1 video(?!s)/);
    expect(card([folder({})])).toContain("3 videos");
    expect(card([folder({})])).toContain("Indexing");
    const both = card([folder({}), folder({ id: "g", state: "paused", message: "connect its drive" })]);
    expect(both).toContain("Needs attention");
    expect(both).toContain("connect its drive");
  });

  it("says a finished collection is ready, one with a video of its own only once that video is, and nothing before it is read", () => {
    const own = new Map([["a", { mediaId: "a", inPlace: false } as MediaView]]);
    const said = (state: MediaReadiness["state"] | null, folders: FolderIndexView[] = []) => {
      const { status, line } = collectionStatus(collection, own, new Map(state ? [["a", { state, words: null, shots: null, scenes: null, summary: null }]] : []), folders);
      return [status?.label ?? null, line];
    };
    const done = folder({ state: "finished", ready: 2, failed: [{ name: "S01E09.mkv", message: "damaged" }], waiting: [] });
    expect(said("ready")).toEqual(["Ready", null]);
    // It is ready while its scenes are still being summarised, and says so.
    expect(said("ready", [folder({ state: "finished", ready: 3, waiting: [], scenes: { done: 1, left: 2, attention: 0 } })])).toEqual(["Ready", "Summarising scenes: 1 of 3 videos done."]);
    expect(said("ready", [folder({ state: "finished", ready: 3, waiting: [], scenes: { done: 2, left: 0, attention: 1 } })])).toEqual(["Ready", "1 video could not be summarised."]);
    expect(said("preparing")).toEqual(["Preparing", null]);
    expect(said(null)).toEqual([null, null]);
    expect(said("no-speech")).toEqual([null, null]);
    expect(said("failed")).toEqual(["Needs attention", "1 video could not be indexed."]);
    expect(said("ready", [done])).toEqual(["Ready", "1 video could not be indexed."]);
  });
});

describe("the footage step", () => {
  it("chooses footage and never adds it: no import, folder or collection request is made from the creation screens", () => {
    for (const file of ["LibraryScreen.tsx", "DirectionScreen.tsx", "useLibrary.ts", "useFolders.ts"]) {
      const source = readFileSync(path.join(process.cwd(), "src/components/studio/create", file), "utf8");
      expect(source, file).not.toMatch(/importMedia|indexFolder|addToCollection|createCollection|controlFolder|retryScenes/);
    }
  });
});
