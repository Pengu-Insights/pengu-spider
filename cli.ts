#!/usr/bin/env node
/**
 * Pengu Spider command line. JSON on stdout by default so agents and scripts can parse it.
 *
 *   node cli.ts crawl https://example.com --max 500
 *   node cli.ts issues
 *   node cli.ts urls --filter page_titles.duplicate --fields "Address,Title 1"
 *   node cli.ts mcp            (MCP server on stdio)
 *   node cli.ts serve          (local viewer on http://localhost:7777)
 */
import { readFileSync } from "node:fs";
import { TOOL_MAP } from "./node/tools.ts";

const argv = process.argv.slice(2);
const cmd = argv[0];
const pos: string[] = [];
const opt: Record<string, string | boolean> = {};
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith("--")) {
    const [k, v] = a.slice(2).split("=");
    if (v !== undefined) opt[k] = v;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) opt[k] = argv[++i];
    else opt[k] = true;
  } else pos.push(a);
}

const HELP = `Pengu Spider: local SEO crawler for agents and people.

Usage: node cli.ts <command> [options]      (output is JSON)
Crawls are kept in the desktop app's data folder; set PENGU_SPIDER_HOME to use another one.

  crawl <url>                 Crawl a site and print the overview
      --max N  --depth N  --concurrency N  --delay MS  --no-robots  --subdomains
      --no-external  --sitemaps  --include REGEX  --exclude REGEX  --list FILE  --user-agent UA
      --hreflang  --pagination  --mobile-alternate   Also request URLs found only through those links
      --retries N             Extra attempts after a 429/503/failed connection (default 1)
      --no-site-checks        Skip the post-crawl checks (llms.txt, soft-404 probe, host variants, TLS)
      --markdown              Keep every page as Markdown (for markdown and export-markdown)
      --render                Render pages with JavaScript in headless Chrome/Edge (JavaScript tab)
      --render-wait MS        Wait for the network to go quiet after load, at most MS (default 5000)
      --fail-on RULES         Quality gate, e.g. "Issue:High,Warning:High": exit code 10 when any issue matches
      --no-wait               Print the crawl id at once; the command ends when the crawl does
  status [id]                 Progress of a crawl
  list                        Stored crawls
  overview [id]               Crawl overview
  issues [id] [--type Issue|Warning|Opportunity] [--priority High|Medium|Low]
  filters [id] [--tab NAME] [--nonzero]
  urls [id] [--filter ID] [--contains S] [--regex R] [--status 4xx] [--type html] [--indexable true|false]
            [--internal true|false] [--sort COLUMN] [--desc] [--fields "A,B"] [--limit N] [--offset N]
  ai [id]                     AI and bot readiness: robots.txt per AI/search/preview bot, llms.txt,
                              empty-without-JavaScript pages, bot-check pages, soft 404, host variants
  bot-views [id] [--urls a,b] [--sample 2] [--agents GPTBot,ClaudeBot]
                              What a browser and each bot user agent are served (makes requests)
  url <url> [--crawl ID]      Everything about one URL
  rendering <url> [--markdown] [--wait MS]
                              One page as served vs after JavaScript (no crawl)
  tls [host|url] [--port 443] [--crawl ID]
                              TLS certificate, chain, expiry, protocols (3 handshakes)
  dns [host|url] [--crawl ID]  A, AAAA, CNAME, NS, CAA of a host
  markdown <url> [--crawl ID] [--max-chars N]
                              One crawled page as Markdown
  export-markdown [id] [--path DIR|FILE.md] [--filter ID] [--all]
                              Every indexable page as .md files (--all adds non-indexable)
  links <url> [--crawl ID] [--out] [--type hyperlink] [--limit N]
  export <internal|external|issues|links|filter> [id] [--filter ID] [--path FILE.csv]
  compare <before-id> <after-id>
  sitemap [id] [--path FILE.xml]
  delete <id>
  mcp                         Start the MCP server on stdio
  serve [--port 7777] [--open] Start the local viewer (and MCP over HTTP at /mcp); --open opens the browser
`;

async function call(name: string, args: Record<string, unknown>) {
  const tool = TOOL_MAP.get(name)!;
  return tool.run(args);
}

const bool = (v: unknown) => (v === undefined ? undefined : v === true || v === "true");

