/**
 * Crawl management for the CLI, the MCP server and the local viewer: start crawls, keep running
 * ones in memory, store finished ones as JSON files on disk, and answer queries about them.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { dataDir } from "./paths.ts";
import { CrawlStore } from "./store.ts";
import { Crawler, type CrawlConfig, type CrawlResult } from "../core/crawler.ts";
import { nodeFetcher } from "./fetch-node.ts";
import { checkTls } from "./tls.ts";
import { checkDns } from "./dns.ts";
import { createRenderer, findBrowser, browsersClosed } from "./render.ts";
import { load, type Loaded } from "../core/report.ts";
import { internalCsv, externalCsv, linksCsv, toCsv, INTERNAL_COLUMNS, internalRow } from "../core/export.ts";
import { issues } from "../core/filters.ts";
import { htmlToMarkdown, markdownDocument, markdownFileName } from "../core/markdown.ts";
import { DEFAULT_CONFIG, decodeBody, type UrlRecord } from "../core/crawler.ts";
import { parsePage } from "../core/page.ts";
import { parseRobots, isAllowed } from "../core/robots.ts";
import { normalizeInput, resolveUrl } from "../core/url.ts";
import { words } from "../core/metrics.ts";
import { summarizeRender, renderFindings } from "../core/render.ts";

export const DATA_DIR = dataDir();
const store = new CrawlStore(join(DATA_DIR, "crawls"));
const EXPORTS = join(DATA_DIR, "exports");
mkdirSync(EXPORTS, { recursive: true });

interface Running {
  crawler: Crawler;
  promise: Promise<CrawlResult>;
  error: string | null;
  /** On disk. Until then reports read the crawl from memory. */
  saved: boolean;
}

const running = new Map<string, Running>();
const cache = new Map<string, Loaded>();

