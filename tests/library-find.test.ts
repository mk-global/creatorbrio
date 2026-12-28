/**
 * Finding moments by what they mean (#535): the index, what a model's answer
 * may give, answers kept so that none is paid for twice, and the route. The
 * model is a stub.
 */
import { mkdtemp, readdir, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProductionService } from "@/lib/video/autopilot/service";
import { forgetPlan } from "@/lib/claude-subscription";
import { analyserKey, SHOTS, SUBTITLES } from "@/lib/video/library/analysers";
import type { CallOutcome } from "@/lib/video/library/scene-run";
import type { UnderstandingRequest } from "@/lib/video/library/understanding/caller";
import { FIND_AT_ONCE, FIND_RESULTS_MAX, MomentFinder } from "@/lib/video/library/understanding/find";
import { findablesOf, MomentIndex, terms } from "@/lib/video/library/understanding/moment-index";
import { understandingIdentity } from "@/lib/video/library/understanding/store";
import { MediaRegistry } from "@/lib/video/media/registry";
import type { ApiContext } from "@/lib/video/production/api/handlers";
import type { MediaUnderstanding, Said, VideoStory } from "@/types/understanding";
import { restartApi } from "./helpers/api-contexts";
import { analysedFilm, filmCollection, objectDir, sceneMediaId, SHOTS_A, shotsOf } from "./helpers/scene-fixtures";
import { STORY, storedMoment, understoodFilm } from "./helpers/understanding-fixtures";

const FILM = sceneMediaId(1);
const OTHER = sceneMediaId(2);
const MOMENTS = [
  storedMoment(SHOTS_A, 1, 0, 0, { seen: "Thom reads the letter and puts it away.", reading: "He hides that he is worried." }),
  storedMoment(SHOTS_A, 2, 1, 1, { seen: "Celia laughs at a joke.", kinds: ["humour"] }),
  storedMoment(SHOTS_A, 3, 2, 2, { seen: "Thom gives Celia the letter." }),
  storedMoment(SHOTS_A, 4, 3, 3, { seen: "A studio's logo.", kinds: ["titles"], worth: 0 }),
];
const said = (by: string | null, sure: boolean): Said => ({ wordIds: ["w000001"], startUs: 0, endUs: 1, by, to: null, sure });
const LINKED = { ...STORY, links: [{ kind: "payoff" as const, moments: ["m0001", "m0003"], why: "The hidden letter comes out." }] };

