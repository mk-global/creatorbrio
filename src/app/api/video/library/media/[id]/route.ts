import { getAnalyses } from "@/lib/video/library/api";

type Context = { params: Promise<{ id: string }> };

/** A person reads a media's source library analyses. */
export async function GET(request: Request, { params }: Context) {
  return getAnalyses(request, (await params).id);
}
