import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// The rules of story (#601), for runs with the mark: what a treatment is asked for and what is read for it, who somebody
// is and how a thing came out as claims, and what a run without the mark never gets. Invented footage, stand-in models.
const cli = vi.hoisted(() => ({ path: "" }));
vi.mock("@/lib/claude-path", () => ({ isClaudeAvailable: () => true, getClaudePath: () => cli.path }));

import { createSourceLibrary } from "@/lib/video/library/source-library";
import { findablesOf, MomentIndex, type Findable } from "@/lib/video/library/understanding/moment-index";
import { parseFindings, SOURCE_RUBRIC_ITEMS, type EditorialFinding } from "@/lib/video/autopilot/editorial";
import { askedSupport, chapterClaims, CRAFT_CORRECTION_SYSTEM_PROMPT, CRAFT_CRITIC_SYSTEM_PROMPT, settledCorrections } from "@/lib/video/autopilot/editorial-craft";
import { Ledger } from "@/lib/video/autopilot/ledger";
import { Pass, type PassDeps } from "@/lib/video/autopilot/pass";
import { edited } from "@/lib/video/autopilot/prompt-edits";
import { DEFAULT_ROUTES, ModelRuntime, type ModelCall } from "@/lib/video/autopilot/runtime";
import { hasNote, SeenNotes } from "@/lib/video/autopilot/seen";
import { ProductionService } from "@/lib/video/autopilot/service";
import { MAX_SOURCE_RESEARCH_CHARS } from "@/lib/video/autopilot/source-research";
import { IDEA_SYSTEM_PROMPT, isTreatment, momentsToRead, parseTreatment, readingOrder, TREATMENT_SYSTEM_PROMPT, treatmentPart, type Treatment } from "@/lib/video/autopilot/treatment";
import { CRAFT_SCRIPT_SCHEMA, craftScriptPrompt } from "@/lib/video/autopilot/script-craft";
import { type DialogueBounds, HEARD_DIALOGUE_LIMITS, isScriptProposal, type ScriptProposal, shapedPrompt, shapedSchema } from "@/lib/video/autopilot/script";
import { scriptShape } from "@/lib/video/autopilot/script-limits";
import { parseSourceScript, SOURCE_SCRIPT_SCHEMA, sourceOffer } from "@/lib/video/autopilot/source-script";
import { storyRewritePrompt } from "@/lib/video/autopilot/story-review";
import { countedPart, craftStoryEditorPrompt, namedPeople } from "@/lib/video/autopilot/story-review-craft";
import { craftIdeaPrompt, craftTreatmentPrompt, craftTreatmentSchema, storyRoom } from "@/lib/video/autopilot/treatment-craft";
import { craftClaims, readForTreatment } from "@/lib/video/autopilot/treatment-reading";
import { verifierPrompt, verifyInput, type LocatedPassage } from "@/lib/video/autopilot/verification";
import { accountDocuments, accountOf, accountTitle, ACCOUNT_VERIFIER_ADDENDUM } from "@/lib/video/autopilot/who-is-who";
import { newAutopilotProduction } from "@/lib/video/production/new-production";
import type { SourceLibrary } from "@/types/source-library";
import type { MediaUnderstanding, Moment, VideoStory } from "@/types/understanding";
import { AT, autopilotWorkspace, BRAND, PRODUCTION_ID as ID, type AutopilotWorkspace } from "./helpers/autopilot-fixtures";
import { registerMedia } from "./helpers/media-fixtures";
import { FIXTURE_COLLECTIONS, FIXTURE_MEDIA, fixtureSnapshot } from "./helpers/source-library-fixture";
import { crowdMoments, crowdSnapshot, longSnapshot, STORY, storedMoment } from "./helpers/understanding-fixtures";

const CLIP = FIXTURE_MEDIA.clip;
const COLLECTION = FIXTURE_COLLECTIONS.shorts;
const long = createSourceLibrary(longSnapshot());
const SHOTS = createSourceLibrary(fixtureSnapshot()).analysis(CLIP)!.shots;
const LETTER = "He puts the letter in his coat and says nothing of it.";
const ROLE = "The keeper's daughter, who runs the lighthouse with him.";
const HAPPENS = "Mara swaps the oil for water, the lamp goes out, and Tom takes the blame for it.";
const PEOPLE: VideoStory = {
  ...STORY,
  people: [
    { name: "Mara", named: true, evidence: 'Tom calls her name at 0:04: "Mara, the lamp"', look: "", role: ROLE, arc: "", self: false, faceUs: null },
    { name: "Stranger", named: true, evidence: "", look: "", role: "A visitor nobody meets twice.", arc: "", self: false, faceUs: null },
  ],
  relationships: [{ between: ["Mara", "Tom"], what: "She works for him and is his daughter.", moments: ["m0002"] }],
  threads: [{ title: "The lamp", story: HAPPENS, moments: ["m0002", "m0003"] }, { title: "Elsewhere", story: "A boat is painted.", moments: ["m0001"] }],
};
const person = (who: string) => ({ who, basis: "name" }) as unknown as Moment["people"][number];
const SEEN: MediaUnderstanding = {
  mediaId: CLIP,
  by: { id: "creatorbrio.understanding", version: "1" },
  transcript: long.analysis(CLIP)!.analysers.transcript,
  shots: SHOTS,
  moments: [
    storedMoment(SHOTS, 1, 0, 0, { seen: "The lamp swings over the water.", people: [person("Stranger")] }),
    storedMoment(SHOTS, 2, 1, 1, { seen: LETTER, people: [person("Mara"), person("Tom")] }),
    storedMoment(SHOTS, 3, 3, 3, { seen: "Two people face a shut door.", people: [person("Mara")] }),
  ],
  story: PEOPLE,
};
const nameOf = (id: string) => (id === CLIP ? "Signal" : "");
const seen: PassDeps["moments"] = { holds: async () => ({ watched: [SEEN], index: new MomentIndex(findablesOf(SEEN, "Signal", false)), nameOf }) };

