/**
 * `POST /api/video/library/collections/[id]/find` with `{ request }` (#535): a
 * person describes a moment and gets the ones of the collection's watched
 * videos that answer it. A person only, agents refused. A search goes on when
 * its page is left, and its answer is kept (`find.ts`), which also bounds how
 * many go at once. The request and what is found are never logged.
 */
import { authorize, run } from "@/lib/video/production/api/handlers";
import { errorResponse, okResponse, readJsonObject, selectFields } from "@/lib/video/production/api/http";
import type { Moment, MomentPicture } from "@/types/understanding";
import { collectionMedia } from "./api";
import { FIND_REQUEST_MAX, FindFailed, normalRequest, type FindFailure } from "./find";
import { partNote, type StoryPart } from "./moment-index";

export interface FoundMomentView {
  mediaId: string;
  /** One moment, or those a part of the story rests on, in order. `people` are the names of those in it, whom `seen` may only describe. */
  moments: (Pick<Moment, "id" | "startUs" | "endUs" | "place" | "told" | "kinds" | "seen" | "reading"> & { people: string[] })[];
  /** Why it answers the request, in the model's words. */
  why: string;
  /** The one moment's picture that answers best, by its place from 1; null when none was singled out. */
  picture: (Pick<MomentPicture, "atUs" | "shows"> & { n: number }) | null;
  /** What the video's story says of these moments together; null for a moment found by itself. */
  part: { of: StoryPart["of"]; says: string } | null;
}

export interface FindView {
  collectionId: string;
  request: string;
  found: FoundMomentView[];
  /** The results follow the order of the story, because the request asks how something goes over time; otherwise the best come first. */
  inOrder: boolean;
  /** How many of the collection's videos were searched, and how many it has. */
  watched: number;
  videos: number;
}

const REFUSALS: Record<FindFailure, [number, string, string]> = {
  nothing_watched: [409, "nothing_watched", "no video of this collection has been watched yet, or its drive is away"],
  busy: [429, "busy", "other searches are still under way"],
  no_answer: [503, "claude_unavailable", "Claude did not answer"],
  unusable_answer: [502, "unusable_answer", "Claude gave no answer that could be used"],
  stopped: [503, "claude_unavailable", "the search was stopped"],
};

export function findInCollection(request: Request, rawId: string): Promise<Response> {
  return run(async () => {
    const { ctx } = await authorize(request, null, { human: true });
    const mediaIds = await collectionMedia(ctx, rawId);
    const { request: asked } = selectFields(await readJsonObject(request), ["request"]);
    if (typeof asked !== "string" || normalRequest(asked) === "" || asked.length > FIND_REQUEST_MAX) {
      return errorResponse(400, { code: "invalid_field", message: `request must be 1 to ${FIND_REQUEST_MAX} characters` });
    }
    try {
      const answer = await ctx.finder.find(asked, mediaIds);
      const videos = new Map((await ctx.finder.watched([...new Set(answer.found.map((f) => f.mediaId))])).map((u) => [u.mediaId, u]));
      const found = answer.found.flatMap(({ mediaId, momentIds, picture, part, why }): FoundMomentView[] => {
        const video = videos.get(mediaId);
        const moments = momentIds.flatMap((id) => video?.moments.find((m) => m.id === id) ?? []);
        if (!video || moments.length === 0) return [];
        const shown = picture === null ? undefined : moments[0].pictures[picture - 1];
        return [
          {
            mediaId,
            why,
            picture: picture === null || !shown ? null : { n: picture, atUs: shown.atUs, shows: shown.shows },
            part: part && { of: part.of, says: partNote(video.story, part) },
            moments: moments.map(({ id, startUs, endUs, place, told, kinds, seen, reading, people }) => ({ id, startUs, endUs, place, told, kinds, seen, reading, people: people.map((p) => p.who) })),
          },
        ];
      });
      return okResponse({ collectionId: rawId, request: normalRequest(asked), found, inOrder: answer.inOrder, watched: answer.watched, videos: mediaIds.length } satisfies FindView);
    } catch (error) {
      if (!(error instanceof FindFailed)) throw error;
      const [status, code, message] = REFUSALS[error.code];
      return errorResponse(status, { code, message: error.code === "no_answer" && error.reason ? `${message}: ${error.reason}` : message });
    }
  });
}
