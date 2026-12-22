// Checks what people and agents use: the local server and its guards, the tools over /api, MCP over HTTP and stdio,
// the exports, and that the version is the same everywhere. Crawls the fixture site on this machine.
// Usage: node test/test-app.ts
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PENGU_SPIDER_HOME = mkdtempSync(join(tmpdir(), "pengu-spider-"));
const HOME = process.env.PENGU_SPIDER_HOME;
const { startServer } = await import("../node/server.ts");
const { VERSION } = await import("../node/mcp.ts");
const { startCrawl, status, runningIds, listCrawls, waitFor, deleteCrawl } = await import("../node/service.ts");
const { findBrowser } = await import("../node/render.ts");
const { TOOLS } = await import("../node/tools.ts");
const { FILTERS } = await import("../core/filters.ts");
const { DEFAULT_CONFIG } = await import("../core/crawler.ts");

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); if (!ok) failed++; };
const text = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

const site = spawn(process.execPath, ["test/fixture/server.ts", "8931"], { stdio: "ignore" });
const a = await startServer(7931, { quiet: true, tries: 3 });
const b = await startServer(7931, { quiet: true, tries: 3 });
check("a taken port moves on to the next one", b.port > a.port, `${a.port} ${b.port}`);
await b.close();
check("without tries a taken port is an error", await startServer(a.port, { quiet: true }).then(() => false, (e: Error) => e.message.includes("in use")));

