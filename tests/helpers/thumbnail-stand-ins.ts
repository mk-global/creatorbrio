/** Stand-ins for YouTube and Claude in the Thumbnail Library's tests (#609): nothing here leaves this computer. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";

import { ThumbnailFailure, type ThumbnailCall, type ThumbnailCaller } from "@/lib/video/thumbnails/claude";

/** A picture unlike every other number's: blocks of colours of its own. */
export async function drawn(n: number, size = { width: 480, height: 360 }): Promise<Buffer> {
  let seed = n * 7919 + 13;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) % 256;
  const cells = Buffer.from(Array.from({ length: 12 * 9 * 3 }, next));
  return sharp(cells, { raw: { width: 12, height: 9, channels: 3 } }).resize({ ...size, kernel: "nearest", fit: "fill" }).jpeg({ quality: 92 }).toBuffer();
}

export const videoId = (n: number): string => `video${String(n).padStart(6, "0")}`;
export const address = (n: number): string => `https://www.youtube.com/watch?v=${videoId(n)}`;

export interface YouTubeStandIn {
  /** Every path that was asked for. */
  asked: string[];
  /** Videos YouTube does not answer about just now. */
  away: Set<number>;
  /** Videos whose picture it does not send just now. */
  pictureless: Set<number>;
  /** Videos that are private. */
  hidden: Set<number>;
  /** Videos with the picture of another. */
  looksLike: Map<number, number>;
  /** What the channel's list holds, newest first, with their lengths in seconds. */
  uploads: { n: number; seconds: number }[];
  close(): Promise<void>;
}

