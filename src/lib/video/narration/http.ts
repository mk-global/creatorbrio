/**
 * What the narration engines share about reading an engine's answer over
 * HTTP (#347, #349): bounded reads, and telling a connection never made
 * (so nothing was sent) from one that may have reached the engine.
 */

/** The errors of a connection that was never made, so nothing was sent: refused, no such host or route, a connect timeout. */
const NEVER_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "EADDRNOTAVAIL", "UND_ERR_CONNECT_TIMEOUT"]);

export function neverConnected(error: unknown): boolean {
  // fetch puts the connection's error in its own error's cause; node:http fails with it.
  const failure = error as { cause?: { code?: unknown; errors?: unknown }; code?: unknown; errors?: unknown } | null;
  const cause = failure?.cause ?? failure;
  if (!cause) return false;
  if (typeof cause.code === "string") return NEVER_CONNECTED.has(cause.code);
  // Several addresses tried in turn (happy eyeballs): never connected only when none was.
  return Array.isArray(cause.errors) && cause.errors.length > 0 && cause.errors.every((e) => NEVER_CONNECTED.has((e as { code?: string })?.code ?? ""));
}

/**
 * A response body read as it arrives, counted in bytes after any decompression
 * (a compressed answer cannot exceed the limit by inflating, whatever length it
 * declares, and one with no declared length cannot by being long). Past the
 * limit the stream is cancelled, so nothing more is read, and the result is null.
 */
export async function readBoundedBytes(response: Response, limit: number): Promise<Buffer | null> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > limit) {
    void response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      void reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** `readBoundedBytes` as UTF-8 text. */
export async function readBounded(response: Response, limit: number): Promise<string | null> {
  const bytes = await readBoundedBytes(response, limit);
  return bytes === null ? null : bytes.toString("utf8");
}
