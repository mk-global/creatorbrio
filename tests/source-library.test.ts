/**
 * The in-memory source library (#406) over the fixture library of C1 (#398,
 * #403): quotes resolve exactly where the quote check finds them, search and
 * the version behave as the contract says, and a snapshot that breaks the
 * contract is refused. Where FFmpeg is installed, the library reads the
 * snapshot keyed to the rendered clip's real hash; the fixture's own
 * guarantees are `tests/source-library-fixture.test.ts`'s.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { normalizeForQuote } from "@/lib/research/synthesis";
import { locateQuote } from "@/lib/video/library/quote";
import { createSourceLibrary, SourceLibraryError } from "@/lib/video/library/source-library";
import type { LibrarySnapshot } from "@/types/source-library";
import { FFMPEG_MISSING } from "./helpers/media-fixtures";
import { buildFixtureClip, FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";

const library = () => createSourceLibrary(fixtureSnapshot());
const clip = FIXTURE_MEDIA.clip;
const copy = (s: LibrarySnapshot): LibrarySnapshot => JSON.parse(JSON.stringify(s));

describe("collections", () => {
  it("lists collections by id, with their basis and use, and finds a media's collection", () => {
    const lib = library();
    expect(lib.collections().map((c) => c.id)).toEqual([FIXTURE_COLLECTIONS.internal, FIXTURE_COLLECTIONS.shorts]);
    expect(lib.collectionOf(clip)?.rights).toMatchObject({ basis: "open-licence", use: "publishable" });
    expect(lib.collectionOf(FIXTURE_MEDIA.internal)?.rights).toMatchObject({ use: "internal-only" });
    expect(lib.collectionOf("0".repeat(64))).toBeNull();
    expect(lib.collection("nope")).toBeNull();
    expect(lib.analysis(clip)?.transcript.words.length).toBeGreaterThan(40);
  });
});

describe("quote resolution", () => {
  it("resolves a quote to its first and last words and their source range in microseconds", () => {
    const span = library().resolveQuote(clip, "signal came back")!;
    expect(span.text).toBe("signal came back");
    expect(span.anchor).toEqual({ mediaId: clip, fromWordId: "w0002", toWordId: "w0004" });
    const words = library().analysis(clip)!.transcript.words;
    expect(span.range).toEqual({ mediaId: clip, inUs: words[1].startUs, outUs: words[3].endUs });
  });

  it("finds what the quote check finds: case, apostrophes, dashes and spacing folded, across sentences", () => {
    const lib = library();
    expect(lib.resolveQuote(clip, "We didn't build this")?.text).toBe("We didn’t build this");
    expect(lib.resolveQuote(clip, "OPEN THE DOOR, THEO")?.text).toBe("Open the door, Theo.");
    expect(lib.resolveQuote(clip, "twenty‑one   days")?.text).toBe("Twenty-one days");
    expect(lib.resolveQuote(clip, "word - and now")?.text).toBe("word — and now");
    expect(lib.resolveQuote(clip, "at dawn. Then someone")?.anchor).toMatchObject({ fromWordId: "w0005", toWordId: "w0008" });
  });

  it("resolves every run of words to exactly the words covering where the quote check finds it, the first place for a line said twice", () => {
    const lib = library();
    const words = lib.analysis(clip)!.transcript.words;
    let text = "";
    const places = words.map((w) => {
      const start = text === "" ? 0 : text.length + 1;
      text += `${text === "" ? "" : " "}${w.text}`;
      return { id: w.id, start, end: text.length };
    });
    let checked = 0;
    let later = 0;
    for (let size = 1; size <= 8; size++) {
      for (let i = 0; i + size <= words.length; i++) {
        const quote = words.slice(i, i + size).map((w) => w.text).join(" ").toUpperCase();
        const at = locateQuote(text, quote);
        // Only what has a letter or digit can be looked for.
        if (!at) {
          expect(lib.resolveQuote(clip, quote), quote).toBeNull();
          continue;
        }
        const span = lib.resolveQuote(clip, quote)!;
        const covering = places.filter((w) => w.end > at.start && w.start < at.end).map((w) => w.id);
        expect([span.anchor.fromWordId, span.anchor.toWordId], quote).toEqual([covering[0], covering[covering.length - 1]]);
        expect(normalizeForQuote(span.text), quote).toContain(normalizeForQuote(quote));
        if (covering[0] !== words[i].id) later++;
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(300);
    // Some words are said again later, and are found where they were said first.
    expect(later).toBeGreaterThan(0);
  });

  it("widens a quote that starts or ends inside a word to the whole word", () => {
    expect(library().resolveQuote(clip, "ignal came bac")?.text).toBe("signal came back");
  });

  it("resolves nothing that is not said, and nothing in an unknown media", () => {
    expect(library().resolveQuote(clip, "the signal never came")).toBeNull();
    expect(library().resolveQuote(clip, "   ")).toBeNull();
    expect(library().resolveQuote("f".repeat(64), "signal")).toBeNull();
  });

  it("maps a spoken anchor back to its words, and refuses a reversed or unknown one", () => {
    const lib = library();
    const span = lib.resolveQuote(clip, "close it again")!;
    expect(lib.spanOf(span.anchor)).toEqual(span);
    expect(lib.spanOf({ ...span.anchor, fromWordId: span.anchor.toWordId, toWordId: span.anchor.fromWordId })).toBeNull();
    expect(lib.spanOf({ ...span.anchor, toWordId: "w9999" })).toBeNull();
  });
});

describe("the transcript around a moment", () => {
  const word = (text: string, nth = 0) => library().analysis(clip)!.transcript.words.filter((w) => w.text === text)[nth].id;
  const anchor = (from: string, to = from) => ({ mediaId: clip, fromWordId: from, toWordId: to });
  const texts = (spans: { text: string }[]) => spans.map((s) => s.text);
  const SENTENCE = [
    "The signal came back at dawn.",
    "Then someone is still out there.",
    "We didn’t build this to listen alone.",
    "Twenty-one days without a word — and now this?",
    "Open the door, Theo.",
    "If we open it, we can’t close it again.",
    "Then we don’t close it.",
  ];

  it("gives the moment's scene, its sentences, and 3 sentences either side across scene boundaries", () => {
    const ctx = library().contextOf(anchor(word("without")))!;
    expect(ctx.mediaId).toBe(clip);
    expect(ctx.scene?.id).toBe("scene002");
    expect(texts(ctx.sceneSentences)).toEqual([SENTENCE[3], SENTENCE[4]]);
    expect(texts(ctx.at)).toEqual([SENTENCE[3]]);
    expect(texts(ctx.before)).toEqual(SENTENCE.slice(0, 3));
    expect(texts(ctx.after)).toEqual(SENTENCE.slice(4, 7));
    expect(ctx.at[0].range).toEqual({ mediaId: clip, inUs: 8_300_000, outUs: ctx.at[0].range.outUs });
  });

  it("holds every anchored word in `at`, for a moment across sentences", () => {
    const ctx = library().contextOf(anchor(word("still"), word("build")), { sentences: 1 })!;
    expect(texts(ctx.at)).toEqual([SENTENCE[1], SENTENCE[2]]);
    expect(texts(ctx.before)).toEqual([SENTENCE[0]]);
    expect(texts(ctx.after)).toEqual([SENTENCE[3]]);
    expect(ctx.scene?.id).toBe("scene001");
    expect(ctx.at.map((s) => s.text).join(" ")).toContain(library().spanOf(anchor(word("still"), word("build")))!.text);
  });

  it("reads 3 sentences by default, at most 20, and none when asked for none", () => {
    const lib = library();
    const at = anchor(word("door,"));
    expect(texts(lib.contextOf(at, { sentences: 0 })!.before)).toEqual([]);
    expect(texts(lib.contextOf(at, { sentences: 100 })!.before)).toEqual(SENTENCE.slice(0, 4));
    expect(texts(lib.contextOf(at, { sentences: Number.NaN })!.before)).toEqual(SENTENCE.slice(1, 4));
    expect(texts(lib.contextOf(at, { sentences: 1.9 })!.after)).toEqual([SENTENCE[5]]);
  });

  it("has no scene without summaries, and is null where spanOf is", () => {
    const lib = library();
    const internal = lib.analysis(FIXTURE_MEDIA.internal)!.transcript.words;
    const ctx = lib.contextOf({ mediaId: FIXTURE_MEDIA.internal, fromWordId: internal[1].id, toWordId: internal[1].id })!;
    expect(ctx).toMatchObject({ scene: null, sceneSentences: [], before: [], after: [] });
    expect(texts(ctx.at)).toEqual(["The signal is ours now."]);
    expect(lib.contextOf(anchor("w9999"))).toBeNull();
    expect(lib.contextOf(anchor(word("door,"), word("signal")))).toBeNull();
  });
});

describe("readable words", () => {
  /** The fixture with a breath in the first sentence, a filler opening the fifth, and two corrections. */
  const edited = () => {
    const s = copy(fixtureSnapshot());
    const t = s.analyses[0].transcript;
    const came = t.words.findIndex((w) => w.text === "came");
    t.words.splice(came + 1, 0, { id: "b0001", text: "(breath)", startUs: t.words[came].endUs, endUs: t.words[came].endUs + 20_000, kind: "breath" });
    t.utterances[0].wordIds.splice(3, 0, "b0001");
    const open = t.words.findIndex((w) => w.text === "Open");
    t.words.splice(open, 0, { id: "f0001", text: "Um,", startUs: t.words[open].startUs - 1, endUs: t.words[open].startUs, kind: "filler" });
    t.utterances[4].wordIds.unshift("f0001");
    t.corrections = [
      { wordId: t.words.find((w) => w.text === "Twenty-one")!.id, text: "Twenty one" },
      { wordId: t.words.find((w) => w.text === "dawn.")!.id, text: "sunrise." },
    ];
    return s;
  };

  it("applies corrections, leaves breath out and keeps filler, in spans, search and quotes alike", () => {
    const lib = createSourceLibrary(edited());
    const words = lib.analysis(clip)!.transcript.words;
    const whole = lib.spanOf({ mediaId: clip, fromWordId: words[0].id, toWordId: words[words.length - 1].id })!.text;
    expect(whole).toContain("The signal came back at sunrise. Then");
    expect(whole).toContain("Twenty one days");
    expect(whole).toContain("Um, Open the door, Theo.");
    expect(whole).not.toContain("(breath)");
    const span = lib.resolveQuote(clip, "came back at sunrise. Then someone")!;
    expect(span.text).toBe("came back at sunrise. Then someone");
    expect(lib.resolveQuote(clip, "came (breath) back at sunrise")).toBeNull();
    expect(lib.searchText("twenty one days").map((h) => h.text)).toEqual(["Twenty one days"]);
    expect(lib.searchText("um open").map((h) => h.text)).toEqual(["Um, Open"]);
    expect(lib.searchText("at dawn")).toEqual([]);
    for (const at of [lib.contextOf(span.anchor)!.at, lib.contextOf(span.anchor)!.before]) for (const s of at) expect(s.text).not.toContain("(breath)");
  });

  it("reads an anchor at a breath word from the nearest readable word inside it, and nothing for a breath alone", () => {
    const lib = createSourceLibrary(edited());
    const words = lib.analysis(clip)!.transcript.words;
    const id = (text: string) => words.find((w) => w.text === text)!.id;
    expect(lib.spanOf({ mediaId: clip, fromWordId: "b0001", toWordId: id("dawn.") })!).toMatchObject({ text: "back at sunrise.", anchor: { fromWordId: id("back"), toWordId: id("dawn.") } });
    expect(lib.spanOf({ mediaId: clip, fromWordId: id("signal"), toWordId: "b0001" })!.text).toBe("signal came");
    expect(lib.spanOf({ mediaId: clip, fromWordId: "b0001", toWordId: "b0001" })).toBeNull();
    expect(lib.contextOf({ mediaId: clip, fromWordId: "b0001", toWordId: "b0001" })).toBeNull();
  });
});

