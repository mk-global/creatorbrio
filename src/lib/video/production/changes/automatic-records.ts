/**
 * The records only automatic production writes, found in a whole document
 * (#342, under #274).
 *
 * Through a change set the engine already refuses them from anyone but the
 * `system` actor (`SYSTEM_ONLY` and the `advance` checks in `engine.ts`). A
 * whole document has no actor, so the route that admits one as a person sends
 * it must refuse these itself: a claim's verdict names a `basis` that is a
 * plain content hash anyone can compute, and an automatic advance is only
 * ever believed because the engine stamped it. Neither may arrive inside a
 * document a person made up.
 *
 * Automatic production creates its productions in process, through the store
 * and never through that route (`startAutopilot`), and its own commits and
 * every restore go through the engine, so this is deliberately not part of
 * admission, which must keep admitting what those wrote.
 *
 * The input is untrusted and unvalidated: this reads it defensively and says
 * nothing about anything else wrong with it, which admission reports.
 */
import { at, has, isPlainObject, MAX_REPORTED_ISSUES } from "../primitives";
import type { ChangeIssue } from "./types";

/** The paths in `input` that carry a record only automatic production writes, as refusals. */
export function automaticRecordIssues(input: unknown): ChangeIssue[] {
  if (!isPlainObject(input)) return [];
  const issues: ChangeIssue[] = [];
  const refuse = (path: string, what: string): void => {
    if (issues.length < MAX_REPORTED_ISSUES) issues.push({ opIndex: null, path, code: "forbidden", message: `${what} is recorded only by automatic production` });
  };

  if (has(input, "stageAdvance")) refuse("stageAdvance", "an automatic advance");

  const scenes = isPlainObject(input.storyboard) ? input.storyboard.scenes : undefined;
  if (Array.isArray(scenes)) {
    scenes.forEach((scene, i) => {
      if (isPlainObject(scene) && has(scene, "advance")) refuse(at(at(at("storyboard", "scenes"), i), "advance"), "an automatic advance");
    });
  }

  const claims = isPlainObject(input.research) ? input.research.claims : undefined;
  if (Array.isArray(claims)) {
    claims.forEach((claim, i) => {
      if (isPlainObject(claim) && has(claim, "verification")) refuse(at(at(at("research", "claims"), i), "verification"), "a claim's verdict");
    });
  }
  return issues;
}
