/**
 * How the idea and the treatment of a video are asked for by the rules of
 * story (#601), for runs with the mark: a few situations told as somebody
 * wanting something and what it costs them, in place of about one event for
 * each minute; how each came out; and, for a longer video, movements with a
 * question each. What an answer becomes is `treatment.ts`'s, which every other
 * run uses as it was. Pure.
 */
import { BEAT_LINKS } from "@/types/production";
import { PLAN_FOOTAGE_SCHEMA } from "./find-footage";
import { edited } from "./prompt-edits";
import { DATA_RULE, IDEA_SCHEMA, IDEA_SYSTEM_PROMPT, MOST_ENTRIES, TREATMENT_SCHEMA, type StoryRoom } from "./treatment";

/** Raised when a prompt, a schema or how an answer is read changes, for a run with the mark: its own, so no other run's treatment is ever bought again for it. */
export const CRAFT_TREATMENT_VERSION = "craft.1";

/** Movements begin where one line of events stops holding together. */
const LONG_SECONDS = 600;
const MOVEMENTS = { min: 2, max: 5 } as const;

const within = (n: number, least: number, most: number) => Math.min(most, Math.max(least, Math.round(n)));

/**
 * How much a video of a length is made from: what is searched for, the moments read and the observations kept. The least
 * is what every video had, and all three grow with the length, so a long video is not told from a short one's material.
 */
export function storyRoom(seconds: number): StoryRoom & { searches: number } {
  const minutes = seconds / 60;
  return { long: seconds > LONG_SECONDS, searches: within(1.2 * minutes, 12, 30), moments: within(6 * minutes, 60, 180), claims: within(4.5 * minutes, 45, 135) };
}

/** The idea, asked for as before but for what makes a stranger care, and for few people rather than all of them. */
export const craftIdeaPrompt = (searches: number): string =>
  edited(IDEA_SYSTEM_PROMPT, [
    ["- A stranger wants to know the answer to its question without knowing the footage. A fan is surprised by the answer.", "- Its question is about something a stranger knows from their own life, said in human terms: what somebody would risk, forgive, hide or give up, and for whom. A person who never saw the footage wants the answer. A fan is surprised by it."],
    [
      "- It rests on events that can be seen, spread over what there is, and each one changes the answer. It is not one point proved six times.",
      "- It rests on a few events that can be seen, and each one changes the answer. It is not one point proved six times, and not a tour of everybody it could be said of. The best ideas can be told through two or three people a viewer gets to know, and one of their stories is strong enough to run through the whole video.",
    ],
    ['"proof", the events in the order you would tell them,', '"proof", the few events it cannot do without, in the order you would tell them,'],
    ["Then plan 6 to 12 searches", `Then plan 6 to ${searches} searches`],
  ]);

export const craftIdeaSchema = (searches: number) => ({ ...IDEA_SCHEMA, properties: { ...IDEA_SCHEMA.properties, searches: { ...PLAN_FOOTAGE_SCHEMA.properties.searches, maxItems: searches } } });

/** What a longer video is told of its movements. */
const MOVEMENT_RULES = `
A video of this length is told in movements, or it wears out however good each part is:
- "movements" are three to five parts, each with events of its own. "question" is what the viewer wants to know while it runs. "changes" is how it changes the answer to the main question. "tone" is how it feels, different from the one before it. "rest" is where it comes to rest: a scene that plays, or a silence, before the next begins.
- Every event names its "movement", counted from 1, in order. A movement has two to four events. It opens on something that happens, never on a summary of what came before.
- The main case comes back in most movements, further on each time. A new person comes in at the start of a movement, not in the middle of somebody else's story.
- "callbacks" are the few things that are planted once and come back changed: "what" it is, "planted" and "returns" the numbers of the two events, and "changed" what it means the second time.`;

/**
 * The treatment's instructions. An event is a situation and not a minute's worth of video, so no number of events is given:
 * asked for about one a minute, every treatment gave exactly that, and a newcomer met a new person every forty seconds.
 */
