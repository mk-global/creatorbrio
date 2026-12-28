import { describe, expect, it } from "vitest";

// What is seen in footage as something to research (#537): the notes' text and how a passage is traced to its moment,
// what each model is told when a claim rests on one, the search of a collection longer than one call reads, and what
// the footage screen says of such a choice. No model and no file.
import { textHash } from "@/lib/research/synthesis";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import { FIND_FOOTAGE_SCHEMA, findFootageInput, footageCandidatesFor, isFootagePlan, isFoundFootage, MAX_FOUND, parseFootagePlan, parseFoundFootage, planFootageInput, READS_MOMENTS } from "@/lib/video/autopilot/find-footage";
import { hasNote, isSeenSource, noteText, sayer, sayersIn, SEEN_EDITOR_ADDENDUM, SEEN_RESEARCH_ADDENDUM, SEEN_SCRIPT_ADDENDUM, SEEN_VERIFIER_ADDENDUM, SeenNotes, seenRange, seenTitle } from "@/lib/video/autopilot/seen";
import { MAX_SOURCE_RESEARCH_CHARS, parseSourceResearch, readCollection, readFound, readWhole, SOURCE_RESEARCHER_SYSTEM_PROMPT, sourceResearcherPrompt, sourceResearchInputs, unreadRecord, type SourceReading, type Watched } from "@/lib/video/autopilot/source-research";
import { pictureFrom, SOURCE_SCRIPT_SYSTEM_PROMPT, sourceOffer, sourceScriptInputs, sourceScriptPrompt } from "@/lib/video/autopilot/source-script";
import { isTranscriptSource, observationPassages, TRANSCRIPT_VERIFIER_SYSTEM_PROMPT, unsupportedWithoutPassages, verificationOf, VERIFIER_SYSTEM_PROMPT, verifierPrompt, verifyInput, type LocatedPassage } from "@/lib/video/autopilot/verification";
import { createSourceLibrary } from "@/lib/video/library/source-library";
import { findablesOf, MomentIndex } from "@/lib/video/library/understanding/moment-index";
import type { ScriptProposal } from "@/lib/video/autopilot/script";
import { storyRewriteInput } from "@/lib/video/autopilot/story-review";
import { defaultFootage, footageAdvice, openingFootage, RESEARCH_WORDS } from "@/lib/video/studio/footage-fit";
import type { CollectionUnderstandingView } from "@/lib/video/studio/types";
import type { MediaUnderstanding, Moment, MomentPicture, Said, VideoStory } from "@/types/understanding";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";
import { crowdMoments, crowdSnapshot, longSnapshot, SECOND_FILM, STORY, storedMoment, withSecondFilm } from "./helpers/understanding-fixtures";

const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const CLIP = FIXTURE_MEDIA.clip;
const library = createSourceLibrary(fixtureSnapshot());
const SHOTS = library.analysis(CLIP)!.shots;
const WORDS = library.analysis(CLIP)!.transcript.words;
/** Words of the film, from one to another, said by someone to someone. */
const said = (from: number, to: number, by: string | null, whom: string | null, sure = true): Said => ({ wordIds: WORDS.slice(from, to).map((w) => w.id), startUs: WORDS[from].startUs, endUs: WORDS[to - 1].endUs, by, to: whom, sure });
const picture = (atUs: number, shows: string): MomentPicture => ({ atUs, shows, use: [], means: "" });
const LETTER = "He puts the letter in his coat and says nothing of it.";
const moments = [
  storedMoment(SHOTS, 1, 0, 0, { place: "A quay", seen: LETTER, people: [{ who: "Ada", basis: "named" }, { who: "a sailor", basis: "unknown" }], reading: "He means to keep it from her.", said: [said(0, 6, "Ada", "Ben"), said(6, 12, "Ben", null, false)], pictures: [picture(1_500_000, "a hand and a letter")] }),
  storedMoment(SHOTS, 2, 1, 1, { seen: "A title card.", kinds: ["titles"] }),
  storedMoment(SHOTS, 3, 2, 2, { place: "", seen: "The lamp goes out over the water." }),
];
const understood = (mediaId: string, more: Partial<MediaUnderstanding> = {}): MediaUnderstanding => ({ mediaId, by: { id: "u", version: "1" }, transcript: library.analysis(CLIP)!.analysers.transcript, shots: SHOTS, moments, story: STORY, ...more });
const known = (...watched: MediaUnderstanding[]): Watched => ({ watched, nameOf: (id) => (id === CLIP ? "S1E1 Signal" : "S1E2 Harbour") });
const doc = newAutopilotProduction({ id: "auto-seen", name: "Seen", at: "2026-12-24T00:00:00.000Z", format: "youtube", instruction: "What he hides from her", fromCollection: true });
const okay = (reading: SourceReading) => {
  if (!reading.ok) throw new Error(reading.reason);
  return reading;
};

describe("a note of what is seen", () => {
  it("says what is seen, who is there and who speaks, one in doubt as that, and names its reading as an interpretation", () => {
    expect(noteText(moments[0])).toBe(`Seen: A quay. ${LETTER} With Ada, a sailor.\nSpeaking: Ada. Perhaps speaking, not certain: Ben.\nReading (an interpretation): He means to keep it from her.`);
    expect(noteText(moments[2])).toBe("Seen: The lamp goes out over the water.");
    expect(noteText({ ...moments[2], told: "dreamed" })).toBe("How it is told: Someone's dream, not happening.\nSeen: The lamp goes out over the water.");
  });

  it("says who says words, never a speaker in doubt as certain, and nothing for words of another moment or film", () => {
    const seen = { mediaId: CLIP, moment: moments[0], note: "" };
    const during = (from: number, to: number, mediaId: string = CLIP) => sayersIn([seen], { mediaId, inUs: WORDS[from].startUs, outUs: WORDS[to - 1].endUs });
    expect([during(0, 6), during(7, 9), during(4, 8), during(8, 14)]).toEqual(["Ada to Ben", "perhaps Ben, not certain", "Ada to Ben, then perhaps Ben, not certain", "perhaps Ben, not certain; who says the rest of them is not known"]);
    expect([during(13, 15), during(0, 6, "other")]).toEqual([null, null]);
    expect([said(0, 1, null, "Ada", false), said(0, 1, "all", "viewer"), said(0, 1, "Ada", "all")].map(sayer)).toEqual(["speaker not known", "several people to the camera", "Ada to everyone"]);
  });

  it("is kept of a scene that plays under its credits, and not of titles alone", () => {
    expect([["titles"], ["titles", "action"], []].map((kinds) => hasNote({ ...moments[2], kinds: kinds as Moment["kinds"] }))).toEqual([false, true, true]);
  });

  it("is found again from whole words of it, in the video its source names, and only when one note holds them", () => {
    const notes = new SeenNotes([understood(CLIP), understood("other")], known().nameOf);
    const [here, there] = [seenTitle("S1E1 Signal"), seenTitle("S1E2 Harbour")];
    const found = notes.of("puts the letter in his coat", here)!;
    expect(seenRange(found)).toEqual({ mediaId: CLIP, inUs: moments[0].startUs, outUs: moments[0].endUs });
    expect(notes.of("puts the letter in his coat", there)!.mediaId).toBe("other");
    // Half a word, too few words, a title's note, another title and words of two notes are none.
    for (const passage of ["uts the letter in his coat", "the letter", "A title card and more of it", `${LETTER} Seen: The lamp goes out`]) expect(notes.of(passage, here)).toBeNull();
    expect(notes.of("puts the letter in his coat", "Signal")).toBeNull();
    const twice = new SeenNotes([understood(CLIP, { moments: [moments[0], { ...moments[0], id: "m0009" }] })], known().nameOf);
    expect(twice.of("puts the letter in his coat", here)).toBeNull();
  });
});

