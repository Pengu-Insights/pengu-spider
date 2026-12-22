/**
 * The crawl itself: a breadth-first queue with a fixed number of workers, robots.txt,
 * manual redirects, and link discovery from every HTML page. Produces UrlRecords and a
 * global edge list; analysis (analyze.ts) runs on top of that.
 */
import { FetchFailure, type Fetcher } from "./fetcher.ts";
import { parsePage, type LinkType, type LinkPosition, type PageData } from "./page.ts";
import { parseRobots, isAllowed, type Robots } from "./robots.ts";
import { categorize, guessCategory, isInternal, inFolder, makeScope, normalizeInput, resolveUrl, type Category, type Scope } from "./url.ts";
import { md5, readability, minhash, words } from "./metrics.ts";
import { titlePixelWidth, descriptionPixelWidth } from "./pixels.ts";
import { decodeBody, detectChallenge, detectJsShell } from "./signals.ts";
import { siteProbes, type SiteChecks } from "./ai-readiness.ts";
import type { TlsReport } from "./tls.ts";
import type { DnsReport } from "./dns.ts";
import { probeCompression, type CompressionCheck } from "./delivery.ts";
import { htmlToMarkdown } from "./markdown.ts";
import { summarizeRender, type RenderRequest, type RenderResult, type RenderSummary } from "./render.ts";
export { decodeBody };

export interface CrawlConfig {
  mode: "spider" | "list";
  startUrl: string;
  urls: string[];
  /** Total URLs (internal and external) the crawl may record. */
  maxUrls: number;
  /** -1 for no limit. */
  maxDepth: number;
  concurrency: number;
  /** Minimum gap between two requests, ms (politeness). */
  delayMs: number;
  timeoutMs: number;
  userAgent: string;
  /** Token matched against robots.txt user-agent groups. */
  robotsToken: string;
  respectRobots: boolean;
  crawlSubdomains: boolean;
  crawlOutsideFolder: boolean;
  checkExternal: boolean;
  crawlImages: boolean;
  crawlCss: boolean;
  crawlJs: boolean;
  crawlMedia: boolean;
  crawlIframes: boolean;
  crawlCanonicals: boolean;
  crawlHreflang: boolean;
  crawlPagination: boolean;
  crawlAmp: boolean;
  crawlMobileAlternate: boolean;
  crawlMetaRefresh: boolean;
  crawlSocialImages: boolean;
  /** <link rel="preload"> and "modulepreload" targets (fonts, scripts, styles), whatever crawlCss and crawlJs say. */
  crawlPreload: boolean;
  followInternalNofollow: boolean;
  followExternalNofollow: boolean;
  /** Regular expressions; a URL must match one include (when any) and no exclude. */
  include: string[];
  exclude: string[];
  maxRedirects: number;
  maxBodyBytes: number;
  extractSrcset: boolean;
  excludeFromContent: string[];
  /** Fetch robots.txt/sitemap.xml sitemaps and add their URLs to the crawl (orphan detection). */
  auditSitemaps: boolean;
  /** Keep raw HTML of internal pages (View Source, custom extraction). */
  storeHtml: boolean;
  customSearch: { name: string; pattern: string; regex: boolean; mode: "contains" | "not-contains" }[];
  customExtraction: { name: string; regex: string }[];
  /** Extra attempts after a 429, a 503 or a failed connection. Retry-After is honoured up to retryMaxWaitMs. */
  retries: number;
  retryMaxWaitMs: number;
  /** After the crawl, request /llms.txt, one URL that cannot exist, the host variants and the landing page with Brotli (6 requests), and check TLS and DNS when the runtime can. */
  siteChecks: boolean;
  /** Keep each internal HTML page as Markdown (main content, absolute links) for RAG and agents. */
  storeMarkdown: boolean;
  /**
   * "javascript" renders every internal HTML page in a headless browser (needs the render hook) and analyses the
   * rendered HTML, like the reference crawler's JavaScript rendering mode; the HTML as served is kept for the JavaScript tab.
   */
  render: "none" | "javascript";
  /** After the load event, wait for the network to stay quiet at most this long (the reference crawler's AJAX timeout). */
  renderWaitMs: number;
  /**
   * Stop the crawl once reading pages (bot-check detection, hashing, parsing and page metrics, all synchronous, so
   * close to CPU time) has taken this many ms in total; 0 for no limit. For runtimes with a CPU limit per request,
   * such as edge functions. The site checks still run after it.
   */
  parseBudgetMs: number;
  /**
   * Absolute time (ms since the epoch) after which no request starts, the site checks included; 0 for none. Requests
   * already running finish within their own timeout.
   */
  deadline: number;
  /**
   * Most URL records (crawled and placeholders) and link edges kept; 0 for no limit. Past it, links to new URLs are
   * counted in linksNotRecorded instead of stored, so a page with tens of thousands of links stays cheap to report on.
   */
  maxRecords: number;
  maxEdges: number;
}

/** Runtime capabilities the core cannot provide itself. */
export interface CrawlHooks {
  /** TLS handshake check of a host (node/tls.ts). Run with the site checks on the host the start URL lands on. */
  tls?: (host: string) => Promise<TlsReport>;
  /** DNS lookups of a host (node/dns.ts); issuer is the TLS certificate's, to check it against CAA. */
  dns?: (host: string, issuer: string | null) => Promise<DnsReport>;
  /** Headless browser (node/render.ts). Needed for render: "javascript". */
  render?: (req: RenderRequest) => Promise<RenderResult>;
}

