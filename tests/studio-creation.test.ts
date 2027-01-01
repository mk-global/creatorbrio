/**
 * The Studio's creation workflow (#498), through its pure modules: the
 * lengths offered and the start request built from the creator's choices,
 * the presets composed into the instruction, the voice a brand would narrate
 * with and the brand a video starts with, the stages shown from a run's real
 * steps, a production's card, a media's readiness and label, and the
 * remembered preferences. The summary panel is rendered to check that it
 * offers only settings that change the video.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DirectionSummary } from "@/components/studio/create/DirectionSummary";
import { EditorialDecision } from "@/components/studio/create/EditorialDecision";
import { readinessOf } from "@/components/studio/create/useLibrary";
import { defaultNarrationCharacters, narrationEstimate } from "@/lib/video/autopilot/budget-limits";
import { MAX_SOURCE_RESEARCH_CHARS } from "@/lib/video/autopilot/research-limits";
import { normalizeVideoInstruction, VIDEO_INSTRUCTION_MAX } from "@/lib/video/production/brief-limits";
import { durationRange, NEW_PRODUCTION_FORMATS, newAutopilotProduction, newEditProduction } from "@/lib/video/production/new-production";
import { BalanceRow } from "@/components/studio/create/BalanceRow";
import { balanceFor, BALANCES, composeInstruction, PRESET_DEFERS, presetsFor, remainingCharacters, SOURCE_PRESETS, storedLength, TOPIC_PRESETS, type CreativeDirection } from "@/lib/video/studio/creative-presets";
import { DEFAULT_PREFS, readDraft, readPrefs, rememberedBrand, startingChoices, writeDraft, writePrefs, emptyDraft, type VideoFormat } from "@/lib/video/studio/creation-prefs";
import { draftRendered, generationStages } from "@/lib/video/studio/generation-stages";
import { lengthWords, mediaLabel, runningTime, thumbnailAtUs } from "@/lib/video/studio/media-labels";
import { defaultVideoBrand, voiceFor, type NarrationEngines } from "@/lib/video/studio/narration-choice";
import { cardStatus, productionCard, thumbnailOf } from "@/lib/video/studio/production-cards";
import type { AutopilotRunView } from "@/lib/video/studio/types";
import { defaultFootage, likelyTooLong, RESEARCH_WORDS } from "@/lib/video/studio/footage-fit";
import { nameFromText } from "@/lib/video/studio/production-ids";
import { startErrorMessage } from "@/lib/video/studio/studio-messages";
import { searchQuery } from "@/lib/research/search";
import { withoutSourceLinks } from "@/lib/source-retrieval";
import { chosenLength, DEFAULT_LENGTH, durationWords, LENGTHS, typedTime, type TypedTime } from "@/lib/video/studio/video-length";
import { buildStartRequest, STUDIO_BUDGET_USD, studioBudgetUsd, type StartChoices } from "@/lib/video/studio/video-start";
import { mixFormOf } from "@/lib/playbook-form";
import { mixProblem, STARTER_PLAYBOOK } from "@/lib/video-playbook";
import type { Brand } from "@/types/brand";
import type { BrandPlaybook } from "@/types/playbook";

const direction = (over: Partial<CreativeDirection> = {}): CreativeDirection => ({ kind: "source", presetId: "character-analysis", direction: "Follow the doctor who trusts no one.", additional: "", ...over });

const choices = (over: Partial<StartChoices> = {}): StartChoices => ({
  direction: direction(),
  title: "",
  format: "youtube",
  seconds: 300,
  brandId: "brand-a",
  narration: true,
  voiceAvailable: true,
  localVoice: null,
  budgetUsd: "",
  narrationCharacters: "",
  source: { collectionId: "films", mediaIds: ["m1", "m2"], chosen: ["m1", "m2"] },
  ...over,
});

describe("the lengths each platform offers (#345, moved for #498)", () => {
  it("offers, for each format, only lengths the server accepts for it, each once, shortest first, starting on one of them", () => {
    expect(Object.keys(LENGTHS).sort()).toEqual(Object.keys(NEW_PRODUCTION_FORMATS).sort());
    for (const [format, offered] of Object.entries(LENGTHS)) {
      const range = durationRange(format as keyof typeof NEW_PRODUCTION_FORMATS);
      const seconds = offered.map((l) => l.seconds);
      for (const s of seconds) {
        expect(s).toBeGreaterThanOrEqual(range.min);
        expect(s).toBeLessThanOrEqual(range.max);
      }
      expect(new Set(seconds).size).toBe(seconds.length);
      expect(seconds).toEqual([...seconds].sort((a, b) => a - b));
      expect(seconds).toContain(DEFAULT_LENGTH[format as keyof typeof LENGTHS]);
    }
  });

  it("starts on the format's own length while none was chosen, and keeps a chosen one as it is", () => {
    expect(chosenLength("youtube", { seconds: null })).toEqual({ problem: null, seconds: 600, range: { min: 510, max: 690 }, aim: 600 });
    expect(chosenLength("instagram-reel", { seconds: null })).toMatchObject({ problem: null, seconds: 60 });
    for (const [format, offered] of Object.entries(LENGTHS)) for (const { seconds } of offered) expect(chosenLength(format as VideoFormat, { seconds })).toMatchObject({ problem: null, seconds, aim: seconds });
  });
});

describe("a length of the creator's own (#558)", () => {
  const time = (minutes: string, seconds: string) => ({ minutes, seconds });
  const own = (format: VideoFormat, typedLength: TypedTime, typedRange?: { atLeast: TypedTime; atMost: TypedTime }) => chosenLength(format, { seconds: 300, typedLength, typedRange });

  it("keeps every whole second the server accepts, in either format, and never replaces one", () => {
    for (const format of ["youtube", "instagram-reel"] as const) {
      const { min, max } = durationRange(format);
      for (let seconds = min; seconds <= max; seconds++) {
        expect(chosenLength(format, { seconds }).seconds).toBe(seconds);
        expect(own(format, typedTime(seconds)).seconds).toBe(seconds);
      }
    }
  });

  it("reads minutes and seconds, an empty one as none, and refuses anything else with the range in words", () => {
    expect(own("youtube", time("7", "30")).seconds).toBe(450);
    expect(own("youtube", time(" 7 ", "")).seconds).toBe(420);
    expect(own("youtube", time("", "45")).seconds).toBe(45);
    expect(own("instagram-reel", time("0", "75")).seconds).toBe(75);
    for (const typed of [time("", ""), time("7.5", ""), time("-1", "30"), time("7:30", ""), time("five", ""), time("1e2", "")]) {
      expect(own("youtube", typed), JSON.stringify(typed)).toEqual({ seconds: null, range: null, aim: null, problem: { on: "length", message: "Type the length in whole minutes and seconds. A YouTube video can be 30 seconds to 30 minutes long." } });
    }
  });

  it("refuses a length the format cannot have, saying what it can, for one typed and for one kept from the other platform", () => {
    const message = (format: VideoFormat, seconds: number) => {
      const typed = own(format, typedTime(seconds));
      expect(chosenLength(format, { seconds })).toEqual(typed);
      return typed.problem?.message;
    };
    expect(message("youtube", 29)).toBe("29 seconds is too short. A YouTube video can be 30 seconds to 30 minutes long.");
    expect(message("youtube", 1_801)).toBe("30 minutes 1 second is too long. A YouTube video can be 30 seconds to 30 minutes long.");
    expect(message("instagram-reel", 14)).toBe("14 seconds is too short. An Instagram Reel can be 15 to 90 seconds long.");
    expect(message("instagram-reel", 300)).toBe("5 minutes is too long. An Instagram Reel can be 15 to 90 seconds long.");
    // One both platforms have is kept.
    expect(message("instagram-reel", 60)).toBeUndefined();
    expect(chosenLength("youtube", { seconds: 30 })).toMatchObject({ problem: null, seconds: 30 });
  });

  it("takes a range around the length, written to its middle, and says what is wrong with one it cannot use", () => {
    const range = (atLeast: TypedTime, atMost: TypedTime) => own("youtube", time("5", "0"), { atLeast, atMost });
    expect(range(time("4", "0"), time("7", ""))).toEqual({ problem: null, seconds: 300, range: { min: 240, max: 420 }, aim: 330 });
    const problem = (atLeast: TypedTime, atMost: TypedTime) => {
      const chosen = range(atLeast, atMost);
      expect(chosen).toMatchObject({ seconds: 300, range: null, aim: null, problem: { on: "range" } });
      return chosen.problem!.message;
    };
    expect(problem(time("", ""), time("7", "0"))).toBe("Type the shortest and the longest in whole minutes and seconds, or use the usual range.");
    expect(problem(time("4", "0"), time("30", "1"))).toBe("The shortest and the longest have to fit too. A YouTube video can be 30 seconds to 30 minutes long.");
    expect(problem(time("5", "1"), time("7", "0"))).toBe("The length you chose, 5 minutes, has to be between the shortest and the longest.");
    expect(problem(time("7", "0"), time("4", "0"))).toContain("has to be between");
    expect(problem(time("5", "0"), time("5", "44"))).toBe("Leave at least 45 seconds between the shortest and the longest, so the script can be written to fit.");
    // At the ceiling the range opens on the usual one, which is just wide enough, and a narrower one is refused.
    expect(chosenLength("youtube", { seconds: 1_800 })).toEqual({ problem: null, seconds: 1_800, range: { min: 1_530, max: 1_800 }, aim: 1_800 });
    expect(chosenLength("youtube", { seconds: 1_800, typedRange: { atLeast: typedTime(1_530), atMost: typedTime(1_800) } })).toEqual({ problem: null, seconds: 1_800, range: { min: 1_530, max: 1_800 }, aim: 1_665 });
    expect(chosenLength("youtube", { seconds: 1_800, typedRange: { atLeast: typedTime(1_531), atMost: typedTime(1_800) } }).problem?.message).toBe("Leave at least 4 minutes 30 seconds between the shortest and the longest, so the script can be written to fit.");
    // The length is said first: its range cannot be judged without it.
    expect(own("youtube", time("", ""), { atLeast: time("4", "0"), atMost: time("7", "0") }).problem?.on).toBe("length");
  });

  it("says lengths in words", () => {
    expect([1, 45, 60, 90, 119, 120, 450, 661].map(durationWords)).toEqual(["1 second", "45 seconds", "1 minute", "90 seconds", "119 seconds", "2 minutes", "7 minutes 30 seconds", "11 minutes 1 second"]);
  });
});

describe("the start request (#498)", () => {
  it("sends the composed instruction, the length, brand, budget, narration, the collection and the chosen media, all of them included, so a growing collection does not change the video (#505)", () => {
    const built = buildStartRequest(choices());
    expect(built).toEqual({
      ok: true,
      request: { instruction: composeInstruction(direction()), format: "youtube", durationSeconds: 300, brandId: "brand-a", budgetUsd: STUDIO_BUDGET_USD, narration: true, collectionId: "films", mediaIds: ["m1", "m2"], title: "Follow the doctor who trusts no one." },
    });
  });

  it("sends a typed length, and a range only when the creator set one, and refuses either in the words the panel shows (#558)", () => {
    const typed = buildStartRequest(choices({ typedLength: { minutes: "7", seconds: "30" } }));
    expect(typed.ok && typed.request).toMatchObject({ durationSeconds: 450 });
    expect(typed.ok && "durationRange" in typed.request).toBe(false);
    const ranged = { typedLength: { minutes: "7", seconds: "30" }, typedRange: { atLeast: { minutes: "6", seconds: "0" }, atMost: { minutes: "9", seconds: "0" } } };
    expect(buildStartRequest(choices(ranged))).toMatchObject({ ok: true, request: { durationSeconds: 450, durationRange: { min: 360, max: 540 } } });
    expect(buildStartRequest(choices({ format: "instagram-reel" }))).toEqual({ ok: false, message: "5 minutes is too long. An Instagram Reel can be 15 to 90 seconds long." });
    expect(buildStartRequest(choices({ ...ranged, typedLength: { minutes: "5", seconds: "0" } }))).toEqual({ ok: false, message: "The length you chose, 5 minutes, has to be between the shortest and the longest." });
  });

  it("names the chosen media, in the collection's order, only when they are part of it", () => {
    const built = buildStartRequest(choices({ source: { collectionId: "films", mediaIds: ["m1", "m2", "m3"], chosen: ["m3", "m1"] } }));
    expect(built.ok && built.request.mediaIds).toEqual(["m1", "m3"]);
    expect(buildStartRequest(choices({ source: { collectionId: "films", mediaIds: ["m1"], chosen: [] } }))).toMatchObject({ ok: false });
  });

  it("names an untitled video from the creator's own direction, never from the preset's sentence", () => {
    const long = buildStartRequest(choices({ direction: direction({ direction: "A study of a man who\n\nmeasures every kindness against what it will cost him later in the week" }) }));
    expect(long.ok && long.request.title).toBe(nameFromText("A study of a man who measures every kindness against what it will cost him later in the week"));
    expect(long.ok && long.request.title).toMatch(/^A study of a man who measures every kindness against what…$/);
    for (const preset of SOURCE_PRESETS) {
      const built = buildStartRequest(choices({ direction: direction({ presetId: preset.id }) }));
      expect(built.ok && built.request.instruction.startsWith("Follow the doctor who trusts no one.")).toBe(true);
      expect(built.ok && built.request.title).toBe("Follow the doctor who trusts no one.");
    }
    expect(buildStartRequest(choices({ title: "  My cut  " }))).toMatchObject({ ok: true, request: { title: "My cut" } });
  });

  it("never sends a video from footage without its collection, which would research the web instead", () => {
    expect(buildStartRequest(choices({ source: null }))).toEqual({ ok: false, message: expect.stringContaining("go back to Footage") });
  });

  it("counts the instruction exactly as the server stores it", async () => {
    const { normalizeInstruction } = await import("@/lib/video/production/api/autopilot-handlers");
    const inputs = ["a\r\nb", "a\rb", "a\u2028b\u2029c", "  tabs\tand   spaces  ", "one\n\n\n\n two", "\n\nedges\n\n", "émoji 🎬  here"];
    for (const input of inputs) {
      expect(normalizeInstruction(input)).toBe(normalizeVideoInstruction(input));
      expect(storedLength(input)).toBe(normalizeInstruction(input).length);
    }
  });

  it("sends a topic video with no collection, and the working title trimmed", () => {
    const built = buildStartRequest(choices({ direction: direction({ kind: "topic", presetId: "explainer" }), source: null, title: "  Why we sleep  " }));
    expect(built.ok && built.request).toMatchObject({ title: "Why we sleep" });
    expect(built.ok && "collectionId" in built.request).toBe(false);
  });

  it("turns narration off when the creator does, or when the voice cannot narrate here, and sends an allowance only when one was typed", () => {
    expect(buildStartRequest(choices({ narration: false }))).toMatchObject({ ok: true, request: { narration: false } });
    expect(buildStartRequest(choices({ voiceAvailable: false }))).toMatchObject({ ok: true, request: { narration: false } });
    const typed = buildStartRequest(choices({ narrationCharacters: "20,000" }));
    expect(typed.ok && typed.request.narrationCharacters).toBe(20_000);
    const off = buildStartRequest(choices({ narration: false, narrationCharacters: "20000" }));
    expect(off.ok && "narrationCharacters" in off.request).toBe(false);
  });

  it("refuses what the server would refuse, in plain words, before sending anything", () => {
    expect(buildStartRequest(choices({ direction: direction({ direction: "   " }) }))).toMatchObject({ ok: false, message: expect.stringContaining("creative direction") });
    expect(buildStartRequest(choices({ direction: direction({ direction: "x".repeat(VIDEO_INSTRUCTION_MAX) }) }))).toMatchObject({ ok: false, message: expect.stringContaining("too long") });
    expect(buildStartRequest(choices({ title: "two\nlines" }))).toMatchObject({ ok: false });
    for (const budgetUsd of ["0", "101", "abc"]) expect(buildStartRequest(choices({ budgetUsd }))).toMatchObject({ ok: false });
    for (const narrationCharacters of ["0", "2.5", "200001"]) expect(buildStartRequest(choices({ narrationCharacters }))).toMatchObject({ ok: false });
  });
});

describe("the presets and the instruction (#498)", () => {
  it("offers six source types and five topic types, each with a distinct id, Custom adding nothing", () => {
    expect(SOURCE_PRESETS.map((p) => p.label)).toEqual(["Episode recap", "Character analysis", "Scene breakdown", "Video essay", "Compilation with commentary", "Custom"]);
    expect(TOPIC_PRESETS.map((p) => p.label)).toEqual(["Explainer", "Documentary", "Educational", "Storytelling", "Custom"]);
    for (const kind of ["source", "topic"] as const) expect(new Set(presetsFor(kind).map((p) => p.id)).size).toBe(presetsFor(kind).length);
    expect(composeInstruction(direction({ presetId: "custom" }))).toBe("Follow the doctor who trusts no one.");
  });

  it("puts the person's words first and whole, the preset after them, and the additional instructions under a heading last", () => {
    const words = "Open on the clinic at night.\n\nKeep it under five minutes.";
    const composed = composeInstruction(direction({ direction: words, additional: "End on the bus scene." }));
    const parts = composed.split("\n\n");
    expect(composed.startsWith(words)).toBe(true);
    expect(parts[2]).toMatch(/^Video type: character analysis\./);
    expect(parts[2].endsWith(PRESET_DEFERS)).toBe(true);
    expect(parts.at(-1)).toBe("Additional instructions:\nEnd on the bus scene.");
  });

  it("leaves the web search topic research makes from the instruction's opening words to the person's own words, whatever the preset", () => {
    const words = "How heat pumps keep working in a cold Nordic winter, and what they cost to run there";
    for (const preset of TOPIC_PRESETS) {
      const query = searchQuery(withoutSourceLinks(composeInstruction(direction({ kind: "topic", presetId: preset.id, direction: words }))));
      expect(query.startsWith(words)).toBe(true);
    }
  });

  it("counts what is left of the limit as the server counts the instruction", () => {
    const d = direction({ direction: "a  b" });
    expect(remainingCharacters(d)).toBe(VIDEO_INSTRUCTION_MAX - composeInstruction(direction({ direction: "a b" })).length);
  });
});

const engines = (elevenlabs: boolean, local: boolean): NarrationEngines => ({ elevenlabs: { configured: elevenlabs }, local: { configured: local } });

describe("the voice a video would be narrated with (#498)", () => {
  const paid = { narration: { engine: "elevenlabs" as const, voiceId: "rachel" } };
  const local = { narration: { engine: "local" as const, voiceId: "af_heart" } };

  it("is the brand's own voice when it has one, available only when its engine is set up here", () => {
    expect(voiceFor(paid, engines(false, true))).toMatchObject({ engine: "elevenlabs", available: false, paid: true, reason: expect.stringContaining("not set up") });
    expect(voiceFor(paid, engines(true, false))).toMatchObject({ engine: "elevenlabs", available: true, paid: true, label: "ElevenLabs · rachel · Multilingual v2" });
    expect(voiceFor(local, engines(false, true))).toMatchObject({ engine: "local", available: true, paid: false });
  });

  it("is none for a brand without a voice of its own, which the server refuses to narrate, whatever is set up here", () => {
    for (const set of [engines(true, true), engines(false, true), null]) {
      expect(voiceFor({}, set)).toMatchObject({ engine: null, available: false, paid: false, reason: expect.stringContaining("Brands screen") });
    }
    expect(voiceFor(paid, null)).toMatchObject({ available: false, reason: null });
  });

  it("starts a video on the remembered brand, else the brand chosen when its voice can narrate here, else the first that can, never a brand without a voice while one can", () => {
    const brands = [{ id: "wellness", ...paid }, { id: "commentary", ...local }, { id: "spare" }];
    expect(defaultVideoBrand(brands, "spare", "wellness", engines(false, true))).toBe("spare");
    expect(defaultVideoBrand(brands, "gone", "wellness", engines(false, true))).toBe("commentary");
    expect(defaultVideoBrand(brands, null, "wellness", engines(true, true))).toBe("wellness");
    expect(defaultVideoBrand(brands, null, "spare", engines(false, true))).toBe("commentary");
    expect(defaultVideoBrand([{ id: "wellness", ...paid }, { id: "spare" }], null, "spare", engines(true, false))).toBe("wellness");
    expect(defaultVideoBrand([{ id: "wellness", ...paid }], null, "wellness", engines(false, false))).toBe("wellness");
  });
});

describe("a local voice for a video whose brand voice cannot narrate here (#502)", () => {
  const paid = { narration: { engine: "elevenlabs" as const, voiceId: "rachel" } };
  const listed = (voices: string[] | null, elevenlabs = false): NarrationEngines => ({ elevenlabs: { configured: elevenlabs }, local: { configured: true, voices } });

  it("narrates a brand with no voice, or one whose engine is not set up, with a voice this computer lists, free and never paid", () => {
    for (const brand of [{}, paid]) {
      const voice = voiceFor(brand, listed(["af_heart", "bm_george"]));
      expect(voice).toMatchObject({ engine: "local", available: true, paid: false, reason: null, localVoice: "af_heart", label: "Local voice · af_heart" });
      expect(voice.localVoices).toEqual(["af_heart", "bm_george"]);
      expect(voice.note).toContain("costs nothing");
    }
    // The remembered voice, while this computer still offers it.
    expect(voiceFor({}, listed(["af_heart", "bm_george"]), "bm_george").localVoice).toBe("bm_george");
    expect(voiceFor({}, listed(["af_heart"]), "bm_george").localVoice).toBe("af_heart");
  });

  it("keeps a brand's own voice when it can narrate here, and offers no local voice without a list", () => {
    expect(voiceFor(paid, listed(["af_heart"], true))).toMatchObject({ engine: "elevenlabs", paid: true, localVoice: null });
    expect(voiceFor({ narration: { engine: "local", voiceId: "own" } }, listed(["af_heart"]))).toMatchObject({ label: "Local voice · own", localVoice: null });
    for (const voices of [null, []]) expect(voiceFor({}, listed(voices))).toMatchObject({ available: false, localVoice: null });
    expect(voiceFor({}, { elevenlabs: { configured: false }, local: { configured: false, voices: ["af_heart"] } })).toMatchObject({ available: false, localVoice: null });
  });

  it("starts on a brand with no voice of its own before one whose voice is not set up here, while its own working voice comes first", () => {
    const brands = [{ id: "wellness", ...paid }, { id: "commentary" }];
    expect(defaultVideoBrand(brands, null, "wellness", listed(["af_heart"]))).toBe("commentary");
    expect(defaultVideoBrand(brands, null, "wellness", listed(["af_heart"], true))).toBe("wellness");
    expect(defaultVideoBrand(brands, "wellness", "wellness", listed(["af_heart"]))).toBe("wellness");
    expect(defaultVideoBrand(brands, null, "wellness", listed(null))).toBe("wellness");
    // The brand chosen for new work keeps its place among brands with no voice, wherever it is in the list.
    const voiceless = [{ id: "wellness", ...paid }, { id: "first" }, { id: "chosen" }];
    expect(defaultVideoBrand(voiceless, null, "chosen", listed(["af_heart"]))).toBe("chosen");
    expect(defaultVideoBrand(voiceless, null, null, listed(["af_heart"]))).toBe("first");
  });

  it("sends the local voice with a narrated start only", () => {
    const built = buildStartRequest(choices({ localVoice: "bm_george" }));
    expect(built.ok && built.request.voice).toEqual({ engine: "local", voiceId: "bm_george" });
    const silent = buildStartRequest(choices({ localVoice: "bm_george", narration: false }));
    expect(silent.ok && silent.request.voice).toBeUndefined();
    const none = buildStartRequest(choices());
    expect(none.ok && "voice" in none.request).toBe(false);
  });

  it("forgets a remembered voice that is not a voice name", () => {
    const store = new Map<string, string>();
    const storage = () => ({ getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }) as unknown as Storage;
    storage().setItem("creatorbrio.studio.creation-prefs.v1", JSON.stringify({ localVoice: "../x" }));
    expect(readPrefs(storage).localVoice).toBeNull();
  });

  it("shows the voice to choose and why in the production panel", () => {
    const html = renderToStaticMarkup(
      createElement(DirectionSummary, {
        footage: { status: "ready", title: "Films", films: 1, minutes: 44 },
        onChooseFootage: () => {},
        values: { format: "youtube", seconds: 300, brandId: "b", narration: true, dialogue: "claude", localVoice: null, budgetUsd: "", narrationCharacters: "" },
        onChange: () => {},
        brands: [{ id: "b", name: "" }] as unknown as Brand[],
        learned: [],
        voice: voiceFor({}, listed(["af_heart", "bm_george"])),
        sending: false,
        error: null,
        onGenerate: () => {},
      })
    );
    expect(html).toContain('id="video-voice"');
    expect(html).toContain(">bm_george</option>");
    expect(html).toContain("Narrated");
    expect(html).toContain("costs nothing");
    expect(html).not.toContain("ElevenLabs bills");
  });
});

type Run = Pick<AutopilotRunView, "state" | "active" | "report" | "progress">;
const step = (kind: string, outcome = "ran", unit = "p") => ({ kind, unit, outcome }) as AutopilotRunView["report"] extends infer R ? (R extends { steps: (infer S)[] } ? S : never) : never;
const report = (steps: ReturnType<typeof step>[], findings: AutopilotRunView["report"] extends infer R ? (R extends { findings: infer F } ? F : never) : never = []) =>
  ({ pass: 1, startedAt: "", endedAt: "", trigger: "start", state: "idle", committedChangeSets: 1, costUsd: 0, steps, findings }) as NonNullable<AutopilotRunView["report"]>;

describe("the generation stages (#498)", () => {
  it("before a pass's first step, shows the first stage under way and the rest not started", () => {
    const run: Run = { state: "running", active: true, report: null, progress: { startedAt: "", steps: [] } };
    expect(generationStages({ run, fromSource: true, narrated: true }).map((s) => [s.label, s.state])).toEqual([
      ["Analysing the source material", "active"],
      ["Checking each point against the footage", "waiting"],
      ["Writing the script", "waiting"],
      ["Reviewing the story", "waiting"],
      ["Creating the narration", "waiting"],
      ["Selecting footage and assembling the timeline", "waiting"],
      ["Checking the cut", "waiting"],
      ["Rendering the video", "waiting"],
    ]);
  });

  it("while a pass runs, marks every stage before its latest step done and counts what it did", () => {
    const steps = [step("research"), step("verify-claim", "ran", "c1"), step("verify-claim", "reused", "c2"), step("script"), step("narrate", "ran", "scene-1")];
    const stages = generationStages({ run: { state: "running", active: true, report: null, progress: { startedAt: "", steps } }, fromSource: false, narrated: true });
    expect(stages.map((s) => s.state)).toEqual(["done", "done", "done", "done", "active", "waiting", "waiting", "waiting"]);
    expect(stages[0].label).toBe("Researching the topic");
    expect(stages[1].detail).toBe("2 points checked");
    expect(stages[4].detail).toBe("1 scene narrated");
  });

  it("shows the phase the pass is in as under way, since a step is reported only once it ends", () => {
    // Writing the script: the facts were checked, the script step has not ended yet.
    const steps = [step("research"), step("verify-claim", "ran", "c1")];
    const writing = generationStages({ run: { state: "running", active: true, report: null, progress: { startedAt: "", steps, current: "script" } }, fromSource: false, narrated: true });
    expect(writing.map((s) => s.state)).toEqual(["done", "done", "active", "waiting", "waiting", "waiting", "waiting", "waiting"]);
    // Rendering: the cut was checked, the render has not ended yet.
    const done = [...steps, step("script"), step("review-chapter"), step("narrate", "ran", "scene-1"), step("realize"), step("check-scene")];
    const rendering = generationStages({ run: { state: "running", active: true, report: null, progress: { startedAt: "", steps: done, current: "render" } }, fromSource: false, narrated: true });
    expect(rendering.map((s) => s.state)).toEqual(["done", "done", "done", "done", "done", "done", "done", "active"]);
  });

  it("from the latest report when no pass runs: done, failed, never reached, and narration skipped when it is off", () => {
    const steps = [step("research"), step("verify-claim"), step("script"), step("review-chapter", "failed")];
    const stages = generationStages({ run: { state: "failed", active: false, report: report(steps), progress: null }, fromSource: true, narrated: false });
    expect(stages.map((s) => s.state)).toEqual(["done", "done", "done", "failed", "skipped", "waiting", "waiting", "waiting"]);
    expect(stages[4].detail).toBe("Narration is off");
    // A stage whose steps were all passed over has not happened.
    const held = generationStages({ run: { state: "idle", active: false, report: report([step("render", "skipped")]), progress: null }, fromSource: true, narrated: true });
    expect(held.at(-1)!.state).toBe("waiting");
  });

  it("keeps the watching of a draft done in the passes after it, which look at nothing again (#584)", () => {
    const watch = (run: Partial<Pick<AutopilotRunView, "report" | "progress" | "active" | "draft">>) => generationStages({ run: { state: "idle", active: false, report: null, progress: null, ...run }, fromSource: true, narrated: true }).at(-1)!;
    const rendered = report([step("render", "reused"), step("check-render", "reused")]);
    const done = { looks: 3, done: true, standIn: false };
    expect(watch({ report: rendered, draft: done })).toMatchObject({ id: "watch", state: "done", detail: "Watched and finished" });
    expect(watch({ active: true, progress: { startedAt: "", steps: [step("research", "reused")], current: "realize" }, draft: done }).state).toBe("done");
    expect(watch({ report: report([...rendered.steps, step("watch-draft", "failed")]), draft: done }).state).toBe("failed");
    // Finished without having been watched, and one still to be watched.
    expect(watch({ report: rendered, draft: { ...done, looks: 0 } })).toMatchObject({ state: "skipped", detail: null });
    expect(watch({ report: rendered, draft: { ...done, done: false } }).state).toBe("waiting");
  });

  it("calls the draft rendered only once a render was checked", () => {
    expect(draftRendered({ report: report([step("render")]) })).toBe(false);
    expect(draftRendered({ report: report([step("render"), step("check-render", "reused")]) })).toBe(true);
    expect(draftRendered({ report: null })).toBe(false);
  });
});

describe("a production's card (#498)", () => {
  const at = "2026-12-21T00:00:00.000Z";
  const run = (over: Partial<AutopilotRunView> = {}): AutopilotRunView =>
    ({ state: "idle", reason: null, active: false, passes: 1, budget: {} as AutopilotRunView["budget"], report: report([step("check-render")]), source: { collectionId: "films", mediaIds: null }, progress: null, ...over }) as AutopilotRunView;

  it("shows its length, the collection it came from and a frame a third into its first footage clip", () => {
    const production = newAutopilotProduction({ id: "auto-0000000000000001", name: "Trust no one", at, format: "youtube", instruction: "A video" });
    production.timeline.tracks.find((t) => t.kind === "video")!.clips.push({ id: "c1", kind: "video", start: 30, duration: 60, source: { mediaId: "m1", inUs: 3_000_000, outUs: 6_000_000 } } as never);
    const card = productionCard(production, at, run(), [{ id: "films", title: "Films", mediaIds: ["m1"], createdAt: at, rights: { use: "publishable" } }]);
    expect(card).toMatchObject({ name: "Trust no one", durationUs: 3_000_000, collectionTitle: "Films", thumbnail: { mediaId: "m1", atUs: 4_000_000 }, landscape: true });
    expect(thumbnailOf(newEditProduction({ id: "p", name: "Empty", at }))).toBeNull();
  });

  it("says Draft for a production made by hand, and what its run is doing otherwise", () => {
    const production = newEditProduction({ id: "p", name: "By hand", at });
    expect(cardStatus(production, null)).toEqual({ label: "Draft", tone: "neutral" });
    expect(cardStatus(production, run({ active: true }))).toEqual({ label: "Generating", tone: "working" });
    expect(cardStatus(production, run({ report: report([step("check-render")], [{ code: "editorial_open", severity: "material", message: "x" }]) }))).toEqual({ label: "Needs your decision", tone: "decision" });
    expect(cardStatus(production, run())).toMatchObject({ tone: "ready" });
    // The review's notes on the lines of a script the person approved wait on nothing; on any other script they do.
    const notes = run({ report: report([step("check-render")], [{ code: "editorial_on_your_line", severity: "material", message: "x" }]) });
    const auto = newAutopilotProduction({ id: "auto-0000000000000002", name: "Approved", at, format: "youtube", instruction: "A video" });
    auto.stage = "review";
    auto.script = { ...(auto.script ?? { chapters: [] }), status: "approved" } as typeof auto.script;
    expect(cardStatus(auto, notes)).toEqual({ label: "Ready to review", tone: "ready" });
    // A title on screen is never settled by approving, so it still waits on the person, as the decision panel says.
    const title = run({ report: report([step("check-render")], [{ code: "editorial_on_your_line", severity: "material", message: "x", title: "Why evenings matter" }]) });
    expect(cardStatus(auto, title)).toEqual({ label: "Needs your decision", tone: "decision" });
    auto.script = { ...auto.script!, status: "draft" } as typeof auto.script;
    expect(cardStatus(auto, notes)).toEqual({ label: "Needs your decision", tone: "decision" });
    expect(cardStatus(production, run({ state: "failed" }))).toMatchObject({ tone: "attention" });
  });
});

describe("a media on the library screen (#498)", () => {
  it("reads the episode code and title from the imported file's name, and its running time", () => {
    expect(mediaLabel("Show (2004) - S01E01 - Pilot (1080p BluRay x265 Group).mkv")).toEqual({ series: "Show (2004)", episode: "S01E01", title: "Pilot" });
    expect(mediaLabel("my.show.s2e7.the.long.night.mp4")).toEqual({ series: "my show", episode: "S02E07", title: "the long night" });
    expect(mediaLabel("Sintel.2010.1080p.mkv")).toEqual({ series: null, episode: null, title: "Sintel 2010 1080p" });
    // Hyphens stand for spaces only in a name without any.
    expect(mediaLabel("sintel-2010-1080p.mp4").title).toBe("sintel 2010 1080p");
    expect(mediaLabel("Spider-Man trailer.mp4").title).toBe("Spider-Man trailer");
    // A thumbnail is a frame a fifth of the way in, or the poster without a duration.
    expect(thumbnailAtUs(2_645_673_000)).toBe(529_134_600);
    expect(thumbnailAtUs(null)).toBeNull();
    expect(runningTime(2_645_673_000)).toBe("44:06");
    expect(runningTime(3_723_000_000)).toBe("1:02:03");
    expect(lengthWords(45_000_000)).toBe("45 sec");
    expect(lengthWords(2_645_673_000)).toBe("44 min");
  });

  it("is ready with a transcript that has words and its shots, and says why it is not otherwise", () => {
    const a = (analyser: string, state: string, counts: Record<string, unknown> = {}) => ({ analyser, state, attempts: 1, updatedAt: "", counts });
    expect(readinessOf([a("creatorbrio.subtitles@1", "succeeded", { words: 0, none: "no-text-subtitles" }), a("creatorbrio.shots@1", "succeeded", { shots: 698 }), a("creatorbrio.speech@1", "succeeded", { words: 5389 })], 18)).toEqual({ state: "ready", words: 5389, shots: 698, scenes: 18, summary: null });
    expect(readinessOf([a("creatorbrio.subtitles@1", "succeeded", { words: 0 }), a("creatorbrio.shots@1", "running")], null).state).toBe("preparing");
    expect(readinessOf([], null).state).toBe("preparing");
    expect(readinessOf([a("creatorbrio.speech@1", "failed"), a("creatorbrio.shots@1", "succeeded", { shots: 3 })], null).state).toBe("failed");
    expect(readinessOf([a("creatorbrio.speech@1", "succeeded", { words: 0 }), a("creatorbrio.shots@1", "succeeded", { shots: 3 })], null).state).toBe("no-speech");
  });
});

describe("what the Studio remembers (#498)", () => {
  const memory = () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) } as unknown as Storage;
    return () => store;
  };

  it("keeps the creator's last choices, and falls back to the defaults for anything unreadable", () => {
    const storage = memory();
    expect(readPrefs(storage)).toEqual(DEFAULT_PREFS);
    writePrefs({ format: "instagram-reel", seconds: 90, brandId: "b", narration: false, dialogue: "more", localVoice: "bm_george" }, storage);
    expect(readPrefs(storage)).toEqual({ format: "instagram-reel", seconds: 90, brandId: "b", narration: false, dialogue: "more", localVoice: "bm_george" });
    storage().setItem("creatorbrio.studio.creation-prefs.v1", JSON.stringify({ format: "tiktok", seconds: -1, narration: "yes", dialogue: "all" }));
    expect(readPrefs(storage)).toEqual(DEFAULT_PREFS);
    const broken = () => ({ getItem: () => { throw new Error("denied"); } }) as unknown as Storage;
    expect(readPrefs(broken)).toEqual(DEFAULT_PREFS);
  });

  it("remembers a typed length for the next video, and nothing the platform cannot have (#558)", () => {
    const storage = memory();
    writePrefs({ ...DEFAULT_PREFS, seconds: 450 }, storage);
    expect(readPrefs(storage).seconds).toBe(450);
    writePrefs({ ...DEFAULT_PREFS, format: "instagram-reel", seconds: 450 }, storage);
    expect(readPrefs(storage).seconds).toBeNull();
  });

  it("opens on the last video's brand, unless another was chosen for new work since (#515)", () => {
    const storage = memory();
    writePrefs({ ...DEFAULT_PREFS, brandId: "wellness", chosenBrandId: "default" }, storage);
    expect(rememberedBrand(readPrefs(storage), "default")).toBe("wellness");
    expect(rememberedBrand(readPrefs(storage), "commentary")).toBe("commentary");
    // Remembered before this browser noted the choice: the brand chosen now is weighed as for a first video.
    expect(rememberedBrand({ ...DEFAULT_PREFS, brandId: "wellness" }, "commentary")).toBeNull();
  });

  it("keeps the video being set up for its kind only, so Back loses nothing and another kind starts fresh", () => {
    const storage = memory();
    writeDraft({ ...emptyDraft("source"), collectionId: "films", mediaIds: ["m1"], direction: "Words" }, storage);
    expect(readDraft("source", storage)).toMatchObject({ collectionId: "films", mediaIds: ["m1"], direction: "Words" });
    expect(readDraft("topic", storage)).toEqual(emptyDraft("topic"));
  });
});

describe("the creative direction screen's production panel (#498)", () => {
  const brands = [{ id: "b", name: "" }] as unknown as Brand[];
  const render = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      createElement(DirectionSummary, {
        footage: { status: "ready", title: "Films", films: 1, minutes: 44 },
        onChooseFootage: () => {},
        values: { format: "youtube", seconds: 300, brandId: "b", narration: true, dialogue: "claude", localVoice: null, budgetUsd: "", narrationCharacters: "" },
        onChange: () => {},
        brands,
        learned: [],
        voice: voiceFor({ narration: { engine: "local", voiceId: "af_heart" } }, engines(false, true)),
        sending: false,
        error: null,
        onGenerate: () => {},
        ...over,
      })
    );

  it("shows the source, the lengths of the platform, the brand by its display name, narration on with its voice, and the allowance it derives", () => {
    const html = render();
    expect(html).toContain("Films");
    expect(html).toContain("44 min of footage");
    expect([...html.matchAll(/<option value="(\d+)"/g)].map((m) => Number(m[1]))).toEqual(LENGTHS.youtube.map((l) => l.seconds));
    expect(html).toContain('<option value="custom">Custom</option>');
    expect(html).toContain("It may run from 4:15 to 5:45, as the story needs.");
    expect(html).not.toContain("video-length-minutes");
    expect(html).toContain("Your brand");
    expect(html).toContain("Narrated");
    expect(html).toContain("Local voice · af_heart");
    expect(html).toContain(defaultNarrationCharacters(300).toLocaleString("en-US"));
    expect(html).toContain('aria-label="Balance"');
    expect(html).toContain("Make this video");
  });

  it("shows a length that is no quick choice as typed, its range, and an allowance that follows them (#558)", () => {
    const values = { format: "youtube", seconds: 450, brandId: "b", narration: true, dialogue: "claude", localVoice: null, budgetUsd: "", narrationCharacters: "" };
    const typed = render({ values });
    expect(typed).toMatch(/id="video-length-minutes"[^>]*value="7"/);
    expect(typed).toMatch(/id="video-length-seconds"[^>]*value="30"/);
    expect(typed).toContain(`placeholder="${defaultNarrationCharacters(450).toLocaleString("en-US")}"`);
    const ranged = render({ values: { ...values, typedRange: { atLeast: { minutes: "7", seconds: "0" }, atMost: { minutes: "10", seconds: "0" } } } });
    expect(ranged).toContain("The script is written for about 8:30, the middle of this range.");
    expect(ranged).toContain(`placeholder="${defaultNarrationCharacters(510).toLocaleString("en-US")}"`);
  });

  it("keeps a length the platform cannot have as it was, says so, and works nothing out from it (#558)", () => {
    const html = render({ values: { format: "instagram-reel", seconds: 300, brandId: "b", narration: true, dialogue: "claude", localVoice: null, budgetUsd: "", narrationCharacters: "" } });
    expect(html).toContain("5 minutes is too long. An Instagram Reel can be 15 to 90 seconds long.");
    expect(html).toMatch(/id="video-length-minutes"[^>]*aria-invalid="true"[^>]*value="5"/);
    expect(html).not.toContain("s of dialogue");
    expect(html).not.toContain("Set my own range");
  });

  it("offers no balance for a topic video, and turns narration off and says why when the voice cannot narrate", () => {
    const html = render({ footage: null, voice: voiceFor({ narration: { engine: "elevenlabs", voiceId: "v" } }, engines(false, true)) });
    expect(html).not.toContain('aria-label="Balance"');
    expect(html).toContain("Research on the web");
    expect(html).toContain("No narration");
    expect(html).toContain("not set up on this computer");
  });

  it("holds Generate for a video from footage while its footage is read, and offers to choose it when it cannot be found", () => {
    const disabled = (html: string) => /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>)[\s\S])*Make this video/.test(html);
    const loading = render({ footage: { status: "loading" } });
    expect(loading).toContain("Reading your footage");
    expect(loading).not.toContain("Research on the web");
    expect(disabled(loading)).toBe(true);
    const missing = render({ footage: { status: "missing" } });
    expect(missing).toContain("No footage chosen");
    expect(missing).toContain("Choose footage");
    expect(missing).not.toContain("Research on the web");
    expect(disabled(missing)).toBe(true);
    expect(disabled(render())).toBe(false);
  });

  it("states the most a paid voice may bill for the video, beside one narration's estimate", () => {
    const paid = voiceFor({ narration: { engine: "elevenlabs", voiceId: "v" } }, engines(true, false));
    const html = render({ voice: paid });
    expect(html).toContain(`about ${narrationEstimate(300).toLocaleString("en-US")} characters for one narration`);
    expect(html).toContain(`at most ${defaultNarrationCharacters(300).toLocaleString("en-US")} for this video, revisions included`);
    const typed = render({ voice: paid, values: { format: "youtube", seconds: 300, brandId: "b", narration: true, dialogue: "claude", budgetUsd: "", narrationCharacters: "5,000" } });
    expect(typed).toContain("at most 5,000 for this video");
  });

  it("says that pictures of the draft go to Claude for a video from footage, which is watched, and not for one about a topic (#593)", () => {
    const said = "still pictures of it and of the draft go to Claude";
    const footage = render({ footage: { status: "ready", title: "Films", films: 1, minutes: 44 } });
    expect(footage).toContain(said);
    expect(render({ footage: null })).not.toContain(said);
    // That covers the stills an effect on one thing takes (#615): whatever Claude looks at of the footage is said once.
    expect(footage).toContain("no sound does");
  });

  it("states the model spending limit the video starts with beside Generate: the Studio's, or a valid amount typed under Advanced settings", () => {
    expect(render()).toContain(`up to $${STUDIO_BUDGET_USD.toFixed(2)} counted at API prices`);
    const typed = (budgetUsd: string) => render({ values: { format: "youtube", seconds: 300, brandId: "b", narration: true, dialogue: "claude", budgetUsd, narrationCharacters: "" } });
    expect(typed("20")).toContain("up to $20.00 counted at API prices");
    expect(typed("abc")).toContain(`up to $${STUDIO_BUDGET_USD.toFixed(2)} counted at API prices`);
    // A longer video takes more calls, so it starts with more, and what is shown is what is sent (#586).
    const long = render({ values: { format: "youtube", seconds: 1_800, brandId: "b", narration: true, dialogue: "claude", budgetUsd: "", narrationCharacters: "" } });
    expect([null, 300, 600, 1_200, 1_800].map(studioBudgetUsd)).toEqual([STUDIO_BUDGET_USD, STUDIO_BUDGET_USD, 35, 70, 100]);
    expect(long).toContain(`up to $${studioBudgetUsd(1_800).toFixed(2)} counted at API prices`);
    expect(buildStartRequest(choices({ seconds: 1_800 }))).toMatchObject({ ok: true, request: { budgetUsd: studioBudgetUsd(1_800) } });
  });
});

describe("what a generated video asks of the person (#498)", () => {
  const at = "2026-12-21T00:00:00.000Z";
  const held = { state: "idle", active: false, reason: null, passes: 1, report: report([step("review-chapter")], [{ code: "editorial_open", severity: "material", message: "chapter 2 never plays the break" }]) } as unknown as AutopilotRunView;
  const render = (status: "draft" | "approved", run = held) => {
    const production = newAutopilotProduction({ id: "auto-0000000000000003", name: "Held", at, format: "youtube", instruction: "A video" });
    production.script = { ...(production.script ?? { chapters: [] }), status } as typeof production.script;
    return renderToStaticMarkup(createElement(EditorialDecision, { run, production, onApprove: async () => ({ ok: true as const }), onOpenEditor: () => {} }));
  };

  it("names what the editorial review could not fix, and offers to accept the script or edit it", () => {
    const html = render("draft");
    expect(html).toContain("The script needs your decision");
    expect(html).toContain("Chapter 2 never plays the break.");
    expect(html).toContain("Accept the script as it is");
    expect(html).toContain("Edit the script");
  });

  it("says the script was approved once it is, with the review's points as notes and nothing to decide", () => {
    const notes = { ...held, report: report([step("check-render")], [{ code: "editorial_on_your_line", severity: "material", message: "a note" }]) } as AutopilotRunView;
    const html = render("approved", notes);
    expect(html).toContain("You approved the script");
    expect(html).not.toContain("Accept the script as it is");
  });

  it("takes an approved script's findings as notes while the pass after the approval still reports them open", () => {
    const html = render("approved", { ...held, active: true } as AutopilotRunView);
    expect(html).toContain("You approved the script");
    expect(html).toContain("narration is going ahead");
    expect(html).not.toContain("needs your decision");
  });

  describe("a title on screen, which approving the script never settles", () => {
    const title = { code: "editorial_open", severity: "material" as const, sceneId: "scene-1", title: "Why evenings matter", message: "the title states a date" };
    const line = { code: "editorial_open", severity: "material" as const, lineIds: ["line-1"], message: "chapter 2 never plays the break" };

    it("is not offered for acceptance when it is the only hold, and sends the person to retitle it", () => {
      const html = render("draft", { ...held, report: report([step("review-chapter")], [title]) } as AutopilotRunView);
      expect(html).toContain("This video needs your decision");
      expect(html).toContain("approving the script does not settle it");
      expect(html).toContain("Open in the editor");
      expect(html).not.toContain("Accept the script as it is");
    });

    it("is offered beside the lines approving does settle, and is named apart from them", () => {
      const html = render("draft", { ...held, report: report([step("review-chapter")], [line, title]) } as AutopilotRunView);
      expect(html).toContain("The script needs your decision");
      expect(html).toContain("found a problem it could not fix");
      expect(html).toContain("Accept the script as it is");
      expect(html).toContain("approving the script does not settle it");
    });

    it("still needs a decision after the script is approved, while the lines' findings become notes", () => {
      const html = render("approved", { ...held, report: report([step("review-chapter")], [{ ...line, code: "editorial_on_your_line" }, title]) } as AutopilotRunView);
      expect(html).toContain("This video needs your decision");
      expect(html).toContain("The title states a date.");
      expect(html).not.toContain("nothing waits on them");
      expect(html).not.toContain("Accept the script as it is");
    });
  });

  it("shows nothing when the run asks nothing", () => {
    expect(render("draft", { ...held, report: report([step("check-render")]) } as AutopilotRunView)).toBe("");
  });
});

describe("why a video was not started, in the creator's words (#498)", () => {
  const refused = (message: string, code = "invalid_field") => startErrorMessage({ code, message, details: {} } as Parameters<typeof startErrorMessage>[0]);

  it("never shows the request's field names for refused footage or a refused brand", () => {
    for (const message of ["collectionId must name one of your source collections", "mediaIds must name transcribed media; start once each chosen media is transcribed"]) {
      const words = refused(message);
      expect(words).toContain("your footage could not be used");
      expect(words).toContain("Go back to Footage");
      expect(words).not.toMatch(/collectionId|mediaIds/);
    }
    expect(refused("brandId must name one of your brands")).toBe("The video was not started: the brand could not be found. Choose another brand.");
    const tooLarge = (films: number) => startErrorMessage({ code: "source_too_large", message: "the chosen footage is more than one research pass reads; choose fewer films", details: {} } as Parameters<typeof startErrorMessage>[0], films);
    // One film too long cannot be fixed by choosing fewer; several can.
    expect(tooLarge(1)).toContain("this footage is longer than the research for one video can read");
    expect(tooLarge(1)).not.toContain("fewer");
    expect(tooLarge(6)).toContain("the 6 videos you chose");
    expect(tooLarge(6)).toContain("choose fewer videos");
  });

  it("says a refused length in words, with the server's own range, and never the field (#558)", () => {
    expect(refused("durationSeconds must be a whole number of seconds from 30 to 1800 for this format")).toBe("The video was not started: its length has to be 30 seconds to 30 minutes. Choose another length.");
    expect(refused("durationSeconds must be a whole number of seconds from 15 to 90 for this format")).toContain("15 to 90 seconds");
    for (const message of ["durationRange must be { min, max } in whole seconds", "durationRange must be from 30 to 1800 seconds for this format"]) {
      expect(refused(message)).toContain("the shortest and longest length could not be used");
      expect(refused(message)).not.toContain("durationRange");
    }
  });

  it("keeps the server's own words for any other refusal", () => {
    expect(refused("the instruction can be at most 10,000 characters")).toBe("The production was not created: the instruction can be at most 10,000 characters");
  });
});

describe("how much footage one video's research reads (#498)", () => {
  const words = (counts: Record<string, number>) => (id: string) => counts[id] ?? 0;

  it("estimates under the research call's own limit", () => {
    expect(RESEARCH_WORDS).toBeGreaterThan(0);
    expect(RESEARCH_WORDS * 6).toBeLessThan(MAX_SOURCE_RESEARCH_CHARS);
  });

  it("opens a collection with its ready films in order, as many as research reads, and always the first", () => {
    const episode = Math.floor(RESEARCH_WORDS / 3);
    const season = words({ e1: episode, e2: episode, e3: episode, e4: episode });
    expect(defaultFootage(["e1", "e2", "e3", "e4"], season)).toEqual(["e1", "e2", "e3"]);
    expect(defaultFootage(["long", "e1"], words({ long: RESEARCH_WORDS * 2, e1: 10 }))).toEqual(["long"]);
    expect(defaultFootage(["pilot"], words({ pilot: 6_000 }))).toEqual(["pilot"]);
    expect(defaultFootage([], season)).toEqual([]);
  });

  it("says when the chosen films are likely more than research reads", () => {
    const episode = Math.floor(RESEARCH_WORDS / 3);
    const season = words({ e1: episode, e2: episode, e3: episode, e4: episode });
    expect(likelyTooLong(["e1", "e2", "e3"], season)).toBe(false);
    expect(likelyTooLong(["e1", "e2", "e3", "e4"], season)).toBe(true);
  });
});

describe("the brand's playbook on the creative direction screen (#512)", () => {
  const brand = { id: "b", name: "Second Look", updatedAt: "2026-12-23T10:00:00.000Z", playbook: { tone: "Dry", mix: { dialogueSeconds: 30, breathingSeconds: 15 }, lessons: [{ id: "l", text: "Name the person first.", at: "2026-12-23T10:00:00.000Z" }] } } as unknown as Brand;
  const plain = { id: "p", name: "Plain", updatedAt: "2026-12-23T10:00:00.000Z" } as unknown as Brand;
  const values = { format: "youtube" as const, seconds: 300, brandId: "b", narration: true, dialogue: "brand" as const, localVoice: null, budgetUsd: "", narrationCharacters: "", playbook: true };
  const render = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(DirectionSummary, { footage: { status: "ready", title: "Films", films: 1, minutes: 44 }, onChooseFootage: () => {}, values, onChange: () => {}, brands: [brand, plain], learned: [], voice: voiceFor({ narration: { engine: "elevenlabs", voiceId: "v1", voiceName: "June" } }, engines(true, true)), sending: false, error: null, onGenerate: () => {}, ...over }));

  it("starts from the brand, never from what this browser remembers over it", () => {
    const stale = { ...DEFAULT_PREFS, brandId: "b", narration: false, dialogue: "more" as const, savedAt: "2026-12-22T10:00:00.000Z" };
    expect(startingChoices(stale, brand, true)).toEqual({ narration: true, dialogue: "brand" });
    // Remembered before times were kept, or for another brand: not known to be newer than what the brand says.
    expect(startingChoices({ ...stale, savedAt: undefined }, brand, true).narration).toBe(true);
    expect(startingChoices({ ...stale, savedAt: "2026-12-24T10:00:00.000Z" }, plain, false)).toEqual({ narration: true, dialogue: "more" });
    // Narration turned off for this very brand since it last changed is the creator's last word.
    expect(startingChoices({ ...stale, savedAt: "2026-12-24T10:00:00.000Z" }, brand, true).narration).toBe(false);
    // Words about dialogue or pictures are the brand's balance too, and nobody chose numbers to put over them (#514).
    for (const playbook of [{ dialogue: "One short quote at most." }, { visuals: "Never hold a still." }]) expect(startingChoices(stale, { ...brand, playbook }, true).dialogue).toBe("brand");
    expect(startingChoices(stale, { ...brand, playbook: { tone: "Dry" } }, true).dialogue).toBe("more");
    // Without the brand's mix, what was last chosen, and never a mix that is not there.
    expect(startingChoices(stale, brand, false).dialogue).toBe("more");
    expect(startingChoices({ ...stale, dialogue: "brand" }, plain, false).dialogue).toBe("claude");
  });

  it("shows what will be applied and the voice by its name, with nothing to confirm", () => {
    const html = render();
    expect(html).toContain("Used for this video");
    expect(html).toContain("Name the person first.");
    expect(html).toContain("About 30 s of dialogue, 15 s of breathing room and 255 s of narration");
    expect(html).toContain("ElevenLabs · June");
    expect(html).toContain('href="/brands/b#playbook"');
    const off = render({ values: { ...values, playbook: false, dialogue: "claude" } });
    expect(off).toContain("Not used");
    expect(off).not.toContain("as this brand prefers");
    expect(off).toContain("As the story needs: nothing is set.");
    expect(render({ values: { ...values, brandId: "p", playbook: false, dialogue: "claude" } })).toContain("Set one up");
  });

  it("shows what the brand's videos taught where it says nothing itself, with the switch to leave it out (#531)", () => {
    const from: [string, string] = ["The lighthouse", "The harbour"];
    const learned = [{ setting: "pace", value: "faster", from }, { setting: "kinds", kind: "quote", value: "never", from }, { setting: "energy", value: "calm", from }] as const;
    const shown = (playbook: BrandPlaybook | undefined, over: Record<string, unknown> = {}) => render({ brands: [{ ...brand, playbook }], learned, ...over });
    for (const html of [shown(undefined), shown({ tone: "Dry" })]) {
      expect(html).toContain("Used for this video");
      expect(html).toContain("Motion graphics, learned from your videos");
      expect(html).toContain("Faster than designed. Never: quotes.");
      expect(html).not.toContain("None yet");
      // An energy is only offered on the Brands screen.
      expect(html).not.toContain("calm");
    }
    const own = shown({ graphics: { pace: "slower", kinds: { list: "never" } } });
    expect(own).toContain("Slower than designed. Never: lists.");
    expect(own).toContain(">Never: quotes.");
    // What the brand says itself comes first, and is something to use or not also when it is that nothing is changed.
    const none = shown({ graphics: { pace: "as-designed", kinds: { quote: "allowed" } } });
    expect(none).toContain("As designed, of any kind.");
    expect(none).toContain("Used for this video");
    expect(none).not.toContain("learned from your videos");
    expect(shown(undefined, { learned: "unread" })).toMatch(/Used for this video.*This could not be read now\./);
    expect(shown(undefined, { learned: null })).toContain("Reading what this brand’s videos teach…");
    expect(shown(undefined, { learned: learned.slice(2) })).toContain("None yet");
    expect(shown({ music: { mediaId: "media-1", name: "Tide.mp3", level: "quiet" } }, { learned: [] })).toContain("Tide.mp3, quiet.");
  });

  it("leaves the playbook out only when it was turned off", () => {
    const used = buildStartRequest(choices({ playbook: true }));
    expect(used.ok && "playbook" in used.request).toBe(false);
    const off = buildStartRequest(choices({ playbook: false }));
    expect(off.ok && off.request.playbook).toBe(false);
  });
});

describe("the balance of one video (#514)", () => {
  const brandMix = { dialogueSeconds: 40, breathingSeconds: 10 };
  const brand = { id: "b", name: "Second Look", updatedAt: "2026-12-24T10:00:00.000Z", playbook: { tone: "Dry", mix: brandMix } } as unknown as Brand;
  const values = { format: "youtube" as const, seconds: 300, brandId: "b", narration: true, dialogue: "brand", localVoice: null, budgetUsd: "", narrationCharacters: "", playbook: true };
  const render = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(createElement(DirectionSummary, { footage: { status: "ready", title: "Films", films: 1, minutes: 44 }, onChooseFootage: () => {}, values: { ...values, ...over } as never, onChange: () => {}, brands: [brand], learned: [], voice: voiceFor({}, engines(false, true)), sending: false, error: null, onGenerate: () => {} }));

  it("offers simple choices the server accepts, each with its film on screen as long as its dialogue is heard", () => {
    expect(BALANCES.map((b) => b.label)).toEqual(["Claude decides", "Mostly narration", "More from the footage"]);
    // Left to Claude no split is sent, and a brand's own numbers are left out (#622).
    expect(balanceFor("claude", null, null)).toEqual({ ok: true, mix: null });
    const left = buildStartRequest(choices({ balance: balanceFor("claude", { mix: brandMix }, null) }));
    expect(left.ok && left.request.mix).toBeNull();
    for (const { mix } of BALANCES.slice(1)) {
      expect(mixProblem(mix)).toBeNull();
      expect(mix!.pictures!.dialogue * 3).toBe(mix!.dialogueSeconds);
    }
    expect(BALANCES[1].mix).toEqual(STARTER_PLAYBOOK.mix);
  });

  it("is the brand's, a simple one or the numbers typed for it, and says what is wrong with those", () => {
    expect(balanceFor("brand", { mix: brandMix }, null)).toEqual({ ok: true, mix: brandMix });
    // A choice remembered from before these were numbers (#498) is the balance of the same name.
    expect(balanceFor("more", { mix: brandMix }, null)).toEqual({ ok: true, mix: BALANCES[2].mix });
    const own = { ...mixFormOf(STARTER_PLAYBOOK.mix), dialogueSeconds: "60" };
    expect(balanceFor("custom", { mix: brandMix }, own)).toEqual({ ok: true, mix: { ...STARTER_PLAYBOOK.mix, dialogueSeconds: 60 } });
    expect(balanceFor("custom", { mix: brandMix }, { ...own, pictures: { ...own.pictures, stills: "31" } })).toMatchObject({ ok: false, error: expect.stringContaining("101%") });
    expect(balanceFor("custom", { mix: brandMix }, mixFormOf(undefined))).toMatchObject({ ok: false });
  });

  it("is sent as numbers with a video from footage, never as words, and never with a topic video", () => {
    const words = buildStartRequest(choices());
    const built = buildStartRequest(choices({ balance: balanceFor("less", null, null) }));
    expect(built.ok && built.request).toEqual({ ...(words.ok ? words.request : {}), mix: STARTER_PLAYBOOK.mix });
    expect(buildStartRequest(choices({ balance: balanceFor("brand", { mix: brandMix }, null) }))).toMatchObject({ ok: true, request: { mix: brandMix } });
    const topic = buildStartRequest(choices({ direction: direction({ kind: "topic", presetId: "explainer" }), source: null, balance: balanceFor("less", null, null) }));
    expect(topic.ok && "mix" in topic.request).toBe(false);
    expect(buildStartRequest(choices({ balance: { ok: false, error: "the picture shares add up to 100%" } }))).toEqual({ ok: false, message: "The balance for this video: the picture shares add up to 100%." });
  });

  it("sends no numbers for a brand that describes its balance in words, unless the creator picks some", () => {
    const words = { dialogue: "One short quote at most." };
    expect(balanceFor("brand", words, null)).toEqual({ ok: true, mix: null });
    const built = buildStartRequest(choices({ balance: balanceFor("brand", words, null) }));
    expect(built.ok && "mix" in built.request).toBe(false);
    expect(balanceFor("less", words, null)).toEqual({ ok: true, mix: STARTER_PLAYBOOK.mix });
    const html = renderToStaticMarkup(createElement(BalanceRow, { choice: "brand", own: null, playbook: words, seconds: 300, onChange: () => {} }));
    expect(html).toContain("As this brand\u2019s playbook describes it. It sets no numbers.");
    expect(html).not.toContain("s of dialogue");
  });

  it("shows the balance chosen, what is on screen, and the numbers only when they are asked for", () => {
    const kept = render();
    expect(kept).toContain("About 40 s of dialogue, 10 s of breathing room and 250 s of narration, as this brand prefers.");
    expect(kept).toContain("Set my own numbers");
    expect(kept).not.toContain("What is on screen");
    const less = render({ dialogue: "less" });
    expect(less).toContain("Still frames of the film</span><span class=\"tabular-nums\">30%");
    expect(less).not.toContain('id="video-mix-dialogue-seconds"');
    const own = render({ dialogue: "custom", mix: { ...mixFormOf(STARTER_PLAYBOOK.mix), dialogueSeconds: "60" } });
    expect(own).toContain("About 60 s of dialogue, 15 s of breathing room and 225 s of narration, for this video only.");
    expect(own).toContain('id="video-mix-pictures-stills"');
    expect(own).toContain("100% in all");
    const wrong = render({ dialogue: "custom", mix: { ...mixFormOf(STARTER_PLAYBOOK.mix), pictures: { dialogue: "10", moving: "25", stills: "50", graphics: "20", other: "15" } } });
    expect(wrong).toContain("120% in all, 20% over");
    expect(wrong).toContain("Fix the numbers: the picture shares add up to 100%, and these add up to 120%.");
  });
});
