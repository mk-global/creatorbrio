import { addPicture, showPicture } from "@/lib/video/motion/api";

/** A picture a graphic shows, small, for the page. */
export async function GET(request: Request) {
  return showPicture(request);
}

/** A person adds a photograph from their computer to use in graphics. */
export async function POST(request: Request) {
  return addPicture(request);
}
