import { readProjectFile } from "@/lib/workspace/projects/api";

export const GET = async (request: Request, { params }: { params: Promise<{ id: string; name: string[] }> }) => {
  const { id, name } = await params;
  return readProjectFile(request, id, name.join("/"));
};
