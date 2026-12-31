import { changeLesson, forgetLesson } from "@/lib/video/thumbnails/api";

type Params = { params: Promise<{ id: string }> };

export async function PUT(request: Request, { params }: Params) {
  return changeLesson(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return forgetLesson(request, (await params).id);
}