const moment = (id: string, startUs: number) => ({ id, startUs, endUs: startUs + 1_000_000 }) as Findable["moments"][number];
/** Entry n is one moment, "e<n>". */
const candidates: Findable[] = Array.from({ length: 20 }, (_, i) => ({ mediaId: "film", moments: [moment(`e${i + 1}`, i * 1_000_000)], part: null, pictures: [], text: "" }));
const event = (entries: number[], over: Record<string, unknown> = {}) => ({ event: `Event ${entries[0]}`, link: "cause", entries, insight: `Insight ${entries[0]}`, believes: "", newcomer: null, newcomerEntry: null, heard: null, whyHeard: null, outcome: null, outcomeEntry: null, ...over });
const answered = (over: Record<string, unknown> = {}) => ({ tested: "It held.", title: "The lamp", question: "Who would you take the blame for?", thesis: "He lies for her.", events: [event([1, 2]), event([3, 4])], withheld: "Who did it.", opening: { entry: 1, thought: "The lamp is out." }, ending: { entry: 2, unsaid: "That he knew." }, echo: "The lamp.", spare: [], seconds: 45, ...over });
function treated(over: Record<string, unknown>, seconds = 480): Treatment {
  const parsed = parseTreatment(answered(over), candidates, storyRoom(seconds));
  if (!parsed.ok) throw new Error(parsed.message);
  expect(isTreatment(JSON.parse(JSON.stringify(parsed.treatment)))).toBe(true);
  return parsed.treatment;
}
const ids = (moments: ReadonlyArray<{ momentId: string }>) => moments.map((m) => m.momentId);

describe("a prompt made from another", () => {
  it("is refused where the passage to change is gone, or there twice", () => {
    expect(edited("one two", [["two", "three"]])).toBe("one three");
    expect(() => edited("one two", [["four", "five"]])).toThrow(/no longer holds/);
    expect(() => edited("one one", [["one", "two"]])).toThrow(/exactly once/);
  });
});

describe("what a treatment is asked for by the rules of story (#601)", () => {
  it("gives no number of events for a length, and asks for movements only of a longer video", () => {
    expect(TREATMENT_SYSTEM_PROMPT).toContain("about one event for each minute");
    for (const long of [false, true]) {
      const prompt = craftTreatmentPrompt(long);
      expect(prompt).not.toMatch(/each minute|S01E02|episode|season|series/i);
      expect(prompt).toContain("never how many there are");
      expect(prompt.includes('"movements"')).toBe(long);
      expect(craftTreatmentSchema(long).required.includes("movements")).toBe(long);
    }
    expect(storyRoom(480).long).toBe(false);
    expect(storyRoom(1200).long).toBe(true);
  });

  it("searches for more, reads more and keeps more of a longer video, and never less than any video had", () => {
    expect(storyRoom(60)).toEqual({ long: false, searches: 12, moments: 60, claims: 45 });
    const twenty = storyRoom(1200);
    expect([twenty.searches, twenty.moments, twenty.claims]).toEqual([24, 120, 90]);
    expect(craftIdeaPrompt(24)).toContain("Then plan 6 to 24 searches");
  });

  it("keeps how an event came out, and reads it before anybody's second moment", () => {
    const t = treated({
      opening: { entry: 1, thought: "" },
      ending: { entry: 20, unsaid: "" },
      events: [event([1, 2, 3], { outcome: "The boat is found.", outcomeEntry: 9, newcomer: "Mara is his daughter.", newcomerEntry: 10 }), event([4, 5], { heard: 6, whyHeard: "He admits it.", newcomer: "Tom keeps the lamp.", newcomerEntry: 11 })],
      spare: [12],
    });
    expect(ids(readingOrder(t))).toEqual(["e1", "e20", "e6", "e4", "e9", "e10", "e11", "e2", "e5", "e3", "e12"]);
    // The order every other run has reads nothing of how it came out.
    expect(ids(momentsToRead(t))).not.toContain("e9");
    expect(treatmentPart(t, () => "Signal", () => ["C7"])).toContain("How it came out: The boat is found. Shown in Signal at 0:08, claims: C7");
  });

  it("groups the events of a longer video into the movements that have any, and names each callback's two events", () => {
    const movement = (question: string) => ({ question, changes: "", tone: "dry", rest: "the shut door" });
    const t = treated(
      {
        events: [event([1], { movement: 1 }), event([99], { movement: 2 }), event([2], { movement: 3 }), event([3], { movement: 1 })],
        movements: [movement("Who?"), movement("Lost?"), movement("Why?")],
        callbacks: [{ what: "The coat", planted: 1, returns: 4, changed: "It is hers." }, { what: "The boat", planted: 2, returns: 3, changed: "" }],
      },
      1200
    );
    expect(t.movements!.map((m) => m.question)).toEqual(["Who?", "Why?"]);
    // One that names an earlier movement than the event before it stays with that event.
    expect(t.events.map((e) => e.movement)).toEqual([0, 1, 1]);
    expect(t.callbacks).toEqual([{ what: "The coat", planted: 0, returns: 2, changed: "It is hers." }]);
    const told = treatmentPart(t, () => "Signal");
    expect(told.match(/Movement \d of 2/g)).toEqual(["Movement 1 of 2", "Movement 2 of 2"]);
    expect(told).toContain("Planted in event 1 and back in event 3: The coat");
    // A shorter video has none, whatever the answer holds.
    expect(treated({ movements: [movement("Who?")], events: [event([1], { movement: 1 }), event([2], { movement: 1 })] }).movements).toBeUndefined();
  });
});

