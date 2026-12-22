/**
 * Local viewer and HTTP API, bound to 127.0.0.1 only.
 *
 *   GET  /                 viewer (ui/index.html)
 *   POST /api/<tool>       runs one tool with the JSON body as arguments
 *   POST /mcp              MCP over Streamable HTTP (JSON responses, no SSE)
 *
 * Requests whose Host is not localhost, or that come from a web page on another origin, are refused, so a website open
 * in the browser cannot drive the crawler (DNS rebinding, CSRF).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { TOOL_MAP } from "./tools.ts";
import { rpc, type Msg } from "./mcp.ts";

/** The project root, from node/ when run from source and from dist/node/ in the packaged app. */
function root(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4 && !existsSync(join(dir, "ui", "index.html")); i++) dir = dirname(dir);
  return dir;
}
const ROOT = root();
const STATIC: Record<string, [string, string]> = {
  "/": ["ui/index.html", "text/html; charset=utf-8"],
  "/index.html": ["ui/index.html", "text/html; charset=utf-8"],
  "/app.js": ["ui/app.js", "text/javascript; charset=utf-8"],
  "/app.css": ["ui/app.css", "text/css; charset=utf-8"],
  "/icon.png": ["assets/icon-64.png", "image/png"],
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function okHost(req: IncomingMessage, port: number): boolean {
  const mine = [`localhost:${port}`, `127.0.0.1:${port}`];
  if (!mine.includes((req.headers.host ?? "").toLowerCase())) return false;
  const origin = req.headers.origin;
  return !origin || mine.some((h) => origin === `http://${h}`);
}

function body(req: IncomingMessage, max = 2_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => { size += c.length; if (size > max) { reject(new Error("Body too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, obj: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(JSON.stringify(obj));
}

function openBrowser(url: string): void {
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  spawn(cmd as string, args as string[], { detached: true, stdio: "ignore" }).on("error", () => { /* no browser: the address is on screen */ }).unref();
}

export interface ServerHandle { port: number; url: string; close: () => Promise<void> }

async function handle(req: IncomingMessage, res: ServerResponse, port: number): Promise<void> {
  if (!okHost(req, port)) { json(res, 403, { error: "Forbidden" }); return; }
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  const file = STATIC[url.pathname];
  if (req.method === "GET" && file) {
    res.writeHead(200, { "content-type": file[1], "cache-control": "no-store", "content-security-policy": CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
    res.end(readFileSync(join(ROOT, file[0])));
    return;
  }
  if (req.method === "POST" && url.pathname.startsWith("/api/")) {
    if (!(req.headers["content-type"] ?? "").includes("application/json")) { json(res, 415, { error: "Send application/json" }); return; }
    const tool = TOOL_MAP.get(url.pathname.slice(5));
    if (!tool) { json(res, 404, { error: "Unknown tool" }); return; }
    try {
      const raw = await body(req);
      json(res, 200, await tool.run(raw ? JSON.parse(raw) : {}));
    } catch (e) { json(res, 400, { error: e instanceof Error ? e.message : String(e) }); }
    return;
  }
  if (url.pathname === "/mcp") {
    if (req.method !== "POST") { res.writeHead(405, { allow: "POST" }); res.end(); return; }
    if (!(req.headers["content-type"] ?? "").includes("application/json")) { json(res, 415, { error: "Send application/json" }); return; }
    let msg: Msg | Msg[];
    try { msg = JSON.parse(await body(req)); } catch { json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); return; }
    const out = (await Promise.all((Array.isArray(msg) ? msg : [msg]).map((m) => rpc(m)))).filter((x) => x !== null);
    if (!out.length) { res.writeHead(202); res.end(); return; }
    json(res, 200, Array.isArray(msg) ? out : out[0]);
    return;
  }
  json(res, 404, { error: "Not found" });
}

/** Starts the server on `port`, or on the next free one when `tries` is above 1. */
export async function startServer(port = 7777, opts: { open?: boolean; tries?: number; quiet?: boolean } = {}): Promise<ServerHandle> {
  const tries = opts.tries ?? 1;
  for (let i = 0; ; i++) {
    const p = port + i;
    const server = createServer((req, res) => {
      handle(req, res, p).catch((e) => { if (!res.headersSent) json(res, 500, { error: e instanceof Error ? e.message : String(e) }); else res.end(); });
    });
    try {
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(p, "127.0.0.1", () => resolve()); });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if ((code === "EADDRINUSE" || code === "EACCES") && i + 1 < tries) continue;
      if (code === "EADDRINUSE") throw new Error(`Port ${p} is in use. Pengu Spider may already be open there; use --port to pick another.`);
      throw e;
    }
    const url = `http://localhost:${p}/`;
    if (!opts.quiet) process.stderr.write(`Pengu Spider viewer: ${url}   MCP over HTTP: ${url}mcp\n`);
    if (opts.open) openBrowser(url);
    return { port: p, url, close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
  }
}
