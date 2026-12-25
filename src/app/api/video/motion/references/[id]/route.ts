import { correctReference, forgetReference, readReference } from "@/lib/video/motion/references-api";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  return readReference(request, (await params).id);
}

export async function PUT(request: Request, { params }: Params) {
  return correctReference(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return forgetReference(request, (await params).id);
}
