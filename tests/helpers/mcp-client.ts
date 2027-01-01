/** Calls an MCP route handler as Claude Code does: one JSON-RPC request at a time, a tool's answer as an event stream. */
export type McpBlock = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export interface McpAnswer {
  refused: boolean;
  text: string;
  blocks: McpBlock[];
}

export function mcpClient(handler: (request: Request) => Promise<Response>, url: string, token: string | null, headers: Record<string, string> = {}) {
  let id = 0;
  const send = (method: string, params: unknown = {}): Promise<Response> =>
    handler(new Request(url, { method: "POST", headers: { host: new URL(url).host, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) }));
  return {
    send,
    async call(name: string, args: Record<string, unknown> = {}): Promise<McpAnswer> {
      const body = await (await send("tools/call", { name, arguments: args })).text();
      const line = body.split("\n").find((l) => l.startsWith("data: "));
      if (!line) throw new Error(`no answer: ${body.slice(0, 200)}`);
      const { result, error } = JSON.parse(line.slice(6)) as { result?: { content: McpBlock[]; isError?: boolean }; error?: { message: string } };
      if (!result) throw new Error(error?.message);
      return { refused: result.isError === true, text: result.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n"), blocks: result.content };
    },
  };
}
