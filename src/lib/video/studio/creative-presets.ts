/**
 * The creative direction screen's video types and how a choice reaches
 * automatic production (#498). A preset is not a separate engine: it is a few
 * sentences of direction put after the person's own direction in the
 * instruction the brief stores, which research, the script writer and the
 * critic each read whole. The person's words open the instruction, because
 * topic research searches the web from its opening words, and the preset says
 * that where the two differ the person's direction wins. Pure, so the composed
 * instruction is unit-tested.
 */
import { mixFromForm, type MixForm } from "@/lib/playbook-form";
import { guidesBalance, STARTER_PLAYBOOK } from "@/lib/video-playbook";
import { normalizeVideoInstruction, VIDEO_INSTRUCTION_MAX } from "@/lib/video/production/brief-limits";
import type { PlaybookMix, VideoPlaybook } from "@/types/playbook";

export type CreationKind = "source" | "topic";

export interface VideoPreset {
  id: string;
  label: string;
  /** One line under the label on its card. */
  blurb: string;
  /** What the preset asks of the story, the script and the footage; null for Custom, which adds nothing. */
  direction: string | null;
}

export const SOURCE_PRESETS: readonly VideoPreset[] = [
  {
    id: "episode-recap",
    label: "Episode recap",
    blurb: "The story of the episode, beat by beat",
    direction:
      "Video type: episode recap. Retell the episode's story in the order it happens, so a viewer who has not seen it follows every turn. Open on the moment that sets the story moving, give each major beat its own short chapter, let the characters' own lines carry the turning points, and close on how the episode ends and what it leaves open.",
  },
  {
    id: "character-analysis",
    label: "Character analysis",
    blurb: "Who someone is, shown through what they do",
    direction:
      "Video type: character analysis. Build the video around one character: what drives them, how they treat the people around them, and what the footage reveals that they never say outright. Open on the moment that shows them most clearly, trace the evidence through their own words and choices, and close on what it all says about who they are. Use their own lines as the evidence for every reading.",
  },
  {
    id: "scene-breakdown",
    label: "Scene breakdown",
    blurb: "One scene, examined moment by moment",
    direction:
      "Video type: scene breakdown. Choose the most revealing scene, or the one named in the direction above, and examine it closely: what each line does, what changes between the characters, and why the scene matters to the whole story. Play its key lines in the characters' own words and explain each turn between them.",
  },
  {
    id: "video-essay",
    label: "Video essay",
    blurb: "An argument about the story, made with its footage",
    direction:
      "Video type: video essay. Make one clear argument about the story, its themes or its craft. Open with a question or a bold claim, build the case in chapters, each grounded in what the footage shows and the characters say, and close by answering the question the opening raised.",
  },
  {
    id: "compilation",
    label: "Compilation with commentary",
    blurb: "The best moments, linked by short commentary",
    direction:
      "Video type: compilation with commentary. Gather the strongest moments around one theme and let each play in the characters' own words, linked by short commentary that sets it up and says why it matters. Keep the narration brief between moments so the footage carries the video.",
  },
  { id: "custom", label: "Custom", blurb: "Describe exactly what you want", direction: null },
];

export const TOPIC_PRESETS: readonly VideoPreset[] = [
  {
    id: "explainer",
    label: "Explainer",
    blurb: "A clear answer to one question",
    direction: "Video type: explainer. Answer one question clearly for someone new to it: open with the question, explain the answer step by step with concrete examples, and close with the one thing to remember.",
  },
  {
    id: "documentary",
    label: "Documentary",
    blurb: "The facts, told as a story",
    direction: "Video type: documentary. Tell the true story of the topic in order, grounded in sourced facts: who was involved, what happened, and why it mattered, building toward its most important moment.",
  },
  {
    id: "educational",
    label: "Educational",
    blurb: "Teach something, one idea at a time",
    direction: "Video type: educational. Teach the topic one idea at a time, each building on the last, with an example for every idea and a short recap at the end.",
  },
  {
    id: "storytelling",
    label: "Storytelling",
    blurb: "A narrative that keeps people watching",
    direction: "Video type: storytelling. Tell the topic as a story with a hook, rising tension and a payoff, keeping every fact sourced, so a viewer wants to know what happens next.",
  },
  { id: "custom", label: "Custom", blurb: "Describe exactly what you want", direction: null },
];

