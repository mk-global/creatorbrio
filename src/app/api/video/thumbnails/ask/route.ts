import { askLibrary } from "@/lib/video/thumbnails/api";

export function POST(request: Request) {
  return askLibrary(request);
}