describe("the index", () => {
  const understanding: MediaUnderstanding = { mediaId: FILM, by: { id: "x", version: "1" }, transcript: SUBTITLES, shots: SHOTS_A, moments: MOMENTS, story: LINKED };
  const ids = (items: ReturnType<typeof findablesOf>) => items.map((i) => i.moments.map((m) => m.id));

  it("holds every moment whatever its weight, and the parts of the story with theirs, never a logo unless words are asked for", () => {
    const nothing = storedMoment(SHOTS_A, 2, 1, 1, { worth: 0 });
    const items = findablesOf({ ...understanding, moments: MOMENTS.with(1, nothing) }, "S01E01 Dawn", false);
    expect(ids(items)).toEqual([["m0001"], ["m0002"], ["m0003"], ["m0001", "m0003"]]);
    expect(items[0].text).toContain("S01E01 Dawn. a bridge. Thom reads the letter");
    expect(ids(findablesOf(understanding, "Dawn", true))).toContainEqual(["m0004"]);
  });

  it("holds who is there and who speaks by name, however they are described, and never a doubtful speaker as certain", () => {
    const m = storedMoment(SHOTS_A, 1, 0, 0, { seen: "The bearded man waits.", people: [{ who: "Omar Vane", basis: "context" }], said: [said("Omar Vane", true), said("Celia", false), said("Omar Vane", false), said(null, false), said("all", true)], told: "dreamed", feeling: "uneasy" });
    const [{ text }] = findablesOf({ ...understanding, moments: [m], story: STORY }, "Dawn", false);
    for (const has of ["With: Omar Vane.", "Speaking: Omar Vane.", "Perhaps speaking, not certain: Celia.", "Someone's dream, not happening.", "Feeling: uneasy."]) expect(text).toContain(has);
  });

  it("offers pictures with what they show and mean, but one with words over it only when words are asked for", () => {
    const at = (second: number) => SHOTS_A[0].startUs + second * 1_000_000;
    const m = storedMoment(SHOTS_A, 1, 0, 0, {
      pictures: [{ atUs: at(0), shows: "a town from above", use: ["establishing"], means: "" }, { atUs: at(2), shows: "an empty chair", use: ["symbol"], means: "someone is missing" }, { atUs: at(3), shows: "", use: [], means: "" }],
      printed: [{ startUs: at(0), endUs: at(1), words: "Three years later" }, { startUs: at(3), endUs: at(4), words: "credits" }],
    });
    const offered = (printed: boolean) => findablesOf({ ...understanding, moments: [m], story: STORY }, "Dawn", printed)[0];
    expect(offered(false).pictures).toEqual([2]);
    expect(offered(false).text).toContain('Picture 2: an empty chair (symbol, could mean "someone is missing").');
    expect(offered(false).text).not.toContain("a town from above");
    expect(offered(true).pictures).toEqual([1, 2]);
    expect(offered(true).text).toContain("Printed over the picture: Three years later.");
    expect(offered(true).text).not.toContain("credits");
  });

  it("says what each part of the story says, with the names of its moments' people, and what is not certain in it", () => {
    const people = [{ who: "Thom", basis: "named" as const }, { who: "a man in a hat", basis: "unknown" as const }];
    const story: VideoStory = {
      ...LINKED,
      relationships: [{ between: ["Thom", "Celia"], what: "He trusts her with the letter.", moments: ["m0003"] }],
      themes: [{ theme: "Letters", note: "They say what nobody does.", moments: ["m0001", "m0004"] }],
      statements: [
        { kind: "promise", who: "Thom", to: "Celia", says: "He will come back.", serious: true, sure: true, lines: [], moments: ["m0003"] },
        { kind: "past", who: "Celia", to: "viewer", says: "She never wrote.", serious: false, sure: false, lines: [], moments: ["m0002"] },
        { kind: "lie", who: "Celia", to: null, says: "Nothing.", serious: true, sure: true, lines: [], moments: ["m0004"] },
      ],
    };
    const items = findablesOf({ ...understanding, moments: MOMENTS.map((m) => ({ ...m, people })), story }, "Dawn", false).filter((i) => i.part);
    // The logo is left out of the theme, and what rests on nothing else is not there.
    expect(items.map((i) => [i.part!.of, i.part!.at, i.moments.map((m) => m.id).join(" ")])).toEqual([["links", 0, "m0001 m0003"], ["relationships", 0, "m0003"], ["themes", 0, "m0001"], ["statements", 0, "m0003"], ["statements", 1, "m0002"]]);
    expect(items[0].text).toBe("Dawn. Connection, payoff. The hidden letter comes out. With: Thom.");
    expect(items[1].text).toContain("Thom and Celia: He trusts her with the letter.");
    expect(items[3].text).toContain("Statement, promise. Thom to Celia: He will come back.");
    expect(items[4].text).toContain("about the past. Perhaps Celia, which is not certain, to the camera: She never wrote. (not meant seriously)");
  });

  it("offers a scene that plays under the opening credits", () => {
    const scene = storedMoment(SHOTS_A, 3, 2, 2, { kinds: ["exchange", "titles"], worth: 3 });
    expect(findablesOf({ ...understanding, moments: [scene], story: STORY }, "Dawn", false).map((i) => i.moments[0].id)).toEqual(["m0003"]);
  });

  it("puts what shares the most telling words first, whatever their endings and accents", () => {
    expect(terms("Realising the Café's worries")).toEqual(["realis", "caf", "worri"]);
    for (const forms of ["smile smiles smiled smiling", "face faces", "hide hides hiding", "leave leaving", "dance dancing", "argue arguing", "worry worries worried worrying", "run runs running", "stop stopped", "cry cries cried crying", "kiss kisses kissed kissing", "glass glasses", "day days"]) expect(new Set(terms(forms)).size, forms).toBe(1);
    // A doubled l or s is the word's own, and a short word is left as it is.
    expect(terms("telling missing die egg")).toEqual(["tell", "miss", "die", "egg"]);
    const index = new MomentIndex(findablesOf(understanding, "Dawn", false));
    expect(index.search("someone worried who hides it", 9)[0].moments[0].id).toBe("m0001");
    expect(index.search("laughing", 9).map((i) => i.moments[0].id)).toEqual(["m0002"]);
    expect(index.search("Thom", 1)).toHaveLength(1);
    expect(index.search("zebra", 9)).toEqual([]);
    expect(new MomentIndex([]).search("x", 9)).toEqual([]);
  });
});

