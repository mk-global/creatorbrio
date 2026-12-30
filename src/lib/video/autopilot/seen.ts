/**
 * What is seen in footage, as something a video can be researched from (#537).
 *
 * The library keeps a note of every moment of a watched video (#534): what the
 * frames show, and separately what an editor would say it means. Those notes
 * become documents beside the transcripts, so an act, a look or a silence can
 * support a claim. They are kept as a source of a kind of its own
 * (`footage-notes`), so nothing that quotes dialogue ever takes them for it.
 *
 * A note is one block of text, the same wherever it is read: in the document
 * research reads, in what a claim's verifier reads, and when a cited passage
 * is traced back to its moment. A passage belongs to a moment only when
 * exactly one note holds it.
 */
import { MIN_QUOTE_CHARS, normalizeForQuote } from "@/lib/research/synthesis";
import type { SourceRange } from "@/types/production";
import type { ResearchSource } from "@/types/research";
import type { MediaUnderstanding, Moment, MomentPicture, Said } from "@/types/understanding";
import { onlyTitles, speakersNote, TOLD_AS, toWhom, wordsOver } from "@/lib/video/library/understanding/moment-index";
import { LIMITS } from "@/lib/video/production/limits";
import { fit } from "./research";
import { ACCOUNT_EDITOR_ADDENDUM, accountOf, accountTitle, isAccount } from "./who-is-who";

/**
 * Raised when a note's words, or what any model is told about one, change. Which notes research is given is not part of it:
 * reading a choice moment by moment (#579) left every note as it was, and raising this would buy verdicts and reviews again.
 */
export const SEEN_LAYOUT_VERSION = 3;

/**
 * A note as text: how it is told when that is not as it happens, what is seen
 * and who is there by name, who speaks, one in doubt marked, then its
 * reading, named as one.
 */
export function noteText(m: Moment): string {
  const place = m.place ? `${m.place}. ` : "";
  const people = m.people.length > 0 ? ` With ${m.people.map((p) => p.who).join(", ")}.` : "";
  const told = m.told === "now" ? "" : `How it is told: ${TOLD_AS[m.told]}.`;
  return [told, `Seen: ${place}${m.seen}${people}`, speakersNote(m), m.reading && `Reading (an interpretation): ${m.reading}`].filter(Boolean).join("\n");
}

/** Whether a moment has a note to read: titles, logos and credits by themselves have none. */
export const hasNote = (m: Moment): boolean => !onlyTitles(m) && m.seen !== "";

/** What a moment is called by where its note is read and where its words are said: its place in the video, from 1. */
export const noteNumber = (momentId: string): number => Number(momentId.slice(1));

/** Who says some words and to whom, as every model here is told it: a speaker in doubt is never given as certain. */
export function sayer({ by, to, sure }: Said): string {
  if (by === null) return "speaker not known";
  const who = by === "all" ? "several people" : by === "viewer" ? "someone behind the camera" : by;
  return sure ? `${who}${toWhom(to)}` : `perhaps ${who}${toWhom(to)}, not certain`;
}

/** The title of the source that holds a video's notes: how a passage is traced to its video. */
export const seenTitle = (name: string): string => fit(`What is seen in ${name || "the footage"}`, LIMITS.text.title);

export const isSeenSource = (source: Pick<ResearchSource, "retrievedBy">): boolean => source.retrievedBy === "footage-notes";

/** A moment a passage is about, with the video it is in and its note. */
export interface SeenMoment {
  mediaId: string;
  moment: Moment;
  note: string;
  /** For what an account of the whole film says (#601): every moment it rests on, the one shown for it first. */
  across?: readonly Moment[];
}

export const seenRange = ({ mediaId, moment }: SeenMoment): SourceRange => ({ mediaId, inUs: moment.startUs, outUs: moment.endUs });

/** Who says the words between two times of a film, as far as these moments hold them; null when none of them does. */
export function sayersIn(moments: readonly SeenMoment[], { mediaId, inUs, outUs }: SourceRange): string | null {
  const runs = moments
    .filter((s) => s.mediaId === mediaId)
    .flatMap((s) => s.moment.said)
    .filter((r) => r.startUs < outUs && r.endUs > inUs)
    .sort((a, b) => a.startUs - b.startUs);
  if (runs.length === 0) return null;
  const who = [...new Set(runs.map(sayer))].join(", then ");
  return runs[0].startUs <= inUs && runs.at(-1)!.endUs >= outUs ? who : `${who}; who says the rest of them is not known`;
}

/** The pictures of a moment a frame can be held at, the best first: none under printed words. */
export const heldPictures = (m: Moment): MomentPicture[] => m.pictures.filter((p) => p.shows !== "" && !wordsOver(m, p));

