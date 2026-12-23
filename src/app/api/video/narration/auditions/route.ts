import { listAuditions, postAudition } from "@/lib/video/production/api/audition-handlers";

/** The samples prepared so far, and a sample's cost or its preparation (#512). */
export const GET = (request: Request) => listAuditions(request);
export const POST = (request: Request) => postAudition(request);
