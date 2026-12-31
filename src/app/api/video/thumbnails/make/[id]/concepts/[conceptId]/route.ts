import { changeConcept, saveDesign } from "@/lib/video/thumbnails/make/api";

type Params = { params: Promise<{ id: string; conceptId: string }> };

export async function PUT(request: Request, { params }: Params) {
  const { id, conceptId } = await params;
  return saveDesign(request, id, conceptId);
}

export async function POST(request: Request, { params }: Params) {
  const { id, conceptId } = await params;
  return changeConcept(request, id, conceptId);
}
