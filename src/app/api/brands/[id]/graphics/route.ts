import { readLearnedGraphics } from "@/lib/video/production/api/learned-handlers";

/** What the brand's videos teach about its motion graphics (#531). */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return readLearnedGraphics(request, (await params).id);
}
