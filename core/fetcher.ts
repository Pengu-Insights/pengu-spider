/**
 * The crawler never calls the network directly: it receives a Fetcher. The Node adapter
 * (node/fetch-node.ts) measures transferred bytes and HTTP version exactly; a fetch()-based
 * adapter (below) works in Deno, edge functions and browsers' workers.
 */

export interface FetchRequest {
  url: string;
  method: "GET" | "HEAD";
  headers: Record<string, string>;
  timeoutMs: number;
  /** Read and return the body (false for external links we only need a status for). */
  readBody: boolean;
  maxBodyBytes: number;
}

export interface FetchResponse {
  status: number;
  statusText: string;
  /** Header names lower-cased; repeated headers kept as separate entries. */
  headers: [string, string][];
  /** Decoded (uncompressed) body. */
  body: Uint8Array | null;
  /** Bytes on the wire for the body (compressed), when known. */
  transferredBytes: number | null;
  httpVersion: string;
  /** Time to the end of the body (or headers when the body is not read), ms. */
  timeMs: number;
  truncated: boolean;
}

export type Fetcher = (req: FetchRequest) => Promise<FetchResponse>;

export class FetchFailure extends Error {
  kind: "timeout" | "dns" | "connection" | "tls" | "blocked" | "other";
  constructor(kind: FetchFailure["kind"], message: string) {
    super(message);
    this.kind = kind;
    this.name = "FetchFailure";
  }
}

/** Portable adapter over the global fetch(). Transferred bytes come from Content-Length when present. */
export function fetchAdapter(fetchFn: typeof fetch = fetch): Fetcher {
  return async (req) => {
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), req.timeoutMs);
    try {
      const res = await fetchFn(req.url, { method: req.method, headers: req.headers, redirect: "manual", signal: ctrl.signal });
      const headers: [string, string][] = [];
      res.headers.forEach((v, k) => headers.push([k.toLowerCase(), v]));
      let body: Uint8Array | null = null;
      let truncated = false;
      if (req.readBody && req.method === "GET") {
        const reader = res.body?.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        if (reader) {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            total += value.length;
            if (total > req.maxBodyBytes) { truncated = true; await reader.cancel(); break; }
          }
        }
        body = new Uint8Array(total);
        let o = 0;
        for (const c of chunks) { body.set(c.subarray(0, Math.min(c.length, total - o)), o); o += c.length; if (o >= total) break; }
      } else {
        await res.body?.cancel();
      }
      const len = res.headers.get("content-length");
      return {
        status: res.status, statusText: res.statusText, headers, body,
        transferredBytes: len ? Number(len) : body ? body.length : null,
        httpVersion: "1.1", timeMs: Date.now() - started, truncated,
      };
    } catch (e) {
      if (ctrl.signal.aborted) throw new FetchFailure("timeout", `Timed out after ${req.timeoutMs} ms`);
      throw new FetchFailure("connection", e instanceof Error ? e.message : String(e));
    } finally {
      clearTimeout(timer);
    }
  };
}
