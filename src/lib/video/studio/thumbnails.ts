/** The Thumbnail Library as the page reads it (#609): its calls, and what is said of its records. */
import type { Answer } from "@/lib/video/thumbnails/ask";
import { youtubePicture, type LeftOutItem, type Basis, type Lesson, type Pattern, type PictureKind, type Showing, type ShownAs, type Source, type Template, type ThumbnailLibraryView, type ThumbnailReference, type TitleRelation } from "@/lib/video/thumbnails/types";
import type { StudioApi } from "./api";

const AT = "/api/video/thumbnails";
const one = (kind: "sources" | "references" | "patterns" | "templates" | "lessons" | "moments", id: string) => `${AT}/${kind}/${encodeURIComponent(id)}`;

export type SourceAsk = { kind: "videos"; addresses: string[]; wish?: string } | { kind: "channel" | "research" | "folder"; request: string; limit: number } | { kind: "video_file"; request: string; wish?: string } | { kind: "pictures"; references: string[] };

export const thumbnailCalls = (api: StudioApi) => ({
  library: () => api.call<ThumbnailLibraryView>("GET", AT),
  sources: async () => (await api.call<{ sources: Source[] }>("GET", `${AT}/sources`)).sources,
  learn: async (ask: SourceAsk) => (await api.call<{ source: Source }>("POST", `${AT}/sources`, ask)).source,
  control: async (id: string, action: "stop" | "go_on" | "look_again") => (await api.call<{ sources: Source[] }>("POST", one("sources", id), { action })).sources,
  /** Another question about a video that was looked inside: answered from what is kept of it. */
  askVideo: async (id: string, wish: string) => (await api.call<{ sources: Source[] }>("POST", one("sources", id), { action: "ask", wish })).sources,
  forgetSource: (id: string) => api.call("DELETE", one("sources", id)),
  addPicture: async (file: File) => (await api.upload<{ referenceId: string }>(`${AT}/pictures?name=${encodeURIComponent(file.name)}`, file)).referenceId,
  changeReference: (id: string, change: { verdict?: ThumbnailReference["verdict"]; note?: string; study?: Record<string, string>; patterns?: string[]; showing?: Pick<Showing, "viewing" | "n"> & { sure?: true; as?: ShownAs; box?: Showing["box"] } }) => api.call("PUT", one("references", id), change),
  studyAgain: (id: string) => api.call("POST", one("references", id), {}),
  forgetReference: (id: string) => api.call("DELETE", one("references", id)),
  changePattern: (id: string, change: Partial<Pick<Pattern, "name" | "family" | "what" | "why" | "make" | "avoid" | "title" | "preference">> & { brand?: { brandId: string; as: "prefer" | "avoid" | null } }) => api.call("PUT", one("patterns", id), change),
  writeUp: (id: string) => api.call("POST", one("patterns", id), { action: "write" }),
  merge: (id: string, into: string) => api.call("POST", one("patterns", id), { action: "merge", into }),
  forgetPattern: (id: string) => api.call("DELETE", one("patterns", id)),
  changeLesson: (id: string, change: Partial<Pick<Lesson, "text" | "applies" | "patterns">>) => api.call("PUT", one("lessons", id), change),
  forgetLesson: (id: string) => api.call("DELETE", one("lessons", id)),
  ask: async (request: string, brandId: string | null) => (await api.call<{ answer: Answer }>("POST", `${AT}/ask`, { request, ...(brandId ? { brandId } : {}) })).answer,
  addTemplate: async (patternId: string | null, brandId: string | null) => (await api.call<{ template: Template }>("POST", `${AT}/templates`, { patternId, brandId })).template,
  changeTemplate: (id: string, { name, colours, font, parts }: Template) => api.call("PUT", one("templates", id), { name, colours, font, parts }),
  forgetTemplate: (id: string) => api.call("DELETE", one("templates", id)),
});
export type ThumbnailCalls = ReturnType<typeof thumbnailCalls>;

