import { addConcept } from "@/lib/video/thumbnails/make/api";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params) {
  return addConcept(request, (await params).id);
}
