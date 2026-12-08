/**
 * What automatic production knows about each script line (#345, under #274):
 * for a line it wrote, the line and what the claims it cites said when it was
 * written; for a line it did not write (a person's own words, or one nothing
 * recorded), what it last looked at. Pure; the pass reads the step ledger,
 * asks `judgeLine` what a line needs and writes what is to be remembered.
 *
 * - A line is the one automatic production wrote when its text and claims are
 *   what the newest record of that line id holds and that record is one of
 *   automatic production's (a script, revision or editorial repair), or a note
 *   that the journal found automatic production made the line so (`auto`). It
 *   is revised when what its claims say, or whether each may be narrated,
 *   differs from what the record it matches holds (#372).
 * - Any other line with claims is the person's. It is never rewritten. A claim
 *   it cites changing is reported once as a finding that stays until the
 *   person edits the line, and the pass remembers the line as it was then, so
 *   an edit made after the finding settles it and the same claim content is
 *   never reported for that line again. A line first seen with no record is
 *   remembered as it is, so a later change to its claims is reported too. A
 *   change of the claims the line links to is the person's edit of it, never
 *   a claim that changed under it; but a claim it cites before and after
 *   that change whose content changed since is reported just as after an edit
 *   of the line's words, from what each claim said (`bases`, kept with every
 *   memory, #356).
 * - Before it judges the lines, the pass settles each line whose text and
 *   claims some record of automatic production holds (`attributeLines` in
 *   the pass, #372). One that differs from the newest record of its id came
 *   back to earlier words: it is automatic production's again (`auto`) only
 *   when the production's journal says automatic production made it so, as
 *   an undo of a person's edit does, and the person's (`mine`) otherwise,
 *   when a person or an agent made it so (a rewrite, or **Make this line
 *   mine**, which clears its claims) or when the journal no longer reaches
 *   back that far: the lesser harm is leaving automatic production's line
 *   alone. One that is what the newest record holds is automatic
 *   production's, unless the journal says a person or an agent made it so.
 *   Either note is durable, so the answer outlives the journal. The journal
 *   is read only as far as the store keeps it: at least the newest 64
 *   generations. So an undo or a restore that brings back automatic
 *   production's own line is its line only while a pass sees it within those
 *   generations; one first seen later is the person's.
 */
import { digest } from "./fingerprint";
import type { StepRecord } from "./types";

/** The claims a line links to, as one digest: what changes when a person adds, removes or swaps a link, whatever the claims say. */
export const linksDigest = (claimIds: readonly string[]): string => digest([...claimIds]);

/** What each claim a line cites says (its content basis, null when it is missing), by claim id. */
export type ClaimBases = ReadonlyMap<string, string | null>;

/** What the claims a line cites say, as one digest, from what each says: what changes when any of them is corrected. */
export const citesOf = (claimIds: readonly string[], bases: ClaimBases): string => digest(claimIds.map((id) => bases.get(id) ?? null));

/** One thing remembered about a line, from a script, revision or editorial repair record (`written`) or a `line-seen` record (`seen`). */
export interface LineMemory {
  origin: "written" | "seen";
  /** The digest of the line's text and claim links. */
  line: string;
  /** The digest of what the claims it cites said. */
  cites: string;
  /** The digest of the claims it links to (`linksDigest`); null for a record made before it was kept. */
  links: string | null;
  /** What each claim it cites said; null for a record made before it was kept (#356). */
  bases: ClaimBases | null;
  /** The digest of whether each of them could be narrated; null for a seen line, which is never revised. */
  ok: string | null;
  /** Whether the pass reported a change under this line when it remembered it, so an edit since settles it. */
  noticed: boolean;
  /** A seen line noted as the person's (`mine`), or as automatic production's own line brought back (`auto`), from the journal or its absence (#372). */
  mine: boolean;
  auto: boolean;
  at: string;
}

