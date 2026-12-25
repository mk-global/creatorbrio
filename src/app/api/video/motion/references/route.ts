import { addReference, listStudied } from "@/lib/video/motion/references-api";

export async function GET(request: Request) {
  return listStudied(request);
}

/** A person names a video on this computer to learn animations from. */
export async function POST(request: Request) {
  return addReference(request);
}
