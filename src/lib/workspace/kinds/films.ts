/** Footage: films, their moments and what moments mean together. Their stores are the media registry and the source library (`src/lib/video/media/`, `src/lib/video/library/`). */
import { readFile } from "node:fs/promises";

import { timeUs, ToolRefusal } from "@/lib/claude-session/read";
import type { Transcript } from "@/types/production";
import type { MediaUnderstanding, Moment } from "@/types/understanding";
import { readAnalysis } from "@/lib/video/library/snapshot";
import { findablesOf, partKind, partNote, speakersNote, STORY_PARTS, TOLD_AS, toWhom, type StoryPart } from "@/lib/video/library/understanding/moment-index";
import { pictureName, picturePath } from "@/lib/video/library/understanding/store";
import type { MediaRecord } from "@/lib/video/media/registry";
import { loadPictures } from "@/lib/video/render/pictures";
import { mediaLabel, runningTime } from "@/lib/video/studio/media-labels";
import type { ApiContext } from "@/lib/video/production/api/handlers";
import { shown } from "../drawing";
import { filmsOf } from "../film-notes";
import { item, type Desk, type KindOf } from "../types";

const AWAY = "Its drive is away just now, so its pictures, sound and words cannot be had; what is written here is from its notes.";
const AWAY_UNREAD = "Its drive is away, and there is no copy of its notes here yet, so what is known of it cannot be read until the drive is back. That says nothing of whether it was watched.";
export const titleOf = (record: Pick<MediaRecord, "originalName">): string => {
  const { series, episode, title } = mediaLabel(record.originalName);
  return [...new Set([series, episode, title])].filter(Boolean).join(" ");
};

const filmOf = async (ctx: ApiContext, mediaId: string) => (await filmsOf(ctx)).find((f) => f.record.mediaId === mediaId) ?? null;
const isAway = async (ctx: ApiContext, mediaId: string): Promise<boolean> => (await ctx.media.unreachable([mediaId])).has(mediaId);

/** What changes when a film is added, watched or put in another collection. */
async function stamp(ctx: ApiContext): Promise<string> {
  const films = await filmsOf(ctx);
  return films.map(({ record, understanding, away }) => `${record.mediaId} ${record.originalName} ${record.collection?.id} ${away ? "away" : ""} ${understanding?.by.version ?? "-"} ${understanding?.moments.length ?? 0}`).join("\n");
}

/** What is said between two times, each speaker's words together, as far as the transcript can be read. */
function spoken(transcript: Transcript | null, { said }: Pick<Moment, "said">): string[] {
  if (!transcript) return [];
  return said.map((s) => {
    const words = transcript.words.filter((w) => w.kind === "word" && w.startUs >= s.startUs && w.endUs <= s.endUs).map((w) => w.text).join(" ");
    return `  ${runningTime(s.startUs)} ${s.by === null ? "someone" : s.sure ? s.by : `perhaps ${s.by}`}${toWhom(s.to)}: "${words}"`;
  });
}

const momentLine = (mediaId: string, m: Moment) => `- moment:${mediaId}/${m.id} ${runningTime(m.startUs)} to ${runningTime(m.endUs)}${m.told === "now" ? "" : ` (${TOLD_AS[m.told]})`}: ${m.place}. ${m.seen}`;

/** Frames of a film at these times, from the film itself. */
async function frames(desk: Desk, record: MediaRecord, times: readonly number[]): Promise<Array<{ label: string; bytes: Buffer }>> {
  if (await isAway(desk.ctx, record.mediaId)) throw new ToolRefusal(AWAY);
  const loaded = await loadPictures(desk.ctx.media, new Map([[record.mediaId, record]]), times.map((frameUs) => ({ mediaId: record.mediaId, frameUs })), "export", desk.signal);
  return loaded.map(({ bytes }, i) => ({ label: runningTime(times[i]), bytes }));
}
function time(at: string, record: MediaRecord): number {
  const us = timeUs(at);
  if (us === null || us >= (record.facts.durationUs ?? 0)) throw new ToolRefusal(`"${at}" is not a time of this film, which runs ${runningTime(record.facts.durationUs ?? 0)}. Write "12:34.5".`);
  return us;
}

