import { answerAssistant } from "@/lib/video/assistant/api";

type Context = { params: Promise<{ id: string; turnId: string }> };

export async function POST(request: Request, { params }: Context) {
  const { id, turnId } = await params;
  return answerAssistant(request, id, turnId);
}
