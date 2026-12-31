/**
 * What the Thumbnail Library asks of YouTube (#609), and nothing else:
 *
 * - its public description of one video (oEmbed): title and channel;
 * - that video's picture, looked at in memory and never kept;
 * - with the person's own free key (`YOUTUBE_API_KEY`), its Data API: which
 *   videos a channel has, and their public views, date and length. What it
 *   says is kept at most 30 days, is shown as YouTube's, and no figure of our
 *   own is worked out from it, as its developer policies ask.
 *
 * YouTube's pages, search and feeds are closed to machines by its terms and
 * its robots.txt, so they are never read, whatever is refused.
 */
import { plainWords } from "@/lib/video/motion/words";
import { publicVideo, standIn, WebVideoFailure, youtubeVideo } from "@/lib/video/motion/youtube";
import type { ChannelName } from "./address";
import { withoutBars } from "./look";
import type { YouTubeFacts } from "./types";

export { channelAddress, channelSaid, youtubeChannel, type ChannelName } from "./address";
export { publicVideo, WebVideoFailure, youtubeVideo };

const API = "https://www.googleapis.com/youtube/v3";
const PAGE = 50;
/** Shorts are shown without a thumbnail and can last this long, in seconds. */
export const SHORT_SECONDS = 180;
/** How long what the Data API said may be kept. It is asked again before. */
export const FACTS_DAYS = 30;
export const REFRESH_DAYS = 25;
const MAX_PICTURE = 5 * 1024 * 1024;

export class YouTubeFailure extends Error {
  constructor(readonly code: "no_key" | "key_refused" | "quota" | "no_channel" | "unreachable", message: string) {
    super(message);
  }
}

export const youtubeKey = (env: Readonly<Record<string, string | undefined>> = process.env): string | null => env.YOUTUBE_API_KEY?.trim() || null;

/** A video's picture as it is now, in the video's shape; null when YouTube has none. */
export async function videoPicture(videoId: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<Buffer | null> {
  let answer: Response;
  try {
    answer = await fetchImpl(`${standIn() ?? "https://i.ytimg.com"}/vi/${videoId}/hqdefault.jpg`, { redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(20_000), signal]) });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new YouTubeFailure("unreachable", "YouTube could not be reached.");
  }
  if (answer.status === 429 || answer.status >= 500) {
    await answer.body?.cancel().catch(() => undefined);
    throw new YouTubeFailure("unreachable", "YouTube did not send the picture. Try again later.");
  }
  if (!answer.ok || !/^image\//.test(answer.headers.get("content-type") ?? "") || Number(answer.headers.get("content-length") ?? 0) > MAX_PICTURE) {
    await answer.body?.cancel().catch(() => undefined);
    return null;
  }
  const picture = Buffer.from(
    await answer.arrayBuffer().catch((error: unknown) => {
      if (signal.aborted) throw error;
      throw new YouTubeFailure("unreachable", "YouTube could not be reached.");
    })
  );
  return picture.length > MAX_PICTURE ? null : withoutBars(picture);
}

type Json = Record<string, unknown>;
const asObject = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const asList = (v: unknown): Json[] => (Array.isArray(v) ? v.map(asObject) : []);

async function api(path: string, query: Record<string, string>, signal: AbortSignal, fetchImpl: typeof fetch): Promise<Json> {
  const key = youtubeKey();
  if (!key) throw new YouTubeFailure("no_key", "No YouTube key is set up.");
  let answer: Response;
  try {
    // The key travels in a header, so it is in no address that could be logged.
    answer = await fetchImpl(`${standIn() ?? API}/${path}?${new URLSearchParams(query)}`, { redirect: "error", headers: { "X-Goog-Api-Key": key }, signal: AbortSignal.any([AbortSignal.timeout(20_000), signal]) });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new YouTubeFailure("unreachable", "YouTube could not be reached. Check the connection and try again.");
  }
  const said = asObject(await answer.json().catch(() => null));
  if (answer.ok) return said;
  const reason = String(asList(asObject(said.error).errors)[0]?.reason ?? "");
  if (answer.status === 404) throw new YouTubeFailure("no_channel", "YouTube knows no such channel.");
  if (/quota|rateLimit/i.test(reason)) throw new YouTubeFailure("quota", "The free daily allowance of your YouTube key is used up. It starts again at midnight Pacific time.");
  if (answer.status === 400 || answer.status === 401 || answer.status === 403) throw new YouTubeFailure("key_refused", "YouTube refused the key. Check that YouTube Data API v3 is switched on for it.");
  throw new YouTubeFailure("unreachable", "YouTube did not answer. Try again later.");
}

