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

/** What was written: videos by their addresses, one or more channels, or words to look for. `unknown` is an address that is neither. */
export type Wanted = { kind: "videos"; addresses: string[] } | { kind: "channels"; addresses: string[] } | { kind: "research" } | { kind: "unknown"; address: string } | null;

export function wantedOf(text: string): Wanted {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0) return null;
  const isAddress = (p: string) => /^https?:\/\//i.test(p) || /^(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(p);
  // A sentence that holds an address is a request in words.
  if (!parts.every(isAddress)) return { kind: "research" };
  const channels = parts.filter((p) => youtubeChannel(p));
  if (channels.length === parts.length) return { kind: "channels", addresses: channels };
  const other = parts.find((p) => !youtubeVideo(p));
  return other ? { kind: "unknown", address: other } : { kind: "videos", addresses: parts };
}
