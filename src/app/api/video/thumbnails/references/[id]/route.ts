import { changeReference, forgetReference, studyAgain } from "@/lib/video/thumbnails/api";

type Params = { params: Promise<{ id: string }> };

export async function PUT(request: Request, { params }: Params) {
  return changeReference(request, (await params).id);
}

export async function POST(request: Request, { params }: Params) {
  return studyAgain(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return forgetReference(request, (await params).id);
}
