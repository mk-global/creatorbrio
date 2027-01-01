/**
 * Tools as Claude Code calls them: the Model Context Protocol over HTTP, as
 * far as tools need it, written by hand. Every caller proves itself with a
 * bearer token, and what it may call is decided by that token alone.
 *
 * A call's answer begins at once and is kept open with comments while the tool
 * works, because the CLI gives up after a minute without a first byte.
 */
import { checkApiRequest } from "@/lib/request-guard";
import { isRecord } from "./read";
import type { Tool, ToolAnswer } from "./tool";

const PROTOCOL = "2025-06-18";
/** The CLI writes a longer answer to a file, which this session could not read. */
const MAX_RESULT_CHARS = 400_000;
const KEEP_OPEN_MS = 10_000;
const MAX_REQUEST_CHARS = 2_000_000;

/** What one token may use. */
export interface Served {
  /** The name the server says it has. */
  name: string;
  /** What the server tells a client about itself as a whole. */
  instructions?: string;
  // What the tools work on is nothing to whoever only lists them.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: readonly Tool<any>[];
  call(name: string, args: unknown): Promise<ToolAnswer>;
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const answer = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const failed = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

const listed = (tools: Served["tools"]) => tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input, _meta: { "anthropic/maxResultSizeChars": MAX_RESULT_CHARS } }));

const content = (a: ToolAnswer) => ({
  content: (typeof a.content === "string" ? [{ type: "text" as const, text: a.content }] : a.content).map((b) => (b.type === "text" ? b : { type: "image", data: b.source.data, mimeType: b.source.media_type })),
  ...(a.refused ? { isError: true } : {}),
});

/** `servedTo` is given the token and answers what it may use, or null for a token that is not one. */
export async function answerMcp(request: Request, servedTo: (token: string) => Promise<Served | null> | Served | null): Promise<Response> {
  if (checkApiRequest(request) !== "allow") return json({ error: "Request refused" }, 403);
  const token = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  const served = token ? await servedTo(token) : null;
  if (!served) return json({ error: "This key is not one CreatorBrio knows" }, 401);
  const raw = await request.text();
  if (raw.length > MAX_REQUEST_CHARS) return json(failed(null, -32600, "the request is too long"), 413);
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    return json(failed(null, -32700, "not JSON"), 400);
  }
  if (!isRecord(message) || typeof message.method !== "string") return json(failed(null, -32600, "one request at a time"), 400);
  const { id, method } = message;
  const params = isRecord(message.params) ? message.params : {};
  if (id === undefined) return new Response(null, { status: 202 });
  if (method === "initialize") return json(answer(id, { protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: served.name, version: "1" }, ...(served.instructions ? { instructions: served.instructions } : {}) }));
  if (method === "ping") return json(answer(id, {}));
  if (method === "tools/list") return json(answer(id, { tools: listed(served.tools) }));
  if (method !== "tools/call") return json(failed(id, -32601, "not supported here"));

  const text = new TextEncoder();
  let open = true;
  const body = new ReadableStream<Uint8Array>({
    async start(stream) {
      const send = (s: string) => {
        if (!open) return;
        try {
          stream.enqueue(text.encode(s));
        } catch {
          open = false;
        }
      };
      send(": working\n\n");
      const wait = setInterval(() => send(": working\n\n"), KEEP_OPEN_MS);
      try {
        send(`event: message\ndata: ${JSON.stringify(answer(id, content(await served.call(String(params.name), params.arguments))))}\n\n`);
      } catch {
        // Why is logged where it happened; the session is being ended.
        send(`event: message\ndata: ${JSON.stringify(failed(id, -32000, "the work was stopped"))}\n\n`);
      } finally {
        clearInterval(wait);
        if (open) stream.close();
        open = false;
      }
    },
    cancel() {
      open = false;
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}
