/**
 * What a production says it rests on (#342): the quoted evidence of its
 * claims, the chapters of its script, and its voice with the engine and the
 * pronunciations it is spoken with.
 */
import { describe, expect, it } from "vitest";

import { admitProduction, LIMITS } from "@/lib/video/production";
import { MIN_QUOTE_CHARS } from "@/lib/research/synthesis";
import { applyChangeSet, type ChangeSetResult } from "@/lib/video/production/changes";
import { checkNarrationDirectionEntry, isSafePronunciationText } from "@/lib/video/production/shape-narration";
import { Issues } from "@/lib/video/production/primitives";
import type { Claim, Production } from "@/types/production";
import { scriptProduction } from "./helpers/production-fixtures";

const AT = "2026-12-04T10:00:00.000Z";
const RUN = { run: { runId: "run-1", scope: null } };

function cs(doc: Production, ops: unknown[], by: "user" | "agent") {
  return { id: `cs-${by}-${doc.revision}`, baseRevision: doc.revision, at: AT, by, summary: "Test change", ops, ...(by === "user" ? {} : { runId: "run-1" }) };
}

function applied(result: ChangeSetResult): Production {
  if (result.status !== "applied") throw new Error(JSON.stringify(result, null, 1));
  expect(admitProduction(result.production).ok).toBe(true);
  return result.production;
}

function refused(result: ChangeSetResult, code: string): string[] {
  if (result.status !== "rejected") throw new Error(`expected a refusal, got ${result.status}`);
  expect(result.issues.map((i) => i.code)).toContain(code);
  return result.issues.map((i) => i.path);
}

const asPerson = (doc: Production, ops: unknown[]) => applyChangeSet(doc, cs(doc, ops, "user"));
const asAgent = (doc: Production, ops: unknown[]) => applyChangeSet(doc, cs(doc, ops, "agent"), RUN);

/** The same document with these pronunciations in its voice, a script line's delivery and a scene's voice direction. */
function withPronunciations(doc: Production, pronunciations: Record<string, string>): Production {
  const out: Production = JSON.parse(JSON.stringify(doc));
  out.voice = { ...out.voice!, defaultDirection: { ...out.voice!.defaultDirection, pronunciations } };
  out.script!.sections[0].lines[0].delivery = { rate: 0.9, pronunciations };
  out.storyboard!.scenes[0].audio.voiceDirection = { rate: 0.85, pronunciations };
  return out;
}

/** A document as one stored under the looser rule might be: words with tabs, newlines, a soft hyphen, joiners and every invisible mark. */
function withLegacyPronunciations(doc: Production): Production {
  const marks = ["\t", "\n", "\u00ad", "\u200c", "\u200d", "\u0085", "\u061c", "\u200b", "\u200e", "\u200f", "\u2028", "\u2029", "\u202e", "\u2066", "\ufeff"];
  return withPronunciations(doc, Object.fromEntries(marks.map((m) => [`Lov${m}ell`, `LUV${m}ul`])));
}

const QUOTE = "Agents alternate between planning their next step and acting on it";

/** The fixture with one claim that quotes its source, as research would leave it. */
function withEvidence(): Production {
  const doc = scriptProduction();
  const claim: Claim = { ...doc.research!.claims[0], evidence: [{ sourceId: "src-1", quote: QUOTE }] };
  return applied(asPerson(doc, [{ op: "upsertClaim", claim }]));
}

const claimOf = (doc: Production, id = "claim-1") => doc.research!.claims.find((c) => c.id === id)!;

