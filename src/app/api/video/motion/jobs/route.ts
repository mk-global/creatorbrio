import { listJobs, startJob } from "@/lib/video/motion/api";

export async function GET(request: Request) {
  return listJobs(request);
}

/** A person asks the motion designer for a graphic, a change or a variation. */
export async function POST(request: Request) {
  return startJob(request);
}
