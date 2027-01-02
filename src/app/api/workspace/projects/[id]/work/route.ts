import { workOnProject } from "@/lib/workspace/projects/api";

export const POST = async (request: Request, { params }: { params: Promise<{ id: string }> }) => workOnProject(request, (await params).id);
