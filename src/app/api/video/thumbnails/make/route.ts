import { beginMaking, listMaking } from "@/lib/video/thumbnails/make/api";

export async function GET(request: Request) {
  return listMaking(request);
}

export async function POST(request: Request) {
  return beginMaking(request);
}