describe("what research reads for it", () => {
  const crowd = createSourceLibrary(crowdSnapshot(10));
  const { shots } = crowd.analysis(CLIP)!;
  const film: MediaUnderstanding = { ...SEEN, shots, moments: crowdMoments(shots, "x".repeat(900)), story: STORY };
  const known = { watched: [film], nameOf };
  const all: Findable[] = film.moments.map((m) => ({ mediaId: CLIP, moments: [m], part: null, pictures: [], text: "" }));
  const doc = newAutopilotProduction({ id: ID, name: "Lamp", at: AT, format: "youtube", instruction: "Who put it out", fromCollection: true });
  const settle = (events: unknown[], over: Record<string, unknown> = {}, seconds = 1200) => {
    const parsed = parseTreatment(answered({ events, ...over }), all, storyRoom(seconds));
    if (!parsed.ok) throw new Error(parsed.message);
    return parsed.treatment;
  };
  const tens = (from: number) => Array.from({ length: 10 }, (_, i) => from + i);

  it("is one call for each movement where one does not hold it, each inside the same limit", () => {
    const part = { question: "Who?", changes: "", tone: "", rest: "" };
    const events = [1, 11, 21, 31, 41, 51, 61, 71].map((from, i) => event(tens(from), { movement: 1 + Math.floor(i / 4) }));
    const t = settle(events, { movements: [part, part] });
    const reading = readForTreatment(doc, crowd, COLLECTION, known, t, null);
    if (!reading.ok) throw new Error(reading.reason);
    expect(reading.calls).toHaveLength(2);
    for (const call of reading.calls!) expect(call.input.length).toBeLessThanOrEqual(MAX_SOURCE_RESEARCH_CHARS + 400);
    expect(reading.calls![0].input).toContain("for movement 1 of the treatment only (event 1, event 2, event 3, event 4)");
    const read = new Set(reading.seen.flatMap((v) => v.momentIds));
    const named = new Set((reading.unread?.left ?? []).map((m) => m.momentId));
    for (const { momentId } of readingOrder(t)) expect(read.has(momentId) || named.has(momentId), momentId).toBe(true);
    const [one] = [readForTreatment(doc, crowd, COLLECTION, known, { ...t, movements: undefined }, null)];
    if (!one.ok) throw new Error(one.reason);
    expect(read.size).toBeGreaterThan(new Set(one.seen.flatMap((v) => v.momentIds)).size);
  });

  it("names whatever is past what a video of its length reads", () => {
    const t = { ...settle([event(tens(1)), event(tens(11))], {}, 480), room: { long: false, moments: 5, claims: 45 } };
    const reading = readForTreatment(doc, crowd, COLLECTION, known, t, null);
    expect(reading.ok && reading.unread).toMatchObject({ chosen: readingOrder(t).length });
    expect(reading.ok && reading.unread!.left).toHaveLength(readingOrder(t).length - 5);
  });

  it("keeps the claims about who is who beside the others and never in their place", () => {
    const claim = (n: number) => ({ text: `Claim ${n}` });
    const many = Array.from({ length: 80 }, (_, i) => claim(i));
    const { output, most } = craftClaims({ claims: many, people: many }, 45);
    expect((output as { claims: unknown[] }).claims).toHaveLength(60);
    expect(most).toBe(60);
  });
});

describe("who somebody is and how a thing came out", () => {
  const notes = new SeenNotes([SEEN], nameOf);

  it("is offered of the people and the stories of the treatment's moments, and of nobody else", () => {
    const [document] = accountDocuments([SEEN], nameOf, new Map([[CLIP, new Set(["m0002"])]]), hasNote);
    expect(document).toMatchObject({ label: "W1", title: accountTitle("Signal") });
    for (const said of [ROLE, "She works for him", HAPPENS]) expect(document.text).toContain(said);
    for (const other of ["A visitor nobody meets twice.", "A boat is painted."]) expect(document.text).not.toContain(other);
  });

  it("is traced to its film and its moments only under its own title, and is told from a moment's note", () => {
    const found = notes.of(HAPPENS, accountTitle("Signal"));
    expect(found).toMatchObject({ mediaId: CLIP, moment: { id: "m0002" } });
    expect(found!.across!.map((m) => m.id)).toEqual(["m0002", "m0003"]);
    expect(notes.of(HAPPENS, "What is seen in Signal")).toBeNull();
    // Nothing on screen goes with an entry whose moments have no note.
    expect(accountOf(SEEN, () => false)).toEqual([]);
  });

  it("is judged by the verifier in its whole entry, with what such an entry can never establish", () => {
    const passage = (title: string, quote: string): LocatedPassage => {
      const { moment: m, note } = notes.of(quote, title)!;
      return { sourceTitle: title, quote, seen: { title, note, at: { inUs: m.startUs, outUs: m.endUs } } };
    };
    const account = passage(accountTitle("Signal"), "Tom takes the blame for it");
    expect(verifierPrompt([account])).toContain(ACCOUNT_VERIFIER_ADDENDUM);
    expect(ACCOUNT_VERIFIER_ADDENDUM).toMatch(/why somebody did it, what they feel, want, know or mean[^\n]*never establishes a fact/);
    expect(verifyInput({ text: "Tom takes the blame." }, [account])).toContain(HAPPENS);
    expect(verifierPrompt([passage("What is seen in Signal", LETTER)])).not.toContain(ACCOUNT_VERIFIER_ADDENDUM);
  });
});

