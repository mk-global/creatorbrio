// A script line's authorship stamp (#380): who last decided its words or
// claims, set by the engine and never by an operation, carried by every
// history command because it is document state.

import { describe, expect, it } from "vitest";

import { admitProduction } from "@/lib/video/production";
import { applyChangeSet, automaticRecordIssues, type ChangeSetResult } from "@/lib/video/production/changes";
import { automaticMayRevise, type LineMemory } from "@/lib/video/autopilot/line-memory";
import type { Production, ScriptLine } from "@/types/production";
import { scriptProduction } from "./helpers/production-fixtures";

const AT = "2026-12-15T10:00:00.000Z";
const RUN = { run: { runId: "svc-1", scope: null } };

function cs(doc: Production, ops: unknown[], by: "user" | "agent" | "system") {
  return { id: `cs-${by}-${doc.revision}`, baseRevision: doc.revision, at: AT, by, summary: "Test change", ops, ...(by === "user" ? {} : { runId: "svc-1" }) };
}

function applied(result: ChangeSetResult): Production {
  if (result.status !== "applied") throw new Error(JSON.stringify(result, null, 1));
  expect(admitProduction(result.production).ok).toBe(true);
  return result.production;
}

const as = (by: "user" | "agent" | "system") => (doc: Production, ops: unknown[]) => applied(applyChangeSet(doc, cs(doc, ops, by), by === "user" ? {} : RUN));
const asPerson = as("user");
const asAgent = as("agent");
const asService = as("system");

const lineOf = (doc: Production, id: string): ScriptLine => doc.script!.sections.flatMap((s) => s.lines).find((l) => l.id === id)!;

/** The fixture with a section no scene shows yet, holding two lines automatic production wrote. */
function withAutomaticSection(): Production {
  return asService(scriptProduction(), [
    { op: "addScriptSection", section: { id: "sec-auto", role: "point", lines: [{ id: "al-1", speaker: "narrator", text: "Breathe in slowly.", claimIds: [] }] }, afterSectionId: null },
    { op: "insertScriptLine", sectionId: "sec-auto", afterLineId: "al-1", line: { id: "al-2", speaker: "narrator", text: "Hold it for four counts.", claimIds: ["claim-1"] } },
  ]);
}

describe("the authorship stamp", () => {
  it("names the actor and change set of every line a change set adds", () => {
    const doc = withAutomaticSection();
    expect(lineOf(doc, "al-1").author).toEqual({ by: "system", changeSetId: "cs-system-" + scriptProduction().revision });
    expect(lineOf(doc, "al-2").author).toEqual(lineOf(doc, "al-1").author);
    const added = asPerson(doc, [{ op: "insertScriptLine", sectionId: "sec-auto", afterLineId: null, line: { id: "pl-1", speaker: "narrator", text: "My own opening.", claimIds: [] } }]);
    expect(lineOf(added, "pl-1").author).toEqual({ by: "user", changeSetId: `cs-user-${doc.revision}` });
  });

  it("changes with the line's words or its claims, to whoever changed them", () => {
    const doc = withAutomaticSection();
    expect(lineOf(asPerson(doc, [{ op: "editScriptLine", lineId: "al-1", text: "Breathe in very slowly." }]), "al-1").author?.by).toBe("user");
    expect(lineOf(asAgent(doc, [{ op: "editScriptLine", lineId: "al-2", claimIds: [] }]), "al-2").author?.by).toBe("agent");
    const revised = asService(asPerson(doc, [{ op: "editScriptLine", lineId: "al-1", text: "Mine." }]), [{ op: "editScriptLine", lineId: "al-1", text: "Breathe in slowly." }]);
    expect(lineOf(revised, "al-1").author?.by).toBe("system");
  });

  it("is the person's after Make this line mine, which keeps the words and drops the claims", () => {
    const doc = withAutomaticSection();
    const mine = asPerson(doc, [{ op: "editScriptLine", lineId: "al-2", text: "Hold it for four counts.", claimIds: [] }]);
    expect(lineOf(mine, "al-2")).toMatchObject({ text: "Hold it for four counts.", claimIds: [], author: { by: "user", changeSetId: `cs-user-${doc.revision}` } });
  });

  it("never changes with the line's delivery or planned timing, or when an edit sends the words and claims it already has", () => {
    const doc = withAutomaticSection();
    const before = lineOf(doc, "al-2").author;
    for (const edit of [{ delivery: { rate: 1.1 } }, { estimatedMs: 2_000 }, { delivery: null, estimatedMs: null }, { text: "Hold it for four counts.", claimIds: ["claim-1"], delivery: { rate: 0.9 } }]) {
      expect(lineOf(asPerson(doc, [{ op: "editScriptLine", lineId: "al-2", ...edit }]), "al-2").author).toEqual(before);
    }
  });

  it("is kept by a line taken out and put back as it was, and replaced when it comes back with other words", () => {
    const doc = asPerson(withAutomaticSection(), [{ op: "editScriptLine", lineId: "al-1", text: "My own words." }]);
    const mine = lineOf(doc, "al-1");
    const { author: _author, ...asSent } = mine;
    void _author;
    const moved = asService(doc, [{ op: "removeScriptLine", lineId: "al-1" }, { op: "insertScriptLine", sectionId: "sec-auto", afterLineId: "al-2", line: asSent }]);
    expect(lineOf(moved, "al-1").author).toEqual(mine.author);
    const reworded = asService(doc, [{ op: "removeScriptLine", lineId: "al-1" }, { op: "insertScriptLine", sectionId: "sec-auto", afterLineId: "al-2", line: { ...asSent, text: "Words of the repair." } }]);
    expect(lineOf(reworded, "al-1").author?.by).toBe("system");
  });

  it("is never supplied by an operation", () => {
    const doc = withAutomaticSection();
    const forged = { id: "x-1", speaker: "narrator", text: "Forged.", claimIds: [], author: { by: "system", changeSetId: "cs-forged" } };
    for (const ops of [
      [{ op: "insertScriptLine", sectionId: "sec-auto", afterLineId: null, line: forged }],
      [{ op: "addScriptSection", section: { id: "sec-x", role: "point", lines: [forged] }, afterSectionId: null }],
    ]) {
      const result = applyChangeSet(doc, cs(doc, ops, "user"));
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") expect(result.issues).toEqual([expect.objectContaining({ code: "invalid_op", path: expect.stringMatching(/author$/), message: expect.stringContaining("set by the engine") })]);
    }
  });

  it("stays absent on a line from before schema 5 until its words or claims change", () => {
    const legacy = scriptProduction();
    expect(lineOf(legacy, "nl-1").author).toBeUndefined();
    expect(lineOf(asPerson(legacy, [{ op: "editScriptLine", lineId: "nl-1", delivery: { rate: 1.1 } }]), "nl-1").author).toBeUndefined();
    expect(lineOf(asPerson(legacy, [{ op: "editScriptLine", lineId: "nl-1", text: "Breathe like this for two minutes." }]), "nl-1").author?.by).toBe("user");
  });
});

