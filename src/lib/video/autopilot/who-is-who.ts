/**
 * Who somebody is and how a thing came out, as something a video can be
 * researched from (#601).
 *
 * The model that watched a film whole wrote down who its people are, what
 * passes between them and what happens to them. No line of dialogue says most
 * of it outright, and no single moment shows it, so a video could not say "she
 * works for him" or that a test was faked, though the library knew. Each such
 * entry becomes a paragraph of a document of its own, beside the transcripts
 * and the notes: a claim may quote it, and the claim's verifier reads the whole
 * entry and judges the claim as strictly as any other. Nothing here is ever a
 * fact by itself. Pure.
 */
import { LIMITS } from "@/lib/video/production/limits";
import type { MediaUnderstanding, Moment, StoryPerson, VideoStory } from "@/types/understanding";
import { fit } from "./research";

/** What each kind of entry begins with: how one is told from the note of a moment, wherever it is read. */
const HEADS = { person: "Who somebody is:", between: "Between them:", happens: "What happens:" } as const;
/** The most text of these a research call is given, shared by its films: they say who and how it came out, and the moments tell the story. */
const WHO_CHARS = 20_000;

/** One paragraph about a film as a whole. */
export interface AccountEntry {
  text: string;
  /** Who it is about. */
  names: string[];
  /** The moments it rests on, in order; never empty. */
  moments: Moment[];
}

/** The title of the source that holds a film's entries. */
export const accountTitle = (name: string): string => fit(`Who is who in ${name || "the footage"}`, LIMITS.text.title);

/** Whether a note is such an entry, and not the note of one moment. */
export const isAccount = (note: string): boolean => Object.values(HEADS).some((head) => note.startsWith(head));

const line = (text: string) => text.replace(/\s+/g, " ").trim();

function personText(p: StoryPerson): string {
  const name = p.named ? p.name : `${p.name} (a description: the footage gives no name)`;
  return line(`${HEADS.person} ${name}: ${p.role}${p.evidence ? ` How that is known: ${p.evidence}` : ""}`);
}

/**
 * Everything the account of a film says of its people, what passes between them and what happens to them, each with the
 * moments it rests on; an entry none of whose moments can be shown is left out, because nothing on screen goes with it.
 */
export function accountOf({ moments, story }: { moments: readonly Moment[]; story?: VideoStory }, shown: (m: Moment) => boolean): AccountEntry[] {
  if (!story) return [];
  const byId = new Map(moments.map((m) => [m.id, m]));
  const entry = (text: string, names: string[], its: readonly Moment[]): AccountEntry[] => {
    const rests = its.filter(shown);
    return rests.length > 0 ? [{ text, names, moments: rests }] : [];
  };
  const held = (ids: readonly string[]) => ids.flatMap((id) => byId.get(id) ?? []);
  return [
    ...story.people.filter((p) => p.role).flatMap((p) => {
      const its = moments.filter((m) => m.people.some((x) => x.who === p.name));
      // Where their face is seen best comes first: it is what a viewer is shown when they are told who this is.
      const face = its.find((m) => p.faceUs !== null && m.startUs <= p.faceUs && p.faceUs < m.endUs);
      return entry(personText(p), [p.name], face ? [face, ...its.filter((m) => m !== face)] : its);
    }),
    ...story.relationships.flatMap((r) => entry(line(`${HEADS.between} ${r.between.join(" and ")}: ${r.what}`), r.between, held(r.moments))),
    ...story.threads.flatMap((t) => entry(line(`${HEADS.happens} ${t.title}: ${t.story}`), [], held(t.moments))),
  ];
}

/** The entries of one film a video needs, as the text of a document: the shape of a document of notes, which none of its moments has a note in. */
export interface AccountDocument {
  label: string;
  mediaId: string;
  title: string;
  text: string;
  momentIds: string[];
}

/**
 * What research is given of the films a video is told from: who the people in its moments are, what passes between them,
 * and what happens in the stories those moments are of, film by film in the order of the films, sharing `room`.
 */
