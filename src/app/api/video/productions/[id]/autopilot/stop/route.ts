import { stopAutopilot } from "@/lib/video/production/api/autopilot-handlers";

type Context = { params: Promise<{ id: string }> };

// Stops a production's automatic run (#284). Only POST is exported.
export async function POST(request: Request, { params }: Context) {
  return stopAutopilot(request, (await params).id);
}
