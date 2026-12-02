import { startAutopilot } from "@/lib/video/production/api/autopilot-handlers";

// Automatic production from one instruction (#284). Only POST is exported, so
// Next.js answers every other method with 405.
export const POST = (request: Request) => startAutopilot(request);
