import { retryAutopilotNarration } from "@/lib/video/production/api/autopilot-handlers";

type Context = { params: Promise<{ id: string }> };

// Sends a scene's narration the engine charged for and did not deliver once more, on the person's "Try once more" (#366). Only POST is exported.
export async function POST(request: Request, { params }: Context) {
  return retryAutopilotNarration(request, (await params).id);
}
