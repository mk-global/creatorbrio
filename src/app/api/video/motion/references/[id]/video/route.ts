import { playReference } from "@/lib/video/motion/references-api";

type Params = { params: Promise<{ id: string }> };

/** The video where it lies, with Range support, for the page's own `<video>`. */
export async function GET(request: Request, { params }: Params) {
  return playReference(request, (await params).id);
}
