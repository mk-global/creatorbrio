import { readMomentStill } from "@/lib/video/library/understanding/api";

type Context = { params: Promise<{ id: string; momentId: string }> };

/** The still of one moment, for a page's image. */
export async function GET(request: Request, { params }: Context) {
  const { id, momentId } = await params;
  return readMomentStill(request, id, momentId);
}
