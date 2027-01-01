import { projectItems } from "@/lib/workspace/projects/api";

export const GET = async (request: Request, { params }: { params: Promise<{ id: string }> }) => projectItems(request, (await params).id);
