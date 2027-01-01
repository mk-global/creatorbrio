import { exportPicture } from "@/lib/video/thumbnails/make/api";

type Params = { params: Promise<{ id: string; conceptId: string }> };

export async function GET(request: Request, { params }: Params) {
  const { id, conceptId } = await params;
  return exportPicture(request, id, conceptId);
}