export const films: KindOf = {
  kind: "film",
  what: "Footage the person keeps: whole films and episodes, watched and understood.",
  stamp,
  items: async (ctx) =>
    (await filmsOf(ctx)).map(({ record, understanding, away }) =>
      item("film", record.mediaId, { name: titleOf(record), note: `${runningTime(record.facts.durationUs ?? 0)}. ${understanding?.story.synopsis ?? (away ? "Its drive is away, so its notes cannot be read." : "Not watched yet.")}`, text: [record.originalName, ...(understanding?.story.people.map((p) => `${p.name}, ${p.role}`) ?? []), ...(understanding?.story.threads.map((t) => `${t.title} ${t.story}`) ?? [])].join(" "), at: record.collection?.at ?? record.importedAt })
    ),
  async open(desk, id) {
    const film = await filmOf(desk.ctx, id);
    if (!film) return null;
    const { record, understanding: u } = film;
    const about = `${record.originalName}, ${runningTime(record.facts.durationUs ?? 0)}, in the collection "${record.collection!.id}"`;
    if (!u) return { name: titleOf(record), text: [about, film.away ? AWAY_UNREAD : "Nobody has watched it yet, so its moments are not known."].join("\n") };
    const head = [about, ...((await isAway(desk.ctx, id)) ? [AWAY] : [])];
    return {
      name: titleOf(record),
      text: [
        ...head, "", u.story.synopsis, "",
        "PEOPLE", ...u.story.people.map((p) => `- ${p.name}${p.named ? "" : " (not named)"}: ${p.role}. ${p.look} ${p.arc}`),
        "STORYLINES", ...u.story.threads.map((t) => `- ${t.title}: ${t.story}`),
        "WHAT MOMENTS MEAN TOGETHER", ...STORY_PARTS.flatMap((of) => u.story[of].map((_, at) => `- story:${id}/${of}/${at} ${partKind(u.story, { of, at })}: ${partNote(u.story, { of, at })}`)),
        "MOMENTS", ...u.moments.map((m) => momentLine(id, m)),
      ].join("\n"),
    };
  },
  async look(desk, id, { at }) {
    const film = await filmOf(desk.ctx, id);
    if (!film) return null;
    const { record } = film;
    const length = record.facts.durationUs ?? 0;
    const times = at.length > 0 ? at.map((t) => time(t, record)) : Array.from({ length: 12 }, (_, i) => Math.round((length * (i + 0.5)) / 12));
    return shown(await frames(desk, record, times));
  },
  async picture(desk, id, at) {
    const film = await filmOf(desk.ctx, id);
    if (!film) return null;
    if (!at) throw new ToolRefusal('Say which picture of the film: "at": "12:34.5".');
    const [{ bytes }] = await frames(desk, film.record, [time(at, film.record)]);
    return { bytes, name: `${titleOf(film.record)}, ${at}` };
  },
};

async function momentOf(ctx: ApiContext, own: string): Promise<{ record: MediaRecord; u: MediaUnderstanding; m: Moment } | null> {
  const [mediaId, momentId] = own.split("/");
  const film = await filmOf(ctx, mediaId);
  const m = film?.understanding?.moments.find((x) => x.id === momentId);
  return film?.understanding && m ? { record: film.record, u: film.understanding, m } : null;
}