/** `PT1H2M3S` in seconds. */
export function secondsOf(duration: unknown): number | null {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(typeof duration === "string" ? duration : "");
  return m ? Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3_600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : null;
}

/** What the Data API says of videos now, by id; one it does not know is not among them. One unit of the daily 10,000 for each 50. */
export async function videoFacts(videoIds: readonly string[], signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<Map<string, YouTubeFacts>> {
  const facts = new Map<string, YouTubeFacts>();
  for (let i = 0; i < videoIds.length; i += PAGE) {
    const said = await api("videos", { part: "snippet,statistics,contentDetails", id: videoIds.slice(i, i + PAGE).join(","), maxResults: String(PAGE) }, signal, fetchImpl);
    const readAt = new Date().toISOString();
    for (const item of asList(said.items)) {
      const views = Number(asObject(item.statistics).viewCount);
      const published = Date.parse(String(asObject(item.snippet).publishedAt ?? ""));
      facts.set(String(item.id), { views: Number.isSafeInteger(views) && views >= 0 ? views : null, publishedAt: Number.isNaN(published) ? null : new Date(published).toISOString(), seconds: secondsOf(asObject(item.contentDetails).duration), readAt });
    }
  }
  return facts;
}

export interface ChannelVideos {
  name: string;
  videos: { videoId: string; facts: YouTubeFacts }[];
  /** Left out because they are as short as Shorts. */
  short: number;
  /** There are more, older ones. */
  more: boolean;
}

/** A channel's newest videos, at most `limit`, from its own list of uploads. */
export async function channelVideos(channel: ChannelName, limit: number, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<ChannelVideos> {
  const by: Record<string, string> = "id" in channel ? { id: channel.id } : "handle" in channel ? { forHandle: `@${channel.handle}` } : { forUsername: channel.user };
  const item = asList((await api("channels", { part: "snippet,contentDetails", ...by }, signal, fetchImpl)).items)[0];
  const uploads = String(asObject(asObject(asObject(item).contentDetails).relatedPlaylists).uploads ?? "");
  if (!uploads) throw new YouTubeFailure("no_channel", "YouTube knows no such channel. Open the channel's page and copy its address.");
  const found: ChannelVideos = { name: plainWords(asObject(item.snippet).title, 120), videos: [], short: 0, more: false };
  let page: string | null = "";
  // A channel of Shorts alone would otherwise be read to its beginning.
  for (let read = 0; page !== null && read < limit * 4 + PAGE; read += PAGE) {
    const said: Json = await api("playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: String(PAGE), ...(page ? { pageToken: page } : {}) }, signal, fetchImpl);
    const ids = asList(said.items).map((i) => String(asObject(i.contentDetails).videoId ?? "")).filter((id) => /^[\w-]{11}$/.test(id));
    const facts = await videoFacts(ids, signal, fetchImpl);
    page = typeof said.nextPageToken === "string" ? said.nextPageToken : null;
    for (const videoId of ids) {
      const known = facts.get(videoId);
      if (!known) continue;
      if (known.seconds !== null && known.seconds <= SHORT_SECONDS) found.short++;
      else if (found.videos.length < limit) found.videos.push({ videoId, facts: known });
      else found.more = true;
    }
    if (found.videos.length >= limit) break;
  }
  found.more ||= page !== null;
  return found;
}
