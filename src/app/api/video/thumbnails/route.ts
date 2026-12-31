import { readLibrary } from "@/lib/video/thumbnails/api";

export function GET(request: Request) {
  return readLibrary(request);
}