describe("search", () => {
  it("finds whole words in order, ignoring case and punctuation, with media, range and scene", () => {
    const lib = library();
    const hits = lib.searchText("close it");
    expect(hits.map((h) => h.text)).toEqual(["close it", "close it."]);
    expect(hits.map((h) => h.sceneId)).toEqual(["scene003", "scene003"]);
    expect(hits[0]).toMatchObject({ collectionId: FIXTURE_COLLECTIONS.shorts, mediaId: clip });
    expect(lib.searchText("twenty one days").map((h) => h.text)).toEqual(["Twenty-one days"]);
    expect(lib.searchText("didnt").map((h) => h.text)).toEqual(["didn’t"]);
    expect(lib.searchText("lose")).toEqual([]);
    expect(lib.searchText("twenty")).toEqual([]);
    expect(lib.searchText("—")).toEqual([]);
  });

  it("keeps to one collection when asked, and to the limit", () => {
    const lib = library();
    expect(lib.searchText("signal").map((h) => h.collectionId)).toEqual([FIXTURE_COLLECTIONS.internal, FIXTURE_COLLECTIONS.shorts]);
    expect(lib.searchText("signal", { collectionId: FIXTURE_COLLECTIONS.shorts })).toHaveLength(1);
    expect(lib.searchText("we", { limit: 2 })).toHaveLength(2);
    expect(lib.searchText("we", { limit: 0 })).toEqual([]);
    expect(lib.searchText("we").length).toBeGreaterThan(2);
  });
});