export const DEFAULT_CONFIG: CrawlConfig = {
  mode: "spider",
  startUrl: "",
  urls: [],
  maxUrls: 10000,
  maxDepth: -1,
  concurrency: 5,
  delayMs: 0,
  timeoutMs: 20000,
  userAgent: "Mozilla/5.0 (compatible; PenguSpider/1.0; +https://github.com/Pengu-Insights/pengu-spider)",
  robotsToken: "PenguSpider",
  respectRobots: true,
  crawlSubdomains: false,
  crawlOutsideFolder: false,
  checkExternal: true,
  crawlImages: true,
  crawlCss: true,
  crawlJs: true,
  // The reference crawler did not request <video>/<audio> sources with default settings (observed).
  crawlMedia: false,
  crawlIframes: true,
  crawlCanonicals: true,
  // Usual defaults of desktop crawlers: URLs reached only through hreflang,
  // rel="next"/"prev" or a mobile rel="alternate" are stored but not requested.
  crawlHreflang: false,
  crawlPagination: false,
  crawlAmp: true,
  crawlMobileAlternate: false,
  crawlMetaRefresh: true,
  crawlSocialImages: true,
  crawlPreload: true,
  followInternalNofollow: false,
  followExternalNofollow: false,
  include: [],
  exclude: [],
  maxRedirects: 10,
  maxBodyBytes: 15 * 1024 * 1024,
  extractSrcset: false,
  excludeFromContent: ["nav", "footer"],
  auditSitemaps: false,
  storeHtml: false,
  customSearch: [],
  customExtraction: [],
  retries: 1,
  retryMaxWaitMs: 15_000,
  siteChecks: true,
  storeMarkdown: false,
  render: "none",
  renderWaitMs: 5000,
  parseBudgetMs: 0,
  deadline: 0,
  maxRecords: 0,
  maxEdges: 0,
};

export interface Edge {
  from: number;
  to: number;
  type: LinkType;
  anchor: string;
  alt: string | null;
  rel: string;
  nofollow: boolean;
  target: string;
  position: LinkPosition;
  fragment: string;
  hreflang?: string;
}

/** Everything kept about an HTML page (PageData minus raw text and links, plus metrics). */
export type PageSummary = Omit<PageData, "allText" | "contentText" | "links"> & {
  titlePx: number[];
  descriptionPx: number[];
  wordCount: number;
  sentenceCount: number;
  avgWordsPerSentence: number;
  flesch: number;
  readability: string;
  textRatio: number;
  lorem: boolean;
  /** Almost no text and the markers of a client-side app: empty without JavaScript (own rule). */
  jsShell: boolean;
  signature: number[];
  ids: string[];
  contentSample: string;
};

export interface UrlRecord {
  id: number;
  url: string;
  internal: boolean;
  depth: number;
  discoveredFrom: number | null;
  discoveredBy: LinkType | "start" | "list" | "sitemap";
  state: "queued" | "fetching" | "done";
  status: number;
  statusText: string;
  error: string | null;
  blockedByRobots: boolean;
  robotsRule: string | null;
  contentType: string;
  category: Category;
  headers: [string, string][];
  /** The reference crawler's Size: the decoded bytes of a 2xx HTML page; for anything else the Content-Length header (the
   *  compressed size when the response was compressed), or 0 without one. VERIFIED: 1,260 of 1,263 URLs across four crawls (the other 3 are pages whose HTML changed between requests). */
  size: number;
  /** Decoded bytes actually downloaded: what the weight filters use, so a heavy file sent without Content-Length is
   *  still flagged (the reference crawler misses it). Absent for external URLs. */
  bodyBytes?: number;
  transferred: number;
  responseTimeMs: number;
  httpVersion: string;
  lastModified: string;
  crawledAt: string;
  redirectUrl: string | null;
  redirectType: "HTTP Redirect" | "HTTP Refresh" | "Meta Refresh" | "JavaScript Redirect" | null;
  hash: string;
  xRobotsTag: string[];
  httpCanonical: string | null;
  httpHreflang: { lang: string; url: string }[];
  cookies: number;
  /** Parsed when the URL is an internal HTML page with a 2xx answer. */
  page: PageSummary | null;
  /** Links on the page could not be followed because the page is outside the start folder. */
  outsideFolder: boolean;
  sitemaps: string[];
  custom: Record<string, string | number>;
  html?: string;
  /** Main content as Markdown, when the crawl ran with storeMarkdown. */
  markdown?: string;
  /** JavaScript rendering of the page (render: "javascript"): errors, blocked resources and what JavaScript changed. */
  render?: RenderSummary;
  /** Rendered HTML, when the crawl ran with storeHtml and rendering. */
  renderedHtml?: string;
  /** Image dimensions read from the bytes (internal images). */
  imageSize?: { width: number; height: number } | null;
}

export interface CrawlProgress {
  done: number;
  queued: number;
  total: number;
  urlsPerSecond: number;
  elapsedMs: number;
  current: string | null;
  finished: boolean;
}

export interface CrawlResult {
  /** Site checks: DNS of the host the site lands on, and whether it serves Brotli or Zstandard. */
  dns?: DnsReport | null;
  compression?: CompressionCheck | null;
  /** Browser used for JavaScript rendering, when the crawl rendered. */
  renderedWith?: string | null;
  config: CrawlConfig;
  startedAt: string;
  finishedAt: string | null;
  records: UrlRecord[];
  edges: Edge[];
  robots: Record<string, { status: number; sitemaps: string[]; raw: string; redirectedTo?: string }>;
  sitemapFiles: { url: string; status: number; urls: number; bytes: number }[];
  stoppedReason: "completed" | "max-urls" | "stopped" | "time-budget" | "parse-budget" | null;
  /** Post-crawl requests (llms.txt, soft-404 probe, host variants); null when not run. */
  siteChecks?: SiteChecks | null;
  /** TLS check of the host the start URL lands on; absent when the runtime has no TLS hook or the site is not on HTTPS. */
  tls?: TlsReport | null;
  /** Links not stored because maxRecords or maxEdges was reached. */
  linksNotRecorded?: number;
}

const LINK_HEADER_RE = /<([^>]*)>\s*((?:;\s*[^;,]+)*)/g;

