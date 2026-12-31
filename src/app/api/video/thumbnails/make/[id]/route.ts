import { editMaking, forgetMaking, readMaking } from "@/lib/video/thumbnails/make/api";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  return readMaking(request, (await params).id);
}

export async function PUT(request: Request, { params }: Params) {
  return editMaking(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return forgetMaking(request, (await params).id);
}
