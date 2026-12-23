/**
 * What the Studio's library and home screens show of a media file (#498): a
 * readable title and episode code read from the name it was imported with,
 * and running times. Pure, so the reading of names is tested.
 */

export interface MediaLabel {
  /** The episode or film title, e.g. "Pilot"; the cleaned file name when none can be read. */
  title: string;
  /** "S01E01" when the name carries one. */
  episode: string | null;
  /** What precedes the episode code, e.g. "Show (2004)". */
  series: string | null;
}

const EXTENSION = /\.[A-Za-z0-9]{2,4}$/;
/** Release details in brackets: "(1080p BluRay x265)", "[WEB-DL]". A year alone, "(2004)", is kept. */
const RELEASE = /\s*[([](?!\d{4}[)\]])[^()[\]]*[)\]]/g;
/** "S01E05", "s1.e5" or "1x05"; a frame size such as "1920x1080" or a shape such as "9x16" is not one,
 * nor is a codec after a channel count, "5.1x264". A double episode, "S02E01E02", and a revision, "S02E01v2", go by their first code. */
const EPISODE = /\b(?:[Ss](\d{1,2})[ ._-]?[Ee](\d{1,3})(?:-?[Ee]\d{1,3}|[Vv]\d)*|(?!(?:9x16|16x10|\dx26[456])\b)(\d{1,2})x(\d{2,3}))\b/;

export function mediaLabel(originalName: string): MediaLabel {
  let base = originalName.replace(EXTENSION, "").replace(RELEASE, "").replace(/[._]+/g, " ").replace(/\s+/g, " ").trim();
  // A name written with hyphens for spaces ("film-2010-1080p") reads as words; a name with spaces keeps its hyphens.
  if (!/\s/.test(base)) base = base.replace(/-+/g, " ").trim();
  const match = EPISODE.exec(base);
  if (!match) return { title: base || originalName, episode: null, series: null };
  const episode = `S${(match[1] ?? match[3]).padStart(2, "0")}E${(match[2] ?? match[4]).padStart(2, "0")}`;
  const clean = (s: string) => s.replace(/^[\s\-\u2013\u2014:]+|[\s\-\u2013\u2014:]+$/g, "").trim();
  const series = clean(base.slice(0, match.index)) || null;
  const title = clean(base.slice(match.index + match[0].length)) || episode;
  return { title, episode, series };
}

/**
 * Where a film's thumbnail frame is taken: a fifth of the way in, past the
 * titles and the black most films open on (a stored poster is the first
 * frame). Null without a duration, so the poster is shown instead.
 */
export function thumbnailAtUs(durationUs: number | null | undefined): number | null {
  return typeof durationUs === "number" && durationUs > 0 ? Math.round(durationUs / 5) : null;
}

/** A running time: "4:05", "44:05" or "1:02:03". */
export function runningTime(us: number): string {
  const total = Math.max(0, Math.round(us / 1_000_000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** A length in words: "5 min", "45 sec", "1 h 4 min". */
export function lengthWords(us: number): string {
  const total = Math.round(us / 1_000_000);
  if (total < 60) return `${total} sec`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