describe("how the script is written and read whole (#601)", () => {
  const none = { evidence: [], quotable: new Map(), seen: new Map() };
  const said = (text: string, over: object = {}) => ({ text, claimIds: [], ...over });
  const narrated = (...lines: object[]) => ({ role: "point", lines });
  const draft = (...sections: object[]) => ({ hooks: [], chapters: [{ title: "T", sections }] }) as unknown as ScriptProposal;

  it("asks the writer for no picture, lets a marked exchange run its length, and says where a movement begins only when there are any", () => {
    const usual = craftScriptPrompt(none, {});
    for (const old of ['of kind "hold"', 'of kind "card"', "cites every observation"]) expect(usual).not.toContain(old);
    expect(usual).toContain("and up to 8 where the treatment marks the exchange as heard");
    expect(usual).toContain("needs no claim: a verdict, a comparison, a joke");
    expect(usual).toContain("A name promises that somebody comes back.");
    expect(usual).not.toContain("told in movements");
    expect(usual).not.toMatch(/\b(episode|season|series)\b/i);
    expect(craftScriptPrompt(none, { movements: [] })).toContain("Each one begins a chapter of its own");
    expect(craftScriptPrompt({ ...none, seen: new Map([["c", []]]) }, {})).not.toContain("You may hold a frame");
    const asked = JSON.stringify(CRAFT_SCRIPT_SCHEMA);
    expect(asked).not.toContain('"picture"');
    expect(JSON.stringify(SOURCE_SCRIPT_SCHEMA)).toContain('"picture"');
    // The shape of a longer video is still said, and asked for.
    const shape = scriptShape(1_200_000);
    expect(shapedPrompt(usual, shape)).toContain("up to 16 chapters");
    expect(shapedSchema(CRAFT_SCRIPT_SCHEMA, shape).properties.chapters.maxItems).toBe(16);
    // A rewrite is told all of it too.
    expect(craftScriptPrompt(none, {}, storyRewritePrompt(undefined))).toContain("This is a rewrite of a draft you wrote.");
  });

  it("keeps a heard exchange of more lines than a dialogue section had, which any other run still refuses", () => {
    const crowd = createSourceLibrary(crowdSnapshot(10));
    const quotes = Array.from({ length: 6 }, (_, i) => `Line${i} murmuring murmuring murmuring`);
    const claims = quotes.map((text, i) => ({ ref: `C${i + 1}`, id: `claim-${i}`, text, basis: "assessed" as const }));
    const offer = sourceOffer(quotes.map((quote, i) => ({ claimId: `claim-${i}`, passages: [{ quote, span: crowd.searchText(quote, { collectionId: COLLECTION })[0] }] })), () => true);
    const script = {
      hooks: [{ text: "It begins", technique: "story", rationale: "It starts there." }],
      chapters: [
        { title: "One", sections: [{ kind: "dialogue", role: "point", room: null, lines: quotes.map((quotation, i) => ({ claim: `C${i + 1}`, quotation })) }] },
        { title: "Two", sections: [{ kind: "narrator", role: "summary", lines: [{ text: "And nobody says another word.", claims: [], tone: null, pause: null }] }] },
      ],
    };
    const parse = (...bounds: [DialogueBounds?]) => parseSourceScript(script, claims, offer, crowd, COLLECTION, { wpm: 150, targetMs: { min: 0, max: 600_000 } }, { maxDurationMs: 3_600_000, fps: 30 }, true, ...bounds);
    expect(parse()).toMatchObject({ ok: false, message: expect.stringContaining("1 to 3 lines") });
    const heard = parse(HEARD_DIALOGUE_LIMITS);
    if (!heard.ok) throw new Error(heard.message);
    expect(heard.proposal.chapters[0].sections[0].lines).toHaveLength(6);
    expect(isScriptProposal(JSON.parse(JSON.stringify(heard.proposal)), new Set(claims.map((c) => c.id)))).toBe(true);
  });

  it("counts for the editor who is named and where nobody rests, and calls none of it a fault", () => {
    const people = namedPeople([{ story: { people: [{ name: "Mara Quill", named: true }, { name: "Mara", named: true }, { name: "Tom Quill", named: true }, { name: "Dr. Ines Bell", named: true }, { name: "Woman in a coat", named: false }] } }] as unknown as MediaUnderstanding[]);
    expect(people).toEqual([{ name: "Mara Quill", words: ["Mara"] }, { name: "Tom Quill", words: ["Tom"] }, { name: "Dr. Ines Bell", words: ["Ines", "Bell"] }]);
    const long = Array.from({ length: 20 }, () => "word").join(" ");
    const counted = countedPart(draft(narrated(said(`Mara's lamp. ${long}`), said(long)), narrated(said(long), said(`Tom waits. ${long}`, { pauseMs: 1_000 }), said("Mara goes.")), { kind: "dialogue", role: "point", lines: [said("Tom, the lamp", { quote: {} })] }, narrated(said("It is over."))), people, 150);
    expect(counted).toContain("The narrator names 2 people: Mara Quill (in 2 sections), Tom Quill (in 1 section).");
    expect(counted).toMatch(/without a rest: L1 to L4, about 3\d seconds\./);
    expect(craftStoryEditorPrompt(undefined)).toContain("no number in it is a fault");
    expect(craftStoryEditorPrompt(undefined)).toContain("jokes or images that crowd one another");
  });
});

