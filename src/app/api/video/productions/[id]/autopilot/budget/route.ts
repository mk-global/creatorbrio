import { setAutopilotBudget } from "@/lib/video/production/api/autopilot-handlers";

type Context = { params: Promise<{ id: string }> };

// Changes the cap on a production's estimated model spend (#284). Only PUT is exported.
export async function PUT(request: Request, { params }: Context) {
  return setAutopilotBudget(request, (await params).id);
}
