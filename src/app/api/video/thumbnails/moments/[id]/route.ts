import { showMoment } from "@/lib/video/thumbnails/api";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  return showMoment(request, (await params).id);
}
