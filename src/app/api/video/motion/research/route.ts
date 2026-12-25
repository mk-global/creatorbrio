import { listResearched } from "@/lib/video/motion/research-api";

export async function GET(request: Request) {
  return listResearched(request);
}
