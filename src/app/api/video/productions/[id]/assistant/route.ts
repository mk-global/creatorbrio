import { askAssistant, readConversation } from "@/lib/video/assistant/api";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  return readConversation(request, (await params).id);
}

/** A person asks for a change to the open video in ordinary words. */
export async function POST(request: Request, { params }: Context) {
  return askAssistant(request, (await params).id);
}