describe("research that reads what is seen", () => {
  it("adds each watched video's notes after its transcripts, and leaves a reading of transcripts alone as it was", () => {
    const plain = okay(readCollection(doc, library, COLLECTION));
    expect(sourceResearcherPrompt(plain)).toBe(SOURCE_RESEARCHER_SYSTEM_PROMPT);
    expect(sourceResearchInputs(doc, COLLECTION, plain)).not.toHaveProperty("seen");
    const reading = okay(readCollection(doc, library, COLLECTION, known(understood(CLIP))));
    expect(reading.seen.map((v) => [v.label, v.title])).toEqual([["V1", "What is seen in S1E1 Signal"]]);
    expect(reading.input.indexOf("[V1]")).toBeGreaterThan(reading.input.indexOf(`[D${reading.chunks.length}]`));
    expect(reading.input).toContain(LETTER);
    expect(reading.input).not.toContain("A title card");
    expect(reading.input).toContain("Title: S1E1 Signal: ");
    expect(sourceResearcherPrompt(reading)).toContain(SEEN_RESEARCH_ADDENDUM);
    expect(sourceResearchInputs(doc, COLLECTION, reading)).toHaveProperty("seen");
  });

  it("shows who says each line of a watched film before its words, by the number of its note", () => {
    const reading = okay(readCollection(doc, library, COLLECTION, known(understood(CLIP))));
    expect(reading.documents).toContain("Transcript:\n[1: Ada to Ben] The signal came back at dawn.\n[1: perhaps Ben, not certain] Then someone is still out there.\n[speaker not known] We didn\u2019t");
    expect(reading.documents).toContain(`Note 1\nSeen: A quay. ${LETTER}`);
    // The words are found by when they are said in a transcript other than the one the film was watched with.
    const other = okay(readCollection(doc, library, COLLECTION, known(understood(CLIP, { transcript: { id: "another", version: "1" }, moments: [{ ...moments[0], said: moments[0].said.map((s) => ({ ...s, wordIds: ["x"] })) }] }))));
    expect(other.documents).toContain("[1: Ada to Ben] The signal came back at dawn.\n[1: perhaps Ben, not certain] Then someone");
    // A passage that runs on past a bracket is quoted without it, and is still the transcript's words.
    const quote = "came back at dawn. Then someone is still";
    const parsed = parseSourceResearch({ claims: [{ text: "Someone is out there.", sensitive: false, evidence: [{ document: "D1", quote }] }] }, reading.chunks, library, "2026-12-24T00:00:00.000Z", reading.seen, null);
    expect(parsed.ok && parsed.proposal.claims[0].status).toBe("supported");
  });

  it("gives what moments mean together, film by film in the order of the episodes, with the notes they rest on and never to be cited", () => {
    const promise = "He will come back for her";
    const story: VideoStory = {
      ...STORY,
      relationships: [{ between: ["Ada", "Ben"], what: "She stops believing him.", moments: ["m0001", "m0003"] }, { between: ["Ada", "a sailor"], what: "He waits outside.", moments: ["m0001", "m0007", "m0008"] }],
      links: [{ kind: "payoff", moments: ["m0001", "m0003"], why: "The letter explains the dark." }],
      statements: [{ kind: "promise", who: "Ben", to: "Ada", says: promise, serious: true, sure: false, lines: [], moments: ["m0003"] }],
    };
    const both = createSourceLibrary(withSecondFilm(fixtureSnapshot()));
    // The second film of the collection is the first episode.
    const watched: Watched = { watched: [understood(SECOND_FILM, { story, moments: [...moments.slice(0, 2), { ...moments[2], seen: "She lights the lamp." }] }), understood(CLIP, { story })], nameOf: (id) => (id === CLIP ? "S01E02 Signal" : "S01E01 Harbour") };
    const reading = okay(readCollection(doc, both, COLLECTION, watched));
    const [first, then] = [reading.input.indexOf("Title: S01E01 Harbour, whose notes are V1"), reading.input.indexOf("Title: S01E02 Signal, whose notes are V2")];
    expect(first).toBeGreaterThan(0);
    expect(then).toBeGreaterThan(first);
    expect(reading.input.indexOf("[D1]")).toBeGreaterThan(then);
    expect(reading.input).toContain("Title: S01E01 Harbour: ");
    expect(reading.chunks[0].chunk.mediaId).toBe(SECOND_FILM);
    for (const line of ["What passes between people: Ada and Ben: She stops believing him. (notes 1, 3)", "Connection, payoff: The letter explains the dark. (notes 1, 3)", `Statement, promise: Perhaps Ben, which is not certain, to Ada: ${promise} (note 3)`]) expect(reading.input).toContain(line);
    // Only one of the moments it rests on is read.
    expect(reading.input).not.toContain("He waits outside.");
    // It is an interpretation, so nothing of it can be cited from any document.
    const cited = (document: string) => ({ text: "He promises to come back.", sensitive: false, evidence: [{ document, quote: promise }] });
    const parsed = parseSourceResearch({ claims: ["D1", "V1", "V2"].map(cited) }, reading.chunks, both, "2026-12-24T00:00:00.000Z", reading.seen, new SeenNotes(watched.watched, watched.nameOf));
    expect(parsed.ok ? parsed.proposal.claims.map((c) => c.status) : parsed.message).not.toContain("supported");
    // Both ends of a change are cited in one claim, each from its own film.
    const change = parseSourceResearch({ claims: [{ text: "He hides a letter, and later the lamp goes out.", sensitive: false, evidence: [{ document: "V1", quote: LETTER }, { document: "V2", quote: "The lamp goes out over the water." }] }] }, reading.chunks, both, "2026-12-24T00:00:00.000Z", reading.seen, new SeenNotes(watched.watched, watched.nameOf));
    expect(change.ok && change.proposal.sources.map((s) => s.title)).toEqual(["What is seen in S01E01 Harbour", "What is seen in S01E02 Signal"]);
  });

  it("keeps the stories to their share of a call, however much they say", () => {
    const story: VideoStory = { ...STORY, links: Array.from({ length: 200 }, (_, i) => ({ kind: "echo" as const, moments: ["m0001", "m0003"], why: `Again ${i}. ${"The lamp. ".repeat(40)}` })), statements: [{ kind: "lie", who: "Ada", to: null, says: "She never saw it", serious: true, sure: true, lines: [], moments: ["m0001"] }] };
    const reading = okay(readCollection(doc, library, COLLECTION, known(understood(CLIP, { story }))));
    expect(reading.input).toContain("Again 0.");
    expect(reading.input).toContain("Statement, lie: Ada: She never saw it (note 1)");
    expect(reading.input.indexOf("Documents (")).toBeLessThan(25_000);
  });

  it("keeps a passage of one note as a source of its own kind, and drops one that is not", () => {
    const watched = known(understood(CLIP));
    const reading = okay(readCollection(doc, library, COLLECTION, watched));
    const claim = (text: string, quote: string, document = "V1") => ({ text, sensitive: false, evidence: [{ document, quote }] });
    const answer = { claims: [claim("He hides a letter.", LETTER), claim("The lamp goes out.", "Nobody wrote this anywhere at all."), claim("He warns her.", LETTER, "D1")] };
    const parsed = parseSourceResearch(answer, reading.chunks, library, "2026-12-24T00:00:00.000Z", reading.seen, new SeenNotes(watched.watched, watched.nameOf));
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.proposal.claims.map((c) => c.status)).toEqual(["supported", "unsupported", "unsupported"]);
    const source = parsed.proposal.sources.find((s) => s.id === parsed.proposal.claims[0].sourceIds[0])!;
    expect(source).toMatchObject({ kind: "document", title: "What is seen in S1E1 Signal", retrievedBy: "footage-notes" });
    expect([isSeenSource(source), isTranscriptSource(source)]).toEqual([true, false]);
  });
});