/** The records that carry a line's memory: the three writers of lines, and the pass's own note of a line it did not write. */
const KINDS = new Set<StepRecord["kind"]>(["script", "revise-line", "repair-chapter", "line-seen"]);

/** The step kinds that write script lines, whose records keep what they wrote. */
export const LINE_WRITERS: ReadonlySet<StepRecord["kind"]> = new Set(["script", "revise-line", "repair-chapter"]);

/** The memories in the ledger's succeeded records, by line id, oldest first. */
export function lineMemories(records: readonly StepRecord[]): Map<string, LineMemory[]> {
  const out = new Map<string, LineMemory[]>();
  for (const record of records) {
    if (record.status !== "succeeded" || !KINDS.has(record.kind)) continue;
    for (const [key, line] of Object.entries(record.outputs)) {
      if (!key.startsWith("line:")) continue;
      const id = key.slice("line:".length);
      const cites = record.outputs[`cites:${id}`];
      if (!cites) continue;
      const memory: LineMemory = { origin: record.kind === "line-seen" ? "seen" : "written", line, cites, links: record.outputs[`links:${id}`] ?? null, bases: parseBases(record.outputs[`bases:${id}`]), ok: record.outputs[`ok:${id}`] ?? null, noticed: record.outputs[`noticed:${id}`] === "1", mine: record.kind === "line-seen" && record.outputs[`mine:${id}`] === "1", auto: record.kind === "line-seen" && record.outputs[`auto:${id}`] === "1", at: record.at };
      out.set(id, [...(out.get(id) ?? []), memory]);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.at.localeCompare(b.at));
  return out;
}

/** A line's `bases:` output as `memoryOutputs` writes it (its claims' ids and bases in link order), or null when it is absent or damaged. */
function parseBases(value: string | undefined): ClaimBases | null {
  if (value === undefined) return null;
  try {
    const pairs: unknown = JSON.parse(value);
    const valid = Array.isArray(pairs) && pairs.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === "string" && (typeof p[1] === "string" || p[1] === null));
    return valid ? new Map(pairs as [string, string | null][]) : null;
  } catch {
    return null;
  }
}

/** The record outputs that say a line was written, or looked at (`kind: "line-seen"`), with these digests. */
export function memoryOutputs(id: string, memory: { line: string; cites: string; links: string; bases: ClaimBases | null; ok: string | null; noticed?: boolean; mine?: boolean; auto?: boolean }): Record<string, string> {
  return { [`line:${id}`]: memory.line, [`cites:${id}`]: memory.cites, [`links:${id}`]: memory.links, ...(memory.bases !== null ? { [`bases:${id}`]: JSON.stringify([...memory.bases]) } : {}), ...(memory.ok !== null ? { [`ok:${id}`]: memory.ok } : {}), ...(memory.noticed ? { [`noticed:${id}`]: "1" } : {}), ...(memory.mine ? { [`mine:${id}`]: "1" } : {}), ...(memory.auto ? { [`auto:${id}`]: "1" } : {}) };
}

export interface LineNow {
  line: string;
  /** `citesOf` the claims the line links to, from `bases`. */
  cites: string;
  /** `linksDigest` of the claims the line links to. */
  links: string;
  /** The claims the line links to, in order. */
  claimIds: readonly string[];
  /** What each of them says now. */
  bases: ClaimBases;
  ok: string;
  /** Whether the line cites any claim. */
  cited: boolean;
}

export type LineJudgement =
  /** Nothing to do. */
  | { act: "none" }
  /** Automatic production wrote this line and the claims under it changed: revise it. */
  | { act: "revise" }
  /** A person's line whose claims changed since the pass last looked: report it; remember the line as it is now, with its claims as they were, unless that is already remembered. */
  | { act: "notice"; remember: { cites: string; bases: ClaimBases | null; noticed: true } | null }
  /** Remember the line as it is, without a finding. */
  | { act: "remember"; remember: { cites: string; bases: ClaimBases; noticed: false } };

