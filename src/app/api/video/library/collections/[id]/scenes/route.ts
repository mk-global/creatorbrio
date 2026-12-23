import { getCollectionScenes, retryCollectionScenes } from "@/lib/video/library/scenes-api";

type Context = { params: Promise<{ id: string }> };

/** A collection's scene summaries: each media's state, why none is written for now, and what was spent. */
export async function GET(request: Request, { params }: Context) {
  return getCollectionScenes(request, (await params).id);
}

/** A person has the videos that need attention tried again. */
export async function POST(request: Request, { params }: Context) {
  return retryCollectionScenes(request, (await params).id);
}