describe("a collection longer than one call reads", () => {
  const large = createSourceLibrary(longSnapshot());
  const watched = known(understood(CLIP));

  it("reads the whole scenes found, what is said and what is seen, and nothing else", () => {
    expect(readCollection(doc, large, COLLECTION, watched)).toMatchObject({ ok: false, tooLarge: true });
    const reading = okay(readFound(doc, large, COLLECTION, watched, [{ mediaId: CLIP, momentId: "m0001", why: "" }, { mediaId: CLIP, momentId: "gone", why: "" }]));
    expect(reading.found).toBe("scenes");
    expect(reading.input.length).toBeLessThan(MAX_SOURCE_RESEARCH_CHARS);
    const [scene] = large.analysis(CLIP)!.scenes;
    expect(reading.input).toContain(scene.summary);
    expect(reading.input).toContain(LETTER);
    expect(reading.input).not.toContain("murmuring");
    // Its documents are the collection's own, so what is quoted from one is resolved as anywhere else.
    const all = new Set(large.researchDocuments(COLLECTION).map((c) => c.sha256));
    expect(reading.chunks.length).toBeGreaterThan(0);
    for (const { chunk } of reading.chunks) expect(all.has(chunk.sha256)).toBe(true);
    expect(sourceResearcherPrompt(reading)).toContain("only the scenes found for the instruction");
  });

  it("always reads the note of the moment found, however many scenes it reaches over", () => {
    const shots = large.analysis(CLIP)!.shots;
    // Over three scenes, two of them as long: the scene read is the first, and the middle of the moment is in the second.
    const wide = storedMoment(shots, 5, 0, 5, { seen: "A letter goes from hand to hand." });
    const after = storedMoment(shots, 6, 2, 2, { seen: "Rain on a window." });
    const reading = okay(readFound(doc, large, COLLECTION, known(understood(CLIP, { moments: [wide, after] })), [{ mediaId: CLIP, momentId: "m0005", why: "" }]));
    expect(reading.seen.map((v) => [v.text, v.momentIds])).toEqual([[`Note 5\n${noteText(wide)}`, ["m0005"]]]);
  });

  it("says that a long collection can be searched once its videos were watched", () => {
    expect(readCollection(doc, large, COLLECTION)).toMatchObject({ tooLarge: true, reason: expect.stringContaining("is searched for its scenes once some of its videos have been watched") });
  });

  it("passes over a scene too long to fit for the next, and says when nothing was found", () => {
    const last = storedMoment(large.analysis(CLIP)!.shots, 4, large.analysis(CLIP)!.shots.length - 1, large.analysis(CLIP)!.shots.length - 1, { seen: "A crowd." });
    const more = known(understood(CLIP, { moments: [...moments, last] }));
    const reading = okay(readFound(doc, large, COLLECTION, more, [{ mediaId: CLIP, momentId: "m0004", why: "" }, { mediaId: CLIP, momentId: "m0001", why: "" }]));
    expect(reading.input).toContain(LETTER);
    expect(reading.input).not.toContain("murmuring");
    expect(readFound(doc, large, COLLECTION, more, [])).toMatchObject({ ok: false, reason: expect.stringContaining("nothing was found") });
  });

  it("reads the transcripts alone when no scene found fits, and says so truly when those do not fit either", () => {
    const long = Array.from({ length: 400 }, (_, i) => ({ ...moments[0], id: `m${1000 + i}`, seen: `${LETTER} ${"And again. ".repeat(40)}` }));
    const found = [{ mediaId: CLIP, momentId: "m1000", why: "" }];
    const reading = okay(readFound(doc, library, COLLECTION, known(understood(CLIP, { moments: long })), found));
    expect([reading.found, reading.seen, reading.input === okay(readCollection(doc, library, COLLECTION)).input]).toEqual([false, [], true]);
    expect(readFound(doc, large, COLLECTION, known(understood(CLIP, { moments: long })), found)).toMatchObject({ ok: false, reason: expect.stringContaining("is longer than one research call reads") });
  });

  it("reads the transcripts alone where only the notes are too much and a video is not watched yet", () => {
    const long = Array.from({ length: 400 }, (_, i) => ({ ...moments[0], id: `m${1000 + i}`, seen: `${LETTER} ${"And again. ".repeat(40)}` }));
    const much = known(understood(CLIP, { moments: long }));
    const snapshot = fixtureSnapshot();
    expect(readWhole(doc, createSourceLibrary(snapshot), COLLECTION, much)).toMatchObject({ ok: false, tooLarge: true });
    // The same collection with a second film nobody watched.
    const reading = okay(readWhole(doc, createSourceLibrary(withSecondFilm(snapshot)), COLLECTION, much));
    expect([reading.seen.length, reading.input.includes(LETTER)]).toEqual([0, false]);
  });
});

