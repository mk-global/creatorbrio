import { dropTemplate, renameTemplate } from "@/lib/video/thumbnails/make/api";

type Params = { params: Promise<{ id: string }> };

export async function PUT(request: Request, { params }: Params) {
  return renameTemplate(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return dropTemplate(request, (await params).id);
}
