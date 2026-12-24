import { previewGraphic } from "@/lib/video/motion/api";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return previewGraphic(request, (await params).id);
}
