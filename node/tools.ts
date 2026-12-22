/**
 * The agent-facing tool catalogue. The MCP server exposes these tools as they are; the CLI and
 * the viewer's HTTP API call the same handlers, so every surface answers the same way.
 */
import { resolve, extname, join } from "node:path";
import * as svc from "./service.ts";
import { overview, issueList, filterCatalogue, queryUrls, urlDetails, linkList, compareCrawls, sitemapXml, gate } from "../core/report.ts";
import { aiReadiness, botViews, AI_BOTS, SEARCH_BOTS } from "../core/ai-readiness.ts";
import { nodeFetcher } from "./fetch-node.ts";
import { checkTls } from "./tls.ts";
import { checkDns } from "./dns.ts";
import type { CrawlConfig } from "../core/crawler.ts";

type Json = Record<string, unknown>;

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  readOnly: boolean;
  run: (args: Json) => Promise<unknown>;
}

const crawlId = { type: "string", description: "Crawl id from crawl_site or list_crawls. Omit to use the most recent crawl." };
const pick = (args: Json): string => {
  const id = (args.crawl_id as string | undefined) ?? svc.latest();
  if (!id) throw new Error("No crawls yet. Run crawl_site first.");
  return id;
};
const num = (v: unknown, d?: number) => (v === undefined || v === null || v === "" ? d : Number(v));
const bool = (v: unknown, d?: boolean) => (v === undefined || v === null ? d : v === true || v === "true" || v === 1);
const strs = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);

function safeOutPath(p: unknown, allowed: string[]): string | undefined {
  if (p === undefined || p === null || p === "") return undefined;
  const target = resolve(String(p));
  if (!allowed.includes(extname(target).toLowerCase())) throw new Error(`Output path must end in ${allowed.join(" or ")}`);
  return target;
}