/** YouTube's public description, pictures and Data API, on this computer. */
export async function youtubeStandIn(setEnv: (name: string, value: string) => void): Promise<YouTubeStandIn> {
  const state: Omit<YouTubeStandIn, "close"> = { asked: [], away: new Set(), pictureless: new Set(), hidden: new Set(), looksLike: new Map(), uploads: [] };
  const numberOf = (id: string) => Number(id.replace("video", ""));
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    state.asked.push(url.pathname + url.search);
    const json = (body: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname === "/oembed") {
      const n = numberOf(new URL(url.searchParams.get("url")!).searchParams.get("v")!);
      if (state.away.has(n)) return json({}, 503);
      return state.hidden.has(n) ? json({}, 401) : json({ title: `Title ${n}`, author_name: n % 2 ? "Odd Channel" : "Even Channel", width: 200, height: 113 });
    }
    if (url.pathname.startsWith("/vi/")) {
      const n = numberOf(url.pathname.split("/")[2]);
      if (state.pictureless.has(n)) return json({}, 503);
      return response.writeHead(200, { "content-type": "image/jpeg" }).end(await drawn(state.looksLike.get(n) ?? n));
    }
    if (url.pathname === "/channels") return json({ items: [{ snippet: { title: "Even Channel" }, contentDetails: { relatedPlaylists: { uploads: "UU1" } } }] });
    if (url.pathname === "/playlistItems") return json({ items: state.uploads.map(({ n }) => ({ contentDetails: { videoId: videoId(n) } })) });
    if (url.pathname === "/videos")
      return json({ items: url.searchParams.get("id")!.split(",").map((id) => ({ id, snippet: { publishedAt: "2026-01-02T00:00:00Z" }, statistics: { viewCount: "1200" }, contentDetails: { duration: `PT${state.uploads.find((u) => videoId(u.n) === id)?.seconds ?? 600}S` } })) });
    return json({}, 404);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  setEnv("CREATORBRIO_WATCH_STANDIN", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  return Object.assign(state, { close: () => new Promise<void>((done) => void (server.closeAllConnections(), server.close(() => done()))) });
}

export type Kind = "study" | "group" | "write" | "find" | "ask" | "meant" | "overview" | "look" | "check" | "choose";
export const kindOf = (call: ThumbnailCall): Kind =>
  call.web ? "find" : (Object.entries(INSIDE).find(([, shape]) => call.system.includes(shape))?.[0] as Kind | undefined) ?? usualKind(call);
/** The calls that look inside a video (#613), by the shape each asks for. */
const INSIDE = { meant: '{"meant":', overview: '{"stretches":', look: '"pictures":[4,5]', check: '"take":"a"', choose: '"more":[{"text"' };
const usualKind = (call: ThumbnailCall): Kind =>
  call.system.includes('"seen":[') ? "study" : call.system.includes('"drafts":{"D1"') ? "group" : call.system.includes('"techniques":[') ? "ask" : "write";
export const wordsOf = (call: ThumbnailCall): string => call.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
/** How many thumbnails a study call holds. */
export const studied = (call: ThumbnailCall): number => call.content.filter((c) => c.type === "text" && /^\d+\. /.test(c.text)).length;

export interface ClaudeStandIn {
  call: ThumbnailCaller;
  calls: { kind: Kind; call: ThumbnailCall }[];
  /** How many calls of a kind were made. */
  made(kind: Kind): number;
  /** What it does instead of its usual answer; undefined for the usual one. */
  instead: (kind: Kind, call: ThumbnailCall, signal: AbortSignal) => unknown;
}

/**
 * Claude as the library's calls need it. It drafts "One lone object" and "Two
 * rivals" by turns, or uses them when the library knows them, and places
 * drafts of one name together.
 */
export function claudeStandIn(): ClaudeStandIn {
  const usual = (kind: Kind, call: ThumbnailCall): unknown => {
    const words = wordsOf(call);
    const known = (name: string) => new RegExp(`(P\\d+)\\. ${name}`).exec(words)?.[1];
    if (kind === "study") {
      const uses = [known("One lone object") ?? "a", known("Two rivals") ?? "b"];
      return {
        seen: Array.from({ length: studied(call) }, (_, i) => ({ n: i + 1, idea: `Idea ${i + 1}`, promise: "An answer", draws: "It is odd", rel: "completes", how: "Each a half", words: i % 3, role: "label", people: i % 2, feeling: "Curious", comp: "object_alone", field: "explainer", small: "clear", uses: [uses[i % 2]] })),
        drafts: [
          { key: "a", name: "One lone object", what: "One object, alone." },
          { key: "b", name: "Two rivals", what: "Two sides face each other." },
        ],
      };
    }
    if (kind === "group") {
      const drafts = [...words.split("THE DRAFTS:")[1].matchAll(/^D(\d+)\. ([^:]+):/gm)];
      const names = [...new Set(drafts.map((d) => d[2]))];
      const place = (name: string) => known(name) ?? `N${names.indexOf(name) + 1}`;
      return { new: names.filter((n) => !known(n)).map((n) => ({ key: place(n), name: n, family: "Contrast", what: `${n}, for any subject.` })), drafts: Object.fromEntries(drafts.map((d) => [`D${d[1]}`, [place(d[2])]])) };
    }
    if (kind === "meant") return { meant: "inside" };
    if (kind === "overview") return { stretches: [] };
    if (kind === "look") return { about: "", examples: [], lessons: [] };
    if (kind === "check") return { seen: [...words.matchAll(/^(\d+)a?\. /gm)].map((m) => ({ n: Number(m[1]), take: "a", thumbnail: true, why: "", box: null, covered: "", over: null, sure: true, same: null, library: false })) };
    // Everything, as for a wish that asks for all of it.
    if (kind === "choose") return { examples: [...words.matchAll(/^(\d+)\. at /gm)].map((m) => Number(m[1])), lessons: [...words.matchAll(/^L(\d+)\. at /gm)].map((m) => Number(m[1])), more: [], known: {}, note: "All of it." };
    if (kind === "find") return { searched: true, channels: [], videos: [] };
    if (kind === "ask") return { techniques: [{ n: "P1", why: "It fits." }, { n: "P99", why: "It does not exist." }], references: [{ n: "R1", why: "It shows it." }], note: "" };
    const ids = [...words.matchAll(/^(T?\d+)\. /gm)].map((m) => m[1]);
    return { patterns: ids.map((n) => ({ n: Number(n.replace("T", "")), why: "It leaves a question.", make: "Choose one thing.", avoid: "When there are many.", title: "It names it.", fits: ["explainer"], layout: [{ role: "headline", x: 60, y: 70, w: 38, h: 28, note: "Two words" }] })) };
  };
  const stand: ClaudeStandIn = {
    calls: [],
    made: (kind) => stand.calls.filter((c) => c.kind === kind).length,
    instead: () => undefined,
    call: async (call, signal, spent) => {
      // As the real one: nothing is started once it was stopped.
      if (signal.aborted) throw new ThumbnailFailure("stopped", "It was stopped.");
      const kind = kindOf(call);
      stand.calls.push({ kind, call });
      const answer = (await stand.instead(kind, call, signal)) ?? usual(kind, call);
      if (signal.aborted) throw new ThumbnailFailure("stopped", "It was stopped.");
      spent(0.01);
      if (answer instanceof Error) throw answer;
      return { text: JSON.stringify(answer), costUsd: 0.01 };
    },
  };
  return stand;
}
