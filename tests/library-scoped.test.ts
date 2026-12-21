/**
 * A source library narrowed to the media a person chose (#498): the collection
 * lists only those media, research documents and searches find only them, and
 * the narrowed view's versions differ from the library's, so a step
 * fingerprinted over all of a collection's media is never reused for fewer.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { ALLOWANCE_WPM, defaultNarrationCharacters, MAX_NARRATION_CHARACTERS, narrationEstimate } from "@/lib/video/autopilot/budget-limits";
import { DEFAULT_WPM } from "@/lib/video/autopilot/scene-length";
import { scopeLibrary } from "@/lib/video/library/scoped";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import type { LibrarySnapshot } from "@/types/source-library";
import { fixtureSnapshot } from "./helpers/source-library-fixture";

const media = (n: number) => createHash("sha256").update(`scoped media ${n}`).digest("hex");

/** One collection holding two media with the fixture's dialogue, and the fixture's other collections as they are. */
function twoMediaLibrary() {
  const a = fixtureSnapshot(media(1));
  const b = fixtureSnapshot(media(2));
  const [clipCollection, ...others] = a.collections;
  const snapshot: LibrarySnapshot = {
    collections: [{ ...clipCollection, mediaIds: [media(1), media(2)] }, ...others],
    analyses: [a.analyses[0], b.analyses[0], ...a.analyses.slice(1)],
  };
  return { library: createSourceLibrary(snapshot), collectionId: clipCollection.id, other: others[0] };
}

describe("a library narrowed to chosen media (#498)", () => {
  it("lists, researches and searches only the chosen media of the collection", () => {
    const { library, collectionId, other } = twoMediaLibrary();
    const scoped = scopeLibrary(library, collectionId, [media(2)]);
    expect(library.collection(collectionId)!.mediaIds).toEqual([media(1), media(2)]);
    expect(scoped.collection(collectionId)!.mediaIds).toEqual([media(2)]);
    expect(scoped.collectionOf(media(2))!.mediaIds).toEqual([media(2)]);
    expect(scoped.collections().find((c) => c.id === collectionId)!.mediaIds).toEqual([media(2)]);

    const all = library.researchDocuments(collectionId);
    const chosen = scoped.researchDocuments(collectionId);
    expect(new Set(all.map((c) => c.mediaId))).toEqual(new Set([media(1), media(2)]));
    expect(chosen.length).toBeGreaterThan(0);
    expect(chosen.every((c) => c.mediaId === media(2))).toBe(true);

    const hits = scoped.searchText("signal came back", { collectionId });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.mediaId === media(2))).toBe(true);
    expect(library.searchText("signal came back", { collectionId }).some((h) => h.mediaId === media(1))).toBe(true);
    // A limit counts only the chosen media's hits, which an unchosen media's earlier hits never crowd out.
    expect(scoped.searchText("signal", { collectionId, limit: 1 })).toHaveLength(1);
    expect(scoped.searchText("signal", { collectionId, limit: 1 })[0].mediaId).toBe(media(2));

    // Another collection is untouched.
    expect(scoped.collection(other.id)).toEqual(library.collection(other.id));
    expect(scoped.researchDocuments(other.id)).toEqual(library.researchDocuments(other.id));
  });

  it("has versions of its own, different for each choice and stable for the same one", () => {
    const { library, collectionId, other } = twoMediaLibrary();
    const one = scopeLibrary(library, collectionId, [media(2)]);
    const again = scopeLibrary(library, collectionId, [media(2)]);
    const both = scopeLibrary(library, collectionId, [media(2), media(1)]);
    expect(one.version).not.toBe(library.version);
    expect(one.version).toBe(again.version);
    expect(both.version).not.toBe(one.version);
    expect(one.collectionVersion(collectionId)).not.toBe(library.collectionVersion(collectionId));
    expect(one.collectionVersion(other.id)).toBe(library.collectionVersion(other.id));
  });
});

describe("the narration allowance (#498)", () => {
  it("assumes the pipeline's own speaking pace", () => {
    expect(ALLOWANCE_WPM).toBe(DEFAULT_WPM);
  });

  it("estimates one narration of the length and allows three, within the largest cap", () => {
    expect(narrationEstimate(60)).toBe(900);
    expect(narrationEstimate(300)).toBe(4_500);
    expect(narrationEstimate(61)).toBe(1_000);
    expect(defaultNarrationCharacters(300)).toBe(13_500);
    expect(defaultNarrationCharacters(10_000_000)).toBe(MAX_NARRATION_CHARACTERS);
  });
});

describe("a video brief's instruction (#498)", () => {
  it("is admitted up to 10,000 characters with its line breaks, while the brief's other values keep their limit", async () => {
    const { admitProduction } = await import("@/lib/video/production/admit");
    const { newAutopilotProduction } = await import("@/lib/video/production/new-production");
    const { VIDEO_INSTRUCTION_MAX } = await import("@/lib/video/production/brief-limits");
    const at = "2026-12-21T00:00:00.000Z";
    const make = (instruction: string) => newAutopilotProduction({ id: "auto-0000000000000001", name: "Direction", at, format: "youtube", instruction });
    const direction = `First paragraph.\n\n${"a".repeat(VIDEO_INSTRUCTION_MAX - 18)}`;
    expect(direction.length).toBe(VIDEO_INSTRUCTION_MAX);
    expect(admitProduction(make(direction)).ok).toBe(true);
    expect(admitProduction(make(`${direction}b`)).ok).toBe(false);
    const audience = make("A video");
    audience.brief.audience = { value: "x".repeat(301), source: "explicit", at };
    expect(admitProduction(audience).ok).toBe(false);
  });
});
