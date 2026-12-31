import { addTemplate } from "@/lib/video/thumbnails/api";

export function POST(request: Request) {
  return addTemplate(request);
}
