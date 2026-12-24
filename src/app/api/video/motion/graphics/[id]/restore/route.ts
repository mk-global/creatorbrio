import { restoreGraphic } from "@/lib/video/motion/api";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return restoreGraphic(request, (await params).id);
}
