import { searchCollection } from "@/lib/video/library/search-api";

type Context = { params: Promise<{ id: string }> };

/** A person searches a collection's transcripts (#498). */
export async function GET(request: Request, { params }: Context) {
  return searchCollection(request, (await params).id);
}
