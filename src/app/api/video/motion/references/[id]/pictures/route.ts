import { showStretch } from "@/lib/video/motion/references-api";

type Params = { params: Promise<{ id: string }> };

/** A stretch as pictures, for a video the browser cannot play. */
export async function GET(request: Request, { params }: Params) {
  return showStretch(request, (await params).id);
}
