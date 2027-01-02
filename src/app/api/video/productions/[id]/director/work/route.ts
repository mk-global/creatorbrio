import { workDirector } from "@/lib/video/director/api";

/** A person stops Claude, or lets it go on (#622). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return workDirector(request, (await params).id);
}
