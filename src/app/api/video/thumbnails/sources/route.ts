import { addSource, readSources } from "@/lib/video/thumbnails/api";

export function GET(request: Request) {
  return readSources(request);
}

export function POST(request: Request) {
  return addSource(request);
}