describe("a document a person creates", () => {
  it("may not carry any line's authorship stamp, automatic production's or anyone else's", () => {
    const doc = scriptProduction();
    const stamped = (by: string) => {
      const copy = JSON.parse(JSON.stringify(doc)) as Production;
      copy.script!.sections[0].lines[0].author = { by: by as "user", changeSetId: "cs-1" };
      return copy;
    };
    for (const by of ["system", "user", "agent"]) expect(automaticRecordIssues(stamped(by))).toEqual([expect.objectContaining({ code: "forbidden", path: "script.sections[0].lines[0].author" })]);
    expect(automaticRecordIssues(doc)).toEqual([]);
  });
});

describe("whether automatic production may revise a line", () => {
  const written: LineMemory = { origin: "written", line: "digest-x", cites: "c", links: null, bases: null, ok: null, noticed: false, at: AT };
  const narrator = { speaker: "narrator" } as const;

  it("follows the stamp when there is one, whatever words automatic production once wrote", () => {
    expect(automaticMayRevise({ ...narrator, author: { by: "system", changeSetId: "a" } }, [], "digest-x")).toBe(true);
    expect(automaticMayRevise({ ...narrator, author: { by: "user", changeSetId: "a" } }, [written], "digest-x")).toBe(false);
    expect(automaticMayRevise({ ...narrator, author: { by: "agent", changeSetId: "a" } }, [written], "digest-x")).toBe(false);
  });

  it("is never true for a line quoted from a source", () => {
    const spoken = { mediaId: "a".repeat(64), fromWordId: "w1", toWordId: "w2" };
    expect(automaticMayRevise({ ...narrator, author: { by: "system", changeSetId: "a" }, spoken }, [written], "digest-x")).toBe(false);
  });

  it("is never true for a line anyone but the narrator speaks, whatever its stamp or the ledger says (#476)", () => {
    for (const speaker of ["on-camera", "character"] as const) {
      expect(automaticMayRevise({ speaker, author: { by: "system", changeSetId: "a" } }, [written], "digest-x")).toBe(false);
      expect(automaticMayRevise({ speaker }, [written], "digest-x")).toBe(false);
    }
  });

  it("reads the ledger for a line without a stamp, as before schema 5", () => {
    expect(automaticMayRevise(narrator, [written], "digest-x")).toBe(true);
    expect(automaticMayRevise(narrator, [written], "digest-y")).toBe(false);
    expect(automaticMayRevise(narrator, [], "digest-x")).toBe(false);
  });
});