const idea = (thesis: string) => ({ question: "Who would you take the blame for?", thesis, obvious: "The oil ran out.", proof: [{ video: "Signal", event: "He hides a letter.", changes: "He knows." }], against: "He is asked only once.", ending: "The shut door." });
const IDEA = { everybody: "A tour of the harbour.", ideas: [idea("He lies for her.")], best: 1, why: "It can be seen.", searches: [{ for: "What he hides", notes: ["He hides a letter in his coat."], words: ["letter"] }, { for: "The door", notes: ["A shut door."], words: ["door"] }] };
const RESEARCH = {
  claims: [{ text: "He hides a letter and does not say so.", sensitive: false, evidence: [{ document: "V1", quote: LETTER }] }],
  people: [{ text: "Mara is the keeper's daughter.", sensitive: false, evidence: [{ document: "W1", quote: "The keeper's daughter, who runs the lighthouse" }] }, { text: "Mara planned it for years.", sensitive: false, evidence: [{ document: "W1", quote: "She had planned it for years" }] }],
};
const line = (text: string, claims: string[] = []) => ({ text, claims, tone: null, pause: null, picture: null });
const SCRIPT = {
  hooks: [{ text: "The letter", technique: "contrast", rationale: "It is never spoken of." }],
  chapters: [
    { title: "The letter", sections: [{ kind: "narrator", role: "hook", lines: [line("He puts the letter in his coat, and he says nothing about it to anyone who is standing there with him, not then and not at any point after it.", ["C1"]), line("That is the whole of the lie, and nobody in the room has said a single word of it out loud, which is exactly why it is so very easy to miss the first time.")] }] },
    { title: "The lie", sections: [{ kind: "narrator", role: "summary", lines: [line("So watch his hands and not his mouth, because everything he is going to say from here on is the truth, and it is still not what he is hiding from them.")] }] },
  ],
};

