import { controlSource, forgetSource } from "@/lib/video/thumbnails/api";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params) {
  return controlSource(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return forgetSource(request, (await params).id);
}