export function accountDocuments(watched: readonly MediaUnderstanding[], nameOf: (mediaId: string) => string, told: ReadonlyMap<string, ReadonlySet<string>>, shown: (m: Moment) => boolean, room: number = WHO_CHARS): AccountDocument[] {
  const films = watched.filter((u) => told.has(u.mediaId));
  const each = Math.floor(Math.min(room, WHO_CHARS) / Math.max(1, films.length));
  return films
    .flatMap((u): Array<Omit<AccountDocument, "label">> => {
      const its = told.get(u.mediaId)!;
      const names = new Set(u.moments.filter((m) => its.has(m.id)).flatMap((m) => m.people.map((p) => p.who)));
      let left = each;
      const kept = accountOf(u, shown).filter((e) => {
        // Of what happens, the stories its moments are of; of people and what is between them, those the moments show.
        const wanted = e.names.length > 0 ? e.names.every((n) => names.has(n)) : e.moments.some((m) => its.has(m.id));
        if (!wanted || e.text.length + 2 > left) return false;
        left -= e.text.length + 2;
        return true;
      });
      return kept.length > 0 ? [{ mediaId: u.mediaId, title: accountTitle(nameOf(u.mediaId)), text: kept.map((e) => e.text).join("\n\n"), momentIds: [] }] : [];
    })
    .map((d, i) => ({ label: `W${i + 1}`, ...d }));
}

/** What the researcher is told of these documents, and of the claims made from them. */
export const ACCOUNT_RESEARCH_ADDENDUM = `Documents labelled W1, W2 and so on are neither transcripts nor notes of a moment. Each is an earlier model's account of one whole film, written after watching all of it, one entry to a paragraph: who somebody is, what passes between people, and what happens. They are there so that a stranger can be told who is who and how a thing came out:
- An entry can support a claim that says who somebody is (what they do, whose family, who works for whom, who is married to whom by then), what somebody did, or how something came out, where the entry says so outright.
- What an entry says of why somebody did it, what they feel, know or mean, or what it shows about them is that model's opinion: never make a claim of it. What it marks as probable or not certain, a claim marks too, or leaves out.
- A passage is copied exactly, as whole words, from one entry, and is cited with its W label. Never quote the words an entry begins with, such as "Who somebody is:". Where a transcript or a note you have shows the same, cite a passage of it beside the entry's; where one says otherwise, leave the claim out.
- Such claims go in "people", apart from "claims" and outside their number: first what a newcomer needs about everybody the treatment turns on, and how every event came out, each as one plain sentence with one fact in it.`;

/** What the verifier is told of a passage cited from such an account. */
export const ACCOUNT_VERIFIER_ADDENDUM = `Some passages are cited from an account of a whole film, written by an earlier model after it watched all of it. Such a passage is shown inside its whole entry, which begins with ${Object.values(HEADS).map((h) => `"${h}"`).join(", ")}, and is not the note of one moment:
- An entry can establish who somebody is (what they do, whose family, who works for whom), what somebody did, and how a thing came out, as far as it says so outright. The rule above that a name in a note shows nothing more about a person is for notes of a moment, not for these.
- What it says of why somebody did it, what they feel, want, know or mean, or what something shows about them is that model's opinion. It never establishes a fact: a claim that states it is at most "partial".
- What it marks as probable, perhaps or not certain makes a claim that states it as certain at most "partial".
- Where another passage cited for the same claim says otherwise, the claim is not supported.`;

/** What the models that judge and correct a chapter are told of an observation that rests on one. */
export const ACCOUNT_EDITOR_ADDENDUM = `Some observations rest on an account of a whole film, written by an earlier model after it watched all of it. Its entry is shown whole. It supports a line that says who somebody is, what somebody did or how a thing came out, as far as the entry says so outright. What it says of why, or of what somebody feels, knows or means, supports a line only where the line gives it as a reading.`;
