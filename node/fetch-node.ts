/**
 * Node fetcher over node:http/https: counts the compressed bytes on the wire, decodes
 * gzip/deflate/br itself, never follows redirects and reports the HTTP version.
 */
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { FetchFailure, type Fetcher, type FetchResponse } from "../core/fetcher.ts";

const agentOpts = { keepAlive: true, maxSockets: 16 };
const httpAgent = new http.Agent(agentOpts);
const httpsAgent = new https.Agent({ ...agentOpts, rejectUnauthorized: true });

function failureKind(code: string | undefined): FetchFailure["kind"] {
  if (!code) return "other";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "dns";
  if (code.startsWith("ERR_TLS") || code.includes("CERT") || code === "EPROTO") return "tls";
  if (["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "EPIPE"].includes(code)) return "connection";
  return "other";
}

export const nodeFetcher: Fetcher = (req) =>
  new Promise<FetchResponse>((resolve, reject) => {
    const started = Date.now();
    let u: URL;
    try { u = new URL(req.url); } catch { reject(new FetchFailure("other", "Invalid URL")); return; }
    const lib = u.protocol === "https:" ? https : http;
    const r = lib.request(u, {
      method: req.method,
      headers: req.headers,
      agent: u.protocol === "https:" ? httpsAgent : httpAgent,
      timeout: req.timeoutMs,
    }, (res) => {
      const headers: [string, string][] = [];
      const raw = res.rawHeaders;
      for (let i = 0; i + 1 < raw.length; i += 2) headers.push([raw[i].toLowerCase(), raw[i + 1]]);
      const base = {
        status: res.statusCode ?? 0,
        statusText: res.statusMessage ?? "",
        headers,
        httpVersion: res.httpVersion,
      };
      if (!req.readBody || req.method === "HEAD") {
        res.resume();
        res.on("end", () => resolve({ ...base, body: null, transferredBytes: Number(res.headers["content-length"]) || null, timeMs: Date.now() - started, truncated: false }));
        res.on("error", () => resolve({ ...base, body: null, transferredBytes: null, timeMs: Date.now() - started, truncated: false }));
        // Do not wait for a huge body we are not going to use.
        setTimeout(() => { res.destroy(); resolve({ ...base, body: null, transferredBytes: Number(res.headers["content-length"]) || null, timeMs: Date.now() - started, truncated: false }); }, 50).unref();
        return;
      }
      const chunks: Buffer[] = [];
      let wire = 0;
      let truncated = false;
      res.on("data", (c: Buffer) => {
        wire += c.length;
        if (wire > req.maxBodyBytes) { truncated = true; res.destroy(); return; }
        chunks.push(c);
      });
      const finish = () => {
        const buf = Buffer.concat(chunks);
        const enc = String(res.headers["content-encoding"] ?? "").toLowerCase().trim();
        let decoded: Buffer = buf;
        try {
          if (enc === "gzip" || enc === "x-gzip") decoded = zlib.gunzipSync(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
          else if (enc === "deflate") { try { decoded = zlib.inflateSync(buf); } catch { decoded = zlib.inflateRawSync(buf); } }
          else if (enc === "br") decoded = zlib.brotliDecompressSync(buf);
        } catch { decoded = buf; }
        resolve({ ...base, body: new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength), transferredBytes: wire, timeMs: Date.now() - started, truncated });
      };
      res.on("end", finish);
      res.on("close", () => { if (truncated) finish(); });
      res.on("error", (e) => reject(new FetchFailure("connection", e.message)));
    });
    r.on("timeout", () => { r.destroy(); reject(new FetchFailure("timeout", `Timed out after ${req.timeoutMs} ms`)); });
    r.on("error", (e: NodeJS.ErrnoException) => reject(new FetchFailure(failureKind(e.code), e.message)));
    r.end();
  });