function parseLinkHeader(value: string): { url: string; params: Record<string, string> }[] {
  const out: { url: string; params: Record<string, string> }[] = [];
  let m: RegExpExecArray | null;
  LINK_HEADER_RE.lastIndex = 0;
  while ((m = LINK_HEADER_RE.exec(value)) !== null) {
    const params: Record<string, string> = {};
    for (const part of m[2].split(";")) {
      const [k, v] = part.split("=");
      if (k && v !== undefined) params[k.trim().toLowerCase()] = v.trim().replace(/^"|"$/g, "");
    }
    out.push({ url: m[1], params });
  }
  return out;
}

/** Width/height from PNG, GIF, JPEG or WebP headers. */
export function imageDimensions(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 24) return null;
  if (b[0] === 0x89 && b[1] === 0x50) return { width: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, height: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0 };
  if (b[0] === 0x47 && b[1] === 0x49) return { width: b[6] | b[7] << 8, height: b[8] | b[9] << 8 };
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      const len = b[i + 2] << 8 | b[i + 3];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: b[i + 5] << 8 | b[i + 6], width: b[i + 7] << 8 | b[i + 8] };
      i += 2 + len;
    }
    return null;
  }
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) {
    const fmt = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (fmt === "VP8X") return { width: 1 + (b[24] | b[25] << 8 | b[26] << 16), height: 1 + (b[27] | b[28] << 8 | b[29] << 16) };
    if (fmt === "VP8 ") return { width: (b[26] | b[27] << 8) & 0x3fff, height: (b[28] | b[29] << 8) & 0x3fff };
    if (fmt === "VP8L") { const bits = b[21] | b[22] << 8 | b[23] << 16 | b[24] << 24; return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }; }
  }
  return null;
}

/** Retry-After as milliseconds: delta-seconds or an HTTP date. */
export function retryAfterMs(v: string | undefined): number | null {
  if (!v) return null;
  if (/^\s*\d+\s*$/.test(v)) return Number(v) * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : null;
}

export class Crawler {
  readonly config: CrawlConfig;
  readonly result: CrawlResult;
  private readonly fetcher: Fetcher;
  private readonly hooks: CrawlHooks;
  private scope: Scope | null = null;
  private byUrl = new Map<string, number>();
  // Breadth-first, internal before external within each depth, and the URL limit is spent when a URL is requested,
  // not when it is discovered. With a URL limit this reaches more of the site's own pages than plain discovery order.
  // The cost: when the limit is hit, fewer external links get checked.
  private qInt: number[][] = [];
  private qExt: number[][] = [];
  private qPos: [number, number][] = [];
  private qLen = 0;
  private qMin = 0;
  private counted = 0;
  private active = 0;
  private stopped = false;
  private parseMs = 0;
  private parsedBytes = 0;
  private lastRequestAt = 0;
  /** Set after a 429: every worker waits until then. */
  private pauseUntil = 0;
  private robotsCache = new Map<string, Promise<Robots | null>>();
  private startedMs = 0;
  private includeRe: RegExp[];
  private excludeRe: RegExp[];
  onProgress: ((p: CrawlProgress) => void) | null = null;
  onRecord: ((r: UrlRecord) => void) | null = null;

  constructor(config: Partial<CrawlConfig>, fetcher: Fetcher, hooks: CrawlHooks = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.fetcher = fetcher;
    this.hooks = hooks;
    if (this.config.render === "javascript" && !hooks.render) throw new Error("JavaScript rendering needs a browser, which this runtime does not provide.");
    this.result = { config: this.config, startedAt: new Date().toISOString(), finishedAt: null, records: [], edges: [], robots: {}, sitemapFiles: [], stoppedReason: null, siteChecks: null };
    this.includeRe = this.config.include.map((s) => new RegExp(s, "i"));
    this.excludeRe = this.config.exclude.map((s) => new RegExp(s, "i"));
  }

  stop(): void {
    this.stopped = true;
    this.result.stoppedReason = "stopped";
  }

  /** Synchronous time spent reading pages so far, ms (see parseBudgetMs). */
  get parseTimeMs(): number {
    return this.parseMs;
  }

  /**
   * Whether reading a body of this size is likely to fit what is left of parseBudgetMs. The rate is 0.3 ms per KB
   * until 256 KB have been read (small pages carry a fixed cost that would inflate a per-byte rate), then the rate
   * seen so far, at least 0.15 ms per KB. Measured: 0.13 ms per KB on a 320 KB shop page, 0.55 on a 4.8 MB page of
   * links. The first page is always read.
   */
  private fitsParseBudget(bytes: number): boolean {
    const b = this.config.parseBudgetMs;
    if (b <= 0 || this.parsedBytes === 0) return true;
    const rate = this.parsedBytes < 256 * 1024 ? 0.3 / 1024 : Math.max(0.15 / 1024, this.parseMs / this.parsedBytes);
    return this.parseMs + bytes * rate <= b;
  }

  private pastDeadline(marginMs = 0): boolean {
    return this.config.deadline > 0 && Date.now() + marginMs >= this.config.deadline;
  }

  /** A URL whose answer arrives after the crawl stopped is left unread: it ends up as Not Crawled. */
  private leaveUnread(rec: UrlRecord): void {
    rec.state = "queued";
    rec.crawledAt = "";
  }

  /** Adds to the parse time and stops the crawl when parseBudgetMs is used up. */
  private spent(since: number, bytes = 0): void {
    this.parseMs += performance.now() - since;
    this.parsedBytes += bytes;
    const b = this.config.parseBudgetMs;
    if (b > 0 && this.parseMs >= b && !this.stopped) {
      this.stopped = true;
      this.result.stoppedReason = "parse-budget";
    }
  }

  progress(): CrawlProgress {
    const done = this.result.records.filter((r) => r.state === "done").length;
    const elapsedMs = this.startedMs ? Date.now() - this.startedMs : 0;
    return {
      done,
      queued: this.qLen + this.active,
      total: this.result.records.length,
      urlsPerSecond: elapsedMs ? done / (elapsedMs / 1000) : 0,
      elapsedMs,
      current: null,
      finished: this.result.finishedAt !== null,
    };
  }

