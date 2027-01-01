import { listDirected, startDirector } from "@/lib/video/director/api";

/** How every video Claude works on stands (#622). */
export const GET = (request: Request) => listDirected(request);
/** A person gives Claude a video to make. */
export const POST = (request: Request) => startDirector(request);
