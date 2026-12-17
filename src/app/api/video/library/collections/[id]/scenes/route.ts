import { getCollectionScenes, startCollectionScenes } from "@/lib/video/library/scenes-api";

type Context = { params: Promise<{ id: string }> };

/** A collection's scene summaries: each media's state, the last run and what was spent. */
export async function GET(request: Request, { params }: Context) {
  return getCollectionScenes(request, (await params).id);
}

/** A person starts summarising a collection's scenes under a cap. */
export async function POST(request: Request, { params }: Context) {
  return startCollectionScenes(request, (await params).id);
}