/** Where a reference's picture is shown from: YouTube's own address, or the copy of what the person gave. */
export const pictureOf = (r: Pick<ThumbnailReference, "id" | "videoId">, large = false): string => (r.videoId ? youtubePicture(r.videoId, large ? "large" : "usual") : `${AT}/pictures/${encodeURIComponent(r.id)}`);
/** The whole picture of a video at the moment a thumbnail was cut out of it. */
export const momentOf = (s: Pick<Showing, "viewing" | "atUs">): string => `${one("moments", s.viewing)}?at=${Math.round(s.atUs / 1000)}`;
/** A time in a video, as a player shows it. */
export const clock = (us: number): string => {
  const s = Math.floor(us / 1e6);
  const [h, m, rest] = [Math.floor(s / 3600), Math.floor(s / 60) % 60, String(s % 60).padStart(2, "0")];
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${rest}` : `${m}:${rest}`;
};
export const watchAt = (videoId: string, atUs: number): string => `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(atUs / 1e6)}s`;
export const nameOf = (r: ThumbnailReference): string => r.title ?? r.name ?? "Untitled picture";

export const KIND_LABELS: Record<PictureKind, string> = { published: "Published thumbnail", picture: "Your picture", cover: "Cover stored with a video", frame: "Frame of a video", shown: "Shown in a video" };
export const SHOWN_LABELS: Record<ShownAs, string> = { example: "An example", before: "Before", after: "After", version: "One of several versions", in_progress: "While it was being made", concept: "The presenter's own idea", passing: "Only happened to be on screen" };
export const BASIS_LABELS: Record<Basis, string> = { claimed: "The presenter says", seen: "Seen in the pictures", inferred: "Claude concludes" };
export const RELATION_LABELS: Record<TitleRelation, string> = { completes: "Each says half", contrasts: "They pull against each other", illustrates: "The picture shows what the title says", repeats: "Both say the same" };

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
export const references = (n: number): string => count(n, "reference");

const STAGES = { waiting: "Waiting for the one before it", finding: "Looking for videos", watching: "Looking through the video", taking: "Cutting out the thumbnails it shows", looking: "Collecting the pictures", studying: "Studying them together", patterns: "Working out the patterns" };
export const stageOf = (s: Source): string => (s.stage ? STAGES[s.stage] : "Starting");

/** What a collection gave, in one line. */
export function outcomeOf(s: Source): string {
  const parts = s.found === 0 && s.lessons ? [] : [references(s.found)];
  if (s.lessons) parts.push(count(s.lessons, "lesson"));
  if (s.known > 0) parts.push(`${s.known.toLocaleString("en-US")} known already`);
  if (s.newPatterns > 0) parts.push(`${count(s.newPatterns, "new idea or pattern", "new ideas and patterns")}`);
  if (s.metPatterns > 0) parts.push(`${s.metPatterns} met again`);
  if (s.unstudied) parts.push(`${s.unstudied.toLocaleString("en-US")} could not be studied`);
  if (s.leftOut.length > 0) parts.push(`${s.leftOut.length} left out`);
  return parts.join(" · ");
}
/** How long it took and how much of the plan it used, for whoever wants to know. */
export function effortOf({ ms, usage }: Source): string {
  const time = ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} seconds` : `${Math.round(ms / 60_000)} minutes`;
  const watched = usage.watched ? ` Gemini was asked ${usage.watched === 1 ? "once" : `${usage.watched} times`}, on its free service.` : "";
  if (usage.calls === 0) return `Took ${time} and used nothing of your Claude plan.${watched}`;
  return `Took ${time} and ${count(usage.calls, "request")} on your Claude plan, about $${usage.estimatedUsd.toFixed(2)} at list prices. ${usage.outside ? `${usage.outside === 1 ? "One was" : `${usage.outside} were`} stopped because it did not run on your plan alone, which may have cost a little.` : "Nothing was billed."}${watched}`;
}
export const leftOutSaid = ({ what, why }: LeftOutItem): string => `${what}: ${why}`;

/** Public views, with when YouTube said so; never more than YouTube says. */
export function factsSaid(r: ThumbnailReference): string | null {
  if (!r.facts) return null;
  const day = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const parts = [r.facts.views === null ? null : count(r.facts.views, "view"), r.facts.publishedAt && `published ${day(r.facts.publishedAt)}`].filter(Boolean);
  return parts.length > 0 ? `${parts.join(", ")}. YouTube, ${day(r.facts.readAt)}` : null;
}
