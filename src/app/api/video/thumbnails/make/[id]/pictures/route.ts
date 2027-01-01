import { addPicture } from "@/lib/video/thumbnails/make/api";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params) {
  return addPicture(request, (await params).id);
}