describe("claim evidence, chapters and the voice", () => {
  it("admits evidence, chapters and a voice's engine, and round-trips them", () => {
    const doc = withEvidence();
    const withChapters = applied(asPerson(doc, [{ op: "setScriptChapters", chapters: [{ id: "ch-1", title: "Breathing", sectionIds: ["sec-1"] }] }]));
    const voiced = applied(asPerson(withChapters, [{ op: "setVoice", voice: { voiceId: "21m00Tcm4TlvDq8ikWAM", defaultDirection: { rate: 1 }, lexiconId: null, engine: "elevenlabs", model: "eleven_multilingual_v2" } }]));
    const again = admitProduction(JSON.parse(JSON.stringify(voiced)));
    if (!again.ok) throw new Error(JSON.stringify(again.issues));
    expect(again.production).toEqual(voiced);
    expect(again.production.script!.chapters).toEqual([{ id: "ch-1", title: "Breathing", sectionIds: ["sec-1"] }]);
    expect(claimOf(again.production).evidence).toEqual([{ sourceId: "src-1", quote: QUOTE }]);
    expect(again.production.voice?.engine).toBe("elevenlabs");
  });

  it("refuses evidence quoting a source the claim does not name, and malformed voices", () => {
    const doc = withEvidence();
    const stray = { ...claimOf(doc), sourceIds: ["src-1"], evidence: [{ sourceId: "src-9", quote: QUOTE }] };
    expect(refused(asPerson(doc, [{ op: "upsertClaim", claim: stray }]), "dangling_reference")).toContain("research.claims[0].evidence[0].sourceId");
    expect(admitProduction({ ...doc, voice: { ...doc.voice!, engine: "cloud" } }).ok).toBe(false);
    expect(admitProduction({ ...doc, voice: { ...doc.voice!, model: "../model" } }).ok).toBe(false);
  });

  it("refuses chapters naming unknown or repeated sections, or out of script order, with stable codes", () => {
    const base = scriptProduction();
    const twoSections = applied(asPerson(base, [{ op: "addScriptSection", section: { id: "sec-2", role: "point", lines: [] }, afterSectionId: "sec-1" }]));
    const set = (chapters: unknown) => asPerson(twoSections, [{ op: "setScriptChapters", chapters }]);
    refused(set([{ id: "ch-1", title: "One", sectionIds: ["sec-9"] }]), "dangling_reference");
    refused(set([{ id: "ch-1", title: "One", sectionIds: ["sec-1"] }, { id: "ch-2", title: "Two", sectionIds: ["sec-1"] }]), "duplicate_id");
    refused(set([{ id: "ch-1", title: "One", sectionIds: ["sec-2"] }, { id: "ch-2", title: "Two", sectionIds: ["sec-1"] }]), "inconsistent");
    // A chapter id may not reuse another entity's id.
    refused(set([{ id: "sec-1", title: "One", sectionIds: ["sec-1"] }]), "duplicate_id");
    // A chapter holds at least one section, even when others do.
    expect(refused(set([{ id: "ch-1", title: "One", sectionIds: ["sec-1"] }, { id: "ch-2", title: "Empty", sectionIds: [] }]), "invalid_value")).toContain("script.chapters[1].sectionIds");
    expect(refused(set([{ id: "ch-1", title: "Empty", sectionIds: [] }]), "invalid_value")).toContain("script.chapters[0].sectionIds");

    const ok = applied(set([{ id: "ch-1", title: "One", sectionIds: ["sec-1"] }, { id: "ch-2", title: "Two", sectionIds: ["sec-2"] }]));
    expect(ok.script!.chapters).toHaveLength(2);
    // A section may belong to no chapter; contiguity is not required.
    expect(applied(set([{ id: "ch-1", title: "Only the second", sectionIds: ["sec-2"] }])).script!.chapters).toHaveLength(1);
    expect(applied(asPerson(ok, [{ op: "setScriptChapters", chapters: [] }])).script!.chapters).toBeUndefined();
  });

  it("keeps an evidence quote between the shortest and longest the research keeps", () => {
    expect(LIMITS.text.quoteMin).toBe(MIN_QUOTE_CHARS);
    const doc = scriptProduction();
    const quoted = (quote: string) => asPerson(doc, [{ op: "upsertClaim", claim: { ...doc.research!.claims[0], evidence: [{ sourceId: "src-1", quote }] } }]);
    const short = "x".repeat(MIN_QUOTE_CHARS - 1);
    expect(refused(quoted(short), "out_of_range")).toContain("research.claims[0].evidence[0].quote");
    expect(admitProduction({ ...doc, research: { ...doc.research!, claims: [{ ...doc.research!.claims[0], evidence: [{ sourceId: "src-1", quote: short }] }] } }).ok).toBe(false);
    applied(quoted("x".repeat(MIN_QUOTE_CHARS)));
    applied(quoted("x".repeat(LIMITS.text.quote)));
    refused(quoted("x".repeat(LIMITS.text.quote + 1)), "invalid_value");
  });

  it("admits every pronunciation text it admitted before the entry rule, and refuses at entry only", () => {
    // What admission (every read of a stored document) accepts is bounded text: no control character but tab and newline.
    const legacy = withLegacyPronunciations(scriptProduction());
    expect(admitProduction(legacy).ok).toBe(true);
    // Admission still refuses what the base rule refused: a NUL, DEL or C0 control other than tab and newline, and an empty word.
    for (const bad of ["\u0000", "\u0008", "\u000b", "\u001f", "\u007f"]) {
      expect(admitProduction(withPronunciations(scriptProduction(), { [`Lov${bad}ell`]: "LUV-ul" })).ok, `U+${bad.charCodeAt(0).toString(16)}`).toBe(false);
    }
    expect(admitProduction(withPronunciations(scriptProduction(), { Lovell: "  " })).ok).toBe(false);
  });

  it("names the word an entry refuses, as written, with only the refused characters escaped (#347)", () => {
    const issues = new Issues();
    checkNarrationDirectionEntry(issues, { rate: 1, pronunciations: { "Lov\u200bell": "LUV-ul", "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645": "mi-kha-ham\u202e" } }, "voice.defaultDirection");
    const messages = issues.list.map((i) => i.message);
    expect(messages).toEqual([
      expect.stringContaining('the word "Lov\\u200bell"'),
      expect.stringContaining('the pronunciation of "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645"'),
    ]);
    for (const m of messages) expect(m).not.toMatch(/[\u200b\u202e]/u);
    // A pair of surrogates is one character, an emoji, and is kept; half a pair is refused.
    expect(isSafePronunciationText("Rocket \u{1F680}", 100)).toBe(true);
    expect(isSafePronunciationText("Rocket \ud83d", 100)).toBe(false);
  });

  it("lets a person edit a document stored with such pronunciations, but not send them in again", () => {
    const legacy = withLegacyPronunciations(scriptProduction());
    expect(applied(asPerson(legacy, [{ op: "renameProduction", name: "Renamed" }])).name).toBe("Renamed");
    expect(applied(asPerson(legacy, [{ op: "editScriptLine", lineId: "nl-2", text: "In for four, hold for four, out for four." }])).revision).toBe(legacy.revision + 1);
    // Sending the stored direction back in is an entry, whoever sends it.
    expect(refused(asPerson(legacy, [{ op: "setVoice", voice: legacy.voice }]), "invalid_op")).toContain("ops[0].voice.defaultDirection.pronunciations");
    expect(refused(asAgent(legacy, [{ op: "setVoice", voice: legacy.voice }]), "invalid_op")).toContain("ops[0].voice.defaultDirection.pronunciations");
  });

  /** The characters an entry refuses, each in the class the rule names. */
  const REFUSED_AT_ENTRY = [
    ...Array.from({ length: 0x20 }, (_, c) => String.fromCharCode(c)),
    "\u007f",
    ...Array.from({ length: 0x20 }, (_, c) => String.fromCharCode(0x80 + c)),
    "\u061c",
    "\u200b",
    "\u200e",
    "\u200f",
    "\u2028",
    "\u2029",
    ...Array.from({ length: 5 }, (_, c) => String.fromCharCode(0x202a + c)),
    ...Array.from({ length: 4 }, (_, c) => String.fromCharCode(0x2066 + c)),
    "\ufeff",
    // Invisible format characters (#347): the Mongolian vowel separator, the word joiner and invisible operators, the deprecated format controls, the interlinear annotation marks.
    "\u180e",
    ...Array.from({ length: 5 }, (_, c) => String.fromCharCode(0x2060 + c)),
    ...Array.from({ length: 6 }, (_, c) => String.fromCharCode(0x206a + c)),
    ...Array.from({ length: 3 }, (_, c) => String.fromCharCode(0xfff9 + c)),
    // Lone surrogates (#347): half of a character, which no lexicon or engine can read.
    "\ud800",
    "\udbff",
    "\udc00",
    "\udfff",
  ];
  /** Characters a script needs in a word: Persian and Indic joiners, emoji sequences, a soft hyphen. */
  const ALLOWED_AT_ENTRY = ["\u200c", "\u200d", "\u00ad"];

  it("names the characters an entry refuses and the ones a script needs", () => {
    for (const ch of REFUSED_AT_ENTRY) expect(isSafePronunciationText(`Lov${ch}ell`, 100), `U+${ch.charCodeAt(0).toString(16)}`).toBe(false);
    for (const ch of ALLOWED_AT_ENTRY) expect(isSafePronunciationText(`Lov${ch}ell`, 100), `U+${ch.charCodeAt(0).toString(16)}`).toBe(true);
    // Persian with a zero-width non-joiner, an emoji sequence joined by a zero-width joiner, and an ordinary word.
    for (const word of ["\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645", "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}", "Lovell"]) expect(isSafePronunciationText(word, 100)).toBe(true);
    expect(isSafePronunciationText("", 100)).toBe(false);
    expect(isSafePronunciationText("   ", 100)).toBe(false);
    expect(isSafePronunciationText("x".repeat(101), 100)).toBe(false);
    expect(isSafePronunciationText(7, 100)).toBe(false);
  });

  /** Each operation that brings a narration direction in, with the given pronunciations in it. */
  const ENTRIES: Array<[string, (pronunciations: Record<string, string>) => unknown[], string]> = [
    ["setVoice", (p) => [{ op: "setVoice", voice: { voiceId: "af_heart", defaultDirection: { rate: 1, pronunciations: p }, lexiconId: null } }], "voice.defaultDirection.pronunciations"],
    [
      "addScriptSection",
      (p) => [{ op: "addScriptSection", section: { id: "sec-2", role: "point", lines: [{ id: "nl-9", speaker: "narrator", text: "Breathe out.", claimIds: [], delivery: { rate: 1, pronunciations: p } }] }, afterSectionId: "sec-1" }],
      "section.lines[0].delivery.pronunciations",
    ],
    ["insertScriptLine", (p) => [{ op: "insertScriptLine", sectionId: "sec-1", afterLineId: null, line: { id: "nl-9", speaker: "narrator", text: "Breathe out.", claimIds: [], delivery: { rate: 1, pronunciations: p } } }], "line.delivery.pronunciations"],
    ["editScriptLine", (p) => [{ op: "editScriptLine", lineId: "nl-1", delivery: { rate: 1, pronunciations: p } }], "delivery.pronunciations"],
    [
      "addScene",
      (p) => [
        {
          op: "addScene",
          afterSceneId: "scene-b1",
          scene: { id: "scene-b2", title: "Call to action", purpose: "cta", scriptLineIds: [], durationTargetMs: { min: 1_000, max: 3_000 }, visual: { mode: "title-card", description: "Follow for part two", layers: [] }, audio: { sfx: [], voiceDirection: { rate: 1, pronunciations: p } }, captions: { emphasisWordIds: [] }, slots: [], frames: [] },
        },
      ],
      "scene.audio.voiceDirection.pronunciations",
    ],
    ["editScene", (p) => [{ op: "editScene", sceneId: "scene-b1", patch: { audio: { sfx: [], voiceDirection: { rate: 1, pronunciations: p } } } }], "patch.audio.voiceDirection.pronunciations"],
  ];

  for (const [name, build, where] of ENTRIES) {
    it(`${name} refuses a pronunciation word or respelling the entry rule names, with its index and path, and accepts the joiners`, () => {
      const doc = scriptProduction();
      const send = (pronunciations: Record<string, string>, by = asPerson) => by(doc, build(pronunciations));
      applied(send({ Lovell: "LUV-ul" }));
      for (const ch of ALLOWED_AT_ENTRY) applied(send({ [`Lov${ch}ell`]: `LUV${ch}ul` }));

      const refusal = (pronunciations: Record<string, string>, by = asPerson) => {
        const result = send(pronunciations, by);
        if (result.status !== "rejected") throw new Error(`expected a refusal, got ${result.status}`);
        expect(result.stage).toBe("change_set");
        return result.issues;
      };
      // The whole set on the voice, a tab, a newline, a bidirectional override and a zero-width space on every other operation.
      const sample = name === "setVoice" ? REFUSED_AT_ENTRY : ["\t", "\n", "\u202e", "\u200b", "\u0085"];
      for (const ch of sample) {
        for (const pronunciations of [{ [`Lov${ch}ell`]: "LUV-ul" }, { Lovell: `LUV${ch}ul` }]) {
          const issues = refusal(pronunciations);
          expect(issues, `U+${ch.charCodeAt(0).toString(16)}`).toEqual([expect.objectContaining({ opIndex: 0, code: "invalid_op", path: `ops[0].${where}` })]);
        }
      }
      // An agent is held to the same rule.
      expect(refusal({ "Lov\tell": "LUV-ul" }, asAgent)).toHaveLength(1);
    });
  }

  it("are script-wide: an agent scoped to one section may add to it but never retitle or regroup chapters", () => {
    const base = applied(asPerson(scriptProduction(), [{ op: "setScriptChapters", chapters: [{ id: "ch-1", title: "Breathing", sectionIds: ["sec-1"] }] }]));
    const scoped = { run: { runId: "run-1", scope: [{ kind: "script-section" as const, sectionId: "sec-1" }] } };
    // An approved scene's lines need the scene named too, so the allowed change is a new line no scene shows yet.
    const added = { id: "nl-new", speaker: "narrator", text: "Breathe in for four counts.", claimIds: [] };
    expect(applyChangeSet(base, cs(base, [{ op: "insertScriptLine", sectionId: "sec-1", afterLineId: null, line: added }], "agent"), scoped).status).toBe("applied");
    const retitled = applyChangeSet(base, cs(base, [{ op: "setScriptChapters", chapters: [{ id: "ch-1", title: "Something else", sectionIds: ["sec-1"] }] }], "agent"), scoped);
    expect(retitled.status).toBe("rejected");
    if (retitled.status === "rejected") expect(retitled.issues.map((i) => i.code)).toContain("out_of_scope");
  });
});

describe("a claim of a person's own", () => {
  it("lets only a person mark a claim as their own assertion, so an agent cannot pass one of its own off as theirs", () => {
    const doc = withEvidence();
    const own = { id: "claim-own", text: "My own fact", sourceIds: [], status: "user-asserted", sensitive: false };
    // A person may; it is theirs.
    expect(asPerson(doc, [{ op: "upsertClaim", claim: own }]).status).toBe("applied");
    // An agent may not, whether the claim is new or an existing claim of the research made over.
    expect(refused(asAgent(doc, [{ op: "upsertClaim", claim: own }]), "forbidden")).toContain("ops[0].claim.status");
    const existing = claimOf(doc);
    expect(refused(asAgent(doc, [{ op: "upsertClaim", claim: { ...existing, status: "user-asserted", evidence: undefined } }]), "forbidden")).toContain("ops[0].claim.status");
    // An agent's ordinary claims are unaffected.
    const ordinary = { ...own, id: "claim-ordinary", status: "unsupported" };
    expect(asAgent(doc, [{ op: "upsertClaim", claim: ordinary }]).status).toBe("applied");
  });
});
