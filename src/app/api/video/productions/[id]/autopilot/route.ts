import { readAutopilot } from "@/lib/video/production/api/autopilot-handlers";

type Context = { params: Promise<{ id: string }> };

// A production's automatic run (#284). Only GET is exported.
export async function GET(request: Request, { params }: Context) {
  return readAutopilot(request, (await params).id);
}
