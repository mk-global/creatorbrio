import { changeProject, readProject, removeProject } from "@/lib/workspace/projects/api";

type Params = { params: Promise<{ id: string }> };

export const GET = async (request: Request, { params }: Params) => readProject(request, (await params).id);
export const PATCH = async (request: Request, { params }: Params) => changeProject(request, (await params).id);
export const DELETE = async (request: Request, { params }: Params) => removeProject(request, (await params).id);
