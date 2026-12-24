import { readUnderstandingPicture } from "@/lib/video/library/understanding/api";

type Context = { params: Promise<{ id: string; name: string }> };

/** One picture of a moment, or the face of a person of the story, for a page's image. */
export async function GET(request: Request, { params }: Context) {
  const { id, name } = await params;
  return readUnderstandingPicture(request, id, name);
}