/** What a held frame of something seen is held from: a picture of its moment, one microsecond long, which is how it is told from a frame held after words. */
export const pictureRange = (mediaId: string, { atUs }: Pick<MomentPicture, "atUs">): SourceRange => ({ mediaId, inUs: atUs, outUs: atUs + 1 });
export const isPictureRange = (range: Pick<SourceRange, "inUs" | "outUs">): boolean => range.outUs - range.inUs === 1;

const LETTER = /[\p{L}\p{N}]/u;
/** Whether `needle` is in `text` from the start of a word to the end of one, both folded as the quote check folds. */
function holds(text: string, needle: string): boolean {
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    const cut = (edge: string | undefined, beside: string | undefined) => edge !== undefined && beside !== undefined && LETTER.test(edge) && LETTER.test(beside);
    if (!cut(needle[0], text[at - 1]) && !cut(needle.at(-1), text[at + needle.length])) return true;
  }
  return false;
}

/** Whether a text printed of a moment holds some words, as whole words. */
export function noteHolds(note: string, words: string): boolean {
  const needle = normalizeForQuote(words);
  return needle !== "" && holds(normalizeForQuote(note), needle);
}

/** The notes of some moments, to trace passages in. */
export class SeenNotes {
  private readonly notes: Array<SeenMoment & { title: string; folded: string }>;
  constructor(watched: ReadonlyArray<Pick<MediaUnderstanding, "mediaId" | "moments"> & Partial<Pick<MediaUnderstanding, "story">>>, nameOf: (mediaId: string) => string) {
    this.notes = watched.flatMap(({ mediaId, moments, story }) => [
      ...moments.filter(hasNote).map((moment) => {
        const note = noteText(moment);
        return { mediaId, moment, note, title: seenTitle(nameOf(mediaId)), folded: normalizeForQuote(note) };
      }),
      // What is said of the film as a whole (#601) has a title of its own, so a passage from a moment's note is never looked for there.
      ...accountOf({ moments, story }, hasNote).map((e) => ({ mediaId, moment: e.moments[0], note: e.text, across: e.moments, title: accountTitle(nameOf(mediaId)), folded: normalizeForQuote(e.text) })),
    ]);
  }

  /** The one moment whose note holds a passage as whole words, in the video the source's title names; null when none does, or more than one. */
  of(passage: string, title: string): SeenMoment | null {
    const needle = normalizeForQuote(passage);
    if (needle.length < MIN_QUOTE_CHARS) return null;
    const found = this.notes.filter((n) => n.title === title && holds(n.folded, needle));
    if (found.length !== 1) return null;
    const { mediaId, moment, note, across } = found[0];
    return { mediaId, moment, note, ...(across ? { across } : {}) };
  }
}

/** What a claim's verifier is told about a passage cited from these notes, beside its other instructions. */
export const SEEN_VERIFIER_ADDENDUM = `Some passages are cited from notes of what is seen in a person's own footage, written by an earlier model that watched it. Such a passage is shown inside the whole note of its moment, with the seconds of its film the moment lasts. A transcript passage cited beside one is shown with the seconds its words are said at and with who says them, where a cited note is of the moment they are said in:
- What follows "Seen:" is what the picture shows and who is there. It can establish a claim about what happens on screen.
- What follows "Reading (an interpretation):" is that model's opinion of what it means. It never establishes a fact. A claim that says something looks, seems or comes across a certain way can rest on it; a claim that states the same thing as a fact (what a person feels, wants, knows or means) is at most "partial".
- What follows "How it is told:" says that the moment is not the story happening then: a dream, a memory, a recap, something imagined, performed or shown on a screen. A claim that gives what is seen there as simply happening is at most "partial".
- A name in a note was matched by an earlier reading: accept it for who is on screen and, by the next rule, for who speaks or is spoken to, and for nothing more about them.
- "Who says them" under a transcript passage can support a claim that names that person as the speaker or the one spoken to. Where it says "perhaps" or "not certain", a claim that gives the name as a fact is at most "partial". Where it is not shown, the notes do not say who speaks: a note of another moment never shows who says the words, even when it names the same people.
- A claim that something changed, came back or was answered between two moments needs a passage of each, and is judged by what each of them shows. The sources' titles name the film or episode each is from.
- A claim about the footage is judged against what these notes say, not against the real world beyond it.`;