let work: string;
let dataDir: string;
beforeEach(async () => {
  work = await realpath(await mkdtemp(path.join(tmpdir(), "creatorbrio-find-")));
  dataDir = path.join(work, "data");
  for (const id of [FILM, OTHER]) await analysedFilm(dataDir, id, SHOTS_A);
  await filmCollection(dataDir, [FILM, OTHER]);
  await understoodFilm(dataDir, FILM, SHOTS_A, MOMENTS, LINKED);
});
afterEach(() => rm(work, { recursive: true, force: true }));

const ok = (value: unknown): CallOutcome => ({ status: "succeeded", output: JSON.stringify(value), costUsd: 0.03 });
/** Rephrases every request to "letter worried", then chooses what `choose` says. */
function model(choose: (entries: string) => CallOutcome) {
  const calls: UnderstandingRequest[] = [];
  const caller = async (request: UnderstandingRequest): Promise<CallOutcome> => {
    calls.push(request);
    const text = request.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
    return text.includes("\n1. ") ? choose(text) : ok({ notes: ["He hides a letter."], words: ["letter", "worried"] });
  };
  return { caller, calls };
}
const finder = (caller: (r: UnderstandingRequest) => Promise<CallOutcome>, events: string[] = []) => new MomentFinder(new MediaRegistry({ dataDir }), { caller, log: (event, detail) => events.push(`${event} ${JSON.stringify(detail)}`) });
/** The file `understoodFilm` writes for FILM. */
const understandingFile = () => path.join(objectDir(dataDir, FILM), "analysis", encodeURIComponent(analyserKey(understandingIdentity({ transcript: SUBTITLES, shots: SHOTS }))), "understanding.json");
/** Holds a model's calls until they are let go; `held` resolves once `n` wait. */
function holding(caller: (r: UnderstandingRequest) => Promise<CallOutcome>) {
  let letGo = () => {};
  const go = new Promise<void>((r) => (letGo = r));
  let waiting = 0;
  return { caller: async (r: UnderstandingRequest) => (waiting++, await go, caller(r)), held: (n: number) => vi.waitFor(() => expect(waiting).toBe(n), 10_000), letGo };
}
/** The number an entry has in what the model reads. */
const numberOf = (entries: string, words: string) => Number(new RegExp(`^(\\d+)\\. .*${words}`, "m").exec(entries)![1]);

