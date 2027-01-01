import { directorTools } from "@/lib/video/director/api";

// Claude's tools (#622), for the session this server started and nobody else.
// Only POST is exported, so the optional event stream of GET is answered with 405.
export const POST = (request: Request) => directorTools(request);
