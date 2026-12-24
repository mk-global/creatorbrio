import { editGraphic, readGraphic, removeGraphic } from "@/lib/video/motion/api";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  return readGraphic(request, (await params).id);
}

export async function PUT(request: Request, { params }: Params) {
  return editGraphic(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return removeGraphic(request, (await params).id);
}