describe("finding", () => {
  it("gives the stored moments the model chose, with its reasons, a link with every moment it joins", async () => {
    const { caller, calls } = model((e) => ok({ found: [{ n: numberOf(e, "comes out"), picture: 1, why: "It is hidden, then given." }, { n: numberOf(e, "hides that"), picture: 1, why: "He puts it away." }] }));
    const answer = await finder(caller).find("  worry nobody\nadmits ", [FILM, OTHER]);
    expect(answer).toEqual({
      found: [
        { mediaId: FILM, momentIds: ["m0001", "m0003"], picture: null, part: { of: "links", at: 0 }, why: "It is hidden, then given." },
        { mediaId: FILM, momentIds: ["m0001"], picture: 1, part: null, why: "He puts it away." },
      ],
      inOrder: false, watched: 1, costUsd: 0.06, kept: false,
    });
    expect(calls.map((c) => c.content)).toEqual([[{ type: "text", text: "Request: worry nobody admits" }], [{ type: "text", text: expect.stringContaining("Request: worry nobody admits") }]]);
  });

  it("returns nothing that is not there, nor the same moments twice", async () => {
    // Two links over the same moments: a page would show them as one result twice.
    await understoodFilm(dataDir, FILM, SHOTS_A, MOMENTS, { ...STORY, links: [...LINKED.links, { kind: "change", moments: ["m0001", "m0003"], why: "The letter changes hands." }] });
    const { caller } = model((e) => ok({ found: [{ n: 99 }, { n: 0 }, { n: "x" }, { n: 1.5 }, { n: 1, why: "a" }, { n: 1, why: "b" }, null, { n: numberOf(e, "comes out"), why: "c" }, { n: numberOf(e, "changes hands"), why: "d" }] }));
    const { found } = await finder(caller).find("letters", [FILM]);
    expect(found.map((f) => f.why)).toEqual(["a", "c"]);
    expect(found[1]).toMatchObject({ momentIds: ["m0001", "m0003"], part: { of: "links", at: 0 } });
  });

  it("gives a picture only of those that were offered", async () => {
    for (const picture of [2, 0, "x", null]) {
      const { found } = await finder(model(() => ok({ found: [{ n: 1, picture, why: "" }] })).caller).find(`letters ${picture}`, [FILM]);
      expect(found[0].picture).toBeNull();
    }
  });

  it("gives a step that chooses footage itself what was watched and can be shown, also after a search for printed words", async () => {
    const f = finder(async (r) => (r.system.includes("prepare a search") ? ok({ notes: ["A title card."], words: ["studio"], printed: true }) : ok({ found: [] })));
    const shown = async () => {
      const { watched, index } = await f.holds([FILM, OTHER, FILM]);
      expect(watched.map((u) => [u.mediaId, u.shots.length])).toEqual([[FILM, SHOTS_A.length]]);
      return index.items.filter((i) => i.part === null).map((i) => i.moments[0].id);
    };
    expect(await shown()).toEqual(["m0001", "m0002", "m0003"]);
    await f.find("the studio's logo", [FILM]);
    expect(await shown()).toEqual(["m0001", "m0002", "m0003"]);
  });

  it("asks for titles and printed words only when the request does", async () => {
    const titled = { ...MOMENTS[3], seen: "The letter's title card.", printed: [{ startUs: SHOTS_A[3].startUs, endUs: SHOTS_A[3].endUs, words: "The Letter" }] };
    await understoodFilm(dataDir, FILM, SHOTS_A, MOMENTS.with(3, titled), LINKED);
    const read = async (printed: boolean) => {
      let entries = "";
      const caller = async (r: UnderstandingRequest) => ((entries = r.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join()), entries.includes("\n1. ") ? ok({ found: [] }) : ok({ notes: ["A letter."], words: [], printed }));
      await finder(caller).find(`the title ${printed}`, [FILM]);
      return entries;
    };
    expect(await read(false)).not.toContain("title card");
    expect(await read(true)).toContain("Printed over the picture: The Letter.");
  });

  it("brings the moments a part of the story rests on, though they share no word with the request", async () => {
    const story: VideoStory = { ...STORY, relationships: [{ between: ["Ana", "Ben"], what: "They were worried for each other.", moments: ["m0002", "m0003"] }] };
    await understoodFilm(dataDir, FILM, SHOTS_A, MOMENTS.map((m) => ({ ...m, seen: m.id === "m0002" ? "Two cups stand on a table." : m.seen })), story);
    let read = "";
    const { caller } = model((e) => ((read = e), ok({ found: [{ n: numberOf(e, "Two cups"), why: "It shows it." }] })));
    expect((await finder(caller).find("trust between them", [FILM])).found[0].momentIds).toEqual(["m0002"]);
    expect(read).toContain(`Its moments: entry ${numberOf(read, "Two cups")}, entry ${numberOf(read, "Thom gives")}.`);
  });

  it("gives what goes over time in the order of the episodes and of their moments", async () => {
    // The second film is the earlier episode.
    for (const [id, name] of [[FILM, "Show S01E10 Dusk.mkv"], [OTHER, "Show S01E02 Dawn.mkv"]]) {
      const file = path.join(objectDir(dataDir, id), "record.json");
      await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), originalName: name }));
    }
    await understoodFilm(dataDir, OTHER, SHOTS_A, MOMENTS);
    const pick = (inOrder: boolean) => (e: string) => ok({ found: [["S01E10 Dusk", "Thom gives"], ["S01E02 Dawn", "Thom gives"], ["S01E10 Dusk", "Thom reads"]].map(([video, seen]) => ({ n: numberOf(e, `${video}.*${seen}`), why: "" })), inOrder });
    const order = async (inOrder: boolean) => (await finder(model(pick(inOrder)).caller).find(`letters ${inOrder}`, [FILM, OTHER])).found.map((f) => [f.mediaId === FILM ? 10 : 2, f.momentIds[0]]);
    expect(await order(false)).toEqual([[10, "m0003"], [2, "m0003"], [10, "m0001"]]);
    expect(await order(true)).toEqual([[2, "m0003"], [10, "m0001"], [10, "m0003"]]);
    expect(await finder(async () => ok({})).find("letters true", [FILM, OTHER])).toMatchObject({ kept: true, inOrder: true });
  });

  it("gives no more than the most it gives", async () => {
    const shots = shotsOf(...Array.from({ length: FIND_RESULTS_MAX + 5 }, () => 1));
    await analysedFilm(dataDir, OTHER, shots);
    await understoodFilm(dataDir, OTHER, shots, shots.map((_, i) => storedMoment(shots, i + 1, i, i, { seen: `Letter ${i + 1} is read.` })));
    const { caller } = model(() => ok({ found: shots.map((_, i) => ({ n: i + 1, why: "" })) }));
    expect((await finder(caller).find("letters", [OTHER])).found).toHaveLength(FIND_RESULTS_MAX);
  });

  it("answers the same request again without a call, also after a restart, until another video is watched", async () => {
    const { caller, calls } = model(() => ok({ found: [{ n: 1, why: "yes" }] }));
    const first = await finder(caller).find("letters", [FILM, OTHER]);
    const again = await finder(caller).find("letters ", [OTHER, FILM]);
    expect([again.kept, again.found, calls.length]).toEqual([true, first.found, 2]);
    await understoodFilm(dataDir, OTHER, SHOTS_A, MOMENTS);
    const more = await finder(caller).find("letters", [FILM, OTHER]);
    // The words of the request are known already, so only the choice is made again.
    expect([more.kept, more.watched, calls.length]).toEqual([false, 2, 3]);
  });

  it("joins an identical request to the search under way, so it is paid for once", async () => {
    const { caller, calls } = model(() => ok({ found: [{ n: 1, why: "yes" }] }));
    const hold = holding(caller);
    const one = finder(hold.caller);
    const started = one.find("letters", [FILM, OTHER]);
    await hold.held(1);
    const joining = one.find(" letters", [OTHER, FILM]);
    // It reads the same files, so by the end of this the other has joined or is paying.
    await one.watched([FILM, OTHER]);
    hold.letGo();
    const [first, second] = await Promise.all([started, joining]);
    expect(calls).toHaveLength(2);
    expect([first.kept, second.kept, second.found]).toEqual([false, true, first.found]);
  });

  it("makes only so many searches at once, not counting one that joins another or is kept", async () => {
    const { caller } = model(() => ok({ found: [] }));
    await finder(caller).find("kept", [FILM]);
    const hold = holding(caller);
    const one = finder(hold.caller);
    const going = Array.from({ length: FIND_AT_ONCE }, (_, i) => one.find(`request ${i}`, [FILM]));
    await hold.held(FIND_AT_ONCE);
    const joined = one.find("request 0", [FILM]);
    expect((await one.find("kept", [FILM])).kept).toBe(true);
    await expect(one.find("one more", [FILM])).rejects.toMatchObject({ code: "busy" });
    hold.letGo();
    expect((await Promise.all([...going, joined])).map((a) => a.kept)).toEqual([...going.map(() => false), true]);
    expect((await one.find("one more", [FILM])).kept).toBe(false);
  });

  it("stops the calls it is making when the server stops it", async () => {
    const signals: AbortSignal[] = [];
    const one = new MomentFinder(new MediaRegistry({ dataDir }), {
      caller: (_, signal) => new Promise((resolve) => (signals.push(signal), signal.addEventListener("abort", () => resolve({ status: "cancelled", costUsd: null, message: "stopped" })))),
      log: () => {},
    });
    const search = expect(one.find("letters", [FILM])).rejects.toMatchObject({ code: "stopped" });
    await vi.waitFor(() => expect(signals).toHaveLength(1), 10_000);
    one.stop();
    await one.idle();
    await search;
  });

  it("answers from the notes as they are now, also when a video was understood again", async () => {
    const { caller, calls } = model(() => ok({ found: [{ n: 1, why: "yes" }] }));
    const one = finder(caller);
    await one.find("letters", [FILM]);
    // The same version of the understanding, with other moments under the same ids.
    await understoodFilm(dataDir, FILM, SHOTS_A, [MOMENTS[1], MOMENTS[0], ...MOMENTS.slice(2)].map((m, i) => storedMoment(SHOTS_A, i + 1, i, i, { seen: m.seen, reading: m.reading })), LINKED);
    await utimes(understandingFile(), new Date(), new Date("2027-01-01T00:00:00Z"));
    const again = await one.find("letters", [FILM]);
    expect([again.kept, calls.length]).toEqual([false, 3]);
    // What was the first moment is the second now: the answer names it where it is.
    expect(again.found[0].momentIds).toEqual(["m0002"]);
    expect((await one.watched([FILM]))[0].moments[0].seen).toContain("Celia laughs");
    // Its drive is away: what was read of it still answers.
    await rm(understandingFile());
    expect((await one.find("letters", [FILM])).kept).toBe(true);
  });

  it("names a film as a run names one whose notes it cannot read (#537)", async () => {
    const registry = new MediaRegistry({ dataDir });
    const { nameOf } = await new MomentFinder(registry, { log: () => undefined }).holds([FILM]);
    expect(nameOf(FILM)).not.toBe("");
    const service = new ProductionService({} as never, registry, {} as never);
    expect([await service.footageName(FILM), await service.footageName("0".repeat(64))]).toEqual([nameOf(FILM), null]);
    // An episode label is read from the file's own name (#587), which that has already read a series and numbers out of.
    expect([await service.originalName(FILM), await service.originalName("0".repeat(64))]).toEqual([(await registry.get(FILM))!.originalName, null]);
  });

  it("keeps no answer that failed, and says which way it did", async () => {
    const code = (outcome: CallOutcome, ids = [FILM]) => finder(model(() => outcome).caller).find("letters", ids).then(() => "found", (e) => e.code);
    expect(await code(ok({}), [OTHER])).toBe("nothing_watched");
    expect(await code({ status: "failed", costUsd: 0, message: "signed out" })).toBe("no_answer");
    expect(await code({ status: "cancelled", costUsd: null, message: "stopped" })).toBe("stopped");
    expect(await code({ status: "succeeded", output: "sorry", costUsd: 0.03 })).toBe("unusable_answer");
    // An answer that names nothing it was offered is no answer; one that says there is none is.
    for (const bad of [{ moments: [] }, { found: [1, 3] }, { found: [{ number: 1, why: "good" }] }, { found: ["1"] }, { found: [{ n: 99 }] }]) expect(await code(ok(bad)), JSON.stringify(bad)).toBe("unusable_answer");
    expect(await code(ok({ found: [] }))).toBe("found");
    expect((await finder(model(() => ok({ found: [{ n: 1 }] })).caller).find("letters", [FILM])).kept).toBe(true);
    expect((await readdir(path.join(dataDir, "video-media", "moment-search"))).filter((n) => n.startsWith("."))).toEqual([]);
  });

  it("keeps no rephrasing that says nothing, so the next try asks again", async () => {
    const { caller, calls } = model(() => ok({ found: [{ n: 1, why: "yes" }] }));
    for (const empty of [{}, { notes: [""], words: [5, null] }, { notes: "a note" }]) await expect(finder(async () => ok(empty)).find("loneliness", [FILM])).rejects.toMatchObject({ code: "unusable_answer" });
    expect((await finder(caller).find("loneliness", [FILM])).found).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it("counts what every call for an answer cost, the failed ones too, and once", async () => {
    const events: string[] = [];
    const search = (caller: (r: UnderstandingRequest) => Promise<CallOutcome>) => finder(caller, events).find("letters", [FILM, OTHER]);
    const failed = { code: "unusable_answer" };
    await expect(search(async () => ok({}))).rejects.toMatchObject({ ...failed, costUsd: 0.03 });
    await expect(search(model(() => ok({})).caller)).rejects.toMatchObject({ ...failed, costUsd: 0.09 });
    const { caller } = model(() => ok({ found: [{ n: 1, why: "yes" }] }));
    expect((await search(caller)).costUsd).toBe(0.12);
    expect((await search(caller)).costUsd).toBe(0.12);
    expect(events.map((e) => [e.split(" ")[0], JSON.parse(e.slice(e.indexOf("{"))).costUsd])).toEqual([["moment_search_failed", 0.03], ["moment_search_failed", 0.09], ["moments_found", 0.12]]);
    // The next answer to the same words counts only its own call.
    await understoodFilm(dataDir, OTHER, SHOTS_A, MOMENTS);
    expect((await search(caller)).costUsd).toBe(0.03);
  });

  it("tells what a failed search cost, and that it is not known when its last call did not say (#584)", async () => {
    const ends = (last: CallOutcome) => {
      let calls = 0;
      return finder(async () => (++calls === 1 ? ok({ notes: ["A letter."] }) : last)).find("letters", [FILM, OTHER]);
    };
    await expect(ends({ status: "uncertain", costUsd: null, message: "the model call timed out" })).rejects.toMatchObject({ code: "no_answer", costUsd: null });
    await expect(finder(async () => ({ status: "failed", costUsd: 0, message: "signed out" })).find("a door", [FILM, OTHER])).rejects.toMatchObject({ code: "no_answer", costUsd: 0 });
  });

  it("asks through the Claude CLI on the person's subscription or not at all, with its own model", async () => {
    const [cli, asked] = [path.join(work, "claude"), path.join(work, "asked")];
    const answer = { type: "result", is_error: false, total_cost_usd: 0.03, result: JSON.stringify({ notes: ["Nothing like it."], words: [], printed: false }) };
    const script = ['if [ "$1" = auth ]; then printf \'%s\' "$STUB_PLAN"; exit 0; fi', `printf '%s\\n' "$*" | tr '\\n' ' ' >> '${asked}'`, "cat > /dev/null", `printf '%s\\n' '${JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none" })}' '${JSON.stringify(answer)}'`];
    await writeFile(asked, "");
    await writeFile(cli, `#!/bin/sh\n${script.join("\n")}\n`, { mode: 0o755 });
    vi.stubEnv("CLAUDE_CLI_PATH", cli);
    const search = () => new MomentFinder(new MediaRegistry({ dataDir }), { log: () => {} }).find("zebra", [FILM]);
    try {
      forgetPlan();
      vi.stubEnv("STUB_PLAN", '{"loggedIn":true,"authMethod":"api_key"}');
      await expect(search()).rejects.toMatchObject({ code: "no_answer", reason: expect.stringContaining("not signed in with a Claude subscription") });
      expect(await readFile(asked, "utf8")).toBe("");
      vi.stubEnv("STUB_PLAN", JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" }));
      // No note shares a word with it, so there is nothing to choose from and one call is all.
      expect(await search()).toMatchObject({ found: [], costUsd: 0.03 });
      expect(await readFile(asked, "utf8")).toMatch(/--model claude-sonnet-5-6 --effort low/);
    } finally {
      vi.unstubAllEnvs();
      forgetPlan();
    }
  });

  it("logs counts, never the request or what a moment says", async () => {
    const events: string[] = [];
    await finder(model(() => ok({ found: [{ n: 1, why: "a secret reason" }] })).caller, events).find("a private wish about letters", [FILM]);
    expect(events).toHaveLength(1);
    expect(events.join()).not.toMatch(/private|secret|Thom/);
  });
});

describe("the route", () => {
  const cwd = process.cwd();
  let ctx: ApiContext;
  let key: string;
  beforeEach(async () => {
    process.chdir(work);
    await restartApi();
    ctx = (await import("@/lib/video/production/api/handlers")).apiContext();
    key = await ctx.authority.humanKey();
  });
  // Runs before the folder is removed, which would fail under a runner still writing.
  afterEach(async () => {
    await restartApi();
    process.chdir(cwd);
  });
  const call = async (body: unknown, { id = "film", headers = { "x-creatorbrio-human-key": key }, signal }: { id?: string; headers?: Record<string, string>; signal?: AbortSignal } = {}) => {
    const { POST } = await import("@/app/api/video/library/collections/[id]/find/route");
    const res = await POST(new Request("http://127.0.0.1:3000/x", { method: "POST", signal, headers: { host: "127.0.0.1:3000", "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
    return { status: res.status, body: await res.json() };
  };
  const refused = async (...args: Parameters<typeof call>) => {
    const { status, body } = await call(...args);
    return [status, body.error?.code];
  };

  it("is for a person, bounds the request, and says when nothing has been watched", async () => {
    const { caller, calls } = model(() => ok({ found: [{ n: 1, why: "It is there." }] }));
    ctx.finder = finder(caller);
    const found = await call({ request: "the letter" });
    expect([found.status, found.body.watched, found.body.videos, found.body.found[0].why, found.body.found[0].moments[0].seen]).toEqual([200, 1, 2, "It is there.", expect.stringContaining("Thom")]);
    expect(found.body.inOrder).toBe(false);
    const paid = calls.length;
    // Characters that cannot be seen say nothing either.
    for (const request of [" ", "\u200b\u2060", "x".repeat(601), 5]) expect(await refused({ request }), JSON.stringify(request)).toEqual([400, "invalid_field"]);
    expect((await call({ request: "x" }, { id: "nothing" })).status).toBe(404);
    expect((await call({ request: "x" }, { headers: { authorization: "Bearer agent" } })).status).toBeGreaterThanOrEqual(401);
    expect((await call({ request: "x" }, { headers: {} })).status).toBeGreaterThanOrEqual(401);
    await filmCollection(dataDir, [], "empty");
    expect(await refused({ request: "x" }, { id: "empty" })).toEqual([409, "nothing_watched"]);
    expect(calls).toHaveLength(paid);
  });

  it("gives a result its picture and that picture's time, who is there, how it is told, and what a part of the story says", async () => {
    const atUs = SHOTS_A[0].startUs + 1_000_000;
    const told = { ...MOMENTS[0], told: "remembered" as const, people: [{ who: "Thom", basis: "named" as const }], pictures: [...MOMENTS[0].pictures, { atUs, shows: "a letter in a drawer", use: [], means: "" }] };
    await understoodFilm(dataDir, FILM, SHOTS_A, MOMENTS.with(0, told), LINKED);
    ctx.finder = finder(model((e) => ok({ found: [{ n: numberOf(e, "Thom reads"), picture: 2, why: "a" }, { n: numberOf(e, "comes out"), why: "b" }] })).caller);
    const { body } = await call({ request: "the letter" });
    expect(body.found[0]).toMatchObject({ picture: { n: 2, atUs, shows: "a letter in a drawer" }, part: null, moments: [{ id: "m0001", told: "remembered", people: ["Thom"] }] });
    expect(body.found[1]).toMatchObject({ picture: null, part: { of: "links", says: "The hidden letter comes out." }, moments: [{ id: "m0001" }, { id: "m0003" }] });
  });

  it("says which way Claude failed, and when too many searches are under way", async () => {
    ctx.finder = finder(async () => ({ status: "failed", costUsd: 0, message: "your Claude plan's usage limit is reached" }));
    expect(await call({ request: "x" })).toMatchObject({ status: 503, body: { error: { code: "claude_unavailable", message: "Claude did not answer: your Claude plan's usage limit is reached" } } });
    ctx.finder = finder(async () => ({ status: "cancelled", costUsd: null, message: "stopped" }));
    expect(await refused({ request: "x" })).toEqual([503, "claude_unavailable"]);
    ctx.finder = finder(async () => ({ status: "succeeded", output: "sorry", costUsd: 0 }));
    expect(await refused({ request: "x" })).toEqual([502, "unusable_answer"]);
    const hold = holding(model(() => ok({ found: [] })).caller);
    ctx.finder = finder(hold.caller);
    const going = Array.from({ length: FIND_AT_ONCE }, (_, i) => call({ request: `request ${i}` }));
    await hold.held(FIND_AT_ONCE);
    const oneMore = refused({ request: "one more" });
    // Were it let in, it would wait for the model with the others.
    await Promise.race([oneMore, hold.held(FIND_AT_ONCE + 1)]);
    hold.letGo();
    expect(await oneMore).toEqual([429, "busy"]);
    expect((await Promise.all(going)).map((r) => r.status)).toEqual(going.map(() => 200));
  });

  it("finishes and keeps a search whose page went away", async () => {
    const { caller, calls } = model(() => ok({ found: [{ n: 1, why: "It is there." }] }));
    const hold = holding(caller);
    // As the CLI does, a call that is told to stop gives nothing.
    ctx.finder = new MomentFinder(ctx.media, { log: () => {}, caller: async (r, signal) => (await hold.caller(r), signal.aborted ? { status: "cancelled", costUsd: null, message: "stopped" } : ok(calls.length === 1 ? { notes: ["A letter."] } : { found: [{ n: 1, why: "It is there." }] })) });
    const page = new AbortController();
    const left = call({ request: "the letter" }, { signal: page.signal });
    await hold.held(1);
    page.abort();
    hold.letGo();
    await left;
    expect((await call({ request: "the letter" })).body.found).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });
});