/** fetch() does not let a script choose Host or Origin. */
const raw = (path: string, headers: Record<string, string>, body?: string) => new Promise<number>((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: a.port, path, method: body === undefined ? "GET" : "POST", headers }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
  r.on("error", reject); r.end(body);
});
const json = { "content-type": "application/json" };
check("another Host is refused", await raw("/", { host: "evil.example" }) === 403);
check("another Origin is refused", await raw("/api/list_crawls", { ...json, origin: "https://evil.example" }, "{}") === 403);
check("the null Origin is refused", await raw("/mcp", { ...json, origin: "null" }, "{}") === 403);
check("a form post is refused", await raw("/api/list_crawls", { "content-type": "text/plain" }, "{}") === 415);
check("files outside the viewer are not served", await raw("/../package.json", {}) === 404 && await raw("/node/server.ts", {}) === 404);
const page = await fetch(a.url);
check("the viewer has a strict CSP", page.ok && (page.headers.get("content-security-policy") ?? "").includes("script-src 'self'") && !/<script>|<style>|style="/.test(await page.text()));
check("its script, styles and icon load", (await Promise.all(["app.js", "app.css", "icon.png"].map((f) => fetch(a.url + f)))).every((r) => r.ok));

type J = Record<string, any>;
const api = async (tool: string, args: J = {}): Promise<J> => { const r = await fetch(`${a.url}api/${tool}`, { method: "POST", headers: json, body: JSON.stringify(args) }); return r.json() as Promise<J>; };
const early = await api("crawl_site", { url: "http://127.0.0.1:8931/", max_urls: 300, delay_ms: 20, wait: false });
await new Promise((r) => setTimeout(r, 1200));
const half = await api("get_issues", { crawl_id: early.crawl_id });
check("URLs still waiting are not reported as failed", (await api("crawl_status", { crawl_id: early.crawl_id })).state === "running" && !half.issues.some((i: J) => /no_response/.test(i.filter)), `${half.issues.length} issues so far`);
await api("stop_crawl", { crawl_id: early.crawl_id });
while ((await api("crawl_status", { crawl_id: early.crawl_id })).state === "running") await new Promise((r) => setTimeout(r, 100));
await api("delete_crawl", { crawl_id: early.crawl_id });

const crawl = await api("crawl_site", { url: "http://127.0.0.1:8931/", max_urls: 300, markdown: true });
const id = crawl.crawl_id as string;
check("a crawl finishes", crawl.state === "finished" && crawl.overview.summary.urlsCrawled > 200, `${crawl.overview?.summary?.urlsCrawled} URLs`);
const { CrawlStore } = await import("../node/store.ts");
const store = new CrawlStore(join(HOME, "crawls"));
const saved = store.load(id);
store.save("copy", saved);
const plain = JSON.parse(readFileSync(join(HOME, "crawls", "copy.json"), "utf8")) as typeof saved;
check("a saved crawl reads back the same, and is plain JSON", saved.records.length > 200 && saved.edges.length > 1000 && JSON.stringify(store.load("copy")) === JSON.stringify(plain));
store.save("empty", { ...saved, records: [], edges: [] });
check("a crawl without links reads back", store.load("empty").records.length === 0 && store.load("empty").edges.length === 0 && store.load("empty").config.startUrl === saved.config.startUrl);
check("deleting removes every file", store.delete("copy") && store.delete("empty") && !existsSync(join(HOME, "crawls", "copy.meta")) && !store.delete("copy"));
const issues = await api("get_issues", { crawl_id: id });
check("every issue has a severity, a description and URLs", issues.issues.length > 60 && issues.issues.every((i: J) => i.type && i.priority && i.description && i.urls > 0), `${issues.issues.length}`);
const filters = await api("list_filters", { crawl_id: id });
check("filters carry counts and the rendering flag", filters.count === FILTERS.length && filters.rendered === false && filters.filters.every((f: J) => typeof f.urls === "number"));
check("filter ids are unique", new Set(FILTERS.map((f) => f.id)).size === FILTERS.length);
for (const [tool, args] of [["export_csv", { kind: "internal" }], ["export_csv", { kind: "issues" }], ["export_csv", { kind: "links" }], ["export_csv", { kind: "filter", filter: "page_titles.missing" }], ["generate_sitemap", { save: true }], ["export_markdown", {}]] as [string, J][]) {
  const r = await api(tool, { crawl_id: id, ...args });
  check(`${tool} ${args.kind ?? ""} writes inside the data folder`, typeof r.path === "string" && r.path.startsWith(HOME) && existsSync(r.path), r.error ?? "");
}

const rpc = async (method: string, params: J = {}) => (await (await fetch(`${a.url}mcp`, { method: "POST", headers: json, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json() as J).result;
const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
check("MCP over HTTP starts", init.serverInfo.name === "pengu-spider");
check("MCP over HTTP lists every tool", (await rpc("tools/list")).tools.length === TOOLS.length, `${TOOLS.length}`);
const over = await rpc("tools/call", { name: "get_overview", arguments: { crawl_id: id } });
check("MCP over HTTP runs a tool", over.structuredContent?.summary?.urlsCrawled === crawl.overview.summary.urlsCrawled);
check("a tool error is an MCP error result", (await rpc("tools/call", { name: "get_overview", arguments: { crawl_id: "../../etc" } })).isError === true);

const stdio = await new Promise<J[]>((resolve) => {
  const p = spawn(process.execPath, ["cli.ts", "mcp"], { stdio: ["pipe", "pipe", "ignore"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; if (out.trim().split("\n").length === 2) p.stdin.end(); });
  p.on("close", () => resolve(out.trim().split("\n").map((l) => JSON.parse(l) as J)));
  p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_crawls", arguments: {} } })}\n`);
});
check("MCP over stdio sees the same crawls", stdio.some((m) => m.result?.structuredContent?.crawls?.some((c: J) => c.id === id)));

/* crawl --no-wait answers with the id at once and still leaves the finished crawl on disk. */
const quick = await new Promise<{ id: string; saved: boolean }>((resolve) => {
  const p = spawn(process.execPath, ["cli.ts", "crawl", "http://127.0.0.1:8931/", "--max", "20", "--no-wait", "--no-site-checks"], { stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.on("close", () => { const qid = String((JSON.parse(out) as J).crawl_id); resolve({ id: qid, saved: existsSync(join(HOME, "crawls", `${qid}.json`)) }); });
});
check("crawl --no-wait is saved when the command ends", quick.saved, quick.id);
if (quick.saved) deleteCrawl(quick.id);

/* The browser takes seconds to close after the last page: the crawl has to stay reachable, and count as running, until it is on disk. */
if (findBrowser()) {
  const rid = startCrawl({ startUrl: "http://127.0.0.1:8931/", maxUrls: 6, render: "javascript", siteChecks: false });
  const file = join(HOME, "crawls", `${rid}.json`), seen = new Set<string>();
  let state = "", gaps = 0;
  for (const end = Date.now() + 60_000; Date.now() < end && state !== "finished" && state !== "failed";) {
    try { state = status(rid).state; } catch { state = "unknown"; }
    seen.add(state);
    if (state === "unknown" || (!existsSync(file) && !runningIds().includes(rid)) || !listCrawls().some((c) => c.id === rid)) gaps++;
    await new Promise((r) => setTimeout(r, 5));
  }
  check("a rendered crawl is never out of reach between its end and the file", gaps === 0 && state === "finished", `${[...seen].join(" > ")}, ${gaps} gaps`);
  await waitFor(rid, 20_000);
  deleteCrawl(rid);
} else console.log("SKIP  rendered crawl: no Chrome, Edge or Chromium on this machine");

check("delete_crawl removes it", (await api("delete_crawl", { crawl_id: id })).deleted && (await api("list_crawls")).crawls.length === 0);
const pkg = JSON.parse(text("package.json")) as J;
check("one version everywhere", pkg.version === VERSION && DEFAULT_CONFIG.userAgent.includes(`PenguSpider/${VERSION.split(".").slice(0, 2).join(".")};`), pkg.version);
const ui = text("ui/app.js");
const keys = (l: string) => [...ui.split(`  ${l}: {\n`)[1].split("\n  },\n")[0].matchAll(/(?:^|[,{]\s*|\n\s+)([a-zA-Z]\w*): (?=["`({[])/g)].map((m) => m[1]).sort().join();
check("both languages have the same texts", keys("en") === keys("es") && keys("en").length > 300);

await a.close();
site.kill();
rmSync(HOME, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
