import { controlJob } from "@/lib/video/motion/api";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return controlJob(request, (await params).id);
}