export const TOOLS: ToolDef[] = [
  {
    name: "crawl_site",
    title: "Crawl a website",
    description: "Crawls a site by following its links (Spider mode), or a list of URLs (List mode), and audits it: status codes, redirects, titles, descriptions, headings, canonicals, hreflang, directives, links, images, duplicates, structured data and 200+ filters. By default waits until the crawl ends (up to wait_seconds) and returns the overview; long crawls return a crawl_id to poll with crawl_status.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Start URL for Spider mode, e.g. https://example.com/" },
        urls: { type: "array", items: { type: "string" }, description: "List mode: crawl exactly these URLs (their links are recorded, not followed)." },
        max_urls: { type: "integer", description: "Maximum URLs to record, internal and external. Default 500.", default: 500 },
        max_depth: { type: "integer", description: "Maximum clicks from the start URL. Default unlimited." },
        concurrency: { type: "integer", description: "Parallel requests. Default 5.", default: 5 },
        delay_ms: { type: "integer", description: "Minimum gap between requests in milliseconds, for fragile servers. Default 0." },
        respect_robots: { type: "boolean", description: "Obey robots.txt. Default true.", default: true },
        crawl_subdomains: { type: "boolean", description: "Treat subdomains as internal. Default false." },
        check_external: { type: "boolean", description: "Request external links to get their status. Default true." },
        audit_sitemaps: { type: "boolean", description: "Read robots.txt/sitemap.xml sitemaps, crawl their URLs and report orphan and non-indexable sitemap URLs. Default false." },
        crawl_hreflang: { type: "boolean", description: "Also request URLs found only in hreflang annotations. Default false; the hreflang checks still run on the pages crawled." },
        crawl_pagination: { type: "boolean", description: "Also request URLs found only in rel=next/prev. Default false." },
        crawl_mobile_alternate: { type: "boolean", description: "Also request URLs found only in a mobile rel=alternate. Default false." },
        include: { type: "array", items: { type: "string" }, description: "Regular expressions; only matching internal URLs are crawled." },
        exclude: { type: "array", items: { type: "string" }, description: "Regular expressions; matching internal URLs are skipped." },
        user_agent: { type: "string", description: "User-Agent header. Default identifies Pengu Spider." },
        retries: { type: "integer", description: "Extra attempts after a 429, a 503 or a failed connection; Retry-After is honoured up to 15 s, and a 429 pauses every worker. Default 1.", default: 1 },
        site_checks: { type: "boolean", description: "After the crawl, request /llms.txt, one URL that cannot exist (soft 404) and the http and www/bare variants of the start host (5 requests), ask the landing page with Brotli/Zstandard (1 request), check TLS on the host the start URL lands on (3 handshakes: certificate, TLS 1.0, TLS 1.1) and its DNS (A, AAAA, NS, CAA). Default true.", default: true },
        render: { type: "string", enum: ["none", "javascript"], description: "\"javascript\" renders every internal HTML page in headless Chrome or Edge (installed on this machine, nothing downloaded) and analyses the rendered HTML; the JavaScript tab then compares it with the HTML as served (text, links, title, canonical, noindex only after JavaScript, JavaScript errors, blocked resources). About 1 to 3 s per page. Default \"none\"." },
        render_wait_ms: { type: "integer", description: "With render: after the load event, wait for the network to go quiet at most this long. Default 5000.", default: 5000 },
        markdown: { type: "boolean", description: "Keep every internal HTML page as Markdown (main content without header, footer and menus; absolute links) for get_markdown and export_markdown, e.g. to feed a RAG index. Default false." },
        fail_on: { type: "array", items: { type: "string" }, description: "Quality gate: rules such as \"Issue:High\", \"Issue\" or a filter id. The answer then carries gate.passed and the failing issues (the CLI exits with code 10)." },
        wait: { type: "boolean", description: "Wait for the crawl to finish. Default true.", default: true },
        wait_seconds: { type: "integer", description: "Longest wait before returning a crawl_id to poll. Default 110.", default: 110 },
      },
    },
    readOnly: false,
    run: async (args) => {
      const cfg: Partial<CrawlConfig> = {
        mode: Array.isArray(args.urls) && (args.urls as unknown[]).length ? "list" : "spider",
        startUrl: String(args.url ?? ""),
        urls: strs(args.urls) ?? [],
        maxUrls: num(args.max_urls, 500),
        maxDepth: num(args.max_depth, -1),
        concurrency: Math.max(1, Math.min(20, num(args.concurrency, 5)!)),
        delayMs: num(args.delay_ms, 0),
        respectRobots: bool(args.respect_robots, true),
        crawlSubdomains: bool(args.crawl_subdomains, false),
        checkExternal: bool(args.check_external, true),
        auditSitemaps: bool(args.audit_sitemaps, false),
        crawlHreflang: bool(args.crawl_hreflang, false),
        crawlPagination: bool(args.crawl_pagination, false),
        crawlMobileAlternate: bool(args.crawl_mobile_alternate, false),
        include: strs(args.include) ?? [],
        exclude: strs(args.exclude) ?? [],
        retries: Math.max(0, Math.min(5, num(args.retries, 1)!)),
        siteChecks: bool(args.site_checks, true),
        storeMarkdown: bool(args.markdown, false),
        render: args.render === "javascript" ? "javascript" : "none",
        renderWaitMs: Math.max(0, Math.min(30_000, num(args.render_wait_ms, 5000)!)),
        ...(args.user_agent ? { userAgent: String(args.user_agent) } : {}),
      };
      if (cfg.mode === "spider" && !cfg.startUrl) throw new Error("Give url (Spider mode) or urls (List mode).");
      const id = svc.startCrawl(cfg);
      if (!bool(args.wait, true)) return { crawl_id: id, state: "running", next: "Call crawl_status with this crawl_id." };
      const done = await svc.waitFor(id, num(args.wait_seconds, 110)! * 1000);
      if (!done) return { crawl_id: id, ...svc.status(id), next: "Still running. Call crawl_status, or get_overview for a partial view." };
      const L = svc.get(id);
      const rules = strs(args.fail_on);
      return { crawl_id: id, state: "finished", ...(rules?.length ? { gate: gate(L, rules) } : {}), overview: overview(L) };
    },
  },
  {
    name: "crawl_status",
    title: "Crawl progress",
    description: "Progress of a crawl: URLs done, queued, speed, state (running, finished, failed).",
    inputSchema: { type: "object", properties: { crawl_id: crawlId } },
    readOnly: true,
    run: async (args) => svc.status(pick(args)),
  },
  {
    name: "stop_crawl",
    title: "Stop a crawl",
    description: "Stops a running crawl. What was crawled so far is kept and can be queried.",
    inputSchema: { type: "object", properties: { crawl_id: crawlId }, required: ["crawl_id"] },
    readOnly: false,
    run: async (args) => {
      const id = pick(args);
      const ok = svc.stopCrawl(id);
      if (ok) await svc.waitFor(id, 30_000);
      return { crawl_id: id, stopped: ok };
    },
  },
  {
    name: "get_ai_readiness",
    title: "AI and bot readiness",
    description: "What AI crawlers (GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User, Meta-ExternalAgent, CCBot, Bytespider, Amazonbot), AI training tokens (Google-Extended, Applebot-Extended), search crawlers (Googlebot, Bingbot, Applebot) and link-preview bots (Twitterbot, facebookexternalhit, LinkedInBot for og:image) may fetch under the site's robots.txt, with the governing group and rule; pages that are an empty shell without JavaScript (what most AI crawlers see); firewall bot-check pages; and the post-crawl checks: llms.txt, soft-404 probe, host variants. No new requests: it reads a finished crawl. Ends with plain-language findings.",
    inputSchema: { type: "object", properties: { crawl_id: crawlId } },
    readOnly: true,
    run: async (args) => aiReadiness(svc.get(pick(args)).result),
  },
  {
    name: "compare_bot_views",
    title: "What each bot is served",
    description: "Requests a few URLs as a desktop browser and as each AI and search bot user agent, and reports where the answers differ: 403 or 429 blocks, firewall bot checks, much less text, another title. Finds blocks that robots.txt does not show (firewalls, CDN bot rules). Makes (agents + 1) x URLs requests, one at a time with a pause. Requests come from this machine with imitated user agents, so a firewall that verifies bots by IP may block them even when the real bot gets through: treat a block as a lead, not proof.",
    inputSchema: {
      type: "object",
      properties: {
        crawl_id: crawlId,
        urls: { type: "array", items: { type: "string" }, description: "URLs to test. Default: the crawl's start page and its most linked indexable pages." },
        sample: { type: "integer", description: "How many URLs to take from the crawl when urls is not given. Default 2, max 5.", default: 2 },
        agents: { type: "array", items: { type: "string" }, description: `Bot tokens to test. Default all: ${[...AI_BOTS, ...SEARCH_BOTS].filter((b) => b.ua).map((b) => b.token).join(", ")}.` },
      },
    },
    readOnly: true,
    run: async (args) => {
      let urls = strs(args.urls)?.filter((u) => /^https?:\/\//i.test(u));
      if (!urls?.length) {
        const L = svc.get(pick(args));
        const start = L.result.config.startUrl || L.result.config.urls[0];
        const top = [...L.a.htmlPages].filter((id) => L.a.derived[id].indexable).sort((x, y) => L.a.derived[y].uniqueInlinks - L.a.derived[x].uniqueInlinks).map((id) => L.result.records[id].url);
        const finalStart = L.result.records.find((r) => r.discoveredBy === "start");
        const n = Math.max(1, Math.min(5, num(args.sample, 2)!));
        urls = [...new Set([finalStart?.redirectUrl ?? start, ...top])].slice(0, n);
      }
      urls = urls.slice(0, 5);
      return botViews(nodeFetcher, urls, { timeoutMs: 15_000, agents: strs(args.agents), delayMs: 300 });
    },
  },
  {
    name: "check_tls",
    title: "TLS certificate and protocols",
    description: "Checks the TLS setup of a host: certificate subject, names, issuer, expiry and days left, key and signature algorithm, the chain and whether it is trusted (Mozilla's CA store, as bundled with Node), whether the certificate covers the host, the protocol and HTTP/2 (ALPN), and whether TLS 1.0 and 1.1 are still accepted. Findings flag expiry within 30 days, missing intermediates, name mismatch, old protocols and weak keys. Three TLS handshakes, no HTTP request. Without host, returns the report stored with the crawl (crawl_site runs it with the site checks) or checks the crawl's start host.",
    inputSchema: { type: "object", properties: { host: { type: "string", description: "Host name or URL, e.g. example.com or https://www.example.com/page." }, port: { type: "integer", description: "Default 443.", default: 443 }, crawl_id: crawlId } },
    readOnly: true,
    run: async (args) => {
      if (args.host) {
        const h = String(args.host).trim();
        const host = /^https?:\/\//i.test(h) ? new URL(h).hostname : h.replace(/\/.*$/, "").replace(/:\d+$/, "");
        return checkTls(host, { port: num(args.port, 443) });
      }
      const L = svc.get(pick(args));
      if (L.result.tls) return { stored: true, ...L.result.tls };
      const start = L.result.config.startUrl || L.result.config.urls[0];
      if (!start) throw new Error("Give host.");
      return checkTls(new URL(start).hostname, { port: num(args.port, 443) });
    },
  },
  {
    name: "check_rendering",
    title: "HTML as served vs after JavaScript",
    description: "Loads one URL as served and in headless Chrome or Edge (installed on this machine) and says what JavaScript changes: title, meta description, H1, canonical, noindex and nofollow, words and links on each side, links and text that exist only after JavaScript, JavaScript errors and warnings, requests blocked by robots.txt or failing, Chrome DevTools issues and JavaScript redirects. Crawlers that do not run JavaScript, which include most AI crawlers, get only the first side. One page request plus robots.txt, no crawl. markdown: true adds both sides as Markdown.",
    inputSchema: { type: "object", properties: { url: { type: "string" }, wait_ms: { type: "integer", description: "Wait after the load event for the network to go quiet, at most this long. Default 5000.", default: 5000 }, markdown: { type: "boolean", description: "Add the page as Markdown before and after JavaScript." }, max_chars: { type: "integer", description: "Cut each Markdown side at this length. Default 6000.", default: 6000 } }, required: ["url"] },
    readOnly: true,
    run: async (args) => svc.checkRendering(String(args.url), { waitMs: num(args.wait_ms, 5000), markdown: bool(args.markdown, false), maxChars: num(args.max_chars, 6000) }),
  },
  {
    name: "check_dns",
    title: "DNS of a host",
    description: "DNS of a host with the system's resolver: IPv4 and IPv6 addresses, CNAME, name servers of its zone, and CAA (which certificate authorities may issue for it). Findings: no address, no IPv6 (only reported when this network's DNS returns IPv6 at all), a single name server, and CAA that excludes the authority of the current certificate (its renewal would fail). Without host, the report stored with the crawl.",
    inputSchema: { type: "object", properties: { host: { type: "string", description: "Host name or URL." }, crawl_id: crawlId } },
    readOnly: true,
    run: async (args) => {
      if (args.host) {
        const h = String(args.host).trim();
        const host = /^https?:\/\//i.test(h) ? new URL(h).hostname : h.replace(/\/.*$/, "").replace(/:\d+$/, "");
        let issuer: string | null = null;
        try { issuer = (await checkTls(host, { timeoutMs: 8000 })).certificate?.issuer ?? null; } catch { /* no TLS: CAA is not compared */ }
        return checkDns(host, { issuer });
      }
      const L = svc.get(pick(args));
      if (L.result.dns) return { stored: true, ...L.result.dns };
      throw new Error("This crawl has no DNS report (site checks off or an older crawl). Give host.");
    },
  },
  {
    name: "get_markdown",
    title: "Page as Markdown",
    description: "The main content of one crawled page as Markdown: headings, lists, tables, code and absolute links, without the site header, footer, menus, forms and scripts. Needs a crawl run with markdown: true (or one that kept HTML). For a page not crawled yet, run crawl_site with urls: [url] and markdown: true first.",
    inputSchema: { type: "object", properties: { crawl_id: crawlId, url: { type: "string" }, max_chars: { type: "integer", description: "Cut the Markdown at this length. Default 20000.", default: 20000 } }, required: ["url"] },
    readOnly: true,
    run: async (args) => {
      const p = svc.pageMarkdown(svc.get(pick(args)), String(args.url));
      const max = Math.max(500, num(args.max_chars, 20000)!);
      const truncated = p.markdown.length > max;
      return { ...p, chars: p.markdown.length, truncated, markdown: truncated ? p.markdown.slice(0, max) : p.markdown };
    },
  },
  {
    name: "export_markdown",
    title: "Export pages as Markdown",
    description: "Writes the Markdown of a crawl's pages for RAG or an agent's knowledge base: one .md file per page with YAML front matter (url, title, description, crawled) plus pengu-markdown.json listing url, file and title; or every page in one file when path ends in .md. Indexable pages only by default; filter limits it to one filter's URLs. Needs a crawl run with markdown: true. Refuses a folder that already holds other files.",
    inputSchema: {
      type: "object",
      properties: {
        crawl_id: crawlId,
        path: { type: "string", description: "Empty or new folder, or a file ending in .md. Default: exports/<crawl_id>-markdown." },
        filter: { type: "string", description: "Only the URLs of this filter id." },
        include_non_indexable: { type: "boolean", description: "Also export noindex, canonicalised and other non-indexable pages. Default false." },
      },
    },
    readOnly: false,
    run: async (args) => svc.exportMarkdown(pick(args), { path: args.path ? String(args.path) : undefined, filter: args.filter as string | undefined, includeNonIndexable: bool(args.include_non_indexable, false) }),
  },
  {
    name: "list_crawls",
    title: "List crawls",
    description: "Crawls stored on this machine, newest first.",
    inputSchema: { type: "object", properties: {} },
    readOnly: true,
    run: async () => ({ crawls: svc.listCrawls() }),
  },
  {
    name: "get_overview",
    title: "Crawl overview",
    description: "Summary of a crawl: totals, indexability, issue counts with the top issues, depth histogram, most linked pages, response times, and the count of every non-empty filter by tab.",
    inputSchema: { type: "object", properties: { crawl_id: crawlId } },
    readOnly: true,
    run: async (args) => overview(svc.get(pick(args))),
  },
  {
    name: "get_issues",
    title: "Issues",
    description: "Every issue, warning and opportunity found: type, priority, URL count, what it means, how to fix it, and sample URLs. Use the filter id with query_urls to get all affected URLs.",
    inputSchema: {
      type: "object",
      properties: {
        crawl_id: crawlId,
        type: { type: "string", enum: ["Issue", "Warning", "Opportunity"], description: "Only this type." },
        priority: { type: "string", enum: ["High", "Medium", "Low"], description: "Only this priority." },
      },
    },
    readOnly: true,
    run: async (args) => {
      let list = issueList(svc.get(pick(args)));
      if (args.type) list = list.filter((i) => i.type === args.type);
      if (args.priority) list = list.filter((i) => i.priority === args.priority);
      return { count: list.length, issues: list };
    },
  },
  {
    name: "list_filters",
    title: "Tabs and filters",
    description: "Every tab and filter (Internal, Response Codes, Page Titles, Canonicals, Hreflang, Images, Links...), with its id, what it finds, its severity and, given a crawl, its URL count.",
    inputSchema: {
      type: "object",
      properties: {
        crawl_id: { type: "string", description: "Add counts from this crawl (default: most recent, if any)." },
        tab: { type: "string", description: "Only this tab, e.g. \"Page Titles\"." },
        nonzero_only: { type: "boolean", description: "Only filters with at least one URL. Needs a crawl." },
      },
    },
    readOnly: true,
    run: async (args) => {
      const id = (args.crawl_id as string | undefined) ?? svc.latest();
      let list: Record<string, unknown>[] = filterCatalogue();
      if (id) {
        const L = svc.get(id);
        const counts = new Map(L.filters.map((f) => [f.id, f]));
        list = list.map((f) => ({ ...f, urls: counts.get(f.filter as string)?.count ?? 0, of: counts.get(f.filter as string)?.denominator ?? 0 }));
        if (bool(args.nonzero_only)) list = list.filter((f) => (f.urls as number) > 0);
      }
      if (args.tab) list = list.filter((f) => String(f.tab).toLowerCase() === String(args.tab).toLowerCase());
      return { crawl_id: id ?? null, rendered: id ? svc.get(id).result.config.render === "javascript" : false, count: list.length, filters: list };
    },
  },
  {
    name: "query_urls",
    title: "Query URLs",
    description: "Lists URLs of a crawl, optionally limited to one filter (e.g. \"page_titles.duplicate\", \"response_codes.internal.client_error_4xx_\") and by status, type, indexability, or a substring/regex of the URL. Pick columns with fields, using the export's column names (e.g. [\"Address\",\"Title 1\",\"Title 1 Pixel Width\"]). Paginate with limit/offset.",
    inputSchema: {
      type: "object",
      properties: {
        crawl_id: crawlId,
        filter: { type: "string", description: "Filter id from list_filters or get_issues." },
        contains: { type: "string" },
        regex: { type: "string" },
        internal: { type: "boolean" },
        type: { type: "string", enum: ["html", "js", "css", "image", "media", "font", "xml", "pdf", "plugin", "other", "unknown"] },
        status: { type: "string", description: "Exact code (404) or class (4xx)." },
        indexable: { type: "boolean" },
        sort: { type: "string", description: "Export column to sort by, e.g. \"Unique Inlinks\"." },
        desc: { type: "boolean" },
        fields: { type: "array", items: { type: "string" } },
        limit: { type: "integer", default: 50 },
        offset: { type: "integer", default: 0 },
      },
    },
    readOnly: true,
    run: async (args) => queryUrls(svc.get(pick(args)), {
      filter: args.filter as string | undefined, contains: args.contains as string | undefined, regex: args.regex as string | undefined,
      internal: bool(args.internal), type: args.type as string | undefined, status: args.status as string | undefined,
      indexable: bool(args.indexable), sort: args.sort as string | undefined, desc: bool(args.desc), fields: strs(args.fields),
      limit: num(args.limit, 50), offset: num(args.offset, 0),
    }),
  },
  {
    name: "get_url",
    title: "URL details",
    description: "Everything known about one URL: every export column, response headers, head elements, headings, structured data, images, the filters it falls in, inlinks and outlinks samples, redirect chain and near duplicates.",
    inputSchema: { type: "object", properties: { crawl_id: crawlId, url: { type: "string" } }, required: ["url"] },
    readOnly: true,
    run: async (args) => urlDetails(svc.get(pick(args)), String(args.url)),
  },
  {
    name: "get_links",
    title: "Inlinks or outlinks",
    description: "Links pointing to a URL (in) or found on it (out), with type (hyperlink, image, canonical, hreflang, redirect...), anchor, alt, rel, nofollow and position (nav, header, content, footer).",
    inputSchema: {
      type: "object",
      properties: {
        crawl_id: crawlId, url: { type: "string" },
        direction: { type: "string", enum: ["in", "out"], default: "in" },
        type: { type: "string", description: "Only this link type, e.g. hyperlink." },
        limit: { type: "integer", default: 100 }, offset: { type: "integer", default: 0 },
      },
      required: ["url"],
    },
    readOnly: true,
    run: async (args) => linkList(svc.get(pick(args)), String(args.url), args.direction === "out" ? "out" : "in", args.type as string | undefined, num(args.limit, 100), num(args.offset, 0)),
  },
  {
    name: "export_csv",
    title: "Export CSV",
    description: "Writes a CSV: internal (Internal: All), external, issues (issues overview), links (all links) or filter (the URLs of one filter). Returns the file path.",
    inputSchema: {
      type: "object",
      properties: {
        crawl_id: crawlId,
        kind: { type: "string", enum: ["internal", "external", "issues", "links", "filter"] },
        filter: { type: "string", description: "Filter id when kind is filter." },
        path: { type: "string", description: "Where to write the .csv. Default: the exports folder." },
      },
      required: ["kind"],
    },
    readOnly: false,
    run: async (args) => svc.exportCsv(pick(args), args.kind as svc.ExportKind, { filter: args.filter as string | undefined, path: safeOutPath(args.path, [".csv"]) }),
  },
  {
    name: "compare_crawls",
    title: "Compare two crawls",
    description: "What changed between two crawls of a site: URLs added and removed, changes in status, indexability, title, description, H1, canonical and depth, and how each issue count moved.",
    inputSchema: { type: "object", properties: { before: { type: "string" }, after: { type: "string" } }, required: ["before", "after"] },
    readOnly: true,
    run: async (args) => compareCrawls(svc.get(String(args.before)), svc.get(String(args.after))),
  },
  {
    name: "generate_sitemap",
    title: "Generate XML sitemap",
    description: "Builds an XML sitemap with the indexable HTML pages of a crawl. Returns the XML, or writes it when path or save is given.",
    inputSchema: { type: "object", properties: { crawl_id: crawlId, path: { type: "string", description: "Where to write the .xml file." }, save: { type: "boolean", description: "Write it to the exports folder. Default false." } } },
    readOnly: false,
    run: async (args) => {
      const id = pick(args);
      const xml = sitemapXml(svc.get(id));
      const path = safeOutPath(args.path, [".xml"]) ?? (bool(args.save) ? join(svc.EXPORTS, `${id}-sitemap.xml`) : undefined);
      if (path) return { path: svc.writeFile(path, xml), urls: (xml.match(/<url>/g) ?? []).length };
      return { urls: (xml.match(/<url>/g) ?? []).length, xml };
    },
  },
  {
    name: "delete_crawl",
    title: "Delete a crawl",
    description: "Deletes a stored crawl from this machine.",
    inputSchema: { type: "object", properties: { crawl_id: { type: "string" } }, required: ["crawl_id"] },
    readOnly: false,
    run: async (args) => ({ deleted: svc.deleteCrawl(String(args.crawl_id)) }),
  },
];

export const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]));