export const moments: KindOf = {
  kind: "moment",
  what: "One thing that happens in a film: what is seen, who is there, who says what, and its best pictures.",
  stamp,
  items: async (ctx) =>
    (await filmsOf(ctx)).flatMap(({ record, understanding }) => {
      if (!understanding) return [];
      const title = titleOf(record);
      return findablesOf(understanding, title, false).filter((f) => f.part === null).map((f) => {
        const [m] = f.moments;
        // What a moment is found by names it well enough; its name is not repeated for it.
        return { ...item("moment", `${record.mediaId}/${m.id}`, { name: `${title} at ${runningTime(m.startUs)}`, note: `${m.told === "now" ? "" : `${TOLD_AS[m.told]}. `}${m.seen}` }), text: f.text };
      });
    }),
  async open(desk, own) {
    const found = await momentOf(desk.ctx, own);
    if (!found) return null;
    const { record, u, m } = found;
    const away = await isAway(desk.ctx, record.mediaId);
    const transcript = away ? null : ((await readAnalysis(desk.ctx.media, record.mediaId).catch(() => null))?.transcript ?? null);
    const at = u.moments.indexOf(m);
    const pictures = away ? [] : (await Promise.all(m.pictures.map(async (p, i) => ({ label: `Picture ${i + 1}, ${runningTime(p.atUs)}`, bytes: await readFile(picturePath(desk.ctx.media, record, u.by, pictureName(m.id, i))).catch(() => null) })))).flatMap(({ label, bytes }) => (bytes ? [{ label, bytes }] : []));
    return {
      name: `${titleOf(record)} at ${runningTime(m.startUs)}`,
      text: [
        `film:${record.mediaId}, ${runningTime(m.startUs)} to ${runningTime(m.endUs)}${m.told === "now" ? "" : `. ${TOLD_AS[m.told]}`}`,
        ...(away ? [AWAY] : []),
        `${m.place}. ${m.seen}`,
        ...(m.reading ? [`An interpretation: ${m.reading}`] : []),
        ...(m.feeling ? [`Feeling: ${m.feeling}`] : []),
        `With: ${m.people.map((p) => `${p.who}${p.basis === "unknown" ? " (not named)" : ""}`).join(", ") || "nobody"}. ${speakersNote(m)}`,
        ...(m.said.length > 0 && transcript ? ["Said:", ...spoken(transcript, m)] : []),
        ...m.pictures.map((p, i) => `Picture ${i + 1}, ${runningTime(p.atUs)}: ${p.shows || "not described"}${p.means ? `; could mean ${p.means}` : ""}`),
        ...[u.moments[at - 1], u.moments[at + 1]].flatMap((n, i) => (n ? [`${i === 0 ? "Before" : "After"} it: ${momentLine(record.mediaId, n).slice(2)}`] : [])),
      ].join("\n"),
      blocks: await shown(pictures),
    };
  },
  async look(desk, own, { at }) {
    const found = await momentOf(desk.ctx, own);
    if (!found) return null;
    const { record, m } = found;
    const length = m.endUs - m.startUs;
    const times = at.length > 0 ? at.map((t) => time(t, record)) : Array.from({ length: 8 }, (_, i) => Math.round(m.startUs + (length * (i + 0.5)) / 8));
    return shown(await frames(desk, record, times));
  },
  async picture(desk, own, at) {
    const found = await momentOf(desk.ctx, own);
    if (!found) return null;
    const { record, m } = found;
    const numbered = at !== null && /^\d{1,3}$/.test(at);
    const chosen = at === null ? m.pictures[0] : numbered ? m.pictures[Number(at) - 1] : undefined;
    if (numbered && !chosen) throw new ToolRefusal(`This moment has ${m.pictures.length === 0 ? "no pictures" : m.pictures.length === 1 ? "one picture" : `pictures 1 to ${m.pictures.length}`}, so there is no ${at}. For another time of the film write "12:34.5".`);
    const us = chosen?.atUs ?? (at === null ? m.startUs : time(at, record));
    const [{ bytes }] = await frames(desk, record, [us]);
    return { bytes, name: `${titleOf(record)}, ${runningTime(us)}` };
  },
};

export const stories: KindOf = {
  kind: "story",
  what: "What several moments of a film mean together: links, relationships, themes, and things said that matter later.",
  stamp,
  items: async (ctx) =>
    (await filmsOf(ctx)).flatMap(({ record, understanding }) => {
      if (!understanding) return [];
      const title = titleOf(record);
      return findablesOf(understanding, title, false).flatMap(({ part, text }) => (part ? [{ ...item("story", `${record.mediaId}/${part.of}/${part.at}`, { name: `${title}: ${partKind(understanding.story, part)}`, note: partNote(understanding.story, part) }), text }] : []));
    }),
  async open(desk, own) {
    const [mediaId, of, at] = own.split("/");
    const film = await filmOf(desk.ctx, mediaId);
    const u = film?.understanding;
    const part = { of, at: Number(at) } as StoryPart;
    if (!film || !u || !STORY_PARTS.includes(part.of) || !u.story[part.of][part.at]) return null;
    const ids = new Set(u.story[part.of][part.at].moments);
    return { name: `${titleOf(film.record)}: ${partKind(u.story, part)}`, text: [`film:${mediaId}`, partNote(u.story, part), "It rests on:", ...u.moments.filter((m) => ids.has(m.id)).map((m) => momentLine(mediaId, m))].join("\n") };
  },
};
