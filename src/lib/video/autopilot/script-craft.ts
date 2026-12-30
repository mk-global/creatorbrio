/**
 * How a source script is written by the rules of story (#601), for runs with
 * the mark whose video has a treatment. The writer answered every event with a
 * thought and every thought with an image, so nothing stood out: a turn lands
 * after plain telling, and an exchange lands when it is heard to its end. Which
 * pictures a line shows is not its business at all: whoever chooses the footage
 * has looked at it, and a card of words is a motion graphic's work. Pure.
 */
import { STORY_PLAN_SCHEMA } from "@/lib/story-plan";
import { edited } from "./prompt-edits";
import { withRememberedRule } from "./remembered";
import { DIALOGUE_LIMITS, HEARD_DIALOGUE_LIMITS as HEARD, PICTURE_LIMITS } from "./script";
import { SOURCE_SCRIPT_SCHEMA, SOURCE_SCRIPT_SYSTEM_PROMPT, sourceScriptPrompt, type SourceOffer } from "./source-script";
import { type Treatment, TREATMENT_SCRIPT_ADDENDUM } from "./treatment";

/** Raised when what the writer of such a script is told or asked for changes, beside `SOURCE_SCRIPT_PROMPT_VERSION`. */
export const CRAFT_SCRIPT_VERSION = "craft.1";

/** A whole line of the usual prompt, which begins with `start`. */
function lineOf(start: string): string {
  const found = SOURCE_SCRIPT_SYSTEM_PROMPT.split("\n").filter((l) => l.startsWith(start));
  if (found.length !== 1) throw new Error(`the source script's prompt no longer has one line that begins "${start}"`);
  return `${found[0]}\n`;
}

const RULES = edited(SOURCE_SCRIPT_SYSTEM_PROMPT, [
  [lineOf("- pictures, only where they would help"), ""],
  [lineOf("- A narrator line's picture is what the viewer sees"), ""],
  [lineOf('- A picture of kind "hold"'), ""],
  [lineOf('- A picture of kind "card"'), ""],
  [lineOf("- You have read words, not seen pictures"), `- You have read words, not seen pictures: a transcript cannot say what a face or a thing looks like, so no line describes what a picture shows. What is on screen while the narrator speaks is chosen once the script is written, by somebody who has looked at the footage. A moment's purpose has at most ${PICTURE_LIMITS.purpose} characters.\n`],
  [
    lineOf("- A narrator line that reads the footage"),
    "- What the narrator thinks is theirs to say and needs no claim: a verdict, a comparison, a joke, what a moment means. Say it as a person who has made up their mind. What somebody did, said, knew or planned is a fact however it is phrased, inside a joke too, and its line cites the claim that shows it. Who somebody is, and how a thing came out, may be said outright where a claim says so.\n",
  ],
  [`It has 1 to ${DIALOGUE_LIMITS.linesPerSection} lines.`, `It has 1 to ${DIALOGUE_LIMITS.linesPerSection} lines, and up to ${HEARD.linesPerSection} where the treatment marks the exchange as heard.`],
  [
    `at most ${DIALOGUE_LIMITS.gapUs / 1_000_000} seconds apart, and at most ${DIALOGUE_LIMITS.stretchUs / 1_000_000} seconds from the first line's start to the last line's end.`,
    `at most ${DIALOGUE_LIMITS.gapUs / 1_000_000} seconds apart, and at most ${DIALOGUE_LIMITS.stretchUs / 1_000_000} seconds from the first line's start to the last line's end; an exchange the treatment marks as heard may run its own length, up to ${HEARD.stretchUs / 1_000_000} seconds with up to ${HEARD.gapUs / 1_000_000} between two lines.`,
  ],
]);

const treatmentLine = (start: string): string => {
  const found = TREATMENT_SCRIPT_ADDENDUM.split("\n").filter((l) => l.startsWith(start));
  if (found.length !== 1) throw new Error(`the writer's instructions for a treatment no longer have one line that begins "${start}"`);
  return found[0];
};