function newId(startUrl: string): string {
  let host = "list";
  try { host = new URL(startUrl).hostname.replace(/^www\./, ""); } catch { /* list mode */ }
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${host}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function startCrawl(config: Partial<CrawlConfig>): string {
  const id = newId(config.startUrl || config.urls?.[0] || "");
  let renderer: ReturnType<typeof createRenderer> | null = null;
  if (config.render === "javascript") {
    if (!findBrowser()) throw new Error("JavaScript rendering needs Chrome, Edge or Chromium on this machine (or PENGU_CHROME set to one).");
    renderer = createRenderer({ concurrency: Math.min(config.concurrency ?? 5, 4) });
  }
  const crawler = new Crawler(config, nodeFetcher, { tls: (host) => checkTls(host), dns: (host, issuer) => checkDns(host, { issuer }), render: renderer ? (req) => renderer!.render(req) : undefined });
  // Until it is on disk the crawl counts as running. Nothing waits for the browser to close: that can take ten seconds.
  const run = crawler.run()
    .then((res) => {
      if (renderer) res.renderedWith = renderer.browser();
      store.save(id, res);
      cache.delete(id);
      entry.saved = true;
      return res;
    })
    .finally(() => { void renderer?.close(); });
  const entry: Running = { crawler, promise: run, error: null, saved: false };
  running.set(id, entry);
  entry.promise
    .catch((e) => { entry.error = e instanceof Error ? e.message : String(e); })
    .finally(() => { setTimeout(() => running.delete(id), 60_000).unref?.(); });
  return id;
}

export async function waitFor(id: string, timeoutMs: number): Promise<boolean> {
  const r = running.get(id);
  if (!r) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([
    r.promise.then(() => true, () => true),
    new Promise<boolean>((res) => { timer = setTimeout(() => res(false), timeoutMs); }),
  ]);
  if (timer) clearTimeout(timer);
  // Give the file write a tick.
  await new Promise((res) => setTimeout(res, 10));
  return done;
}

export function stopCrawl(id: string): boolean {
  const r = running.get(id);
  if (!r) return false;
  r.crawler.stop();
  return true;
}

/** Stops every running crawl and waits until what was crawled is on disk, at most timeoutMs. For closing the app. */
export async function stopAll(timeoutMs = 8000): Promise<void> {
  const ids = runningIds();
  for (const id of ids) stopCrawl(id);
  await Promise.all(ids.map((id) => waitFor(id, timeoutMs)));
  // Best effort: a browser left behind ends by itself, but its temporary profile would stay.
  await Promise.race([browsersClosed(), new Promise((r) => setTimeout(r, 3000).unref())]);
}

export function runningIds(): string[] {
  return [...running].filter(([, r]) => !r.saved && !r.error).map(([id]) => id);
}

export function status(id: string) {
  const r = running.get(id);
  if (r && !r.saved) {
    const p = r.crawler.progress();
    return { id, state: r.error ? "failed" : "running", error: r.error, ...p };
  }
  if (store.has(id)) {
    const L = get(id);
    return { id, state: "finished", stoppedReason: L.result.stoppedReason, urls: L.result.records.filter((x) => !x.custom.notCrawled).length, finishedAt: L.result.finishedAt };
  }
  throw new Error(`No crawl with id ${id}. Call list_crawls.`);
}

/** A running crawl as reports should see it: URLs still waiting count as not crawled, not as "no response". */
function partial(result: CrawlResult): CrawlResult {
  return { ...result, records: result.records.map((r) => (r.state === "done" ? r : { ...r, status: 0, statusText: "Not Crawled", custom: { ...r.custom, notCrawled: 1 } })) };
}

/** Loads a finished crawl, or a snapshot of a running one. */
export function get(id: string): Loaded {
  const r = running.get(id);
  if (r && !r.saved) return load(partial(r.crawler.result));
  const c = cache.get(id);
  if (c) return c;
  if (!store.has(id)) throw new Error(`No crawl with id ${id}. Call list_crawls.`);
  const L = load(store.load(id));
  cache.set(id, L);
  if (cache.size > 4) cache.delete(cache.keys().next().value as string);
  return L;
}

export function latest(): string | null {
  const list = listCrawls();
  return list.length ? list[0].id : null;
}

export function listCrawls() {
  const out: { id: string; site: string; urls: number; startedAt: string; finishedAt: string | null; stoppedReason: string | null; sizeKb: number; state: string }[] = [];
  for (const [id, r] of running) {
    if (r.saved) continue;
    out.push({ id, site: r.crawler.config.startUrl, urls: r.crawler.result.records.length, startedAt: r.crawler.result.startedAt, finishedAt: null, stoppedReason: null, sizeKb: 0, state: r.error ? "failed" : "running" });
  }
  for (const c of store.list()) out.push({ ...c, state: "finished" });
  return out.sort((x, y) => y.startedAt.localeCompare(x.startedAt));
}

export function deleteCrawl(id: string): boolean {
  if (runningIds().includes(id)) throw new Error("That crawl is still running. Stop it first.");
  cache.delete(id);
  return store.delete(id);
}

export type ExportKind = "internal" | "external" | "issues" | "links" | "filter" | "sitemap";

export function exportCsv(id: string, kind: ExportKind, opts: { filter?: string; path?: string } = {}): { path: string; rows: number } {
  const L = get(id);
  let csv = "";
  let rows = 0;
  if (kind === "internal") { csv = internalCsv(L.result, L.a); rows = L.result.records.filter((r) => r.internal && !r.custom.notCrawled).length; }
  else if (kind === "external") { csv = externalCsv(L.result, L.a); rows = L.result.records.filter((r) => !r.internal && !r.custom.notCrawled).length; }
  else if (kind === "links") { csv = linksCsv(L.result); rows = L.result.edges.length; }
  else if (kind === "issues") {
    const list = issues(L.ctx);
    csv = toCsv(["Issue Name", "Issue Type", "Issue Priority", "URLs", "% of Total", "Description", "How To Fix"], list.map((i) => ({
      "Issue Name": `${i.tab}: ${i.name}`, "Issue Type": i.issue!.type, "Issue Priority": i.issue!.priority, "URLs": String(i.count),
      "% of Total": i.pct.toFixed(3), "Description": i.description, "How To Fix": i.fix ?? "",
    })));
    rows = list.length;
  } else if (kind === "filter") {
    const f = L.filters.find((x) => x.id === opts.filter);
    if (!f) throw new Error(`Unknown filter ${opts.filter}`);
    csv = toCsv(INTERNAL_COLUMNS, f.urls.map((uid) => internalRow(L.result, L.a, uid)));
    rows = f.urls.length;
  } else if (kind === "sitemap") {
    throw new Error("Use generate_sitemap for XML sitemaps.");
  }
  const target = opts.path ? resolve(opts.path) : join(EXPORTS, `${id}-${kind}${opts.filter ? "-" + opts.filter.replace(/[^\w.-]+/g, "_") : ""}.csv`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, csv);
  return { path: target, rows };
}

export function writeFile(path: string, content: string): string {
  const target = resolve(path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
}

export { EXPORTS };

/** Markdown of one crawled page: kept during the crawl (markdown option) or converted from kept HTML. */
export function pageMarkdown(L: Loaded, url: string): { url: string; title: string; description: string; markdown: string } {
  const rec = findPage(L, url);
  const md = markdownOf(rec);
  if (md === null) throw new Error(`The crawl kept no Markdown for ${rec.url}. Crawl again with markdown: true (crawl_site), or crawl just this page with urls: ["${rec.url}"] and markdown: true.`);
  return { url: rec.url, title: rec.page?.titles[0]?.text ?? "", description: rec.page?.metaDescriptions[0]?.text ?? "", markdown: md };
}

function findPage(L: Loaded, url: string): UrlRecord {
  const alt = url.endsWith("/") ? url.slice(0, -1) : url + "/";
  const rec = L.result.records.find((r) => r.url === url) ?? L.result.records.find((r) => r.url === alt);
  if (!rec) throw new Error(`${url} is not in this crawl.`);
  if (!rec.page) throw new Error(`${rec.url} is not an internal HTML page with a 2xx answer (status ${rec.status}).`);
  return rec;
}

function markdownOf(rec: UrlRecord): string | null {
  if (typeof rec.markdown === "string") return rec.markdown;
  if (typeof rec.html === "string") return htmlToMarkdown(rec.html, rec.url).markdown;
  return null;
}

const MANIFEST = "pengu-markdown.json";

/**
 * Writes the Markdown of a crawl's pages: one .md file per page plus pengu-markdown.json (url, file, title) in a
 * folder, or every page in one file when path ends in .md. Indexable pages only unless includeNonIndexable.
 */
export function exportMarkdown(id: string, opts: { path?: string; filter?: string; includeNonIndexable?: boolean } = {}): { path: string; pages: number; skipped: number; mode: "folder" | "single-file" } {
  const L = get(id);
  let ids = L.result.records.filter((r) => r.internal && r.page).map((r) => r.id);
  if (opts.filter) {
    const f = L.filters.find((x) => x.id === opts.filter);
    if (!f) throw new Error(`Unknown filter ${opts.filter}`);
    const keep = new Set(f.urls);
    ids = ids.filter((x) => keep.has(x));
  }
  if (!opts.includeNonIndexable) ids = ids.filter((x) => L.a.derived[x].indexable);
  const pages = ids.map((x) => L.result.records[x]).map((r) => ({ r, md: markdownOf(r) }));
  const withMd = pages.filter((p): p is { r: UrlRecord; md: string } => p.md !== null);
  if (!withMd.length) throw new Error(pages.length ? "The crawl kept no Markdown. Crawl again with markdown: true." : "No pages match.");
  const docs = withMd.map(({ r, md }) => ({ r, doc: markdownDocument({ url: r.url, title: r.page?.titles[0]?.text ?? "", description: r.page?.metaDescriptions[0]?.text ?? "", crawledAt: r.crawledAt }, md) }));
  const target = opts.path ? resolve(opts.path) : join(EXPORTS, `${id}-markdown`);
  if (target.toLowerCase().endsWith(".md")) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, docs.map((d) => d.doc).join("\n\n"));
    return { path: target, pages: docs.length, skipped: pages.length - withMd.length, mode: "single-file" };
  }
  // Never write into a folder that holds other files: only an empty folder or one this export made before.
  if (existsSync(target) && readdirSync(target).length && !existsSync(join(target, MANIFEST))) {
    throw new Error(`${target} is not empty. Give an empty or new folder, or a path ending in .md for one file.`);
  }
  mkdirSync(target, { recursive: true });
  const used = new Set<string>();
  let mainHost = "";
  try { mainHost = new URL(docs[0].r.url).hostname; } catch { /* keep empty */ }
  const manifest = docs.map(({ r, doc }) => {
    const name = markdownFileName(r.url, used, mainHost);
    writeFileSync(join(target, name), doc);
    return { url: r.url, file: name, title: r.page?.titles[0]?.text ?? "" };
  });
  writeFileSync(join(target, MANIFEST), JSON.stringify({ crawl_id: id, created: new Date().toISOString(), pages: manifest }, null, 2));
  return { path: target, pages: docs.length, skipped: pages.length - withMd.length, mode: "folder" };
}

