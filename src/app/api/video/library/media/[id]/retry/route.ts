import { retryAnalysis } from "@/lib/video/library/api";

type Context = { params: Promise<{ id: string }> };

/** A person retries a failed source library analysis. */
export async function POST(request: Request, { params }: Context) {
  return retryAnalysis(request, (await params).id);
}