export function presetsFor(kind: CreationKind): readonly VideoPreset[] {
  return kind === "source" ? SOURCE_PRESETS : TOPIC_PRESETS;
}

/**
 * The simple ways a video made from footage can divide its time (#514). Each is a mix like a brand's own, sent with the
 * start as numbers and kept in the video's playbook; until #514 it was a sentence added to the instruction.
 */
export const BALANCES: ReadonlyArray<{ id: "claude" | "less" | "more"; label: string; mix: PlaybookMix | null }> = [
  // Nothing is sent: a split nobody chose would be read as a wish (#622).
  { id: "claude", label: "Claude decides", mix: null },
  { id: "less", label: "Mostly narration", mix: STARTER_PLAYBOOK.mix },
  { id: "more", label: "More from the footage", mix: { dialogueSeconds: 135, breathingSeconds: 15, pictures: { dialogue: 45, moving: 30, stills: 15, graphics: 5, other: 5 } } },
];
/** `brand`: what the brand's playbook says, in numbers or in words (#512). `custom`: numbers typed for this video only (#514). */
export type DialoguePreference = (typeof BALANCES)[number]["id"] | "brand" | "custom";

/**
 * The mix a video is made with (#514): the brand's, a simple choice, or the numbers typed for it, or why those are not a
 * mix. Null when it is left to Claude, or the brand describes its balance in words only: numbers nobody chose would win
 * over those words.
 */
export function balanceFor(choice: DialoguePreference, playbook: Pick<VideoPlaybook, "mix" | "dialogue" | "visuals"> | null, own: MixForm | null): { ok: true; mix: PlaybookMix | null; unset?: true } | { ok: false; error: string } {
  if (choice === "custom" && own) {
    const typed = mixFromForm(own);
    if (!typed.ok) return typed;
    return typed.mix ? { ok: true, mix: typed.mix } : { ok: false, error: "fill in the numbers, or choose one of the balances above them" };
  }
  if (choice === "brand" && guidesBalance(playbook)) return { ok: true, mix: playbook?.mix ?? null };
  const mix = BALANCES.find((b) => b.id === choice)?.mix ?? null;
  // Left to Claude although the brand has numbers: this video is made without them.
  return { ok: true, mix, ...(mix === null && playbook?.mix ? { unset: true as const } : {}) };
}

export interface CreativeDirection {
  kind: CreationKind;
  presetId: string;
  /** The person's own direction: the story, the hook, the audience, the tone, the moments to use and avoid. */
  direction: string;
  /** Optional further instructions, kept apart from the direction on the screen. */
  additional: string;
}

/** Said after a preset, which follows the person's direction, so their specific words still win where the two differ. */
export const PRESET_DEFERS = "Where the direction above asks for something different, follow the direction above.";

/**
 * The instruction the brief stores: the person's own direction, the preset's
 * direction with the person's taking precedence, and their additional
 * instructions under a heading, in paragraphs. Empty parts are left out;
 * nothing is cut short. The balance is never part of it (#514): it travels as
 * numbers, so no sentence here can contradict them.
 */
export function composeInstruction(d: CreativeDirection): string {
  const sentence = presetsFor(d.kind).find((p) => p.id === d.presetId)?.direction ?? null;
  const preset = sentence && `${sentence} ${PRESET_DEFERS}`;
  const additional = d.additional.trim();
  // The person's words come first: topic research searches the web from the instruction's opening words (`searchQuery`),
  // so the search opens with what the video is about; a short direction still leaves room for the preset's words after it (#498).
  return [d.direction.trim(), preset, additional ? `Additional instructions:\n${additional}` : ""]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join("\n\n");
}

/** What the server counts: the instruction as it stores it (`normalizeVideoInstruction`, shared with the server). */
export function storedLength(instruction: string): number {
  return normalizeVideoInstruction(instruction).length;
}

/** Characters the person's own words may still use, after the preset takes its own. */
export function remainingCharacters(d: CreativeDirection): number {
  return VIDEO_INSTRUCTION_MAX - storedLength(composeInstruction(d));
}
