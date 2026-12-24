import { changeCollectionUnderstanding, getCollectionUnderstanding } from "@/lib/video/library/understanding/api";

type Context = { params: Promise<{ id: string }> };

/** How far a collection's videos are understood, what is in the way and what it has cost. */
export async function GET(request: Request, { params }: Context) {
  return getCollectionUnderstanding(request, (await params).id);
}

/** A person pauses or resumes it, or has the videos that need attention tried again. */
export async function POST(request: Request, { params }: Context) {
  return changeCollectionUnderstanding(request, (await params).id);
}
