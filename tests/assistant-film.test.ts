import { describe, expect, it, vi } from "vitest";

// The film the assistant puts in a video by itself (#556) keeps clear of stretches without a picture in them (#581).
import { FOOTAGE } from "./helpers/source-space";
import { filmFinder } from "@/lib/video/assistant/film";
import type { SourceRange } from "@/types/production";

const { library, CLIP, COLLECTION, seen } = FOOTAGE;
const S = 1_000_000;
const found = { source: { mediaId: CLIP, inUs: seen.moment.startUs, outUs: seen.moment.endUs }, atUs: seen.moment.pictures[0].atUs, shows: "She waits." };
const finding = (blankIn: (film: SourceRange) => Promise<SourceRange[] | null>) =>
  filmFinder({ finder: { find: async () => { throw new Error("nothing is searched"); }, understood: async () => [] }, library: async () => library, mediaIds: async () => [CLIP], collectionId: COLLECTION, looks: { blankIn } });

describe("a moment of film found for the assistant", () => {
  it("goes elsewhere in the moment when it would show black, and is none when there is nothing else", async () => {
    const plain = (await finding(async () => []).wordless(found, 2_000, []))!;
    const blank: SourceRange = { mediaId: CLIP, inUs: plain.inUs - 100_000, outUs: plain.inUs + 100_000 };
    const looks = vi.fn(async (film: SourceRange) => (film.inUs < blank.outUs && blank.inUs < film.outUs ? [blank] : []));
    const finder = finding(looks);
    const other = (await finder.wordless(found, 2_000, []))!;
    expect(other.inUs).toBeGreaterThanOrEqual(blank.outUs);
    expect([looks.mock.calls.length, finder.unsure!(other)]).toEqual([2, false]);
    // Black wherever it turns: it gives up.
    const all = vi.fn(async (film: SourceRange) => [{ ...film, outUs: film.inUs + 1_000 }]);
    expect(await finding(all).wordless(found, 2_000, [])).toBeNull();
    expect(all.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it("keeps clear of an edge that is found a little further on when it is measured again", async () => {
    const plain = (await finding(async () => []).wordless(found, 2_000, []))!;
    let times = 0;
    const looks = vi.fn(async (film: SourceRange): Promise<SourceRange[]> => {
      const blank = { mediaId: CLIP, inUs: plain.inUs - 100_000, outUs: plain.inUs + 100_000 + times * 10_000 };
      return film.inUs < blank.outUs && blank.inUs < film.outUs ? (times++, [blank]) : [];
    });
    expect(await finding(looks).wordless(found, 2_000, [])).not.toBeNull();
    expect([times, looks.mock.calls.length]).toEqual([1, 2]);
  });

  it("knows the room its own words leave, and what else may be shown for them (#603)", async () => {
    const [{ passages: [{ span }] }] = FOOTAGE.passages;
    const anchor = { mediaId: CLIP, fromWordId: span.anchor.fromWordId, toWordId: span.anchor.toWordId };
    const finder = finding(async () => []);
    const room = (await finder.room!([anchor], { beforeMs: 500, afterMs: 1_100 }))!;
    expect(room.nextMs).toBe(2_700);
    expect(room.afterMs).toBeGreaterThan(900);
    expect(await finder.misheard!(anchor, "Open the door, Leo.")).toBeNull();
    expect(await finder.misheard!(anchor, "Nobody lives here now.")).toContain("not close enough");
    expect(await finder.misheard!(anchor, "Open the four, Theo.")).toContain("the opposite of what was heard");
    // The film's own subtitles know better than a guess.
    const subtitled = filmFinder({ finder: { find: async () => { throw new Error("nothing is searched"); }, understood: async () => [] }, library: async () => library, mediaIds: async () => [CLIP], collectionId: COLLECTION, looks: { blankIn: async () => [] }, hearing: { heard: async () => null, cues: async () => [{ startUs: 12 * S, endUs: 14 * S, text: "Open the door, Theo." }] } });
    expect(await subtitled.misheard!(anchor, "Open the door, Leo.")).toContain("subtitles say what its caption says");
    const printing = filmFinder({ finder: { find: async () => { throw new Error("nothing is searched"); }, understood: async () => [] }, library: async () => library, mediaIds: async () => [CLIP], collectionId: COLLECTION, looks: { blankIn: async () => [] }, hearing: { heard: async () => null, cues: async () => [{ startUs: 12 * S, endUs: 14 * S, text: "Open the four, Theo." }] } });
    expect(await printing.misheard!(anchor, "Open the four, Theo.")).toBeNull();
  });

  it("takes words said in several scenes from the one that is on screen, and a review's from nowhere else (#603)", async () => {
    const at = (mediaId: string, second: number) => ({ mediaId, text: "It was not you.", anchor: { mediaId, fromWordId: `w${second}`, toWordId: `w${second + 3}` }, range: { mediaId, inUs: second * S, outUs: (second + 1) * S } });
    const said = [at("another", 50), at("this", 900), at("this", 2_000)];
    const many = { ...library, searchText: () => said, analysis: () => null } as unknown as typeof library;
    const finder = filmFinder({ finder: { find: async () => { throw new Error("nothing is searched"); }, understood: async () => [] }, library: async () => many, mediaIds: async () => [CLIP], collectionId: COLLECTION, looks: { blankIn: async () => [] } });
    const words = async (film: SourceRange[], only: boolean) => (await finder.words("It was not you", ["another", "this"], { film, only }))?.spoken.fromWordId;
    const corridor = { mediaId: "this", inUs: 1_970 * S, outUs: 1_980 * S };
    expect(await words([corridor], false)).toBe("w2000");
    expect(await words([corridor], true)).toBe("w2000");
    // Said, but not where this scene is: a person may mean it, a review may not.
    const elsewhere = { mediaId: "this", inUs: 1_400 * S, outUs: 1_410 * S };
    expect(await words([elsewhere], false)).toBe("w50");
    expect(await words([elsewhere], true)).toBeUndefined();
  });

  it("tells what is said where some film is (#603)", async () => {
    const [{ passages: [{ span }] }] = FOOTAGE.passages;
    const there = await finding(async () => []).saidThere!([{ mediaId: CLIP, inUs: span.range.inUs, outUs: span.range.outUs }]);
    expect(there.join(" ")).toContain(span.text.split(" ").slice(0, 3).join(" "));
    expect(await finding(async () => []).saidThere!([])).toEqual([]);
  });

  it("is given all the same when it cannot be measured, and said to be so", async () => {
    const finder = finding(async () => null);
    const stretch = (await finder.wordless(found, 2_000, []))!;
    expect(stretch.outUs - stretch.inUs).toBeGreaterThanOrEqual(1.5 * S);
    expect(finder.unsure!(stretch)).toBe(true);
  });
});
