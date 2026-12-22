/**
 * MCP server over stdio (JSON-RPC 2.0, one message per line). Only protocol messages go to
 * stdout; anything else goes to stderr.
 */
import { createInterface } from "node:readline";
import { TOOLS, TOOL_MAP } from "./tools.ts";
import { stopAll } from "./service.ts";

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const VERSION = "1.0.1";
const INSTRUCTIONS = [
  "Pengu Spider is a local SEO crawler running on this machine; it needs no account and costs nothing.",
  "Typical flow: crawl_site (waits and returns an overview) -> get_issues -> query_urls with a filter id -> get_url for one page.",
  "Type and priority of an issue come from general SEO practice, not from the site's traffic: weigh them against what the page is for.",
  "Sentence count, Flesch score, near duplicates and link score are estimates.",
  "Crawl only sites the user owns or is allowed to audit; keep concurrency low (default 5) on small servers.",
].join(" ");

export type Msg = { jsonrpc: "2.0"; id?: number | string | null; method?: string; params?: Record<string, unknown> };

function send(obj: unknown): void {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

/** Handles one JSON-RPC message and returns the response, or null for a notification. Shared by stdio and HTTP. */
export async function rpc(msg: Msg): Promise<unknown> {
  let out: unknown = null;
  await handle(msg, (o) => { out = o; });
  return out;
}

async function handle(msg: Msg, emit: (o: unknown) => void = send): Promise<void> {
  const { id, method, params } = msg;
  const reply = (result: unknown) => { if (id !== undefined && id !== null) emit({ jsonrpc: "2.0", id, result }); };
  const fail = (code: number, message: string) => { if (id !== undefined && id !== null) emit({ jsonrpc: "2.0", id, error: { code, message } }); };
  try {
    switch (method) {
      case "initialize": {
        const asked = String(params?.protocolVersion ?? "");
        reply({
          protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "pengu-spider", title: "Pengu Spider", version: VERSION },
          instructions: INSTRUCTIONS,
        });
        return;
      }
      case "notifications/initialized":
      case "notifications/cancelled":
        return;
      case "ping":
        reply({});
        return;
      case "tools/list":
        reply({
          tools: TOOLS.map((t) => ({
            name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
            annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: t.name === "delete_crawl", openWorldHint: t.name === "crawl_site" },
          })),
        });
        return;
      case "tools/call": {
        const name = String(params?.name ?? "");
        const tool = TOOL_MAP.get(name);
        if (!tool) { fail(-32602, `Unknown tool: ${name}`); return; }
        try {
          const out = await tool.run((params?.arguments as Record<string, unknown>) ?? {});
          const isObj = out !== null && typeof out === "object" && !Array.isArray(out);
          reply({ content: [{ type: "text", text: JSON.stringify(out) }], ...(isObj ? { structuredContent: out } : {}) });
        } catch (e) {
          reply({ content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
        }
        return;
      }
      case "resources/list": reply({ resources: [] }); return;
      case "prompts/list": reply({ prompts: [] }); return;
      default:
        if (id !== undefined && id !== null) fail(-32601, `Method not found: ${method}`);
    }
  } catch (e) {
    fail(-32603, e instanceof Error ? e.message : String(e));
  }
}

export function startMcp(): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const s = line.trim();
    if (!s) return;
    let msg: Msg | Msg[];
    try { msg = JSON.parse(s); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); return; }
    for (const m of Array.isArray(msg) ? msg : [msg]) void handle(m);
  });
  rl.on("close", () => { void stopAll(5000).finally(() => process.exit(0)); });
  process.stderr.write(`pengu-spider MCP ${VERSION} ready (stdio)\n`);
}
