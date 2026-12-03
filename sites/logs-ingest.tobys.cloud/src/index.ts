import { authorized } from "./auth";
import { BUFFER_LOCATION, BUFFER_NAME } from "./buffer";
import { retentionDays, turbopufferEnv, type Env } from "./env";
import { PayloadError, rowsFromPayload } from "./otlp";
import { retentionFilter } from "./retention";
import { deleteByFilter, TurbopufferError } from "./turbopuffer";

export { LogBuffer } from "./buffer";

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_JSON_BYTES = 8 * 1024 * 1024;

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
    },
  });
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readBody(request: Request): Promise<Uint8Array> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0) throw new HttpError(400, "bad request");
    if (length > MAX_BODY_BYTES) throw new HttpError(413, "payload too large");
  }
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new HttpError(413, "payload too large");
    }
    chunks.push(value);
  }
  return concat(chunks, total);
}

function isGzip(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  } catch {
    throw new HttpError(400, "bad request");
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_JSON_BYTES) {
        await reader.cancel();
        throw new HttpError(413, "payload too large");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "bad request");
  }
  return concat(chunks, total);
}

function parseJson(bytes: Uint8Array): unknown {
  if (bytes.byteLength === 0) throw new HttpError(400, "bad request");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new HttpError(400, "bad request");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "bad request");
  }
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/v1/logs") {
      return json(404, { error: "not found" });
    }
    if (!(await authorized(request, env.INGEST_TOKEN))) {
      return json(401, { error: "unauthorized" });
    }

    try {
      const bytes = await readBody(request);
      const jsonBytes = isGzip(bytes) ? await gunzip(bytes) : bytes;
      const rows = await rowsFromPayload(parseJson(jsonBytes));
      if (rows.length === 0) return json(200, {});
      // Stored in the buffer before this returns. Turbopuffer sees a later batch.
      await env.LOG_BUFFER.getByName(BUFFER_NAME, { locationHint: BUFFER_LOCATION }).enqueue(rows);
      return json(200, {});
    } catch (error) {
      if (error instanceof HttpError) return json(error.status, { error: error.message });
      if (error instanceof PayloadError) return json(400, { error: "bad request" });
      console.error(
        JSON.stringify({
          message: "log write failed",
          status: error instanceof TurbopufferError ? error.status : 0,
        }),
      );
      return json(502, { error: "write failed" });
    }
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const tpuf = turbopufferEnv(env);
    const filter = retentionFilter(Date.now(), retentionDays(env.RETENTION_DAYS));
    try {
      await deleteByFilter(tpuf, filter);
      console.log(JSON.stringify({ message: "retention delete", filter }));
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "retention failed",
          status: error instanceof TurbopufferError ? error.status : 0,
        }),
      );
      throw error;
    }
  },
} satisfies ExportedHandler<Env>;

export default worker;
