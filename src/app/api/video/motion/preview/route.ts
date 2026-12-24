import { previewDraft } from "@/lib/video/motion/api";

/** A graphic as the person is setting it, before it is saved. */
export async function POST(request: Request) {
  return previewDraft(request);
}
