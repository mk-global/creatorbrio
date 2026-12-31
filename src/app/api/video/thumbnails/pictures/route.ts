import { addPicture } from "@/lib/video/thumbnails/api";

export function POST(request: Request) {
  return addPicture(request);
}
