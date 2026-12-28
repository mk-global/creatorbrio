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

  it("is given all the same when it cannot be measured, and said to be so", async () => {
    const finder = finding(async () => null);
    const stretch = (await finder.wordless(found, 2_000, []))!;
    expect(stretch.outUs - stretch.inUs).toBeGreaterThanOrEqual(1.5 * S);
    expect(finder.unsure!(stretch)).toBe(true);
  });
});
