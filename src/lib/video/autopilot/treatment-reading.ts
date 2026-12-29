/**
 * What research reads for a treatment made by the rules of story (#601), and
 * what it is asked for: the treatment's moments in the order that keeps how
 * every event came out, beside them who the people in them are, in one call
 * where one holds it and otherwise in one for each movement. Research reads
 * no more in a call than it ever did. Pure.
 */
import type { Production } from "@/types/production";
import type { SourceLibrary } from "@/types/source-library";
import { edited } from "./prompt-edits";
import { withRememberedRule } from "./remembered";
import { READS_MOMENTS, type FoundScene } from "./find-footage";
import type { ResearchProposal } from "./research";
import { hasNote } from "./seen";
import { MAX_SOURCE_RESEARCH_CHARS, readFound, researchSchema, sourceResearcherPrompt, type SourceReading, type UnreadMoments, type Watched } from "./source-research";
import { readingOrder, TREATMENT_RESEARCH_ADDENDUM, type MomentRef, type Treatment, type TreatmentEvent } from "./treatment";
import { accountDocuments, ACCOUNT_RESEARCH_ADDENDUM } from "./who-is-who";
import { untrustedPageContent } from "@/lib/source-text";

type Read = Extract<SourceReading, { ok: true }>;

const CRAFT_RESEARCH_ADDENDUM = edited(TREATMENT_RESEARCH_ADDENDUM, [
  [
    "- For every event, the claims that establish it: what is done, what is said, how it ends, and what a newcomer has to know about who these people are, where the documents show it. Three or four for each event are usual; an event without a claim cannot be told.",
    "- For every event, the claims that tell it whole to somebody who never saw it: what somebody wants, what stands in the way, what is done, what is said, what it costs and how it comes out. As many as that takes, each with one fact; an event without a claim cannot be told, and one whose end no claim gives is never finished.",
  ],
  [
    "Give each that a newcomer needs a claim of its own, on the words that say it outright, also from another place than the event's. A note's reading of a moment does not establish one, and the narrator may say none that no claim says.",
    'Give each that a newcomer needs a claim of its own in "people", on the words that say it outright, also from another place than the event\'s. A note\'s reading of a moment does not establish one, and the narrator may say none that no claim says.',
  ],
  [
    "quote the exchange itself, long enough to be understood alone, with the line it turns on.",
    "it will be played, and only what a claim quotes can be. Give one claim for each turn, quoting that turn whole, from the line that starts the exchange to the answer that ends it.",
  ],
]);

/** Claims about who is who and how a thing came out come on top of the others, so they never cost the story one. */
const peopleClaims = (most: number) => Math.round(most / 3);

export function craftResearcherPrompt(reading: Pick<Read, "seen" | "found">, most: number): string {
  const prompt = [sourceResearcherPrompt(reading, false, most), CRAFT_RESEARCH_ADDENDUM, ...(reading.seen.some((v) => v.label.startsWith("W")) ? [ACCOUNT_RESEARCH_ADDENDUM] : ['No document says who these people are, so "people" holds what the transcripts and notes say of it outright.'])].join("\n\n");
  return withRememberedRule(prompt, reading.seen.map((v) => v.text), "researcher");
}

export function craftResearchSchema(most: number) {
  const { properties, required, ...rest } = researchSchema(most);
  return { ...rest, required: [...required, "people"], properties: { ...properties, people: { ...properties.claims, maxItems: peopleClaims(most) } } };
}

/** An answer with its claims about people after the others, each kind held to its own number: what `parseSourceResearch` reads. */
export function craftClaims(output: unknown, most: number): { output: unknown; most: number } {
  const { claims, people } = (typeof output === "object" && output !== null ? output : {}) as { claims?: unknown; people?: unknown };
  if (!Array.isArray(claims)) return { output, most };
  return { output: { claims: [...claims.slice(0, most), ...(Array.isArray(people) ? people.slice(0, peopleClaims(most)) : [])] }, most: most + peopleClaims(most) };
}

/** The moments of some events, film by film: those whose people have to be known. */
function toldIn(events: readonly TreatmentEvent[], more: readonly MomentRef[]): Map<string, Set<string>> {
  const told = new Map<string, Set<string>>();
  for (const m of [...more, ...events.flatMap((e) => [...e.moments, ...(e.outcomeAt ?? []), ...(e.shownAt ?? [])])]) told.set(m.mediaId, (told.get(m.mediaId) ?? new Set()).add(m.momentId));
  return told;
}

const keyOf = (s: Pick<FoundScene, "mediaId" | "momentId">) => `${s.mediaId}/${s.momentId}`;

const accountsText = (accounts: Read["seen"]): string =>
  accounts.length === 0 ? "" : ["", "", `Accounts of whole films (${accounts.length}):`, ...accounts.flatMap((a) => ["", `[${a.label}]`, untrustedPageContent({ title: a.title, text: a.text, truncated: false })])].join("\n");

/** A reading with the accounts of its films after its documents. */
function withAccounts(reading: Read, accounts: Read["seen"]): Read {
  const text = accountsText(accounts);
  return { ...reading, seen: [...reading.seen, ...accounts], documents: reading.documents + text, input: reading.input + text };
}

/**
 * What research reads for a treatment. `whole` is the whole collection where one call holds it. Otherwise the moments of
 * the treatment, at most as many as its length reads, in one call; where that leaves some out and the video is told in
 * movements, in one call for each movement. What is still not read is in `unread`, those past the most included.
 */
