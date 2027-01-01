/** What an address or a person's words ask the Thumbnail Library to learn from (#609). Pure, for the server and the page. */
import { youtubeVideo } from "@/lib/video/motion/youtube";

export type ChannelName = { id: string } | { handle: string } | { user: string };

/** The channel an address names; null when it is no channel's. */
export function youtubeChannel(address: string): ChannelName | null {
  const text = address.trim();
  if (text.length > 300) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname) || url.port || url.username || url.password) return null;
  let parts: string[];
  try {
    parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const [first = "", second = ""] = parts;
  if (/^@[\p{L}\p{N}._·-]{2,60}$/u.test(first)) return { handle: first.slice(1) };
  if (first === "channel" && /^UC[\w-]{22}$/.test(second)) return { id: second };
  if ((first === "user" || first === "c") && /^[\p{L}\p{N}._-]{1,100}$/u.test(second)) return { user: second };
  return null;
}
export const channelSaid = (c: ChannelName): string => ("id" in c ? c.id : "handle" in c ? `@${c.handle}` : c.user);
export const channelAddress = (c: ChannelName): string => `https://www.youtube.com/${"id" in c ? `channel/${c.id}` : "handle" in c ? `@${c.handle}` : `user/${c.user}`}`;

/** Places whose videos CreatorBrio does not fetch: nothing is ever downloaded from them. */
const ELSEWHERE: [RegExp, string][] = [
  [/(?:^|\.)(?:instagram\.com|instagr\.am)$/, "Instagram"],
  [/(?:^|\.)tiktok\.com$/, "TikTok"],
  [/(?:^|\.)(?:facebook\.com|fb\.watch)$/, "Facebook"],
  [/(?:^|\.)(?:x\.com|twitter\.com)$/, "X"],
  [/(?:^|\.)vimeo\.com$/, "Vimeo"],
  [/(?:^|\.)linkedin\.com$/, "LinkedIn"],
];
const platformOf = (address: string): string | null => {
  const host = /^(?:https?:\/\/)?([a-z0-9.-]+\.[a-z]{2,})(?:[/?#]|$)/i.exec(address)?.[1].toLowerCase();
  return (host && ELSEWHERE.find(([is]) => is.test(host))?.[1]) || null;
};

/**
 * What was written: videos by their addresses, perhaps with what is wanted from them, one or more channels, or words to look for.
 * `elsewhere` is a video on a platform nothing is taken from; `unknown` is an address that is none of these.
 */
export type Wanted = { kind: "videos"; addresses: string[]; wish?: string } | { kind: "elsewhere"; platform: string; wish: string } | { kind: "channels"; addresses: string[] } | { kind: "research" } | { kind: "unknown"; address: string } | null;

export function wantedOf(text: string): Wanted {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0) return null;
  const isAddress = (p: string) => /^[(\[<"']*https?:\/\//i.test(p) || /^(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(p);
  // Whoever writes a sentence ends it: the full stop is none of the address.
  const names = (p: string) => isAddress(p) || platformOf(p) !== null;
  const it = parts.filter(names).length > 1 ? "these videos" : "this video";
  // "What is shown in <address>" still says of what without the address.
  const words = parts.flatMap((p, i) => (!names(p) ? [p] : /^(?:in|inside|from|of|on|at|with|about|by)$/i.test(parts[i - 1] ?? "") ? [it] : []));
  const addresses = parts.filter(names).map((p) => p.replace(/[.,;:!?)\]>"']+$/, "").replace(/^[(\[<"']+/, ""));
  const wish = words.join(" ");
  const platform = addresses.map(platformOf).find(Boolean);
  if (platform) return { kind: "elsewhere", platform, wish };
  if (wish && addresses.length > 0 && addresses.every((a) => youtubeVideo(a))) return { kind: "videos", addresses, wish };
  // A sentence that holds an address is a request in words.
  if (!parts.every(isAddress)) return { kind: "research" };
  const channels = parts.filter((p) => youtubeChannel(p));
  if (channels.length === parts.length) return { kind: "channels", addresses: channels };
  const other = parts.find((p) => !youtubeVideo(p));
  return other ? { kind: "unknown", address: other } : { kind: "videos", addresses: parts };
}
