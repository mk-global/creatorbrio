import { addCollectionMedia } from "@/lib/video/library/collections-api";

type Context = { params: Promise<{ id: string }> };

/** A person puts an imported media in a collection. */
export async function POST(request: Request, { params }: Context) {
  return addCollectionMedia(request, (await params).id);
}
