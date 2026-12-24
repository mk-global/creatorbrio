import { copyGraphic, listLibrary } from "@/lib/video/motion/api";

/** A person reads the Motion Graphics Library. */
export async function GET(request: Request) {
  return listLibrary(request);
}

/** A person copies a graphic, optionally in a brand's style. */
export async function POST(request: Request) {
  return copyGraphic(request);
}