describe("a run with the mark", () => {
  let ws: AutopilotWorkspace;
  let service: ProductionService;
  let calls: ModelCall[];
  const answer = (role: string, value: unknown) => writeFile(path.join(ws.fakeDir, `output-${role}.json`), JSON.stringify(value));
  const stdin = (role: string) => readFile(path.join(ws.fakeDir, `stdin-${role}`), "utf8");
  const prompts = (role: string) => calls.filter((c) => c.role === role).map((c) => c.systemPrompt);
  const doc = async () => {
    const loaded = await ws.store.load(ID);
    if (loaded.status !== "ok") throw new Error(loaded.status);
    return loaded.state.history.current;
  };

  beforeEach(async () => {
    ws = await autopilotWorkspace();
    cli.path = ws.claudePath;
    service = new ProductionService(ws.store, ws.media, ws.renders);
    calls = [];
    await answer("idea", IDEA);
    await answer("treatment", answered({ events: [event([1]), event([2], { link: "discovery" })] }));
    await answer("researcher", RESEARCH);
    await answer("director", SCRIPT);
    await answer("editor", { findings: [] });
    await registerMedia(ws.workdir, [{ mediaId: CLIP, kind: "video" as const, durationUs: long.analysis(CLIP)!.durationUs, originalName: "Signal.mkv" }]);
    const created = await ws.store.create(newAutopilotProduction({ id: ID, name: "Lamp", at: AT, format: "youtube", instruction: "Who put it out", fromCollection: true }));
    if (created.status !== "applied") throw new Error(created.status);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await ws.dispose();
  });

  async function pass(library: SourceLibrary = long, craft = true, moments: PassDeps["moments"] = seen) {
    const l = new Ledger(path.join(ws.workdir, "video"), ID, "test-instance");
    let run = await l.readRun();
    if (!run) {
      run = l.newRun(20, AT, 0);
      run.pipeline = "narrated";
      run.source = { collectionId: COLLECTION, readsSeen: true, treats: true, ...(craft ? { craft: true as const, correctsOnly: true as const } : {}) };
    }
    const real = new ModelRuntime(DEFAULT_ROUTES);
    const deps: PassDeps = {
      service, ledger: l, library, moments,
      runtime: Object.assign(Object.create(null), { route: real.route.bind(real), call: (call: ModelCall) => (calls.push(call), real.call(call)) }) as ModelRuntime,
      brand: BRAND, signal: new AbortController().signal, now: () => new Date().toISOString(), log: () => undefined, pollMs: 10,
      checkRender: async () => [], search: () => [], retrieve: async () => [], measureFrames: async (_, at) => at.map(() => null),
    };
    return new Pass(deps, run, ID, "test").execute();
  }

  it("is asked by the rules of story, and has who is who as claims a verifier assessed", async () => {
    const { run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    expect(prompts("director.treatment")).toEqual([craftIdeaPrompt(12), craftTreatmentPrompt(false)]);
    const read = await stdin("researcher");
    expect(read).toContain(ROLE);
    // Reading more for a longer video never makes one call dearer: that is the person's to decide.
    expect([DEFAULT_ROUTES.researcher.capUsd, DEFAULT_ROUTES.researcher.longUsd, ...calls.filter((c) => c.role === "researcher").map((c) => c.capUsd)]).toEqual([1, undefined, 1]);
    expect(prompts("researcher")[0]).toContain('Such claims go in "people"');
    const claims = (await doc()).research!.claims;
    const daughter = claims.find((c) => c.text === "Mara is the keeper's daughter.")!;
    expect(daughter.verification?.verdict).toBe("supported");
    // One whose passage the account does not hold is kept as unsupported, and nothing may narrate it.
    expect(claims.find((c) => c.text === "Mara planned it for years.")?.status).toBe("unsupported");
    expect(prompts("verifier").some((p) => p.includes(ACCOUNT_VERIFIER_ADDENDUM))).toBe(true);
  });

  const stdins = async (role: string) => Promise.all((await readdir(ws.fakeDir)).filter((n) => new RegExp(`^stdin-${role}-\\d+$`).test(n)).sort((a, b) => Number(a.split("-").pop()) - Number(b.split("-").pop())).map((n) => readFile(path.join(ws.fakeDir, n), "utf8")));
  const criticOnce = (over: Record<string, unknown>) => writeFile(path.join(ws.fakeDir, "output-critic.1.json"), JSON.stringify({ findings: [{ line: "L2", rubric: "factual-accuracy", severity: "minor", problem: "Nothing shows he hides it in his coat.", fix: "Support it.", ground: "not_shown", ...over }] }));
  const LINE_TWO = SCRIPT.chapters[0].sections[0].lines[1].text;
  const KEPT = "He hides it in his coat, and nobody in the room has said a single word of it out loud, which is exactly why it is so easy to miss.";
  const LESS = "Nobody in the room has said a single word of it out loud, and that is exactly why it is so very easy to miss the first time around.";
  const support = (quote: string) => ({ text: "He puts the letter in his coat.", sensitive: false, evidence: [{ document: "V1", quote }] });
  const lineTwo = async () => (await doc()).script!.sections[0].lines[1];
  const correct = (over: Record<string, unknown>) => answer("corrector", { corrections: [{ line: "L2", text: KEPT, claims: [], support: support("puts the letter in his coat"), otherwise: LESS, ...over }] });
  const repairs = () => calls.filter((c) => c.systemPrompt === CRAFT_CORRECTION_SYSTEM_PROMPT || c.systemPrompt.startsWith(CRAFT_CORRECTION_SYSTEM_PROMPT));

  it("tells the critic what the narrator argues as an opinion, and buys no correction for a chapter it finds nothing in", async () => {
    await pass();
    const [first] = await stdins("critic");
    expect(first).toContain("What the narrator argues. It is an opinion, never a fact");
    expect(first).toContain("The answer it argues for: He lies for her.");
    expect(prompts("critic.editorial").filter((p) => p.startsWith(CRAFT_CRITIC_SYSTEM_PROMPT))).toHaveLength(2);
    expect(repairs()).toHaveLength(0);
  });

  it("keeps a true line nothing was cited for, with a claim the server found in the footage and the verifier supported", async () => {
    await criticOnce({});
    await correct({});
    const { run } = await pass();
    expect(run.state, run.reason ?? "").toBe("idle");
    const line = await lineTwo();
    expect(line.text).toBe(KEPT);
    const claim = (await doc()).research!.claims.find((c) => c.id === line.claimIds[0])!;
    expect(claim).toMatchObject({ text: "He puts the letter in his coat.", status: "supported", verification: { verdict: "supported" } });
    const [read] = await stdins("corrector");
    expect(read).toContain("Ground: not_shown");
    expect(read).toContain(LETTER);
    expect(read).toContain("What the narrator says after this chapter, context only (1)");
    // The chapter it changed is read once more, and the other never again.
    expect(prompts("critic.editorial").filter((p) => p.startsWith(CRAFT_CRITIC_SYSTEM_PROMPT))).toHaveLength(3);
    const bought = calls.length;
    await pass();
    expect(calls).toHaveLength(bought);
  });

  /** Stops the server once, as the correction's own record is written and before its lines are committed. */
  const stopsOnce = () => {
    const write = Ledger.prototype.writeStep;
    let stopped = false;
    vi.spyOn(Ledger.prototype, "writeStep").mockImplementation(async function (this: Ledger, record) {
      await write.call(this, record);
      if (stopped || record.kind !== "repair-chapter") return;
      stopped = true;
      throw new Error("the server stopped");
    });
  };

  it("buys a correction once, though the claims it asked for were committed before the server stopped or the video was edited", async () => {
    await criticOnce({});
    await correct({});
    stopsOnce();
    await pass();
    expect(repairs()).toHaveLength(1);
    expect((await pass()).run.state).toBe("idle");
    expect(repairs()).toHaveLength(1);
    expect((await lineTwo()).text).toBe(KEPT);
  });

  it("asks for a correction again when the last could not be used, and never reads that one twice", async () => {
    await criticOnce({});
    await correct({});
    await writeFile(path.join(ws.fakeDir, "output-corrector.1.json"), JSON.stringify({ corrections: "none" }));
    const { run } = await pass();
    expect([run.state, run.reason]).toEqual(["failed", expect.stringContaining("a chapter's repair was not usable")]);
    expect(repairs()).toHaveLength(1);
    const again = (await pass()).run;
    expect(again.state, again.reason ?? "").toBe("idle");
    expect(repairs()).toHaveLength(2);
    expect((await lineTwo()).text).toBe(KEPT);
  });

  it("counts the attempts at a correction together, though each that could not be used brought a claim of its own", async () => {
    await criticOnce({});
    for (const [i, what] of ["keeps", "hides", "carries", "takes"].entries()) {
      const found = { line: "L2", text: KEPT, claims: [], support: { ...support("puts the letter in his coat"), text: `He ${what} the letter in his coat.` }, otherwise: LESS };
      await writeFile(path.join(ws.fakeDir, `output-corrector.${i + 1}.json`), JSON.stringify({ corrections: [found, { ...found, line: "L99", support: null }] }));
    }
    for (let i = 0; i < 3; i++) expect((await pass()).run.reason).toContain("a chapter's repair was not usable");
    expect((await pass()).run.reason).toContain("attempted 3 times");
    expect(repairs()).toHaveLength(3);
    expect((await doc()).research!.claims.filter((c) => c.text.endsWith("the letter in his coat."))).toHaveLength(3);
  });

  it("buys a correction once when a person edits the video while it is made", async () => {
    await criticOnce({});
    await correct({});
    const real = ModelRuntime.prototype.call;
    let edited = false;
    vi.spyOn(ModelRuntime.prototype, "call").mockImplementation(async function (this: ModelRuntime, call: ModelCall) {
      const outcome = await real.call(this, call);
      if (edited || !call.systemPrompt.startsWith(CRAFT_CORRECTION_SYSTEM_PROMPT)) return outcome;
      edited = true;
      const at = await doc();
      expect((await ws.store.apply(ID, { id: "cs-person", baseRevision: at.revision, at: AT, by: "user", summary: "A title", ops: [{ op: "editScene", sceneId: at.storyboard!.scenes.at(-1)!.id, patch: { title: "Mine" } }] } as never)).status).toBe("applied");
      return outcome;
    });
    expect((await pass()).retry).toBe(true);
    expect((await pass()).run.state).toBe("idle");
    expect(repairs()).toHaveLength(1);
    expect((await lineTwo()).text).toBe(KEPT);
  });

  it("says what a correction falls back to where its line cites as many claims as it may already", async () => {
    await criticOnce({});
    await correct({ claims: Array.from({ length: 6 }, () => "C1") });
    expect((await pass()).run.state).toBe("idle");
    expect((await lineTwo()).text).toBe(LESS);
  });

  it("never lets an invented quotation stand: the line says what its correction falls back to", async () => {
    await criticOnce({});
    await correct({ support: support("he swears she never touched the lamp") });
    await pass();
    expect(await lineTwo()).toMatchObject({ text: LESS, claimIds: [] });
    expect((await doc()).research!.claims.some((c) => c.text === "He puts the letter in his coat.")).toBe(false);
  });

  it("never lets an invented deed stand on a passage that does not show it", async () => {
    await criticOnce({});
    await correct({ text: "He burns the letter in the lamp, and nobody in the room has said a single word of it out loud, which is exactly why it is easy to miss.", support: { ...support("puts the letter in his coat"), text: "He burns the letter in the lamp." } });
    const verified = async () => (await stdins("verifier")).length;
    await writeFile(path.join(ws.fakeDir, "output-verifier.3.json"), JSON.stringify({ verdict: "unsupported", reason: "The passage shows him keep it." }));
    await pass();
    expect(await verified()).toBe(3);
    expect(await lineTwo()).toMatchObject({ text: LESS, claimIds: [] });
    // It stays in the dossier with its verdict, where nothing may narrate it.
    expect((await doc()).research!.claims.find((c) => c.text === "He burns the letter in the lamp.")!.verification!.verdict).toBe("unsupported");
  });

  it("corrects what the footage contradicts, as a wrong order, and looks for no support for it", async () => {
    await criticOnce({ ground: "contradicted", problem: "The letter is hidden before anybody speaks, not after." });
    await correct({});
    await pass();
    expect(await lineTwo()).toMatchObject({ text: LESS, claimIds: [] });
    expect(await stdins("verifier")).toHaveLength(2);
    expect((await stdins("corrector"))[0]).toContain("No footage is given here");
  });

  it("keeps a line whose correction leans on support that may not be looked for and gives nothing to fall back to, and never says those words", async () => {
    await criticOnce({ ground: "contradicted", problem: "The letter is hidden before anybody speaks, not after." });
    await correct({ otherwise: null });
    // The finding is still open after it, so the next correction settles it.
    await writeFile(path.join(ws.fakeDir, "output-critic.2.json"), await readFile(path.join(ws.fakeDir, "output-critic.1.json"), "utf8"));
    const seenTexts: string[] = [];
    const apply = ws.store.apply.bind(ws.store);
    vi.spyOn(ws.store, "apply").mockImplementation(async (...args: Parameters<typeof apply>) => {
      const out = await apply(...args);
      seenTexts.push(...((await doc()).script?.sections.flatMap((x) => x.lines.map((l) => l.text)) ?? []));
      return out;
    });
    await pass();
    expect((await lineTwo()).text).toBe(LINE_TWO);
    expect(seenTexts).not.toContain(KEPT);
    expect(await stdins("verifier")).toHaveLength(2);
  });

  it("tells a claim nobody may look for from one that was looked for and not found (#601)", () => {
    const claim = { text: "He keeps the letter.", sensitive: false, evidence: [{ document: "V1", quote: "puts the letter in his coat" }] };
    const correction = (line: string, otherwise: string | null, support: unknown = claim) => ({ line, text: "He keeps it.", claims: ["C1"], support, otherwise });
    const finding = (lineId: string, ground: "contradicted" | "not_shown") => ({ lineId, title: null, severity: "material", rubric: "interpretation", problem: "P", suggestion: "F", ground }) as unknown as EditorialFinding;
    const findings = [finding("l1", "not_shown"), finding("l2", "contradicted"), finding("l3", "contradicted"), finding("l3", "not_shown")];
    const settle = (corrections: unknown[], accepts: boolean) => {
      const { asked, claims } = askedSupport({ corrections }, findings, (label) => String(label).toLowerCase())!;
      return { looked: claims.length, said: settledCorrections(asked, () => (accepts ? "S1" : null)).corrections };
    };
    // Looked for: what was found is cited, and what was not is said otherwise, or the line comes out where that was the answer.
    expect(settle([correction("L1", "Less.")], true)).toEqual({ looked: 1, said: [{ line: "L1", text: "He keeps it.", claims: ["C1", "S1"] }] });
    expect(settle([correction("L1", null)], false)).toEqual({ looked: 1, said: [{ line: "L1", text: null, claims: ["C1"] }] });
    // Not looked for, though another finding of the line would allow it, or none names it: said otherwise, or left as it is.
    for (const line of ["L2", "L3", "L4"]) {
      expect(settle([correction(line, "Less.")], true)).toEqual({ looked: 0, said: [{ line, text: "Less.", claims: ["C1"] }] });
      expect(settle([correction(line, null)], true)).toEqual({ looked: 0, said: [{ line: null, text: null, claims: ["C1"] }] });
    }
    // A correction that asks for no support says what it says, or takes the line out.
    expect(settle([{ ...correction("L2", null, null), text: null }], true).said).toEqual([{ line: "L2", text: null, claims: ["C1"] }]);
  });

  it("holds a statement of fact as material whatever severity its critic gives it, and no opinion's ground is kept", () => {
    const view = { chapter: { id: "c", sectionIds: ["s"], title: "T" }, titles: [], lines: [{ id: "l1", text: LINE_TWO }] } as unknown as Parameters<typeof parseFindings>[1];
    const found = (rubric: string, ground: string | null) => parseFindings({ findings: [{ line: "L1", rubric, severity: "minor", problem: "P", fix: "F", ground }] }, view, SOURCE_RUBRIC_ITEMS);
    expect(found("interpretation", "not_shown")).toMatchObject({ findings: [{ severity: "material", ground: "not_shown" }] });
    expect(found("factual-accuracy", "contradicted")).toMatchObject({ findings: [{ severity: "material", ground: "contradicted" }] });
    const other = found("clarity", "not_shown");
    expect(other.ok && other.findings.every((f) => f.ground === undefined)).toBe(true);
  });

  it("gives a correction the claims of its chapter and of the events it tells, never the whole dossier", () => {
    const claims = ["a", "b", "c", "d"].map((id, i) => ({ ref: `C${i + 1}`, id, text: id, basis: "assessed" as const }));
    const t = treated({ events: [event([1]), event([2])] });
    const its = chapterClaims(new Set(["a"]), claims, t.events, (e) => (e === t.events[0] ? ["C1", "C2"] : ["C3"]));
    expect(its.claims.map((c) => c.id)).toEqual(["a", "b"]);
    expect(its.events).toEqual([t.events[0]]);
  });

  it("has a small note acted on once, and only what would lose the viewer after that", async () => {
    const note = { line: "L2", item: "delivery", severity: "minor", problem: "Two images in one breath.", fix: "Keep one." };
    await answer("editor", { findings: [note] });
    await pass();
    const written = calls.filter((c) => c.role === "director.script" && c.systemPrompt.includes("which play the moment"));
    expect(written.map((c) => c.systemPrompt.includes("This is a rewrite of a draft you wrote."))).toEqual([false, true]);
    expect(written.every((c) => c.systemPrompt.includes("Plain telling is what makes a turn land."))).toBe(true);
    expect((await stdins("editor"))[0]).toContain("What the draft does, counted:");
  });

  const told = (as: "remembered" | "dreamed"): PassDeps["moments"] => {
    const film = { ...SEEN, moments: SEEN.moments.map((m) => (m.seen === LETTER ? { ...m, told: as } : m)) };
    return { holds: async () => ({ watched: [film], index: new MomentIndex(findablesOf(film, "Signal", false)), nameOf }) };
  };
  const ruled = (role: string) => prompts(role).filter((p) => p.includes("This replaces what is said above for one kind of note"));

  it("tells and judges a scene shown as a memory as something that happened, wherever its note is read", async () => {
    expect((await pass(long, true, told("remembered"))).run.state).toBe("idle");
    expect(ruled("researcher")).toHaveLength(prompts("researcher").length);
    // Only a claim read in that note: who somebody is stays judged in exactly the words it was.
    expect(ruled("verifier").length).toBeGreaterThan(0);
    expect(ruled("verifier").length).toBeLessThan(prompts("verifier").length);
    expect(prompts("director.script")[0]).toContain('no "as he remembers it"');
    expect(ruled("critic.editorial").every((p) => p.includes("need not say that it is a memory"))).toBe(true);
    expect(ruled("critic.editorial").length).toBeGreaterThan(0);
  });

  it("keeps a dream a dream", async () => {
    await pass(long, true, told("dreamed"));
    expect(calls.some((c) => c.systemPrompt.includes("This replaces what is said above for one kind of note"))).toBe(false);
  });

  it("gives a run without the mark no rule for memories", async () => {
    await answer("researcher", { claims: RESEARCH.claims });
    await pass(long, false, told("remembered"));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.some((c) => c.systemPrompt.includes("This replaces what is said above for one kind of note"))).toBe(false);
  });

  it("changes nothing for a run without it", async () => {
    await answer("editor", { findings: [{ line: "L2", item: "delivery", severity: "minor", problem: "Two images.", fix: "Keep one." }] });
    await answer("researcher", { claims: RESEARCH.claims });
    await pass(long, false);
    expect(prompts("director.treatment")).toEqual([IDEA_SYSTEM_PROMPT, TREATMENT_SYSTEM_PROMPT]);
    expect(await stdin("researcher")).not.toContain("Accounts of whole films");
    expect(calls.some((c) => c.systemPrompt.includes("This is a rewrite of a draft you wrote.") || c.systemPrompt.includes("Plain telling"))).toBe(false);
    expect(await stdin("editor")).not.toContain("counted");
  });
});
