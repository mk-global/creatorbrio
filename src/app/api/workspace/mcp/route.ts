import { answerMcp } from "@/lib/claude-session/mcp";
import { connected } from "@/lib/workspace/connection";

/** The workspace as tools for the person's own Claude, with the key they made in Settings (#630). */
export async function POST(request: Request) {
  return answerMcp(request, (key) => connected(key, request.signal));
}