const newest = (memories: readonly LineMemory[], where: (m: LineMemory) => boolean): LineMemory | undefined => {
  for (let i = memories.length - 1; i >= 0; i--) if (where(memories[i])) return memories[i];
  return undefined;
};

/**
 * The record of automatic production this line is, or undefined: the newest record of the line's id holds exactly it and
 * is automatic production's, or a note that the journal found automatic production brought it back (`auto`), which
 * stands for the newest of its records holding the line (#372). A line the newest record does not hold is not
 * automatic production's, whatever an older record holds, until the pass settles it (`attributeLines`).
 */
function writtenAs(memories: readonly LineMemory[], line: string): LineMemory | undefined {
  const last = memories.at(-1);
  if (!last || last.line !== line || last.mine) return undefined;
  if (last.origin === "written") return last;
  return last.auto ? newest(memories, (m) => m.origin === "written" && m.line === line) : undefined;
}

/**
 * Whether the line as it stands now (its digest) is one automatic production wrote: the newest record of its id is a
 * script, revision or repair record holding exactly it, or a note that automatic production brought it back (#372). The
 * only lines an editorial repair may change; every other line is a person's.
 */
export function isWrittenLine(memories: readonly LineMemory[], line: string): boolean {
  return writtenAs(memories, line) !== undefined;
}

/**
 * What the pass must settle about a line from the journal before judging it (#372), or null when nothing: `newest` when
 * the newest record of its id is automatic production's and holds exactly it (a person or an agent may have made it so
 * again), `older` when only an older record of automatic production holds it (earlier words brought back, by whom the
 * journal says). A line the newest record holds as the person's, or that no record of automatic production holds, is
 * settled already.
 */
export function lineToAttribute(memories: readonly LineMemory[], line: string): "newest" | "older" | null {
  if (!memories.some((m) => m.origin === "written" && m.line === line)) return null;
  const last = memories.at(-1)!;
  if (last.line === line) return last.origin === "written" || last.auto ? "newest" : null;
  return "older";
}

/** What a line needs, from what is remembered about it (oldest first) and what it and its claims are now. */
export function judgeLine(memories: readonly LineMemory[], now: LineNow): LineJudgement {
  const written = writtenAs(memories, now.line);
  if (written) return written.cites === now.cites && (written.ok === null || written.ok === now.ok) ? { act: "none" } : { act: "revise" };
  // Not a line automatic production wrote, as it stands: the person's, or one nothing recorded.
  if (!now.cited) return { act: "none" };
  const seen = newest(memories, (m) => m.origin === "seen" && m.line === now.line);
  if (seen) {
    if (seen.cites === now.cites) return { act: "none" };
    return { act: "notice", remember: seen.noticed ? null : { cites: seen.cites, bases: seen.bases, noticed: true } };
  }
  const settled = { act: "remember", remember: { cites: now.cites, bases: now.bases, noticed: false } } as const;
  const previous = memories.at(-1);
  if (!previous) return settled;
  // The person edited the line after the pass reported a change under it: settled for the claims as they are.
  if (previous.origin === "seen" && previous.noticed) return settled;
  // The person changed which claims the line links to: that is their edit of the line, settled for the claims it now links to as they are, not a claim that changed under it.
  // A claim it cites before and after whose content changed since is reported as for an edit of its words (#356), remembering what that claim said.
  if (previous.links !== null && previous.links !== now.links) {
    const before = previous.bases;
    if (before === null || !now.claimIds.some((id) => before.has(id) && before.get(id) !== now.bases.get(id))) return settled;
    const was: ClaimBases = new Map(now.claimIds.map((id) => [id, (before.has(id) ? before.get(id) : now.bases.get(id)) ?? null]));
    return { act: "notice", remember: { cites: citesOf(now.claimIds, was), bases: was, noticed: true } };
  }
  if (previous.cites !== now.cites) return { act: "notice", remember: { cites: previous.cites, bases: previous.bases, noticed: true } };
  return settled;
}
