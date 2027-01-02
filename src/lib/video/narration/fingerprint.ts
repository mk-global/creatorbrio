/** What a take of narration is known by: the digest of everything it was made from, so the same words in the same voice are never made, or paid, twice. */
import { createHash } from "node:crypto";
import { canonicalJson } from "@/lib/video/production/canonical-json";

export const sha256 = (text: string): string => createHash("sha256").update(text, "utf-8").digest("hex");

/** The digest of a value's canonical JSON. */
export const digest = (value: unknown): string => sha256(canonicalJson(value));

export interface FingerprintInput {
  kind: string;
  unit: string;
  inputs: Record<string, unknown>;
}

/** The step fingerprint and each input's digest, for the report's "what changed". */
export function fingerprint({ kind, unit, inputs }: FingerprintInput): { fingerprint: string; inputs: Record<string, string> } {
  const digests: Record<string, string> = {};
  for (const [name, value] of Object.entries(inputs)) digests[name] = digest(value);
  return { fingerprint: digest({ kind, unit, inputs: digests }), inputs: digests };
}