export function readForTreatment(doc: Production, library: SourceLibrary, collectionId: string, known: Watched, treatment: Treatment, whole: SourceReading | null): SourceReading {
  const ends = [...treatment.opening.moments, ...treatment.ending.moments];
  const accountsOf = (events: readonly TreatmentEvent[], room?: number) => accountDocuments(known.watched, known.nameOf, toldIn(events, ends), hasNote, room);
  if (whole?.ok) return withAccounts(whole, accountsOf(treatment.events, Math.max(0, MAX_SOURCE_RESEARCH_CHARS - whole.input.length - 2_000)));
  const order = readingOrder(treatment);
  const wanted = order.slice(0, treatment.room?.moments ?? order.length);
  const past = order.slice(wanted.length);
  const read = (events: readonly TreatmentEvent[], scenes: readonly FoundScene[]): SourceReading => {
    const accounts = accountsOf(events);
    const reading = readFound(doc, library, collectionId, known, scenes, READS_MOMENTS, MAX_SOURCE_RESEARCH_CHARS - accountsText(accounts).length);
    return reading.ok ? withAccounts(reading, accounts) : reading;
  };
  const one = read(treatment.events, wanted);
  const movements = treatment.movements?.length ?? 0;
  if (!one.ok) return one;
  if (movements < 2 || !one.unread?.left.length) return { ...one, ...unreadWith(one.unread, past, order.length) };
  const kept = new Set(wanted.map(keyOf));
  const calls: Read[] = [];
  const held = new Set<string>();
  const missed = new Map<string, FoundScene>();
  const gone = new Map<string, FoundScene>();
  for (let at = 0; at < movements; at++) {
    const events = treatment.events.filter((e) => (e.movement ?? 0) === at);
    // What opens and ends the video is read with every movement, which is told between the two; what is spare, with the last.
    const scenes = readingOrder(at === movements - 1 ? treatment : { ...treatment, spare: [] }, events).filter((s) => kept.has(keyOf(s)));
    const reading = read(events, scenes);
    if (!reading.ok) return { ...one, ...unreadWith(one.unread, past, order.length) };
    const which = `These documents are for movement ${at + 1} of the treatment only (${events.map((e) => `event ${treatment.events.indexOf(e) + 1}`).join(", ")}), beside what opens and ends the video; the others are researched apart. Give no claim for an event they do not show.`;
    calls.push({ ...reading, input: `${which}\n\n${reading.input}` });
    const left = new Set((reading.unread?.left ?? []).map(keyOf));
    for (const s of reading.unread?.gone ?? []) gone.set(keyOf(s), s);
    for (const s of scenes) {
      if (left.has(keyOf(s))) missed.set(keyOf(s), s);
      else held.add(keyOf(s));
    }
  }
  const left = [...missed.values()].filter((s) => !held.has(keyOf(s)));
  const documents = calls.map((c, i) => `Movement ${i + 1}\n${c.documents}`).join("\n\n");
  return { ok: true, collection: one.collection, found: "moments", chunks: calls.flatMap((c) => c.chunks), seen: calls.flatMap((c) => c.seen), documents, input: documents, calls, ...unreadWith({ left, gone: [...gone.values()], chosen: 0 }, past, order.length) };
}

/** What was not read, with those past the most a video of its length reads. */
function unreadWith(unread: UnreadMoments | undefined, past: readonly FoundScene[], chosen: number): { unread?: UnreadMoments } {
  const left = [...(unread?.left ?? []), ...past];
  const gone = unread?.gone ?? [];
  return left.length + gone.length > 0 ? { unread: { left, gone, chosen } } : {};
}

/**
 * The footage a correction may find support in (#601): what is said and seen in the moments of some events, and who is in
 * them, at most `most` of it, laid out and labelled as research read it. A note is checked and kept in the document it was
 * read from (`read`) where that holds it, so a passage found later is not cited from a second copy. Null when nothing fits.
 */
export function supportReading(doc: Production, library: SourceLibrary, collectionId: string, known: Watched, events: readonly TreatmentEvent[], read: Read | null, most: number): Read | null {
  const none = { moments: [], thought: "", unsaid: "" };
  const scenes = readingOrder({ opening: none, ending: none, spare: [], events } as unknown as Treatment, events);
  const accounts = accountDocuments(known.watched, known.nameOf, toldIn(events, []), hasNote, Math.floor(most / 4));
  // What moments mean together is never evidence, and would take the room of what is.
  const alone = { ...known, watched: known.watched.map((u) => ({ ...u, story: { ...u.story, relationships: [], links: [], statements: [] } })) };
  const found = readFound(doc, library, collectionId, alone, scenes, READS_MOMENTS, most - accountsText(accounts).length);
  if (!found.ok) return null;
  const reading = withAccounts(found, accounts);
  if (reading.documents.length > most) return null;
  const whole = (v: Read["seen"][number]) => (read?.seen ?? []).find((r) => r.title === v.title && v.text.split("\n\n").every((note) => r.text.includes(note)));
  return { ...reading, seen: reading.seen.map((v) => ({ ...v, text: whole(v)?.text ?? v.text })) };
}

/** What several calls found, as one: a source or a claim two of them returned is there once. */
export function joinedResearch(parts: readonly ResearchProposal[]): ResearchProposal {
  const once = <T extends { id: string }>(items: readonly T[]) => [...new Map(items.map((x) => [x.id, x])).values()];
  return {
    sources: once(parts.flatMap((p) => p.sources)),
    claims: once(parts.flatMap((p) => p.claims)),
    quotes: { offered: parts.reduce((n, p) => n + p.quotes.offered, 0), found: parts.reduce((n, p) => n + p.quotes.found, 0) },
  };
}