const MOVEMENTS_RULE = `
- The treatment is told in movements. Each one begins a chapter of its own, and a long one may take two or three. A movement ends where the treatment says it comes to rest, with room after it, and the next one begins from what that left open. What is planted in one event and comes back in another is said plainly the first time, in passing.`;

/** What the writer is told of its treatment, in place of `TREATMENT_SCRIPT_ADDENDUM`. */
const ADDENDUM = edited(TREATMENT_SCRIPT_ADDENDUM, [
  [
    treatmentLine("- The narrator is an essayist with a view"),
    `- Plain telling is what makes a turn land. Say simply what happens until it matters, in the order it happens, then the one thought about it, once. What is at stake is known before the choice, never after it.
- Carry one image or comparison through the whole argument, and do not start another. After a strong line of the film, or a joke, the next line is plain.
- When the narrator would report what two people say to each other, play it or leave it out.
- Vary the rhythm: a line of four words after one that took its time, never three of the same length and shape in a row. A pause belongs where an event has ended, before the next person or place.`,
  ],
  [
    treatmentLine("- Give a newcomer who somebody is"),
    `${treatmentLine("- Give a newcomer who somebody is")}
- A name promises that somebody comes back. Whoever is there once is what they are: "one of the guests", "the man who sold the boat". Let one person do something before the next is introduced.`,
  ],
  [
    treatmentLine("- Let the footage speak where"),
    "- Let the footage speak where the treatment marks it as heard: play the exchange from the line that starts it to the answer that ends it, or to the answer that does not come, with room after it. Never cut into one for a point the narrator could make. Elsewhere the narrator carries the story.",
  ],
  [`${treatmentLine("- An editor who has the notes of what every shot shows")}\n`, ""],
]);

/** The instructions of such a script's writer, or of its rewrite when `base` holds the usual ones with more after them. */
export function craftScriptPrompt(offer: SourceOffer, treatment: Pick<Treatment, "movements">, base: string = SOURCE_SCRIPT_SYSTEM_PROMPT): string {
  if (!base.includes(SOURCE_SCRIPT_SYSTEM_PROMPT)) throw new Error("the writer's instructions do not hold the source script's");
  const rules = base.replace(SOURCE_SCRIPT_SYSTEM_PROMPT, () => RULES);
  const prompt = [sourceScriptPrompt(offer, rules).replace(/\n- You may hold a frame of it: [^\n]*/, ""), `${ADDENDUM}${treatment.movements ? MOVEMENTS_RULE : ""}`].join("\n\n");
  return withRememberedRule(prompt, [...offer.seen.values()].flat().map((s) => s.note), "writer");
}

const CHAPTERS = SOURCE_SCRIPT_SCHEMA.properties.chapters;
const SECTIONS = CHAPTERS.items.properties.sections;
const [NARRATOR, DIALOGUE, MOMENT] = SECTIONS.items.anyOf;
const { picture: _picture, ...LINE } = NARRATOR.properties.lines.items.properties;
void _picture;
const { pictures: _pictures, ...PLAN } = STORY_PLAN_SCHEMA.properties;
void _pictures;

/** The answer asked for: the usual one without pictures, and with room for an exchange that is heard whole. */
export const CRAFT_SCRIPT_SCHEMA = {
  ...SOURCE_SCRIPT_SCHEMA,
  properties: {
    ...SOURCE_SCRIPT_SCHEMA.properties,
    story: { ...STORY_PLAN_SCHEMA, properties: PLAN },
    chapters: {
      ...CHAPTERS,
      items: {
        ...CHAPTERS.items,
        properties: {
          ...CHAPTERS.items.properties,
          sections: {
            ...SECTIONS,
            items: {
              anyOf: [
                { ...NARRATOR, properties: { ...NARRATOR.properties, lines: { ...NARRATOR.properties.lines, items: { ...NARRATOR.properties.lines.items, required: ["text", "claims", "tone", "pause"], properties: LINE } } } },
                { ...DIALOGUE, properties: { ...DIALOGUE.properties, lines: { ...DIALOGUE.properties.lines, maxItems: HEARD.linesPerSection } } },
                MOMENT,
              ],
            },
          },
        },
      },
    },
  },
};
