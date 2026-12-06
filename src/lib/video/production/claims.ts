/**
 * What a claim's verification was about, and whether it still is (#342,
 * under #274).
 *
 * A verifier judges one claim against its cited passages. Its verdict is
 * current only while the claim still holds exactly what was judged: the same
 * text, sources and evidence, citing sources with the same text. That is
 * decided from content alone, so a verdict left over from other content, by a
 * hand edit, an undo, a restore or a lost step ledger, never counts.
 */
import { createHash } from "node:crypto";

import type { Claim, Production } from "@/types/production";
import { canonicalJson } from "./changes/realization";

/** The content a verdict on this claim is about: its text, sources, evidence and the text hashes of those sources. */
export function claimBasis(doc: Pick<Production, "research">, claim: Pick<Claim, "text" | "sourceIds" | "evidence">): string {
  const blobs = new Map((doc.research?.sources ?? []).map((s) => [s.id, s.blob]));
  const content = {
    text: claim.text,
    sourceIds: claim.sourceIds,
    evidence: claim.evidence ?? [],
    sourceText: claim.sourceIds.map((id) => blobs.get(id) ?? null),
  };
  return createHash("sha256").update(canonicalJson(content)).digest("hex");
}

/** Whether two versions of a claim hold the same content a verdict is about. */
export function sameClaimContent(a: Pick<Claim, "text" | "sourceIds" | "evidence">, b: Pick<Claim, "text" | "sourceIds" | "evidence">): boolean {
  return canonicalJson({ t: a.text, s: a.sourceIds, e: a.evidence ?? [] }) === canonicalJson({ t: b.text, s: b.sourceIds, e: b.evidence ?? [] });
}

/** The claim's verification, when it describes the claim as it is now; otherwise null. */
export function currentVerification(doc: Pick<Production, "research">, claim: Claim): Claim["verification"] | null {
  const v = claim.verification;
  return v && v.basis === claimBasis(doc, claim) ? v : null;
}

/**
 * Whether automatic production verifies this claim. A person's own
 * assertion (`user-asserted`, with no cited passage) is their call and is
 * never judged; every other claim is.
 */
export function needsVerification(claim: Claim): boolean {
  return !(claim.status === "user-asserted" && (claim.evidence?.length ?? 0) === 0);
}

/**
 * Why a claim may be narrated (#345): the person's own assertion, or a verdict
 * that describes the claim as it is now and says `supported`. Null when it may
 * not be: no verdict, a stale one, or any other verdict.
 */
export function narratableBasis(doc: Pick<Production, "research">, claim: Claim): "assessed" | "person" | null {
  if (!needsVerification(claim)) return "person";
  return currentVerification(doc, claim)?.verdict === "supported" ? "assessed" : null;
}

/** The claims that may be narrated now, by id. */
export function narratableClaimIds(doc: Pick<Production, "research">): Set<string> {
  return new Set((doc.research?.claims ?? []).filter((claim) => narratableBasis(doc, claim) !== null).map((claim) => claim.id));
}

/**
 * Whether a line may be narrated: every claim it cites is narratable now. The
 * one rule for it, which the pass, the captions and the compiler (so no
 * preview, render or export, whatever state a run is in) all ask. A caller
 * asking about many lines passes the ids it already computed.
 */
export function lineNarratable(doc: Pick<Production, "research">, claimIds: readonly string[], ok: ReadonlySet<string> = narratableClaimIds(doc)): boolean {
  return claimIds.every((id) => ok.has(id));
}

/**
 * Why a claim holds the lines that cite it (#357): no verdict describes it as
 * it is now (`not_assessed`: none, or one about other content), or the one
 * that does is not `supported` (`not_supported`).
 */
export type HeldClaimReason = "not_assessed" | "not_supported";

/** A script line held from narration, with the claims it cites that hold it, in the order it cites them, and why. */
export interface HeldLine {
  lineId: string;
  claims: Array<{ claimId: string; reason: HeldClaimReason }>;
}

/**
 * The script lines held from narration now, in script order: those
 * `lineNarratable` refuses, which the compiler leaves out of every caption,
 * preview, render and export, each with the claims that hold it (#356, #357).
 * Decided from the document alone, so the Studio's Outline marks exactly these
 * whatever state a run is in, or with no run at all.
 */
export function heldLines(doc: Pick<Production, "research" | "script">): HeldLine[] {
  const ok = narratableClaimIds(doc);
  const claims = new Map((doc.research?.claims ?? []).map((c) => [c.id, c]));
  const reason = (id: string): HeldClaimReason => {
    const claim = claims.get(id);
    return claim && currentVerification(doc, claim) ? "not_supported" : "not_assessed";
  };
  return (doc.script?.sections ?? [])
    .flatMap((s) => s.lines)
    .filter((l) => !lineNarratable(doc, l.claimIds, ok))
    .map((l) => ({ lineId: l.id, claims: [...new Set(l.claimIds)].filter((id) => !ok.has(id)).map((claimId) => ({ claimId, reason: reason(claimId) })) }));
}

/** The ids of `heldLines`, in script order (#356). */
export function heldLineIds(doc: Pick<Production, "research" | "script">): string[] {
  return heldLines(doc).map((l) => l.lineId);
}