async function main(): Promise<unknown> {
  switch (cmd) {
    case "crawl": {
      const urls = opt.list ? readFileSync(String(opt.list), "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : undefined;
      if (!pos[0] && !urls) throw new Error("crawl needs a URL or --list FILE");
      return call("crawl_site", {
        url: pos[0], urls, max_urls: opt.max, max_depth: opt.depth, concurrency: opt.concurrency, delay_ms: opt.delay,
        respect_robots: !opt["no-robots"], crawl_subdomains: !!opt.subdomains, check_external: !opt["no-external"],
        audit_sitemaps: !!opt.sitemaps, crawl_hreflang: !!opt.hreflang, crawl_pagination: !!opt.pagination,
        crawl_mobile_alternate: !!opt["mobile-alternate"], include: opt.include, exclude: opt.exclude, user_agent: opt["user-agent"],
        wait: !opt["no-wait"], wait_seconds: opt.wait ?? 3600, retries: opt.retries, site_checks: !opt["no-site-checks"],
        fail_on: opt["fail-on"], markdown: !!opt.markdown, render: opt.render ? "javascript" : "none", render_wait_ms: opt["render-wait"],
      }).then((out) => {
        const g = (out as { gate?: { passed: boolean } }).gate;
        if (g && !g.passed) process.exitCode = 10;
        return out;
      });
    }
    case "ai": return call("get_ai_readiness", { crawl_id: pos[0] });
    case "bot-views": return call("compare_bot_views", { crawl_id: pos[0], urls: opt.urls, sample: opt.sample, agents: opt.agents });
    case "status": return call("crawl_status", { crawl_id: pos[0] });
    case "list": return call("list_crawls", {});
    case "overview": return call("get_overview", { crawl_id: pos[0] });
    case "issues": return call("get_issues", { crawl_id: pos[0], type: opt.type, priority: opt.priority });
    case "filters": return call("list_filters", { crawl_id: pos[0], tab: opt.tab, nonzero_only: !!opt.nonzero });
    case "urls": return call("query_urls", {
      crawl_id: pos[0], filter: opt.filter, contains: opt.contains, regex: opt.regex, status: opt.status, type: opt.type,
      indexable: bool(opt.indexable), internal: bool(opt.internal), sort: opt.sort, desc: !!opt.desc, fields: opt.fields, limit: opt.limit, offset: opt.offset,
    });
    case "url": return call("get_url", { crawl_id: opt.crawl, url: pos[0] });
    case "rendering": return call("check_rendering", { url: pos[0], markdown: !!opt.markdown, wait_ms: opt.wait });
    case "dns": return call("check_dns", { host: pos[0], crawl_id: opt.crawl });
    case "tls": return call("check_tls", { host: pos[0], port: opt.port, crawl_id: opt.crawl });
    case "markdown": return call("get_markdown", { crawl_id: opt.crawl, url: pos[0], max_chars: opt["max-chars"] });
    case "export-markdown": return call("export_markdown", { crawl_id: pos[0], path: opt.path, filter: opt.filter, include_non_indexable: !!opt.all });
    case "links": return call("get_links", { crawl_id: opt.crawl, url: pos[0], direction: opt.out ? "out" : "in", type: opt.type, limit: opt.limit, offset: opt.offset });
    case "export": return call("export_csv", { kind: pos[0], crawl_id: pos[1], filter: opt.filter, path: opt.path });
    case "compare": return call("compare_crawls", { before: pos[0], after: pos[1] });
    case "sitemap": return call("generate_sitemap", { crawl_id: pos[0], path: opt.path });
    case "delete": return call("delete_crawl", { crawl_id: pos[0] });
    case "mcp": { const { startMcp } = await import("./node/mcp.ts"); startMcp(); return undefined; }
    case "serve": { const { startServer } = await import("./node/server.ts"); await startServer(Number(opt.port ?? 7777), { open: !!opt.open }); return undefined; }
    default:
      process.stdout.write(HELP);
      return undefined;
  }
}

/** The answer is out. A crawl still running (--no-wait) has to end and be saved, and a browser has to close, before the process does. */
async function finish(): Promise<void> {
  const { runningIds, waitFor } = await import("./node/service.ts");
  const { browsersClosed } = await import("./node/render.ts");
  await Promise.all(runningIds().map((id) => waitFor(id, 24 * 3600_000)));
  await browsersClosed();
}

main().then((out) => {
  if (out !== undefined) {
    process.stdout.write(JSON.stringify(out, null, process.stdout.isTTY || opt.pretty ? 2 : 0) + "\n", () => { void finish().finally(() => process.exit(process.exitCode ?? 0)); });
  }
}).catch((e) => {
  process.stdout.write(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }) + "\n");
  process.exitCode = 1;
});
