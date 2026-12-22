import { controlFolder } from "@/lib/video/library/folders-api";

type Context = { params: Promise<{ id: string }> };

/** A person pauses or resumes a folder's indexing. */
export async function POST(request: Request, { params }: Context) {
  return controlFolder(request, (await params).id);
}
