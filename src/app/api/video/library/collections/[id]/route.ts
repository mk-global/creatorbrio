import { getCollection } from "@/lib/video/library/collections-api";

type Context = { params: Promise<{ id: string }> };

/** A person reads one collection with its media. */
export async function GET(request: Request, { params }: Context) {
  return getCollection(request, (await params).id);
}
