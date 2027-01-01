import { keepTemplate } from "@/lib/video/thumbnails/make/api";

export async function POST(request: Request) {
  return keepTemplate(request);
}
