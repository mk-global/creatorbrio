/**
 * Public YouTube videos as references (#530): what an address names, and what
 * YouTube itself says of it. The only thing asked of YouTube is its public
 * oEmbed answer, which gives a title, a channel and a shape. The video is never
 * fetched, whatever is refused: only Gemini watches it, under Google's own
 * terms (`gemini.ts`).
 */
import { plainWords } from "./words";
import { addressOf } from "./youtube-address";

export interface WebVideo {
  videoId: string;
  title: string;
  channel: string;
  /** The shape YouTube shows it in. */
  width: number;
  height: number;
  /** How long it is, as far as whoever watched it could tell; null before. */
  durationUs: number | null;
}

export class WebVideoFailure extends Error {
  constructor(readonly code: "not_an_address" | "video_not_public" | "video_not_found" | "youtube_unreachable", message: string) {
    super(message);
  }
}

const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "www.youtube-nocookie.com", "youtu.be"]);
const ID = /^[\w-]{11}$/;

/** 62, 62s, 1m2s or 1h2m3s. */
function momentIn(text: string | null): number | null {
  const m = /^(?:(\d{1,2})h)?(?:(\d{1,3})m)?(?:(\d{1,6})s?)?$/.exec(text ?? "");
  if (!m || !text) return null;
  return (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1e6;
}

/** The video an address names, and the moment in it when it names one; null when it is no YouTube video. */
export function youtubeVideo(address: string): { videoId: string; atUs: number | null } | null {
  const text = address.trim();
  if (text.length > 2_000) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!HOSTS.has(url.hostname) || url.port || url.username || url.password) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const id = url.hostname === "youtu.be" ? parts[0] : parts[0] === "watch" ? url.searchParams.get("v") : ["shorts", "embed", "live", "v"].includes(parts[0]) ? parts[1] : null;
  return id && ID.test(id) ? { videoId: id, atUs: momentIn(url.searchParams.get("t") ?? url.searchParams.get("start")) } : null;
}

/** Where tests put a stand-in for YouTube and Gemini: an address on this computer, and nothing else. */
export function standIn(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const at = env.CREATORBRIO_WATCH_STANDIN;
  return at && /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(at) ? at : null;
}

/** What YouTube says of a public video. One that is private, removed or may not be shown elsewhere is told as that, and nothing else is tried. */
export async function publicVideo(videoId: string, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<WebVideo> {
  let answer: Response;
  try {
    answer = await fetchImpl(`${standIn() ?? "https://www.youtube.com"}/oembed?format=json&url=${encodeURIComponent(addressOf(videoId))}`, {
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
    });
  } catch {
    throw new WebVideoFailure("youtube_unreachable", "YouTube could not be reached. Check the connection and try again.");
  }
  if (!answer.ok) {
    await answer.body?.cancel().catch(() => undefined);
    if (answer.status === 401 || answer.status === 403) throw new WebVideoFailure("video_not_public", "This video is private, or its owner does not allow it to be shown elsewhere, so it is not studied.");
    if (answer.status === 400 || answer.status === 404) throw new WebVideoFailure("video_not_found", "There is no public video at this address. It may have been removed or made private.");
    throw new WebVideoFailure("youtube_unreachable", "YouTube did not say what this video is. Try again later.");
  }
  const said = (await answer.json().catch(() => null)) as Record<string, unknown> | null;
  const title = plainWords(said?.title, 200);
  if (!title) throw new WebVideoFailure("youtube_unreachable", "YouTube did not say what this video is. Try again later.");
  const side = (v: unknown, otherwise: number) => (typeof v === "number" && v >= 1 && v <= 10_000 ? Math.round(v) : otherwise);
  const [width, height] = [side(said?.width, 16), side(said?.height, 9)];
  return { videoId, title, channel: plainWords(said?.author_name, 120), width, height, durationUs: null };
}