describe("a choice of moments whose scenes are more than one call reads (#579)", () => {
  /** The scenes of ten shots, some 17,000 characters each: no call reads the ten of them. */
  const crowd = createSourceLibrary(crowdSnapshot(10));
  const film = (library: typeof crowd, more = ""): Watched => known(understood(CLIP, { shots: library.analysis(CLIP)!.shots, moments: crowdMoments(library.analysis(CLIP)!.shots, more) }));
  const choice = (...numbers: number[]) => numbers.map((n) => ({ mediaId: CLIP, momentId: `m${String(n).padStart(4, "0")}`, why: "" }));
  /** One moment of each scene, not in the order of the film. */
  const TEN = choice(95, 5, 85, 15, 75, 25, 65, 35, 55, 45);

  it("is read as it always was when it was made before, scene by scene until the call is full", () => {
    const reading = okay(readFound(doc, crowd, COLLECTION, film(crowd), TEN));
    // Fixed at the commit before #579: a production made then is compared with exactly this text, and its research is asked for with exactly these words.
    expect([reading.input.length, reading.chunks.length, reading.seen[0].momentIds.length]).toEqual([106_724, 18, 60]);
    expect([textHash(reading.documents), textHash(sourceResearcherPrompt(reading))]).toEqual(["3e81f06700af9b8e552d9b04e96a66d5bfb283052de42dd20769c9895a3a0505", "01604827e0fe8265e20912d9c7a92b6960fad19a6b19b5292de05901841ac943"]);
    expect(reading.unread).toEqual({ left: choice(65, 35, 55, 45), gone: [], chosen: 10 });
  });

  /** What a reading shows of the crowd's words, as the numbers of the first and last sentence of each run; one that goes on in the next document is one run. */
  const runs = (reading: ReturnType<typeof okay>) => {
    const found: Array<[number, number]> = [];
    for (const c of reading.chunks) {
      for (const p of c.parts!) {
        expect(p.near).toBe(true);
        for (const [, n] of c.chunk.text.slice(p.start, p.end).matchAll(/Line(\d+)/g)) {
          if (found.length > 0 && found[found.length - 1][1] === Number(n) - 1) found[found.length - 1][1]++;
          else found.push([Number(n), Number(n)]);
        }
      }
    }
    return found;
  };
  /** Moment n is the sentences 16(n - 1) to 16n - 1. */
  const around = (n: number, more: number) => [16 * (n - 1) - more, 16 * n - 1 + more];
  const notes = (reading: ReturnType<typeof okay>) => reading.seen.flatMap((v) => v.momentIds.map((id) => Number(id.slice(1))));

  it("is read whole, moment by moment with three sentences either side, and says which matter most", () => {
    const reading = okay(readFound(doc, crowd, COLLECTION, film(crowd), TEN, READS_MOMENTS));
    expect([reading.found, reading.unread]).toEqual(["moments", undefined]);
    expect(notes(reading)).toEqual([5, 15, 25, 35, 45, 55, 65, 75, 85, 95]);
    expect(runs(reading)).toEqual(notes(reading).map((n) => around(n, 3)));
    expect(reading.documents).toContain("Notes chosen for this video, the most important first: V1 note 95, V1 note 5, V1 note 85, V1 note 15, V1 note 75, V1 note 25, V1 note 65, V1 note 35, V1 note 55, V1 note 45.\n\nDocuments (");
    expect(reading.documents).toContain("Said in and around a moment chosen:\nTranscript:\n[speaker not known] Line61 ");
    // A production made with this layout is compared with exactly this text: another layout needs another value of READS_MOMENTS.
    expect(textHash(reading.documents)).toBe("835a02f03ead0e7c82a27fcdd57f3e0c4dd093572fb3262cb8a64511f436d97d");
    // No scene is whole, so none is summed up, and the researcher is told so.
    expect(reading.documents).not.toContain("A crowd murmurs, from shot");
    const prompt = sourceResearcherPrompt(reading);
    expect(prompt).toContain("does not hold whole scenes and gives no scene summaries");
    expect(prompt).toContain('"Notes chosen for this video, the most important first", before the documents');
    expect(prompt).not.toContain("only the scenes found for the instruction, whole");
  });

  it("is read by whole scenes, word for word as before, where all of them fit", () => {
    const few = TEN.slice(0, 5);
    const before = okay(readFound(doc, crowd, COLLECTION, film(crowd), few));
    const now = okay(readFound(doc, crowd, COLLECTION, film(crowd), few, READS_MOMENTS));
    expect(now).toEqual(before);
    expect([now.found, now.unread, sourceResearcherPrompt(now)]).toEqual(["scenes", undefined, sourceResearcherPrompt(before)]);
  });

  it("is read when every moment is in one scene no call reads", () => {
    const one = createSourceLibrary(crowdSnapshot(100));
    expect(readFound(doc, one, COLLECTION, film(one), TEN)).toMatchObject({ ok: false, reason: expect.stringContaining("is longer than one research call reads") });
    const reading = okay(readFound(doc, one, COLLECTION, film(one), TEN, READS_MOMENTS));
    expect([notes(reading).length, reading.unread]).toEqual([10, undefined]);
  });

  it("steps down evenly: the same number of sentences around every moment, the most at which all fit", () => {
    const at = (chars: number) => {
      // The notes take so many characters more of the call.
      const reading = okay(readFound(doc, crowd, COLLECTION, film(crowd, "x".repeat(chars)), TEN, READS_MOMENTS));
      expect(reading.unread).toBeUndefined();
      const read = notes(reading);
      const more = runs(reading)[0][1] - around(read[0], 0)[1];
      expect(runs(reading)).toEqual(read.map((n) => around(n, more)));
      return [more, reading.input.length] as const;
    };
    const base = at(0)[1];
    // A sentence of the crowd is some 100 characters, so ten moments with one fewer on each side are some 2,000 fewer.
    const room = Math.floor((MAX_SOURCE_RESEARCH_CHARS - base) / 10);
    expect([at(room - 10)[0], at(room + 100)[0], at(room + 300)[0]]).toEqual([3, 2, 1]);
  });

  it("leaves out the least important where not even one sentence around each fits, one too long giving its place to the next", () => {
    const watched = film(crowd, "It turns again. ".repeat(500));
    const wordy = watched.watched[0].moments.find((m) => m.id === "m0085")!;
    const reading = okay(readFound(doc, crowd, COLLECTION, watched, choice(...Array.from({ length: 20 }, (_, i) => 100 - i * 5)), READS_MOMENTS));
    const read = notes(reading).length;
    expect(read).toBeGreaterThan(8);
    expect(reading.unread).toEqual({ left: choice(...Array.from({ length: 20 }, (_, i) => 100 - i * 5).slice(read)), gone: [], chosen: 20 });
    // Leaving out the rest made room for three sentences around each that is read.
    expect(runs(reading)[0]).toEqual(around(notes(reading)[0], 3));
    wordy.seen = "It turns once more. ".repeat(6_000);
    const passed = okay(readFound(doc, crowd, COLLECTION, watched, choice(95, 85, 75), READS_MOMENTS));
    expect([notes(passed), passed.unread]).toEqual([[75, 95], { left: choice(85), gone: [], chosen: 3 }]);
  });

  it("gives the moments it reads the most sentences that fit, once one too long for any call is left out", () => {
    const at = (chars: number) => {
      const watched = film(crowd, "x".repeat(chars));
      watched.watched[0].moments.find((m) => m.id === "m0085")!.seen = "It turns once more. ".repeat(6_000);
      const reading = okay(readFound(doc, crowd, COLLECTION, watched, TEN, READS_MOMENTS));
      // The same nine are read and the same one is left out, whatever is read around them.
      expect(notes(reading)).toEqual([5, 15, 25, 35, 45, 55, 65, 75, 95]);
      expect(reading.unread).toEqual({ left: choice(85), gone: [], chosen: 10 });
      const more = runs(reading)[0][1] - around(5, 0)[1];
      expect(runs(reading)).toEqual(notes(reading).map((n) => around(n, more)));
      expect(reading.input.length).toBeLessThanOrEqual(MAX_SOURCE_RESEARCH_CHARS);
      return [more, reading.input.length] as const;
    };
    const [most, base] = at(0);
    expect(most).toBe(3);
    // The other nine notes take the room up to the limit and past it.
    const room = Math.floor((MAX_SOURCE_RESEARCH_CHARS - base) / 9);
    expect([at(room - 10)[0], at(room + 100)[0], at(room + 300)[0]]).toEqual([3, 2, 1]);
  });

  it("quotes the transcript's own words from a stretch, and nothing that joins two of them", () => {
    const watched = film(crowd);
    const reading = okay(readFound(doc, crowd, COLLECTION, watched, TEN, READS_MOMENTS));
    const holding = (line: number) => reading.chunks.find((c) => c.parts!.some((p) => c.chunk.text.slice(p.start, p.end).includes(`Line${line} `)))!.label;
    const claim = (line: number, quote: string) => ({ text: `The crowd murmurs from ${line}.`, sensitive: false, evidence: [{ document: holding(line), quote }] });
    const rest = "murmuring murmuring murmuring murmuring murmuring murmuring murmuring murmuring murmuring.";
    // Moment 5 is sentences 64 to 79: the first quote runs on from its last to a neighbour, the second over a gap to the next moment read.
    const parsed = parseSourceResearch({ claims: [claim(79, `Line79 ${rest} Line80 ${rest}`), claim(82, `Line82 ${rest} Line221 ${rest}`)] }, reading.chunks, crowd, "2026-12-24T00:00:00.000Z", reading.seen, new SeenNotes(watched.watched, watched.nameOf));
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.proposal.claims.map((c) => c.status)).toEqual(["supported", "unsupported"]);
  });

  it("shows a sentence once where two documents hold it, joins moments that touch, and reads a film without scene summaries too", () => {
    const bare = crowdSnapshot(10);
    bare.analyses.find((a) => a.mediaId === CLIP)!.scenes = [];
    for (const library of [crowd, createSourceLibrary(bare)]) {
      // Two moments that follow one another in each scene: 32 sentences and three on each side, most runs over the border of two documents.
      const reading = okay(readFound(doc, library, COLLECTION, film(library, "x".repeat(2_000)), TEN.flatMap((f) => [f, ...choice(Number(f.momentId.slice(1)) - 1)]), READS_MOMENTS));
      expect([reading.found, reading.unread]).toEqual(["moments", undefined]);
      expect(runs(reading)).toEqual([5, 15, 25, 35, 45, 55, 65, 75, 85, 95].map((n) => [around(n - 1, 3)[0], around(n, 3)[1]]));
      expect(reading.chunks.length).toBeGreaterThan(10);
    }
  });

  it("reads a moment in which nobody speaks with the sentences nearest to it", () => {
    const snapshot = crowdSnapshot(10);
    const analysis = snapshot.analyses.find((a) => a.mediaId === CLIP)!;
    // Nobody speaks in the shot of moment 45, sentences 704 to 719.
    const silent = new Set(Array.from({ length: 16 }, (_, i) => `sx${704 + i}`));
    const words = new Set(analysis.transcript.utterances.filter((u) => silent.has(u.id)).flatMap((u) => u.wordIds));
    analysis.transcript.utterances = analysis.transcript.utterances.filter((u) => !silent.has(u.id));
    analysis.transcript.words = analysis.transcript.words.filter((w) => !words.has(w.id));
    const library = createSourceLibrary(snapshot);
    const reading = okay(readFound(doc, library, COLLECTION, film(library, "x".repeat(20_000)), choice(45, 10, 20, 30, 70), READS_MOMENTS));
    expect(notes(reading)).toContain(45);
    expect(reading.documents).toMatch(/Line701 [^\n]* Line703 [^\n]* Line720 [^\n]* Line722 /);
  });

  it("says of moments not read only what is known: how many, which of them, and why", () => {
    const watched = film(crowd);
    const of = (left: number[], gone: number[] = []) => unreadRecord({ left: choice(...left), gone: choice(...gone), chosen: 63 }, watched);
    expect(of([95, 5])).toEqual({
      outputs: { left: `${CLIP}/m0095,${CLIP}/m0005` },
      findings: [{ code: "moments_not_read", severity: "info", message: "2 of the 63 moments chosen for this video were not read by its research, because it reads a limited amount at once: S1E1 Signal at 0:39, 0:25" }],
    });
    expect(of([], [7])).toEqual({ outputs: { gone: `${CLIP}/m0007` }, findings: [{ code: "moments_not_read", severity: "info", message: "1 of the 63 moments chosen for this video was not in the source library when its research read it" }] });
    const many = of(Array.from({ length: 43 }, (_, i) => i + 1));
    expect(many.findings[0].message.match(/0:\d\d/g)).toHaveLength(40);
    expect(many.findings[0].message).toMatch(/; and 3 more$/);
    expect(many.outputs.left.split(",")).toHaveLength(43);
  });

  it("counts a moment the library no longer holds apart from those left out, and one only seen where the transcripts are read alone", () => {
    const reading = okay(readFound(doc, crowd, COLLECTION, film(crowd), [...TEN, { mediaId: CLIP, momentId: "m9999", why: "" }], READS_MOMENTS));
    expect(reading.unread).toEqual({ left: [], gone: [{ mediaId: CLIP, momentId: "m9999", why: "" }], chosen: 11 });
    const wordy = { ...moments[0], seen: `${LETTER} ${"And again. ".repeat(12_000)}` };
    const alone = okay(readFound(doc, library, COLLECTION, known(understood(CLIP, { moments: [wordy, { ...wordy, id: "m0002", said: [] }] })), choice(1, 2), READS_MOMENTS));
    expect([alone.found, alone.unread]).toEqual([false, { left: choice(2), gone: [], chosen: 2 }]);
  });
});