/**
 * One URL as served and after JavaScript, without a crawl: title, description, H1, canonical, robots directives, words
 * and links on each side, JavaScript errors, blocked and failed requests, Chrome issues. Follows up to 5 redirects.
 */
export async function checkRendering(input: string, opts: { waitMs?: number; markdown?: boolean; maxChars?: number } = {}) {
  const start = normalizeInput(input);
  if (!start) throw new Error(`Invalid URL: ${input}`);
  let url: string = start;
  const ua = DEFAULT_CONFIG.userAgent;
  const redirects: { url: string; status: number }[] = [];
  let res = await nodeFetcher({ url, method: "GET", timeoutMs: DEFAULT_CONFIG.timeoutMs, readBody: true, maxBodyBytes: 10 * 1024 * 1024, headers: { "user-agent": ua, "accept-encoding": "gzip, deflate", accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
  for (let i = 0; i < 5 && res.status >= 300 && res.status < 400; i++) {
    const loc = res.headers.find(([n]) => n === "location")?.[1];
    const next: string | null = loc ? resolveUrl(loc, url)?.url ?? null : null;
    if (!next) break;
    redirects.push({ url, status: res.status });
    url = next;
    res = await nodeFetcher({ url, method: "GET", timeoutMs: DEFAULT_CONFIG.timeoutMs, readBody: true, maxBodyBytes: 10 * 1024 * 1024, headers: { "user-agent": ua, "accept-encoding": "gzip, deflate", accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
  }
  const type = res.headers.find(([n]) => n === "content-type")?.[1] ?? "";
  if (!res.body || !/html/i.test(type)) throw new Error(`${url} answered ${res.status} ${type || "without a content type"}: not an HTML page.`);
  const origin = new URL(url).origin;
  const robotsRes = await nodeFetcher({ url: `${origin}/robots.txt`, method: "GET", timeoutMs: 10_000, readBody: true, maxBodyBytes: 512 * 1024, headers: { "user-agent": ua } }).catch(() => null);
  const robots = robotsRes ? parseRobots(robotsRes.body && robotsRes.status < 300 ? new TextDecoder().decode(robotsRes.body) : "", robotsRes.status) : null;
  const renderer = createRenderer({ concurrency: 1 });
  let r;
  try {
    r = await renderer.render({
      url, status: res.status, headers: res.headers, body: res.body, userAgent: ua, waitMs: opts.waitMs ?? 5000, timeoutMs: DEFAULT_CONFIG.timeoutMs,
      blocked: async (u) => { if (!u.startsWith(origin + "/")) return null; const v = isAllowed(robots, u, DEFAULT_CONFIG.robotsToken); return v.allowed ? null : v.rule ?? "Disallow"; },
    });
  } finally {
    void renderer.close();
  }
  const raw = decodeBody(res.body, type);
  const rawP = parsePage(raw, url);
  const renP = r.html && !r.error ? parsePage(r.html, url) : null;
  const summary = summarizeRender(r, rawP, words(rawP.contentText).length, renP, renP ? words(renP.contentText).length : 0);
  const max = Math.max(500, opts.maxChars ?? 6000);
  const cut = (m: string) => (m.length > max ? m.slice(0, max) + "\n…" : m);
  return {
    url, status: res.status, redirects, browser: renderer.browser(),
    findings: renderFindings(summary),
    ...summary,
    markdown: opts.markdown ? { original: cut(htmlToMarkdown(raw, url).markdown), rendered: renP ? cut(htmlToMarkdown(r.html, url).markdown) : null } : undefined,
  };
}

