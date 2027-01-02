import { readDirector, tellDirector } from "@/lib/video/director/api";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  return readDirector(request, (await params).id);
}

/** A person says something to Claude about the video (#622). */
export async function POST(request: Request, { params }: Context) {
  return tellDirector(request, (await params).id);
}