describe("finding what to research", () => {
  const items = findablesOf(understood(CLIP), "S1E1 Signal", false);
  const index = new MomentIndex(items);
  const { nameOf } = known();

  it("plans from what each video is about and searches in turn", () => {
    expect(planFootageInput("The instruction", [understood(CLIP)], () => "S1E1 Signal")).toContain("Two people part.");
    const searches = parseFootagePlan({ searches: [{ for: "What he hides", notes: ["He hides a letter."], words: ["letter"] }, { for: "The dark", notes: [], words: ["lamp"] }, { notes: ["no reason"] }] })!;
    expect(searches.map((s) => s.for)).toEqual(["What he hides", "The dark"]);
    expect(isFootagePlan(searches)).toBe(true);
    const candidates = footageCandidatesFor(searches, index, nameOf);
    expect(candidates.map((c) => c.moments[0].id)).toEqual(["m0001", "m0003"]);
    const input = findFootageInput("The instruction", searches, candidates, nameOf);
    expect(input).toContain("Entries (2)");
    expect(input).toContain(`1. S1E1 Signal, at 0:00. Seen: A quay. ${LETTER} With Ada, a sailor. Speaking: Ada. Perhaps speaking, not certain: Ben.`);
    for (const wrong of [null, {}, { searches: [] }, { searches: [{ for: 3 }] }]) expect(parseFootagePlan(wrong)).toBeNull();
  });

  it("plans from what the moments of each video mean together, as much of it as a large collection has room for", () => {
    const story: VideoStory = {
      ...STORY,
      relationships: [{ between: ["Ada", "Ben"], what: "She stops believing him.", moments: ["m0001", "m0003"] }],
      statements: [{ kind: "promise", who: "Ben", to: "Ada", says: "He will come back", serious: true, sure: false, lines: [], moments: ["m0003"] }],
      threads: [{ title: "The letter", story: "It is never read. ".repeat(2_000), moments: ["m0001"] }],
    };
    const input = planFootageInput("The instruction", [understood(CLIP, { story })], nameOf);
    for (const text of ["Two people part.", "What passes between people: Ada and Ben: She stops believing him.", "Statement, promise: Perhaps Ben, which is not certain, to Ada: He will come back", "The letter: It is never read."]) expect(input).toContain(text);
    expect(input.length).toBeLessThan(7_000);
    expect(planFootageInput("The instruction", Array.from({ length: 300 }, () => understood(CLIP, { story })), nameOf).length).toBeLessThan(360_000);
  });

  it("offers a part of a story with when its moments are, and only as many entries as one call reads", () => {
    const linked = understood(CLIP, { story: { ...STORY, links: [{ kind: "payoff", moments: ["m0001", "m0003"], why: "The letter explains the dark." }] } });
    const parts = new MomentIndex(findablesOf(linked, "S1E1 Signal", false));
    const searches = [{ for: "x", query: "explains payoff" }];
    const candidates = footageCandidatesFor(searches, parts, nameOf);
    expect(findFootageInput("", searches, candidates, nameOf)).toContain("Connection, payoff. The letter explains the dark. With: Ada. Its 2 moments are at 0:00, 0:08.");
    expect(parseFoundFootage({ scenes: [{ n: 1, why: "both ends" }] }, candidates)!.map((f) => f.momentId)).toEqual(["m0001", "m0003"]);
    const wordy = understood(CLIP, { moments: Array.from({ length: 400 }, (_, i) => ({ ...moments[2], id: `m${1000 + i}`, seen: "The lamp goes out. ".repeat(100) })) });
    const many = footageCandidatesFor(["lamp", "goes", "out", "lamp out"].flatMap((q) => [0, 1, 2].map(() => ({ for: q, query: q }))), new MomentIndex(findablesOf(wordy, "", false)), nameOf);
    expect(many.length).toBeGreaterThan(20);
    expect(findFootageInput("", searches, many, nameOf).length).toBeLessThan(255_000);
  });

  it("keeps the moments chosen in their order, each once, and never one that was not offered", () => {
    const candidates = footageCandidatesFor([{ for: "x", query: "letter lamp" }], index, nameOf);
    const found = parseFoundFootage({ scenes: [{ n: 2, why: "b" }, { n: 1, why: "a" }, { n: 2, why: "c" }, { n: 9, why: "none" }, { n: 1.5, why: "no" }] }, candidates)!;
    expect(found.map((f) => f.why)).toEqual(["b", "a"]);
    expect(isFoundFootage(found)).toBe(true);
    expect(isFoundFootage([])).toBe(false);
    expect(parseFoundFootage({ nothing: true }, candidates)).toBeNull();
    expect(FIND_FOOTAGE_SCHEMA.properties.scenes.maxItems).toBe(MAX_FOUND);
  });
});

