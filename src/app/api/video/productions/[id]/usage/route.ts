import { getUsage } from "@/lib/video/production/api/usage-handlers";

type Context = { params: Promise<{ id: string }> };

// What a production's current revision is made of (#514). Only GET is
// exported, so Next.js answers every other method with 405.
export async function GET(request: Request, { params }: Context) {
  return getUsage(request, (await params).id);
}
