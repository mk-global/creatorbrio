import { readAuditionAudio } from "@/lib/video/production/api/audition-handlers";

type Context = { params: Promise<{ id: string }> };

/** A prepared sample's audio, with Range support for the page's player (#512). */
export async function GET(request: Request, { params }: Context) {
  return readAuditionAudio(request, (await params).id);
}

export async function HEAD(request: Request, { params }: Context) {
  return readAuditionAudio(request, (await params).id);
}
