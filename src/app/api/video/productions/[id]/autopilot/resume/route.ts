import { resumeAutopilot } from "@/lib/video/production/api/autopilot-handlers";

type Context = { params: Promise<{ id: string }> };

// Resumes a production's automatic run, or continues it after a history command (#284). Only POST is exported.
export async function POST(request: Request, { params }: Context) {
  return resumeAutopilot(request, (await params).id);
}
