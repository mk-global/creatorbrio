/**
 * The words sent for every video made before the new rules of story (#601). A
 * run without the mark is asked exactly what it always was: its prompts are
 * what its stored answers were bought with, and a changed word would buy them
 * again and change how a finished video reads. Edit a prompt through the
 * marked variant beside it, never here.
 */
import { describe, expect, it } from "vitest";
import * as editorial from "@/lib/video/autopilot/editorial";
import * as repair from "@/lib/video/autopilot/editorial-repair";
import { sha256 } from "@/lib/video/autopilot/fingerprint";
import * as research from "@/lib/video/autopilot/source-research";
import * as script from "@/lib/video/autopilot/source-script";
import * as story from "@/lib/video/autopilot/story-review";
import * as treatment from "@/lib/video/autopilot/treatment";

const seen = [{ label: "V1" }] as never;
const offer = { evidence: [], quotable: new Map(), seen: new Map([["c", []]]) } as script.SourceOffer;

const SENT: Record<string, () => unknown> = {
  idea: () => [treatment.TREATMENT_VERSION, treatment.IDEA_SYSTEM_PROMPT, treatment.IDEA_SCHEMA],
  treatment: () => [treatment.TREATMENT_SYSTEM_PROMPT, treatment.TREATMENT_SCHEMA],
  research: () => [research.SOURCE_RESEARCH_PROMPT_VERSION, research.sourceResearcherPrompt({ seen, found: "moments" }, true), research.TREATED_RESEARCH_SCHEMA],
  "research without a treatment": () => [research.sourceResearcherPrompt({ seen: [], found: false } as never), research.SOURCE_RESEARCH_SCHEMA],
  script: () => [script.SOURCE_SCRIPT_PROMPT_VERSION, script.sourceScriptPrompt(offer, script.SOURCE_SCRIPT_SYSTEM_PROMPT, true), script.SOURCE_SCRIPT_SCHEMA],
  "script without a treatment": () => script.sourceScriptPrompt(offer),
  "story editor": () => [story.storyReviewVersion(true), story.storyEditorPrompt(undefined, true), story.storyReviewSchema(true)],
  "story editor without a treatment": () => [story.storyReviewVersion(false), story.storyEditorPrompt(undefined, false), story.storyReviewSchema(false)],
  "story rewrite": () => [story.STORY_REWRITE_VERSION, story.storyRewritePrompt(undefined)],
  critic: () => [editorial.editorialPromptVersion(true, undefined, undefined, 1), editorial.CORRECTS_ONLY_CRITIC_SYSTEM_PROMPT, editorial.SOURCE_CRITIC_SYSTEM_PROMPT, editorial.SOURCE_CRITIC_SCHEMA],
  correction: () => [repair.CORRECTION_SYSTEM_PROMPT, repair.CORRECTION_SCHEMA, repair.SOURCE_REPAIR_SYSTEM_PROMPT],
};

const PINNED: Record<string, string> = {
  idea: "8c24c9eeef7a8ae91239ca4ad46c210cb34abbecd5dd4b5a2d934449d9d62d55",
  treatment: "afb5ca2205f0e54d9af6641c571bef9a246d7a46c7e6a8ca49c311da8434eca9",
  research: "fa2b531952bdf307cb650a57986f0ab2843b9e336c19e56e64d537fd351a31d4",
  "research without a treatment": "74bd4e29dbb01ccf5bf0666b9813d0e51ceb64e93050e1da472d7645993e2e44",
  script: "35b1012187224662f71b42b15a60c8f0120f9ed17b1ccfab8623c140ce7d41df",
  "script without a treatment": "9ff6a225fea97ef879c83dcef8701acb18190f5c2830ca95610ebf20686d2f42",
  "story editor": "f7bcce8b13ae648605df0f26bdde0b0700ff338ae59898cca96c2982f6c43fb9",
  "story editor without a treatment": "365959d96e528ea65117547731fc31959d42e42c8e8f0be55ce0cd84aa84e06b",
  "story rewrite": "f93cf5a3450c68c2e619cc644f52a94ecf4f4f62141ba4308aa4a2470ab2b033",
  critic: "4ddb58729bffec8100347affc2709e66769cf4d1bb593f702717eaeaea354d64",
  correction: "f5891d033698d834133e979b4994e171603db2b58e9e2891436fb26c251454a7",
};

describe("what a video made before the new rules of story is asked", () => {
  it.each(Object.keys(SENT))("has not changed: %s", (name) => {
    expect(sha256(JSON.stringify(SENT[name]()))).toBe(PINNED[name]);
  });
});
