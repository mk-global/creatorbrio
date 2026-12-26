import { decideResearch, forgetResearch, readResearch } from "@/lib/video/motion/research-api";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  return readResearch(request, (await params).id);
}

export async function POST(request: Request, { params }: Params) {
  return decideResearch(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Params) {
  return forgetResearch(request, (await params).id);
}