describe("the library version", () => {
  it("is the same for the same content, whatever order the collections come in", () => {
    const a = fixtureSnapshot();
    const b = copy(a);
    b.collections.reverse();
    b.analyses.reverse();
    expect(createSourceLibrary(b).version).toBe(createSourceLibrary(a).version);
    expect(library().version).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when an analysis or a collection's rights change", () => {
    const before = library();
    const changed = copy(fixtureSnapshot());
    changed.analyses[0].scenes[0].summary = "A different summary.";
    const after = createSourceLibrary(changed);
    expect(after.version).not.toBe(before.version);
    const relicensed = copy(fixtureSnapshot());
    relicensed.collections[0].rights.use = "internal-only";
    expect(createSourceLibrary(relicensed).version).not.toBe(before.version);
  });
});

describe("a snapshot that breaks the contract", () => {
  const broken = (change: (s: LibrarySnapshot) => void) => {
    const s = copy(fixtureSnapshot());
    change(s);
    return () => createSourceLibrary(s);
  };

  it("is refused, naming what is wrong", () => {
    expect(broken((s) => (s.analyses[0].transcript.words[3].id = "w0001"))).toThrow(/repeats word id/);
    expect(broken((s) => (s.analyses[0].transcript.words[3].startUs = 0))).toThrow(/out of time order/);
    expect(broken((s) => (s.analyses[0].transcript.words[3].text = "two words"))).toThrow(/white space/);
    expect(broken((s) => s.analyses[0].transcript.utterances[0].wordIds.splice(1, 1))).toThrow(/not consecutive/);
    expect(broken((s) => (s.analyses[0].shots[2].startUs += 1))).toThrow(/do not tile/);
    expect(broken((s) => s.analyses[0].shots.pop())).toThrow(/stop before the media ends|naming an unknown shot/);
    expect(broken((s) => (s.analyses[0].scenes[0].endUs += 1))).toThrow(/whose times are not its shots/);
    expect(broken((s) => (s.analyses[0].transcript.mediaId = FIXTURE_MEDIA.internal))).toThrow(/another media's transcript/);
    expect(broken((s) => s.collections[1].mediaIds.push(clip))).toThrow(/more than one collection/);
    expect(broken((s) => s.collections[0].mediaIds.push(clip))).toThrow(/lists media \w+ twice/);
    expect(broken((s) => (s.collections[0].mediaIds = []))).toThrow(/in no collection/);
    expect(broken((s) => (s.collections[0].id = "Not An Id"))).toThrow(/not a valid id/);
    expect(broken((s) => (s.collections[1].id = s.collections[0].id))).toThrow(/listed twice|more than one collection/);
    expect(broken((s) => (s.collections[0].rights.credits = []))).toThrow(/no credits/);
    expect(broken((s) => s.analyses.push(s.analyses[0]))).toThrow(/two analyses/);
    expect(broken((s) => s.analyses[0].transcript.utterances.push({ id: "again", wordIds: ["w0001"] }))).toThrow(/more than one sentence/);
    expect(broken((s) => s.analyses[0].transcript.corrections.push({ wordId: "w9999", text: "x" }))).toThrow(/corrects unknown word/);
    expect(broken((s) => s.analyses[0].transcript.corrections.push({ wordId: "w0001", text: "A" }, { wordId: "w0001", text: "B" }))).toThrow(/corrects word w0001 twice/);
    expect(broken((s) => s.analyses[0].transcript.corrections.push({ wordId: "w0001", text: "two  spaces" }))).toThrow(/not single-spaced/);
    expect(broken((s) => s.analyses[0].transcript.corrections.push({ wordId: "w0001", text: "" }))).toThrow(/not single-spaced/);
    expect(broken((s) => s.analyses[0].transcript.corrections.push({ wordId: "w0001", text: "Two words" }))).not.toThrow();
    expect(broken(() => undefined)).not.toThrow();
    expect(broken((s) => (s.analyses[0].transcript.words[0].id = "w0002"))).toThrow(SourceLibraryError);
  });

  /** Sets a field to a value its type does not allow, as a damaged file would hold it. */
  const set = (target: unknown, key: string, value: unknown) => {
    (target as Record<string, unknown>)[key] = value;
  };

  it("refuses scenes that are off their shots, naming the scene", () => {
    expect(broken((s) => (s.analyses[0].scenes[0].shotIds = ["shot001", "shot003"]))).toThrow(/scene001 whose shots are not consecutive/);
    expect(broken((s) => (s.analyses[0].scenes[1].shotIds = ["shot002", "shot005", "shot003"]))).toThrow(/scene002 whose shots are not consecutive/);
    expect(broken((s) => (s.analyses[0].scenes[0].shotIds = ["shot002", "shot001"]))).toThrow(/scene001 whose shots are not consecutive/);
    expect(broken((s) => (s.analyses[0].scenes[0].shotIds = []))).toThrow(/scene001 with no shots/);
    expect(broken((s) => (s.analyses[0].scenes[0].shotIds = ["shot001", "shot099"]))).toThrow(/scene001 naming an unknown shot/);
    expect(broken((s) => s.analyses[0].scenes.reverse())).toThrow(/scene00\d out of time order or overlapping/);
    expect(
      broken((s) => {
        const [, second] = s.analyses[0].scenes;
        Object.assign(second, { startUs: 4_000_000, endUs: 16_000_000, shotIds: ["shot002", "shot003", "shot004"] });
      })
    ).toThrow(/scene002 out of time order or overlapping/);
    expect(broken((s) => (s.analyses[0].scenes[1].id = "scene001"))).toThrow(/repeats scene id scene001/);
    expect(broken((s) => (s.analyses[0].scenes[0].summary = ""))).toThrow(/scene001 without a summary/);
    expect(broken((s) => set(s.analyses[0].scenes[0], "summary", 42))).toThrow(/scene001 without a summary/);
    expect(broken((s) => set(s.analyses[0].scenes[0], "characters", "Mara"))).toThrow(/scene001 whose characters are not a list of names/);
    expect(broken((s) => (s.analyses[0].scenes[0].characters = ["Mara", ""]))).toThrow(/scene001 whose characters are not a list of names/);
    expect(broken((s) => set(s.analyses[0].scenes[0], "shotIds", "shot001"))).toThrow(/scene001 without a list of shot ids/);
    expect(broken((s) => (s.analyses[0].scenes[0].startUs += 0.5))).toThrow(/scene001 whose times are not whole microseconds/);
    expect(broken((s) => (s.analyses[0].scenes[0].characters = []))).not.toThrow();
  });

  it("refuses a collection whose title or rights are not what the contract names, naming the collection", () => {
    const id = FIXTURE_COLLECTIONS.shorts;
    const rights = (s: LibrarySnapshot) => s.collections.find((c) => c.id === id)!.rights;
    expect(broken((s) => (s.collections[0].title = ""))).toThrow(/has no title/);
    expect(broken((s) => set(s.collections[0], "title", 7))).toThrow(/has no title/);
    expect(broken((s) => set(s.collections[0], "rights", undefined))).toThrow(/has no rights/);
    expect(broken((s) => set(rights(s), "basis", "borrowed"))).toThrow(new RegExp(`collection ${id} has a rights basis that is not open-licence or third-party-exception`));
    expect(broken((s) => set(rights(s), "use", "sometimes"))).toThrow(new RegExp(`collection ${id} has a use that is not publishable or internal-only`));
    expect(broken((s) => set(rights(s), "licence", ""))).toThrow(/has a licence that is neither a name nor null/);
    expect(broken((s) => set(rights(s), "licence", undefined))).toThrow(/has a licence that is neither a name nor null/);
    expect(broken((s) => set(rights(s), "credits", "Made by someone"))).toThrow(/has no credits/);
    expect(broken((s) => set(rights(s), "credits", ["Made by someone", ""]))).toThrow(/has a credit that is empty or not text/);
    expect(broken((s) => set(rights(s), "credits", [3]))).toThrow(/has a credit that is empty or not text/);
    expect(broken((s) => set(rights(s), "note", 3))).toThrow(/has a note that is neither text nor null/);
    expect(broken((s) => set(rights(s), "note", undefined))).toThrow(/has a note that is neither text nor null/);
    expect(broken((s) => set(rights(s), "decidedBy", "automatic"))).toThrow(/rights decision that was not the person's/);
    expect(broken((s) => set(rights(s), "decidedAt", 20261215))).toThrow(/no time for its rights decision/);
    expect(broken((s) => set(s.collections[0], "createdAt", undefined))).toThrow(/has no creation time/);
    expect(broken((s) => set(s.collections[0], "mediaIds", clip))).toThrow(/has no list of media/);
    expect(broken((s) => set(s.collections[0], "mediaIds", [42]))).toThrow(/lists a media id that is not a SHA-256/);
    expect(broken((s) => (rights(s).licence = null))).not.toThrow();
    expect(broken((s) => (rights(s).note = ""))).not.toThrow();
  });

  it("refuses words, shots, identifiers and analysers that are not what the contract names, naming the media", () => {
    expect(broken((s) => set(s.analyses[0].transcript.words[2], "kind", "sound"))).toThrow(/word w0003 that is not a word, filler or breath/);
    expect(broken((s) => set(s.analyses[0].transcript.words[2], "kind", undefined))).toThrow(/word w0003 that is not a word, filler or breath/);
    expect(broken((s) => (s.analyses[0].transcript.words[2].startUs += 0.5))).toThrow(/word w0003 whose times are not whole microseconds/);
    expect(broken((s) => (s.analyses[0].shots = []))).toThrow(new RegExp(`the analysis of media ${clip} has no shots`));
    expect(broken((s) => (s.analyses[0].shots[1].endUs += 0.5))).toThrow(/shot shot002 whose times are not whole microseconds/);
    expect(broken((s) => (s.analyses[0].shots[5].endUs += 1_000_000))).toThrow(/shots that run past the media's end/);
    expect(broken((s) => (s.analyses[0].shots[1].id = "shot001"))).toThrow(/repeats shot id shot001/);
    expect(broken((s) => (s.analyses[0].scenes = [s.analyses[0].scenes[0]]))).not.toThrow();
    expect(broken((s) => (s.analyses[0].analysers.scenes = null))).toThrow(/has scenes but no scene analyser/);
    expect(broken((s) => set(s.analyses[0], "transcriptOrigin", "guess"))).toThrow(/transcript origin that is neither subtitles nor speech-recognition/);
    expect(broken((s) => set(s.analyses[0], "transcriptOrigin", undefined))).toThrow(/transcript origin that is neither subtitles nor speech-recognition/);
    expect(broken((s) => set(s.analyses[0].analysers, "transcript", { id: "", version: "1" }))).toThrow(/no identity for its transcript or shot analyser/);
    expect(broken((s) => set(s.analyses[0].analysers, "shots", { id: "creatorbrio.shots" }))).toThrow(/no identity for its transcript or shot analyser/);
    expect(broken((s) => set(s.analyses[0].analysers, "shots", undefined))).toThrow(/no identity for its transcript or shot analyser/);
    expect(broken((s) => set(s.analyses[0].analysers, "scenes", { id: "creatorbrio.scene-summaries", version: "" }))).toThrow(/scene analyser that is neither an identity nor null/);
    expect(broken((s) => set(s.analyses[0].analysers, "scenes", undefined))).toThrow(/scene analyser that is neither an identity nor null/);

    const tooLong = "x".repeat(129);
    expect(broken((s) => (s.analyses[0].transcript.words[3].id = ""))).toThrow(/word #3 whose id is not text of 1 to 128 characters/);
    expect(broken((s) => (s.analyses[0].transcript.words[3].id = tooLong))).toThrow(/word #3 whose id is not text of 1 to 128 characters/);
    expect(broken((s) => set(s.analyses[0].transcript.words[3], "id", 3))).toThrow(/word #3 whose id is not text/);
    expect(broken((s) => (s.analyses[0].transcript.utterances[1].id = ""))).toThrow(/sentence #1 whose id is not text of 1 to 128 characters/);
    expect(broken((s) => (s.analyses[0].transcript.utterances[1].id = tooLong))).toThrow(/sentence #1 whose id is not text of 1 to 128 characters/);
    expect(broken((s) => (s.analyses[0].shots[2].id = ""))).toThrow(/shot #2 whose id is not text of 1 to 128 characters/);
    expect(broken((s) => (s.analyses[0].shots[2].id = tooLong))).toThrow(/shot #2 whose id is not text of 1 to 128 characters/);
    expect(broken((s) => (s.analyses[0].scenes[2].id = ""))).toThrow(/scene #2 whose id is not text of 1 to 128 characters/);
    expect(broken((s) => (s.analyses[0].scenes[2].id = tooLong))).toThrow(/scene #2 whose id is not text of 1 to 128 characters/);
    // The longest id is allowed: the word is renamed where its sentence names it too.
    expect(
      broken((s) => {
        const { words, utterances } = s.analyses[0].transcript;
        const longest = "x".repeat(128);
        utterances[0].wordIds = utterances[0].wordIds.map((id) => (id === words[3].id ? longest : id));
        words[3].id = longest;
      })
    ).not.toThrow();
  });

  it("refuses a media id that is not the registry's SHA-256, whether an analysis or a collection holds it", () => {
    for (const bad of ["a:b", "A".repeat(64), "a".repeat(63), `${clip}0`, ""]) {
      expect(broken((s) => (s.collections[0].mediaIds = [bad]))).toThrow(/lists a media id that is not a SHA-256 in lowercase hex/);
      expect(broken((s) => (s.analyses[0].mediaId = bad))).toThrow(/analysis #0 has media id .* which is not a SHA-256 in lowercase hex/);
    }
    expect(broken((s) => set(s.analyses[0], "mediaId", undefined))).toThrow(/analysis #0 has media id \(a value of type undefined\)/);
  });

  it("refuses a snapshot of the wrong shape with a SourceLibraryError, never a TypeError", () => {
    const refused = (change: (s: LibrarySnapshot) => void, message: RegExp) => {
      const read = broken(change);
      expect(read).toThrow(SourceLibraryError);
      expect(read).toThrow(message);
    };
    refused((s) => set(s, "collections", undefined), /not an object holding a list of collections and a list of analyses/);
    refused((s) => set(s, "analyses", {}), /not an object holding a list of collections and a list of analyses/);
    refused((s) => set(s.collections, "0", null), /collection #0 is not an object/);
    refused((s) => set(s.collections, "1", "text"), /collection #1 is not an object/);
    refused((s) => set(s.collections[0], "id", undefined), /collection id \(a value of type undefined\) is not a valid id/);
    refused((s) => set(s.analyses, "0", null), /analysis #0 is not an object/);
    refused((s) => set(s.analyses[0], "transcript", null), /has no transcript/);
    refused((s) => set(s.analyses[0].transcript, "mediaId", undefined), /has no transcript/);
    refused((s) => set(s.analyses[0].transcript, "words", undefined), /transcript without its words, sentences or corrections/);
    refused((s) => set(s.analyses[0].transcript, "utterances", "none"), /transcript without its words, sentences or corrections/);
    refused((s) => set(s.analyses[0].transcript, "corrections", undefined), /transcript without its words, sentences or corrections/);
    refused((s) => set(s.analyses[0].transcript.words, "3", null), /word #3 that is not an object/);
    refused((s) => set(s.analyses[0].transcript.words[3], "text", undefined), /word w0004 that is empty or holds white space/);
    refused((s) => set(s.analyses[0].transcript.utterances, "0", 5), /sentence #0 that is not an object/);
    refused((s) => set(s.analyses[0].transcript.utterances[0], "wordIds", undefined), /sentence s001 without a list of word ids/);
    refused((s) => set(s.analyses[0].transcript.utterances[0], "wordIds", [1, 2]), /sentence s001 without a list of word ids/);
    refused((s) => set(s.analyses[0].transcript.corrections, "0", {}), /correction #0 without a word id and text/);
    refused((s) => set(s.analyses[0], "shots", {}), /has no list of shots/);
    refused((s) => set(s.analyses[0].shots, "0", null), /shot #0 that is not an object/);
    refused((s) => set(s.analyses[0], "scenes", undefined), /has no list of scenes/);
    refused((s) => set(s.analyses[0].scenes, "0", []), /scene #0 that is not an object/);
    refused((s) => set(s.analyses[0], "analysers", undefined), /no identity for its transcript or shot analyser/);
    refused((s) => set(s.analyses[0], "durationUs", "long"), /has no positive duration/);
    refused((s) => set(s.collections[0], "rights", null), /has no rights/);
  });
});

describe.skipIf(FFMPEG_MISSING)(`the rendered fixture clip${FFMPEG_MISSING ? ` (skipped: ${FFMPEG_MISSING})` : ""}`, () => {
  let work: string | null = null;
  afterAll(async () => {
    if (work) await rm(work, { recursive: true, force: true });
  });

  it("reads the snapshot keyed to the clip's real hash", async () => {
    work = await realpath(await mkdtemp(path.join(tmpdir(), "cb-source-library-")));
    const built = await buildFixtureClip(work);
    const lib = createSourceLibrary(built.snapshot);
    expect(lib.collection(FIXTURE_COLLECTIONS.shorts)?.mediaIds).toEqual([built.mediaId]);
    expect(lib.resolveQuote(built.mediaId, "open the door")?.range.mediaId).toBe(built.mediaId);
  });
});