  private add(url: string, depth: number, from: number | null, by: UrlRecord["discoveredBy"]): number | null {
    const existing = this.byUrl.get(url);
    if (existing !== undefined) return existing;
    const internal = this.scope ? isInternal(url, this.scope) : true;
    const rec: UrlRecord = {
      id: this.result.records.length, url, internal, depth, discoveredFrom: from, discoveredBy: by, state: "queued",
      status: 0, statusText: "", error: null, blockedByRobots: false, robotsRule: null, contentType: "",
      category: guessCategory(url) ?? "unknown", headers: [], size: 0, transferred: 0, responseTimeMs: 0, httpVersion: "",
      lastModified: "", crawledAt: "", redirectUrl: null, redirectType: null, hash: "", xRobotsTag: [], httpCanonical: null,
      httpHreflang: [], cookies: 0, page: null, outsideFolder: false, sitemaps: [], custom: {},
    };
    this.result.records.push(rec);
    this.byUrl.set(url, rec.id);
    this.enqueue(rec.id);
    return rec.id;
  }

  private enqueue(id: number): void {
    const r = this.result.records[id];
    const d = Math.max(0, r.depth);
    (r.internal ? (this.qInt[d] ??= []) : (this.qExt[d] ??= [])).push(id);
    this.qPos[d] ??= [0, 0];
    if (d < this.qMin) this.qMin = d;
    this.qLen++;
  }

  private dequeue(): number | undefined {
    for (let d = this.qMin; d < this.qPos.length; d++) {
      const pos = this.qPos[d];
      if (!pos) continue;
      const a = this.qInt[d], b = this.qExt[d];
      let id: number | undefined;
      if (a && pos[0] < a.length) id = a[pos[0]++];
      else if (b && pos[1] < b.length) id = b[pos[1]++];
      else continue;
      this.qMin = d;
      this.qLen--;
      return id;
    }
    return undefined;
  }

  private allowedByPatterns(url: string): boolean {
    if (this.includeRe.length && !this.includeRe.some((r) => r.test(url))) return false;
    return !this.excludeRe.some((r) => r.test(url));
  }

  /** Decides whether a discovered link should be crawled, per link type and settings. */
  private shouldCrawl(type: LinkType, url: string, nofollow: boolean, parentDepth: number): boolean {
    const c = this.config;
    if (c.maxDepth >= 0 && parentDepth + 1 > c.maxDepth) return false;
    const internal = this.scope ? isInternal(url, this.scope) : true;
    if (!internal && !c.checkExternal) return false;
    if (internal && !this.allowedByPatterns(url)) return false;
    switch (type) {
      case "hyperlink":
        return nofollow ? (internal ? c.followInternalNofollow : c.followExternalNofollow) : true;
      case "image": return c.crawlImages;
      case "css": return c.crawlCss;
      case "js": return c.crawlJs;
      case "media": case "plugin": return c.crawlMedia;
      case "iframe": return c.crawlIframes;
      case "canonical": case "http-canonical": return c.crawlCanonicals;
      case "hreflang": case "http-hreflang": return c.crawlHreflang;
      case "next": case "prev": case "http-next": case "http-prev": return c.crawlPagination;
      case "amphtml": return c.crawlAmp;
      case "meta-refresh": case "redirect": return true;
      case "og-image": case "twitter-image": return c.crawlSocialImages;
      case "mobile-alternate": return c.crawlMobileAlternate;
      case "preload": return c.crawlPreload;
      default: return false; // icon, form
    }
  }

  private robotsFor(url: string): Promise<Robots | null> {
    const origin = new URL(url).origin;
    // Only the crawl's own hosts are kept in the result; external robots.txt files are read for the block check alone.
    const own = !this.scope || isInternal(`${origin}/`, this.scope);
    let p = this.robotsCache.get(origin);
    if (!p) {
      p = (async () => {
        try {
          // RFC 9309: follow at least five redirects; the file they end on applies to this origin.
          const first = `${origin}/robots.txt`;
          let url = first;
          let res;
          for (let hops = 0; ; hops++) {
            res = await this.fetcher({
              url, method: "GET", timeoutMs: own ? this.config.timeoutMs : Math.min(this.config.timeoutMs, 10_000), readBody: true, maxBodyBytes: 512 * 1024,
              headers: { "user-agent": this.config.userAgent, "accept-encoding": "gzip, deflate" },
            });
            const loc = res.status >= 300 && res.status < 400 && hops < 5 ? this.headerValues(res.headers, "location")[0] : undefined;
            const next = loc ? resolveUrl(loc, url)?.url : undefined;
            if (!next || next === url) break;
            url = next;
          }
          const text = res.body && res.status < 300 ? new TextDecoder().decode(res.body) : "";
          const robots = parseRobots(text, res.status);
          // Kept whole (up to the 512 KB read, Google's limit is 500 KiB): the AI readiness report parses it again.
          if (own) this.result.robots[origin] = { status: res.status, sitemaps: robots.sitemaps, raw: text, ...(url !== first ? { redirectedTo: url } : {}) };
          return robots;
        } catch {
          if (own) this.result.robots[origin] = { status: 0, sitemaps: [], raw: "" };
          return null;
        }
      })();
      this.robotsCache.set(origin, p);
    }
    return p;
  }

