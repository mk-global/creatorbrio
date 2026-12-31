import { showPicture } from "@/lib/video/thumbnails/make/api";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  return showPicture(request, (await params).id);
}