describe("a claim that rests on what is seen", () => {
  const seen = { mediaId: CLIP, moment: moments[0], note: noteText(moments[0]) };

  it("is judged with the note's reading told apart, and other claims as they always were", () => {
    const passage = (more: object) => ({ sourceTitle: "t", quote: LETTER, ...more }) as LocatedPassage;
    expect(verifierPrompt([passage({ excerpt: "x" })])).toBe(VERIFIER_SYSTEM_PROMPT);
    expect(verifierPrompt([passage({ transcript: {} })])).toBe(TRANSCRIPT_VERIFIER_SYSTEM_PROMPT);
    expect(verifierPrompt([passage({ seen: { title: "t", note: seen.note, at: { inUs: 0, outUs: 4_000_000 } } })])).toContain(SEEN_VERIFIER_ADDENDUM);
  });

  it("is judged knowing when the note's moment is and when the words beside it are said, and words alone are shown as they always were", () => {
    const window = { scene: null, before: [], at: ["The signal came back at dawn."], after: [] };
    const words = { sourceTitle: "Signal: words", quote: "The signal came back at dawn." };
    const timed = { ...window, said: { title: "Signal: words", inUs: 100_000, outUs: 1_920_000, by: "perhaps Ada to Ben, not certain" } };
    const noted = { title: "What is seen in Harbour", note: seen.note, at: { inUs: 0, outUs: 4_000_000 } };
    const both = verifyInput({ text: "Ada says it." }, [{ ...words, transcript: timed }, { sourceTitle: noted.title, quote: LETTER, seen: noted }]);
    expect(both).toContain("The cited words are said from 0.1 s to 1.9 s of their film.\nWho says them: perhaps Ada to Ben, not certain\nScene summary:");
    expect(both).toContain("Its moment lasts from 0.0 s to 4.0 s of its film.\nThe note of its moment:\nSeen: A quay.");
    expect(verifyInput({ text: "Ada says it." }, [{ ...words, transcript: window }])).not.toMatch(/are said from|Who says them/);
    expect(verifyInput({ text: "Ada says it." }, [{ ...words, transcript: { ...timed, said: { ...timed.said, by: null } } }])).toContain("Who says them: (not shown: no note cited beside them is of the moment they are said in)");
    // Whoever judges a line is told as much, the film of each included: seconds of two films can be the same.
    const evidence = [{ sourceId: "a", quote: words.quote }, { sourceId: "b", quote: LETTER }];
    const shown = observationPassages({ evidence }, [timed, noted]).join("\n");
    expect(shown).toContain(`Source: Signal: words\nCited passage: "${words.quote}"\nThe cited words are said from 0.1 s`);
    expect(shown).toContain(`Source: What is seen in Harbour\nCited passage: "${LETTER}"\nIts moment lasts from 0.0 s`);
    expect(observationPassages({ evidence }, [window, null]).join("\n")).not.toContain("Source:");
    for (const rule of [SEEN_VERIFIER_ADDENDUM, SEEN_EDITOR_ADDENDUM, SEEN_RESEARCH_ADDENDUM]) expect(rule).toContain("not certain");
    for (const rule of [SEEN_VERIFIER_ADDENDUM, SEEN_RESEARCH_ADDENDUM, SEEN_EDITOR_ADDENDUM]) expect(rule).toMatch(/note of another moment never/i);
    expect(SEEN_VERIFIER_ADDENDUM).toContain("can support a claim that names that person as the speaker");
    for (const rule of [SEEN_VERIFIER_ADDENDUM, SEEN_RESEARCH_ADDENDUM, SEEN_SCRIPT_ADDENDUM, SEEN_EDITOR_ADDENDUM]) expect(rule).toContain("How it is told:");
  });

  it("is said to be missing from the notes, not from a transcript alone, when no note holds its passage", () => {
    const notes = "transcript or notes of what is seen as they are now.";
    expect(unsupportedWithoutPassages("b", true, "footage").reason).toBe(`None of the passages cited for this claim is in the source collection's ${notes}`);
    expect(verificationOf({ verdict: "supported", reason: "Shown." }, "missing", "b", "footage")).toMatchObject({ verdict: "partial", reason: `Not every cited passage is in the source collection's ${notes} Shown.` });
    const shown = observationPassages({ evidence: [{ sourceId: "s", quote: LETTER }] }, ["missing-note"]).join("\n");
    expect(shown).toContain("Quote 1: no longer in a note of what is seen in the collection; only the quote is shown");
    expect(shown).not.toContain("transcript");
  });

  it("is offered to the writer as seen, never as something to quote, and is held at a picture of its moment", () => {
    const evidence = [{ claimId: "c-seen", passages: [{ quote: LETTER, span: null }] }];
    const without = sourceOffer(evidence, () => true);
    expect(sourceScriptPrompt(without)).toBe(SOURCE_SCRIPT_SYSTEM_PROMPT);
    expect(sourceScriptInputs(without)).not.toHaveProperty("seen");
    const offer = sourceOffer(evidence, () => true, () => [seen]);
    expect(offer.quotable.size).toBe(0);
    expect(offer.seen.get("c-seen")).toMatchObject([{ footage: "F1", note: seen.note }]);
    expect(sourceScriptPrompt(offer)).toContain(SEEN_SCRIPT_ADDENDUM);
    expect(sourceScriptInputs(offer)).toHaveProperty("seen");
    const hold = { kind: "hold", claim: "C1", words: null, move: "still", purpose: "The letter he keeps." };
    const held = pictureFrom({ ...hold, move: "push-in" }, new Map([["C1", "c-seen"]]), offer, library, COLLECTION);
    expect(held).toMatchObject({ kind: "hold", frameUs: 1_500_000, source: { mediaId: CLIP } });
    expect(pictureFrom(hold, new Map([["C1", "c-seen"]]), without, library, COLLECTION)).toBeNull();
    // Of several moments, the words the writer copied choose the one whose note holds them; the first stands for words none holds.
    const dark = { mediaId: CLIP, moment: { ...moments[2], pictures: [picture(9_000_000, "a lamp"), picture(10_000_000, "a face at the window")] }, note: noteText(moments[2]) };
    const two = sourceOffer(evidence, () => true, () => [seen, dark]);
    const heldAt = (words: string | null, from = two) => pictureFrom({ ...hold, move: "none", words }, new Map([["C1", "c-seen"]]), from, library, COLLECTION);
    expect([null, "The lamp goes out", "puts the letter in his coat", "amp goes out", "nothing printed says this"].map((w) => (heldAt(w) as { frameUs: number }).frameUs)).toEqual([1_500_000, 9_000_000, 1_500_000, 1_500_000, 1_500_000]);
    // What each picture shows is printed too, and chooses it, and marks put around copied words are not part of them.
    for (const words of ["a lamp", "The lamp goes out.", "\u201cThe lamp goes out over the water\u201d", "...the lamp goes out..."]) expect(heldAt(words), words).toMatchObject({ frameUs: 9_000_000 });
    expect(heldAt("a face at the window")).toMatchObject({ frameUs: 10_000_000 });
    expect(heldAt("...")).toMatchObject({ frameUs: 1_500_000 });
    // A picture under printed words is not held, and a moment with no other keeps its moving footage.
    const printed = sourceOffer(evidence, () => true, () => [{ ...dark, moment: { ...dark.moment, printed: [{ startUs: 8_000_000, endUs: 9_500_000, words: "credits" }] } }]);
    expect(heldAt("a lamp", printed)).toMatchObject({ frameUs: 10_000_000 });
    expect(heldAt(null, sourceOffer(evidence, () => true, () => [{ ...dark, moment: { ...dark.moment, printed: [{ startUs: 8_000_000, endUs: 12_000_000, words: "credits" }] } }]))).toBeNull();
    // Words of a passage that is said still hold the frame where they are said.
    const span = library.searchText("The signal came back at dawn.", { collectionId: COLLECTION })[0];
    const spoken = sourceOffer([{ claimId: "c-seen", passages: [{ quote: span.text, span }] }], () => true, () => [seen, dark]);
    expect(heldAt("came back at dawn", spoken)).toMatchObject({ source: { outUs: span.range.outUs } });
    expect(["The lamp goes out", null, "nothing printed says this"].map((w) => (heldAt(w, spoken) as { frameUs: number }).frameUs)).toEqual([9_000_000, 1_500_000, 1_500_000]);
    // A photograph or a file the production uses as something else is never offered.
    expect(sourceOffer(evidence, () => false, () => [seen]).seen.size).toBe(0);
  });
});