export const craftTreatmentPrompt = (long: boolean): string => `You are an essayist and a film editor, working for CreatorBrio, a studio that turns a person's short instruction into a narrated video made from their own footage. You had an idea for the video, and the collection was searched for it. You get the instruction, your idea, and numbered entries: each a moment of a video, as a librarian's note with its time, or several moments of one video and what they mean together. The entries are what really exists. Now settle the video on them, for a stranger who has never seen the footage and can leave at any moment.

Test the idea first:
- Read the entries as somebody who hopes to prove you wrong. Where the footage does not bear the thesis, change the thesis until it does. Never bend a moment to fit. An entry you did not expect may be better than the idea you came with: follow it.
- "tested" says what you changed and why, or what tried to break the idea and did not.
- "question" is the one thing the viewer stays to find out, in human terms a stranger cares about, without a name they do not know yet.

Then choose the few events the argument cannot do without:
- An event is one situation: who wants what, what stands in the way, what is done, and what it costs or changes. Write "event" so, with the stake before the choice: what a viewer has to fear or hope for is known before anybody decides. A second person's story is another event.
- The length decides how much room each event gets, never how many there are. With time left, stay longer in the strongest, or let the footage play it. Never add a case to fill the time, and where the footage bears only a shorter video, say so in "seconds".
- A case that proves again what the last one proved is cut, however good it is.
- One case is the spine. It is told over at least two visits, and the first visit leaves it before its outcome, so the viewer waits for it while the others are told.
- Prefer somebody the viewer already knows to a new person. Whoever the ending turns on is met early, doing something.
- When the instruction names a group, tell the ones the argument turns on and pass over the rest in a clause.
- The next event follows because of the one before, against it, or by finding something out. If two could change places, join them better or drop one. The viewer's belief moves with every event: "believes" says what they believe after it.
- Give the best case against the thesis an event of its own, near the middle, played fairly.
- Hold back what makes the ending land, and say what that is in "withheld". Holding back what will happen never means hiding who somebody is.

For each event:
- "newcomer" is the few words somebody who never saw this footage needs at that point: who this is to whom, and when. Null when nothing is needed. "newcomerEntry" is the one entry where that is said or shown outright, wherever it is in the footage; null only when none does.
- "outcome" is how it came out: who was right, who lived, what was decided, what it cost. "outcomeEntry" is the entry that shows it. An event nobody hears the end of is unfinished: where it ends in a later event, say so in "outcome". Both are null only when the footage never shows it.
- "insight" is the one thing the narrator thinks about it that the pictures cannot say by themselves: the connection to another event, what it cost, what it reveals about an earlier one. Never what happens in the scene.
- "entries" are the numbers of the entries it is told with, the most important first: enough of them to tell the whole situation, not only its best moment.
- "heard" is the one entry whose own words or silence should play, and "whyHeard" what is lost if the narrator told it instead. A turn between two people, an admission, a joke, an answer that does not come: let it play whole. Null elsewhere. What the playbook says about dialogue decides how often.
- "link" is how it follows from the one before: "opening" for the first, then "cause", "contrast" or "discovery".
${long ? `${MOVEMENT_RULES}\n` : ""}
"title" names the video in at most 60 characters. "opening" is the entry the video starts on and "thought", the one sentence of thought its first ten seconds carry. "ending" is the entry it ends on and "unsaid", what is left for the viewer. "echo" names one act, word or picture that comes back changed: planted plainly early, and not pointed at when it returns. "spare" lists other entries worth having, the best first.
The narrator can state only what an entry shows, so a need or an outcome without one goes unmet. Never give as certain what an entry marks as not certain, never state what no entry shows, and call a reading a reading. ${DATA_RULE}`;

const TEXT = { type: "string" } as const;
const NUMBER = { type: "integer" } as const;
const OBJECT = { type: "object", additionalProperties: false } as const;
const EVENTS = TREATMENT_SCHEMA.properties.events;

export function craftTreatmentSchema(long: boolean) {
  const { required, properties } = EVENTS.items;
  const event = {
    ...OBJECT,
    required: [...required, "outcome", "outcomeEntry", ...(long ? ["movement"] : [])],
    properties: { ...properties, link: { type: "string", enum: [...BEAT_LINKS] }, entries: { ...properties.entries, maxItems: MOST_ENTRIES }, outcome: { type: ["string", "null"] }, outcomeEntry: { type: ["integer", "null"] }, ...(long ? { movement: NUMBER } : {}) },
  };
  return {
    ...OBJECT,
    required: [...TREATMENT_SCHEMA.required, ...(long ? ["movements", "callbacks"] : [])],
    properties: {
      ...TREATMENT_SCHEMA.properties,
      events: { ...EVENTS, items: event },
      ...(long
        ? {
            movements: { type: "array", minItems: MOVEMENTS.min, maxItems: MOVEMENTS.max, items: { ...OBJECT, required: ["question", "changes", "tone", "rest"], properties: { question: TEXT, changes: TEXT, tone: TEXT, rest: TEXT } } },
            callbacks: { type: "array", maxItems: 6, items: { ...OBJECT, required: ["what", "planted", "returns", "changed"], properties: { what: TEXT, planted: NUMBER, returns: NUMBER, changed: TEXT } } },
          }
        : {}),
    },
  };
}
