import { getMediaUnderstanding } from "@/lib/video/library/understanding/api";

type Context = { params: Promise<{ id: string }> };

/** One video's moments and story. */
export async function GET(request: Request, { params }: Context) {
  return getMediaUnderstanding(request, (await params).id);
}
