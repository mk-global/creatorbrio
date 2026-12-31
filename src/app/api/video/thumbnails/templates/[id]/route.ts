import { changeTemplate, forgetTemplate } from "@/lib/video/thumbnails/api";

type Params = { params: Promise<{ id: string }> };

export async function PUT(request: Request, { params }: Params) {
  return changeTemplate(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return forgetTemplate(request, (await params).id);
}