  private async politeWait(): Promise<void> {
    const paused = this.pauseUntil - Date.now();
    if (paused > 0) await new Promise((r) => setTimeout(r, paused));
    if (this.config.delayMs <= 0) return;
    const wait = this.lastRequestAt + this.config.delayMs - Date.now();
    this.lastRequestAt = Math.max(Date.now(), this.lastRequestAt + this.config.delayMs);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  async run(): Promise<CrawlResult> {
    this.startedMs = Date.now();
    const c = this.config;
    const seeds: string[] = [];
    if (c.mode === "spider") {
      const start = normalizeInput(c.startUrl);
      if (!start) throw new Error(`Invalid start URL: ${c.startUrl}`);
      this.scope = makeScope(start, c.crawlSubdomains, c.crawlOutsideFolder);
      seeds.push(start);
    } else {
      for (const u of c.urls) { const n = normalizeInput(u); if (n) seeds.push(n); }
      if (!seeds.length) throw new Error("No valid URLs in the list");
      this.scope = makeScope(seeds[0], true, true);
    }
    for (const s of seeds) {
      const id = this.add(s, 0, null, c.mode === "spider" ? "start" : "list");
      if (id !== null && c.mode === "list") this.result.records[id].internal = true;
    }
    if (c.auditSitemaps && c.mode === "spider") await this.loadSitemaps(seeds[0]);

    await new Promise<void>((resolve) => {
      const pump = () => {
        if (this.stopped) {
          if (this.active === 0) resolve();
          return;
        }
        while (this.active < c.concurrency && this.qLen > 0) {
          if (this.counted >= c.maxUrls) { this.result.stoppedReason = "max-urls"; break; }
          if (this.pastDeadline()) { this.stopped = true; this.result.stoppedReason ??= "time-budget"; break; }
          const id = this.dequeue();
          if (id === undefined) break;
          this.counted++;
          this.active++;
          this.process(this.result.records[id])
            .catch(() => { /* recorded on the record */ })
            .finally(() => {
              this.active--;
              this.onProgress?.(this.progress());
              pump();
            });
        }
        if (this.active === 0 && (this.stopped || this.qLen === 0 || this.counted >= c.maxUrls)) resolve();
      };
      pump();
    });
    // A stopped crawl leaves queued URLs unrequested: record them as Not Crawled, not as crawled with no response.
    for (const r of this.result.records) {
      if (r.state !== "queued") continue;
      Object.assign(r, { state: "done", status: 0, statusText: "Not Crawled", custom: { ...r.custom, notCrawled: 1 } });
    }
    if (!this.result.stoppedReason) this.result.stoppedReason = "completed";
    if (c.siteChecks && c.mode === "spider" && this.result.stoppedReason !== "stopped" && this.result.stoppedReason !== "time-budget") {
      try {
        // On the host the start URL lands on: example.com that redirects to www.example.com is checked as www.
        this.result.siteChecks = await siteProbes(this.fetcher, this.landingUrl() ?? seeds[0], { userAgent: c.userAgent, timeoutMs: Math.min(c.timeoutMs, 10_000), deadline: c.deadline || undefined, landingTitle: this.landingTitle() });
      } catch { this.result.siteChecks = null; }
      const landing = this.landingUrl();
      if (this.hooks.tls && landing?.startsWith("https:")) {
        try { this.result.tls = await this.hooks.tls(new URL(landing).hostname); } catch { this.result.tls = null; }
      }
      if (landing) {
        if (this.hooks.dns) {
          try { this.result.dns = await this.hooks.dns(new URL(landing).hostname, this.result.tls?.certificate?.issuer ?? null); } catch { this.result.dns = null; }
        }
        if (!this.pastDeadline(2000)) this.result.compression = await probeCompression(this.fetcher, landing, c.userAgent, Math.min(c.timeoutMs, 10_000, c.deadline ? c.deadline - Date.now() : Infinity));
      }
    }
    this.result.finishedAt = new Date().toISOString();
    this.onProgress?.(this.progress());
    return this.result;
  }

  /** Title of the landing page, so a host variant answering 200 can be told apart from a parked page. */
  private landingTitle(): string | undefined {
    const u = this.landingUrl();
    const id = u ? this.byUrl.get(u) : undefined;
    return id === undefined ? undefined : this.result.records[id].page?.titles[0]?.text ?? undefined;
  }

  /** Where the start URL ends up after its redirects (at most 10 hops through crawled records). */
  private landingUrl(): string | null {
    let rec = this.result.records.find((r) => r.discoveredBy === "start");
    for (let hops = 0; rec && rec.redirectUrl && hops < 10; hops++) {
      const next = this.byUrl.get(rec.redirectUrl);
      if (next === undefined) return rec.redirectUrl;
      rec = this.result.records[next];
    }
    return rec?.url ?? null;
  }

  private async loadSitemaps(start: string): Promise<void> {
    const robots = await this.robotsFor(start);
    const origin = new URL(start).origin;
    const candidates = new Set<string>(robots?.sitemaps ?? []);
    if (!candidates.size) candidates.add(`${origin}/sitemap.xml`);
    const seen = new Set<string>();
    const pending = [...candidates];
    let budget = 50;
    while (pending.length && budget-- > 0) {
      const sm = pending.shift() as string;
      if (seen.has(sm)) continue;
      seen.add(sm);
      try {
        const res = await this.fetcher({ url: sm, method: "GET", timeoutMs: this.config.timeoutMs, readBody: true, maxBodyBytes: 60 * 1024 * 1024, headers: { "user-agent": this.config.userAgent, "accept-encoding": "gzip, deflate" } });
        const xml = res.body ? new TextDecoder().decode(res.body) : "";
        const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
        const isIndex = /<sitemapindex/i.test(xml);
        this.result.sitemapFiles.push({ url: sm, status: res.status, urls: isIndex ? 0 : locs.length, bytes: res.body?.length ?? 0 });
        if (isIndex) { pending.push(...locs); continue; }
        for (const loc of locs) {
          const n = normalizeInput(loc);
          if (!n) continue;
          const id = this.add(n, 1, null, "sitemap");
          if (id !== null) this.result.records[id].sitemaps.push(sm);
        }
      } catch {
        this.result.sitemapFiles.push({ url: sm, status: 0, urls: 0, bytes: 0 });
      }
    }
  }

  /** Waits before a retry: Retry-After when given, else 1 s then 2 s (with jitter). A 429 pauses every worker. */
  private async backoff(attempt: number, retryAfter: number | null, global: boolean): Promise<void> {
    const ms = Math.min(this.config.retryMaxWaitMs, retryAfter ?? 1000 * 2 ** (attempt - 1) * (1 + Math.random() * 0.25));
    if (global) this.pauseUntil = Math.max(this.pauseUntil, Date.now() + ms);
    await new Promise((r) => setTimeout(r, ms));
  }

  private headerValues(headers: [string, string][], name: string): string[] {
    return headers.filter(([k]) => k === name).map(([, v]) => v);
  }

  private async process(rec: UrlRecord): Promise<void> {
    if (this.stopped) return;
    const c = this.config;
    rec.state = "fetching";
    rec.crawledAt = new Date().toISOString();
    // External URLs are checked against their own host's robots.txt too, as the reference crawler does ("External Blocked by
    // Robots.txt": 2 and 23 URLs on two test sites, tracking pixels and a government site).
    const internal = rec.internal;
    if (c.respectRobots) {
      const robots = await this.robotsFor(rec.url);
      const verdict = isAllowed(robots, rec.url, c.robotsToken);
      if (!verdict.allowed) {
        rec.blockedByRobots = true;
        rec.robotsRule = verdict.rule;
        rec.statusText = "Blocked by robots.txt";
        rec.state = "done";
        this.onRecord?.(rec);
        return;
      }
    }
    await this.politeWait();
    let res;
    let attempt = 0;
    for (;;) {
      try {
        res = await this.fetcher({
          url: rec.url,
          method: "GET",
          timeoutMs: c.timeoutMs,
          readBody: internal,
          maxBodyBytes: c.maxBodyBytes,
          headers: {
            "user-agent": c.userAgent,
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "accept-encoding": "gzip, deflate",
          },
        });
      } catch (e) {
        const retryable = e instanceof FetchFailure && (e.kind === "timeout" || e.kind === "connection" || e.kind === "other");
        if (retryable && attempt < c.retries && !this.stopped && !this.pastDeadline()) {
          attempt++;
          await this.backoff(attempt, null, false);
          if (this.stopped || this.pastDeadline()) { this.leaveUnread(rec); return; }
          continue;
        }
        if (attempt) rec.custom.retries = attempt;
        rec.error = e instanceof FetchFailure ? `${e.kind}: ${e.message}` : String(e);
        // Wording seen in the reference crawler: a refused or reset connection is "Connection Refused".
        const kind = e instanceof FetchFailure ? e.kind : "other";
        rec.statusText = kind === "timeout" ? "Connection Timeout" : kind === "connection" ? "Connection Refused" : "No Response";
        // The reference crawler files URLs that gave no response under "Other", not "Unknown" (observed).
        if (rec.category === "unknown") rec.category = "other";
        rec.state = "done";
        this.onRecord?.(rec);
        return;
      }
      if ((res.status === 429 || res.status === 503) && attempt < c.retries && !this.stopped && !this.pastDeadline()) {
        const wait = retryAfterMs(this.headerValues(res.headers, "retry-after")[0]);
        if (wait === null || wait <= c.retryMaxWaitMs) {
          attempt++;
          await this.backoff(attempt, wait, res.status === 429);
          if (this.stopped || this.pastDeadline()) { this.leaveUnread(rec); return; }
          continue;
        }
      }
      break;
    }
    // Stopped while this request was out (a budget, the deadline or stop()): its answer is not read.
    if (this.stopped) { this.leaveUnread(rec); return; }
    if (attempt) rec.custom.retries = attempt;
    if (res.truncated) rec.custom.truncated = 1;
    rec.status = res.status;
    rec.statusText = res.statusText;
    rec.headers = res.headers;
    rec.httpVersion = res.httpVersion;
    rec.responseTimeMs = res.timeMs;
    rec.contentType = this.headerValues(res.headers, "content-type")[0] ?? "";
    // A response without Content-Type is "Other" (observed on external redirects); "Unknown" is kept for no response.
    rec.category = rec.contentType ? categorize(rec.contentType, rec.url) : "other";
    rec.lastModified = this.headerValues(res.headers, "last-modified")[0] ?? "";
    rec.cookies = this.headerValues(res.headers, "set-cookie").length;
    rec.xRobotsTag = this.headerValues(res.headers, "x-robots-tag");
    if (res.status >= 300 && res.status < 400) {
      // Redirect bodies are not read or measured (VERIFIED: Size 0, no hash).
      rec.size = 0;
      rec.transferred = 0;
    } else if (res.body) {
      rec.bodyBytes = res.body.length;
      const isHtml2xx = rec.category === "html" && res.status >= 200 && res.status < 300;
      const len = Number(this.headerValues(res.headers, "content-length")[0]);
      rec.size = isHtml2xx ? res.body.length : Number.isFinite(len) ? len : 0;
      // Transferred follows the same rule (the reference crawler reports 0 for a compressed script sent without Content-Length).
      rec.transferred = isHtml2xx ? res.transferredBytes ?? res.body.length : Number.isFinite(len) ? res.transferredBytes ?? len : 0;
    } else {
      const len = Number(this.headerValues(res.headers, "content-length")[0]);
      rec.size = Number.isFinite(len) ? len : 0;
      rec.transferred = rec.size;
    }

    // HTTP Link header: canonical, hreflang, pagination
    for (const lh of this.headerValues(res.headers, "link")) {
      for (const l of parseLinkHeader(lh)) {
        const rel = (l.params.rel ?? "").toLowerCase().split(/\s+/);
        const r = resolveUrl(l.url, rec.url);
        if (!r) continue;
        if (rel.includes("canonical")) { rec.httpCanonical = r.url; this.link(rec, "http-canonical", r.url, "", null, "canonical", "head", ""); }
        if (rel.includes("alternate") && l.params.hreflang) { rec.httpHreflang.push({ lang: l.params.hreflang, url: r.url }); this.link(rec, "http-hreflang", r.url, "", null, "alternate", "head", ""); }
        if (rel.includes("next")) this.link(rec, "http-next", r.url, "", null, "next", "head", "");
        if (rel.includes("prev")) this.link(rec, "http-prev", r.url, "", null, "prev", "head", "");
      }
    }

    // Redirects
    if (res.status >= 300 && res.status < 400) {
      const loc = this.headerValues(res.headers, "location")[0];
      if (loc) {
        const r = resolveUrl(loc, rec.url);
        if (r) {
          rec.redirectUrl = r.url;
          rec.redirectType = "HTTP Redirect";
          this.link(rec, "redirect", r.url, "", null, "", "content", r.fragment);
        }
      }
    }
    const refresh = this.headerValues(res.headers, "refresh")[0];
    if (refresh && !rec.redirectUrl) {
      const m = /url\s*=\s*['"]?([^'"]+)/i.exec(refresh);
      const r = m ? resolveUrl(m[1], rec.url) : null;
      if (r && r.url !== rec.url) {
        rec.redirectUrl = r.url;
        rec.redirectType = "HTTP Refresh";
        this.link(rec, "redirect", r.url, "", null, "", "content", "");
      }
    }

    // Reading this body would likely overrun the parse budget: stop here instead of after.
    if (res.body && internal && !(res.status >= 300 && res.status < 400) && !this.fitsParseBudget(res.body.length)) {
      this.stopped = true;
      this.result.stoppedReason = "parse-budget";
      this.leaveUnread(rec);
      return;
    }
    let t = performance.now();
    if (res.body && internal && !(res.status >= 300 && res.status < 400) && res.body.length < 2_000_000 && (rec.category === "html" || rec.category === "unknown" || rec.category === "other")) {
      // Firewall bot checks come as 403, 503, 429 and also as 200 pages (own rule).
      const vendor = detectChallenge(res.headers, decodeBody(res.body, rec.contentType));
      if (vendor) rec.custom.challenge = vendor;
    } else if (internal) {
      const vendor = detectChallenge(res.headers, "");
      if (vendor) rec.custom.challenge = vendor;
    }
    if (res.body && internal && !(res.status >= 300 && res.status < 400)) {
      if (rec.category === "html" || (rec.category === "unknown" && /^\s*</.test(new TextDecoder().decode(res.body.subarray(0, 64))))) {
        if (res.status >= 200 && res.status < 300) {
          rec.hash = md5(res.body);
          if (this.scope && !inFolder(rec.url, this.scope) && c.mode === "spider") {
            rec.outsideFolder = true;
          } else {
            const raw = decodeBody(res.body, rec.contentType);
            let rendered: RenderResult | null = null;
            if (c.render === "javascript" && this.hooks.render) {
              this.spent(t);
              rendered = await this.hooks.render({
                url: rec.url, status: res.status, headers: res.headers, body: res.body, userAgent: c.userAgent,
                waitMs: c.renderWaitMs, timeoutMs: c.timeoutMs, blocked: (u) => this.resourceBlocked(u),
              }).catch((e: Error) => ({ html: "", error: e.message, navigatedTo: null, timeMs: 0, errors: [], warnings: [], blocked: [], failed: [], requests: 0, issues: [] }));
              t = performance.now();
            }
            this.analysePage(rec, raw, rendered);
          }
        }
      } else if (rec.category === "image") {
        rec.imageSize = imageDimensions(res.body);
      }
    }
    this.spent(t, res.body && internal ? res.body.length : 0);
    rec.state = "done";
    this.onRecord?.(rec);
  }

  private link(rec: UrlRecord, type: LinkType, url: string, anchor: string, alt: string | null, rel: string, position: LinkPosition, fragment: string, extra: Partial<Edge> = {}): void {
    const nofollow = /(^|\s)nofollow(\s|$)/i.test(rel);
    let to = this.byUrl.get(url);
    const c = this.config;
    if ((c.maxEdges > 0 && this.result.edges.length >= c.maxEdges) || (to === undefined && c.maxRecords > 0 && this.result.records.length >= c.maxRecords)) {
      this.result.linksNotRecorded = (this.result.linksNotRecorded ?? 0) + 1;
      return;
    }
    if (to === undefined && this.shouldCrawl(type, url, nofollow, rec.depth)) {
      to = this.add(url, rec.depth + 1, rec.id, type) ?? undefined;
    } else if (to !== undefined && this.result.records[to].custom.notCrawled && this.counted < this.config.maxUrls && this.shouldCrawl(type, url, nofollow, rec.depth)) {
      // First seen through a link that is not followed (nofollow, hreflang...), now reached by one that is: crawl it.
      const r = this.result.records[to];
      Object.assign(r, { state: "queued", statusText: "", depth: rec.depth + 1, discoveredFrom: rec.id, discoveredBy: type, custom: {} });
      this.enqueue(to);
    }
    if (to === undefined) {
      // Not crawled (nofollow, excluded, limit): keep the edge against a placeholder so link counts stay right.
      to = this.placeholder(url, rec, type);
    }
    this.result.edges.push({ from: rec.id, to, type, anchor, alt, rel, nofollow, target: extra.target ?? "", position, fragment, hreflang: extra.hreflang });
  }

  /** URLs seen but not crawled are still recorded (state done, status 0) so they show up in link reports. */
  private placeholder(url: string, from: UrlRecord, type: LinkType): number {
    const existing = this.byUrl.get(url);
    if (existing !== undefined) return existing;
    const internal = this.scope ? isInternal(url, this.scope) : true;
    const rec: UrlRecord = {
      id: this.result.records.length, url, internal, depth: from.depth + 1, discoveredFrom: from.id, discoveredBy: type,
      state: "done", status: 0, statusText: "Not Crawled", error: null, blockedByRobots: false, robotsRule: null,
      contentType: "", category: guessCategory(url) ?? "unknown", headers: [], size: 0, transferred: 0, responseTimeMs: 0,
      httpVersion: "", lastModified: "", crawledAt: "", redirectUrl: null, redirectType: null, hash: "", xRobotsTag: [],
      httpCanonical: null, httpHreflang: [], cookies: 0, page: null, outsideFolder: false, sitemaps: [], custom: { notCrawled: 1 },
    };
    this.result.records.push(rec);
    this.byUrl.set(url, rec.id);
    return rec.id;
  }

  /** robots.txt rule that blocks a resource a rendered page asks for. Only the crawl's own hosts are checked. */
  private async resourceBlocked(url: string): Promise<string | null> {
    if (!this.config.respectRobots || !this.scope || !isInternal(url, this.scope)) return null;
    const verdict = isAllowed(await this.robotsFor(url), url, this.config.robotsToken);
    return verdict.allowed ? null : verdict.rule ?? "Disallow";
  }

  private analysePage(rec: UrlRecord, rawHtml: string, rendered: RenderResult | null = null): void {
    const c = this.config;
    const opts = { excludeFromContent: c.excludeFromContent, extractSrcset: c.extractSrcset };
    // A page that sends the browser elsewhere by itself is a JavaScript redirect: its own HTML is what gets analysed.
    const useRendered = !!rendered && !rendered.error && !!rendered.html && !rendered.navigatedTo;
    const html = useRendered ? rendered!.html : rawHtml;
    const p = parsePage(html, rec.url, opts);
    const read = readability(p.contentText);
    const allChars = p.allText.replace(/\u0001/g, "").replace(/[\s\u00a0]+/g, " ").trim().length;
    const ids = [...html.matchAll(/\s(?:id|name)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
    const { allText: _a, contentText, links, ...rest } = p;
    const wordCount = words(contentText).length;
    let rawWords = wordCount;
    const rawP = useRendered ? parsePage(rawHtml, rec.url, opts) : p;
    if (rendered) {
      rawWords = useRendered ? words(rawP.contentText).length : wordCount;
      rec.render = summarizeRender(rendered, rawP, rawWords, useRendered ? p : null, wordCount);
      // A meta refresh in the HTML as served also makes the browser leave; that one stays a Meta Refresh redirect.
      if (rendered.navigatedTo && rendered.navigatedTo !== rec.url && !rec.redirectUrl && !rawP.metaRefresh.length) {
        rec.redirectUrl = rendered.navigatedTo;
        rec.redirectType = "JavaScript Redirect";
        this.link(rec, "redirect", rendered.navigatedTo, "", null, "", "content", "");
      }
    }
    // Ratio of visible text to the HTML it came from: the rendered HTML when rendering.
    const htmlBytes = useRendered ? new TextEncoder().encode(html).length : rec.size;
    rec.page = {
      ...rest,
      // Browsers repair broken structure (two <head>s, <body> before <html>) while parsing, so it is judged on the HTML as served.
      validation: rawP.validation,
      titlePx: p.titles.map((t) => titlePixelWidth(t.text)),
      descriptionPx: p.metaDescriptions.map((d) => descriptionPixelWidth(d.text)),
      wordCount,
      sentenceCount: read.sentences,
      avgWordsPerSentence: read.avgWordsPerSentence,
      flesch: read.flesch,
      readability: read.label,
      textRatio: htmlBytes ? (allChars / htmlBytes) * 100 : 0,
      // Real placeholder text runs on: the Latin ("Lorem ipsum dolor sit amet"), the English blurb from lipsum.com ("Lorem Ipsum is simply
      // dummy text") or the phrase again and again. Copy that only names it once ("not lorem ipsum in a grid") does not count.
      lorem: isPlaceholderText(contentText),
      // Judged on the HTML as served: that is what crawlers without JavaScript get.
      jsShell: detectJsShell(rawHtml, rawWords),
      signature: minhash(contentText),
      ids: [...new Set(ids)].slice(0, 5000),
      contentSample: contentText.replace(/\u0001/g, "").replace(/[\s\u00a0]+/g, " ").trim().slice(0, 600),
    };
    if (c.storeHtml) { rec.html = rawHtml; if (useRendered) rec.renderedHtml = html; }
    if (c.storeMarkdown) rec.markdown = htmlToMarkdown(html, rec.url).markdown;
    for (const s of c.customSearch) {
      const hit = s.regex ? new RegExp(s.pattern, "i").test(html) : html.toLowerCase().includes(s.pattern.toLowerCase());
      rec.custom[`search:${s.name}`] = s.mode === "contains" ? (hit ? 1 : 0) : (hit ? 0 : 1);
    }
    for (const x of c.customExtraction) {
      const m = new RegExp(x.regex, "i").exec(html);
      rec.custom[`extract:${x.name}`] = m ? (m[1] ?? m[0]).slice(0, 500) : "";
    }
    // Meta refresh acts as a redirect.
    // The reference crawler lists every meta refresh as a "Meta Refresh Redirect"; one without url= points at
    // the page itself, which stays indexable (observed on the test site).
    const refresh = p.metaRefresh.find((m) => m.url && m.url !== rec.url) ?? p.metaRefresh[0];
    if (refresh && !rec.redirectUrl) {
      rec.redirectUrl = refresh.url ?? rec.url;
      rec.redirectType = "Meta Refresh";
    }
    for (const l of links) {
      this.link(rec, l.type, l.url, l.anchor, l.alt, l.rel, l.position, l.fragment, { target: l.target, hreflang: l.hreflang });
    }
  }
}

/** Placeholder text left on a page. See the comment where it is called. */
export function isPlaceholderText(text: string): boolean {
  if (/lorem ipsum (?:dolor|is simply|has been)|dolor sit amet|consectetur adipiscing/i.test(text)) return true;
  return (text.match(/\blorem\s+ipsum\b/gi) ?? []).length >= 2;
}