describe("a rewrite of a draft that holds something seen", () => {
  it("says what is held, and words only where words are said", () => {
    const hold = (inUs: number, outUs: number) => ({ kind: "hold", source: { mediaId: CLIP, inUs, outUs }, frameUs: inUs, move: "none", purpose: "What he keeps." });
    const draft = (picture: object) => ({ hooks: [], chapters: [{ title: "One", sections: [{ role: "hook", lines: [{ text: "He keeps it.", claimIds: [], picture }] }] }] }) as unknown as ScriptProposal;
    const told = (picture: object) => storyRewriteInput("", [], draft(picture), [], 150, 30);
    expect(told(hold(1_500_000, 1_500_001))).toContain("While it is said, a picture of a moment that is seen, at 1.5 s, is held (move: none), for the viewer to weigh:");
    expect(told(hold(1_500_000, 3_000_000))).toContain("While it is said, a frame is held from the end of the words at 1.5 s to 3.0 s (move: none), for the viewer to weigh:");
  });
});

describe("choosing footage for a video (#537)", () => {
  const each = Math.floor(RESEARCH_WORDS / 3);
  const words = () => each;
  const series = ["e1", "e2", "e3", "e4", "e5"];

  it("opens a long collection with every video watched, and a short one with all of it", () => {
    expect(defaultFootage(series, words, new Set(["e2", "e4", "e5", "gone"]))).toEqual(["e2", "e4", "e5"]);
    expect(defaultFootage(series, words, new Set())).toEqual(["e1", "e2", "e3"]);
    expect(defaultFootage(["e1", "e2"], words, new Set(["e1"]))).toEqual(["e1", "e2"]);
  });

  const view = (understood: string[], ready = true) => ({ ready, media: series.map((mediaId) => ({ mediaId, state: understood.includes(mediaId) ? "understood" : "waiting" })) }) as unknown as CollectionUnderstandingView;

  it("says what will be searched, and warns only when nothing can be", () => {
    expect(footageAdvice(["e1", "e2"], words, view([]))).toBeNull();
    expect(footageAdvice(series, words, view([]))).toMatchObject({ alert: true, text: expect.stringContaining("choose fewer") });
    expect(footageAdvice(series, words, view(["e1"]))).toMatchObject({ alert: false, text: expect.stringContaining("the 1 video it has watched so far") });
    expect(footageAdvice(series, words, view(series))).toMatchObject({ alert: false, text: expect.stringContaining("all of it") });
    // Not known yet, so nothing is said to be too much.
    expect([footageAdvice(series, words, null), footageAdvice(series, words, view([], false))]).toEqual([null, null]);
  });

  it("selects by itself only once it is known what was watched, and never over a selection that is there or was cleared", () => {
    const none = { mediaIds: [] };
    expect(openingFootage(none, series, words, null)).toBeNull();
    expect(openingFootage(none, series, words, view(["e1"], false))).toBeNull();
    expect(openingFootage(none, series, words, view(series))).toEqual(series);
    expect(openingFootage(none, series, words, view([]))).toEqual(["e1", "e2", "e3"]);
    // As many as one call reads are all selected, whichever were watched.
    expect(openingFootage(none, ["e1", "e2"], words, null)).toEqual(["e1", "e2"]);
    expect(openingFootage(none, [], words, view(series))).toBeNull();
    expect(openingFootage({ mediaIds: ["e4"] }, series, words, view(series))).toBeNull();
    expect(openingFootage({ mediaIds: [], picked: true }, series, words, view(series))).toBeNull();
  });
});
