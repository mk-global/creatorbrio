import { listVoices } from "@/lib/video/production/api/audition-handlers";

/** The voices a person may choose from (#512). */
export const GET = (request: Request) => listVoices(request);
