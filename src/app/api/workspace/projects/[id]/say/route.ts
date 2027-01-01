import { sayInProject } from "@/lib/workspace/projects/api";

export const POST = async (request: Request, { params }: { params: Promise<{ id: string }> }) => sayInProject(request, (await params).id);
