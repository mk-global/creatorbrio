import { addProjectFile, projectFiles } from "@/lib/workspace/projects/api";

type Params = { params: Promise<{ id: string }> };

export const GET = async (request: Request, { params }: Params) => projectFiles(request, (await params).id);
/** Its body is the file, of any size, so `src/proxy.ts` leaves this path to the route's own check. */
export const POST = async (request: Request, { params }: Params) => addProjectFile(request, (await params).id);
