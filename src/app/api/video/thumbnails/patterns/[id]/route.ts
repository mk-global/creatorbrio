import { changePattern, developPattern, forgetPattern } from "@/lib/video/thumbnails/api";

type Params = { params: Promise<{ id: string }> };

export async function PUT(request: Request, { params }: Params) {
  return changePattern(request, (await params).id);
}

export async function POST(request: Request, { params }: Params) {
  return developPattern(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return forgetPattern(request, (await params).id);
}
