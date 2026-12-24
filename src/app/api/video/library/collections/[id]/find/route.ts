import { findInCollection } from "@/lib/video/library/understanding/find-api";

type Context = { params: Promise<{ id: string }> };

/** The moments of a collection's watched videos that answer a person's description. */
export async function POST(request: Request, { params }: Context) {
  return findInCollection(request, (await params).id);
}