/** What the researcher is told when it reads such notes beside the transcripts. */
export const SEEN_RESEARCH_ADDENDUM = `Some of the films or episodes were also watched by an earlier model. The rules above apply to what it wrote with these changes.

Documents labelled V1, V2 and so on are not transcripts. Each holds its notes of what is seen in one film or episode, moment by moment in order, each under its number, such as "Note 12":
- A note says what is seen and who is there ("Seen: ..."), who speaks ("Speaking: ...") and sometimes what an editor would say it means ("Reading (an interpretation): ..."). What is seen can support a claim about what happens on screen: an act, a look, a silence, who is there, what someone does while saying something else. Write it as seen, such as "He puts the letter in his pocket and says nothing of it."
- A reading is an opinion, never a fact. A claim that rests on one says so in its own words ("he looks", "it seems", "it comes across as"), and never states a feeling, motive or thought as certain.
- A note that begins with "How it is told:" is of a dream, a memory, a recap or the like, not of the story happening then. A claim about it says which it is.
- A passage from a note is copied exactly, as whole words, from one note of one V document, and is cited with that V label. Prefer the words after "Seen:". Never quote the words that name a part of a note, such as "Seen:", or its number, and never join two notes.
- Notes and transcripts of the same film describe the same scenes: read them together. The strongest observations often need both, what is said and what is done at the same time. Such a claim may cite a passage of each.

In the transcripts of these films, square brackets with a number say who speaks. They are not words of the transcript:
- "[12: Mara to Tom]" says that the words after it, up to the next such bracket, are said in the moment of Note 12 of that film, by Mara, to Tom. Never copy a bracket: a passage that runs on past one is copied without it.
- "perhaps" and "not certain" mark a speaker in doubt, and "speaker not known" one nobody could tell. Never give such a line under a name: write "someone", or leave the claim out.
- A claim that names who says a line, or to whom, cites the line and also a passage of the note whose number its bracket gives. The same goes for a person the cited words only call "he", "she" or "the patient". A note of another moment never shows it, even in the same scene and with the same people. Without such a passage, word the claim without the name.

Before the documents, "What moments mean together" gives for each of these films, in the order of the episodes, what passes between its people, what connects its moments and what someone states or promises, with the numbers of the notes it rests on:
- It is the earlier model's interpretation and not a document. It shows you where to look; it is never evidence and never cited.
- Use it to see what changes, comes back, is paid for or turns out untrue, also from one film to a later one. A claim that says so cites a passage from the moment at each end, and says no more than the two show. When both ends do not fit in the ${LIMITS.count.evidencePerClaim} passages of one claim, make each end a claim of its own.

Look for what the words alone would miss: a reaction, a lie the picture gives away, a choice made without a word, an object that comes back.`;

/** What the writer of the script is told when claims rest on what is seen. */
export const SEEN_SCRIPT_ADDENDUM = `Some claims rest on what is seen in the footage, not on what is said. Under such a claim, "Seen in footage" gives the note of the moment, with the seconds it lasts and what each of its pictures shows:
- State it as something seen, only as far as the claim goes. Where the claim says something looks or seems a certain way, so do you: never turn it into a certain feeling, motive or thought. Where the note begins with "How it is told:", never tell the moment as the story happening then: say that it is a dream, a memory or whatever it says.
- It is not dialogue and can never be quoted: a dialogue section still quotes only passages printed as ones you may quote.
- You may hold a frame of it: a picture of kind "hold" that names this claim stops on one of the pictures of its moments. words choose which: a few words copied exactly from what that picture shows, or from a moment's note for that moment's first picture. With words null, or found in nothing printed under the claim, it is the first picture printed. Words copied from a passage you may quote still hold the frame where they are said. For a hold of such a picture alone, what is on screen is known, and purpose may name it.
- A moment nobody speaks in is often the strongest thing a script has. Let the narrator leave it room instead of describing all of it.`;

/** What the models that judge, repair and revise a chapter are told when an observation they read rests on what is seen. */
export const SEEN_EDITOR_ADDENDUM = `Some observations rest on what is seen in the footage, not on what is said. Their quotes are marked as notes of what is seen, and shown inside the whole note of their moment:
- What follows "Seen:" is what the picture shows and who is there. It is support for a line that says what happens on screen, as a transcript passage is for a line that says what is said. That nobody says it is never a problem.
- What follows "Reading (an interpretation):" is an earlier model's opinion. It can support a line only where the line gives it as a reading ("he looks", "it seems", "perhaps"), never as a fact about what a person feels, wants, knows or means.
- What follows "How it is told:" says that the moment is a dream, a memory, a recap or the like. A line that tells it as the story happening then is not supported by it.
- "Who says them" under a transcript passage cited beside a note says who is speaking and to whom. Where it says "perhaps" or "not certain", or is not shown, a line that gives the words to a person by name is not supported: a note of another moment never shows it.`;

/** A prompt with the instructions for what is seen, when any observation it goes with is shown with a note; the prompt itself otherwise. */
export function withSeenRule(prompt: string, windows: Iterable<ReadonlyArray<object | string | null> | null> | null): string {
  const notes = [...(windows ?? [])].flatMap((of) => (of ?? []).flatMap((w) => (typeof w === "object" && w !== null && "note" in w ? [String(w.note)] : [])));
  return [prompt, ...(notes.length > 0 ? [SEEN_EDITOR_ADDENDUM] : []), ...(notes.some(isAccount) ? [ACCOUNT_EDITOR_ADDENDUM] : [])].join("\n\n");
}
