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
