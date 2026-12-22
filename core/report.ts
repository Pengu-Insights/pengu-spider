/**
 * Read-side helpers shared by the CLI, the MCP server and the viewer: overview, URL queries,
 * URL details and crawl comparison. Everything returns plain JSON-safe objects.
 */
import type { CrawlResult, UrlRecord } from "./crawler.ts";
import { analyze, isHtmlPage, type Analysis } from "./analyze.ts";
import { issues, makeCtx, runFilters, FILTERS, type Ctx, type FilterResult, type Thresholds } from "./filters.ts";
import { hasJsContent, renderFindings, type RenderSummary } from "./render.ts";
import { internalRow, statusText } from "./export.ts";
import { aiReadiness } from "./ai-readiness.ts";

export interface Loaded {
  result: CrawlResult;
  a: Analysis;
  ctx: Ctx;
  filters: FilterResult[];
}

export function load(result: CrawlResult, thresholds: Partial<Thresholds> = {}): Loaded {
  const a = analyze(result);
  const ctx = makeCtx(result, a, thresholds);
  return { result, a, ctx, filters: runFilters(ctx) };
}

const short = (r: UrlRecord) => r.url;

export function overview(L: Loaded) {
  const { result, a } = L;
  const recs = result.records.filter((r) => !r.custom.notCrawled);
  const internal = recs.filter((r) => r.internal);
  const html = a.htmlPages;
  const depth: Record<string, number> = {};
  for (const id of html) {
    const d = a.derived[id].crawlDepth;
    const k = d === null ? "unreachable" : d >= 10 ? "10+" : String(d);
    depth[k] = (depth[k] ?? 0) + 1;
  }
  const topInlinks = [...html].sort((x, y) => a.derived[y].uniqueInlinks - a.derived[x].uniqueInlinks).slice(0, 20)
    .map((id) => ({ url: result.records[id].url, uniqueInlinks: a.derived[id].uniqueInlinks, pct: +a.derived[id].pctOfTotal.toFixed(2) }));
  const rt: Record<string, number> = {};
  for (const r of internal) {
    if (!r.status) continue;
    const s = r.responseTimeMs / 1000;
    const k = s <= 1 ? "0-1s" : s <= 2 ? "1-2s" : s <= 3 ? "2-3s" : s <= 5 ? "3-5s" : s <= 10 ? "5-10s" : "10s+";
    rt[k] = (rt[k] ?? 0) + 1;
  }
  const iss = issues(L.ctx);
  const tabs: Record<string, Record<string, number>> = {};
  for (const f of L.filters) {
    if (f.count === 0 && f.name !== "All") continue;
    (tabs[f.tab] ??= {})[f.name] = f.count;
  }
  const started = Date.parse(result.startedAt);
  const finished = result.finishedAt ? Date.parse(result.finishedAt) : Date.now();
  return {
    site: result.config.startUrl || result.config.urls[0],
    mode: result.config.mode,
    startedAt: result.startedAt,
    finishedAt: result.finishedAt,
    elapsedSeconds: Math.round((finished - started) / 1000),
    stoppedReason: result.stoppedReason,
    summary: {
      urlsCrawled: recs.length,
      internal: internal.length,
      external: recs.length - internal.length,
      internalHtmlPages: html.length,
      indexable: internal.filter((r) => a.derived[r.id].indexable).length,
      nonIndexable: internal.filter((r) => !a.derived[r.id].indexable).length,
      blockedByRobots: recs.filter((r) => r.blockedByRobots).length,
      notCrawled: result.records.length - recs.length,
    },
    issues: {
      issues: iss.filter((i) => i.issue!.type === "Issue").length,
      warnings: iss.filter((i) => i.issue!.type === "Warning").length,
      opportunities: iss.filter((i) => i.issue!.type === "Opportunity").length,
      top: iss.slice(0, 15).map((i) => ({ filter: i.id, name: `${i.tab}: ${i.name}`, type: i.issue!.type, priority: i.issue!.priority, urls: i.count })),
    },
    aiAndBots: aiSummary(result),
    tls: tlsSummary(result),
    dns: result.dns ? { host: result.dns.host, a: result.dns.a, aaaa: result.dns.ipv6Checked ? result.dns.aaaa : "not checkable from this network", cname: result.dns.cname, ns: result.dns.ns, caa: result.dns.caa, findings: result.dns.findings.map((f) => `${f.level}: ${f.text}`) } : "not checked",
    compression: result.compression ? { brotliOrZstd: result.compression.modern === "br" || result.compression.modern === "zstd" ? result.compression.modern : "no" } : "not checked",
    rendering: renderingSummary(result),
    depth,
    topInlinks,
    responseTimes: rt,
    tabs,
  };
}

/** JavaScript rendering across the crawl; get_url has each page's details. */
function renderingSummary(result: CrawlResult) {
  if (result.config.render !== "javascript") return "off (crawl_site with render: \"javascript\" turns it on)";
  const rs = result.records.filter((r) => r.render).map((r) => r.render!);
  const n = (f: (x: RenderSummary) => boolean) => rs.filter(f).length;
  return {
    browser: result.renderedWith ?? null,
    pages: rs.length,
    failed: n((x) => !x.ok),
    avgMs: rs.length ? Math.round(rs.reduce((a, x) => a + x.timeMs, 0) / rs.length) : 0,
    withJsOnlyText: n(hasJsContent),
    withJsOnlyLinks: n((x) => x.jsLinkCount > 0),
    titleOrH1ChangedByJs: n((x) => !!x.rendered && (x.original.title !== x.rendered.title || x.original.h1 !== x.rendered.h1)),
    withJsErrors: n((x) => x.errorCount > 0),
    withBlockedResources: n((x) => x.blocked.length > 0),
    jsRedirects: n((x) => !!x.jsRedirect),
  };
}

/** Short form of the TLS report; check_tls has the chain and every field. */
function tlsSummary(result: CrawlResult) {
  const t = result.tls;
  if (!t) return "not checked";
  return {
    host: t.host,
    checkedAt: t.checkedAt,
    protocol: t.protocol,
    http2: t.alpn === "h2",
    issuer: t.certificate?.issuer ?? null,
    validTo: t.certificate?.validTo ?? null,
    daysLeft: t.certificate?.daysLeft ?? null,
    trusted: t.trusted,
    hostnameMatch: t.hostnameMatch,
    legacyProtocols: t.legacyProtocols,
    findings: t.findings.map((f) => `${f.level}: ${f.text}`),
  };
}

/** Short form of aiReadiness for the overview; get_ai_readiness has the full report. */
function aiSummary(result: CrawlResult) {
  const ai = aiReadiness(result);
  const sc = ai.siteChecks;
  return {
    aiBotsBlocked: ai.aiBots.filter((b) => b.use !== "control" && b.verdict === "blocked").map((b) => b.token),
    aiTrainingOptOuts: ai.aiBots.filter((b) => b.use === "control" && b.verdict === "blocked").map((b) => b.token),
    searchBotsBlocked: ai.searchBots.filter((b) => b.verdict === "blocked").map((b) => b.token),
    llmsTxt: sc ? (sc.llmsTxt.present ? "present" : "absent") : "not checked",
    soft404Probe: sc ? sc.soft404Probe.verdict : "not checked",
    challengePages: ai.challengePages.count,
    emptyWithoutJs: ai.jsShellPages.count,
    findings: ai.findings,
    next: "get_ai_readiness for every bot, rule and sample; compare_bot_views to see what each bot user agent is served.",
  };
}

/**
 * Quality gate for CI and agents. A rule is a type ("Issue"), a type and priority ("Issue:High",
 * "Warning:High") or a filter id ("response_codes.internal.client_error_4xx_"). Fails when any issue matches.
 */
export function gate(L: Loaded, rules: string[]) {
  const list = issueList(L);
  const failing = list.filter((i) => rules.some((r) => {
    const [t, p] = r.split(":").map((x) => x.trim().toLowerCase());
    if (r.includes(".")) return i.filter === r.trim();
    return i.type.toLowerCase() === t && (!p || i.priority.toLowerCase() === p);
  })).map((i) => ({ filter: i.filter, name: i.name, type: i.type, priority: i.priority, urls: i.urls }));
  return { rules, passed: failing.length === 0, failing };
}

export function issueList(L: Loaded) {
  return issues(L.ctx).map((i) => ({
    filter: i.id,
    name: `${i.tab}: ${i.name}`,
    type: i.issue!.type,
    priority: i.issue!.priority,
    urls: i.count,
    pctOfTotal: +i.pct.toFixed(2),
    description: i.description,
    fix: i.fix ?? null,
    sample: i.urls.slice(0, 5).map((id) => L.result.records[id].url),
  }));
}

export function filterCatalogue() {
  return FILTERS.map((f) => ({ filter: f.id, tab: f.tab, name: f.name, needsRender: f.needsRender ?? false, issueType: f.issue?.type ?? null, priority: f.issue?.priority ?? null, description: f.description }));
}

export function findFilter(L: Loaded, key: string): FilterResult | undefined {
  const k = key.toLowerCase().trim();
  return L.filters.find((f) => f.id === k) ?? L.filters.find((f) => `${f.tab}: ${f.name}`.toLowerCase() === k) ?? L.filters.find((f) => `${f.tab} ${f.name}`.toLowerCase() === k);
}

/** Compact per-URL row for lists. `fields` picks export column names. */
export function urlRow(L: Loaded, id: number, fields?: string[]) {
  const row = internalRow(L.result, L.a, id);
  if (fields?.length) return Object.fromEntries(fields.map((f) => [f, row[f] ?? ""]));
  const d = L.a.derived[id];
  const r = L.result.records[id];
  return {
    url: r.url, status: r.status, statusText: statusText(r), type: r.category, internal: r.internal,
    indexable: d.indexable, indexability: d.indexabilityStatus || null,
    title: r.page?.titles[0]?.text ?? null, h1: r.page?.h1[0] ?? null, words: r.page?.wordCount ?? null,
    depth: d.crawlDepth, inlinks: d.uniqueInlinks, canonical: d.canonicalUrl, redirect: r.redirectUrl,
  };
}

export interface UrlQuery {
  filter?: string;
  contains?: string;
  regex?: string;
  internal?: boolean;
  type?: string;
  status?: number | string;
  indexable?: boolean;
  sort?: string;
  desc?: boolean;
  fields?: string[];
  limit?: number;
  offset?: number;
}

export function queryUrls(L: Loaded, q: UrlQuery) {
  let ids: number[];
  if (q.filter) {
    const f = findFilter(L, q.filter);
    if (!f) throw new Error(`Unknown filter "${q.filter}". Call list_filters for valid ids.`);
    ids = f.urls;
  } else ids = L.result.records.filter((r) => !r.custom.notCrawled).map((r) => r.id);
  const re = q.regex ? new RegExp(q.regex, "i") : null;
  ids = ids.filter((id) => {
    const r = L.result.records[id];
    if (q.internal !== undefined && r.internal !== q.internal) return false;
    if (q.type && r.category !== q.type) return false;
    if (q.indexable !== undefined && L.a.derived[id].indexable !== q.indexable) return false;
    if (q.status !== undefined) {
      const s = String(q.status);
      if (/^\dxx$/i.test(s)) { if (Math.floor(r.status / 100) !== Number(s[0])) return false; }
      else if (r.status !== Number(s)) return false;
    }
    if (q.contains && !r.url.toLowerCase().includes(q.contains.toLowerCase())) return false;
    if (re && !re.test(r.url)) return false;
    return true;
  });
  if (q.sort) {
    const key = q.sort;
    const val = (id: number): number | string => {
      const row = internalRow(L.result, L.a, id);
      const v = row[key] ?? "";
      const n = Number(v);
      return v !== "" && !Number.isNaN(n) ? n : v;
    };
    const vals = new Map(ids.map((id) => [id, val(id)]));
    ids = [...ids].sort((x, y) => { const a = vals.get(x)!, b = vals.get(y)!; const c = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b)); return q.desc ? -c : c; });
  }
  const total = ids.length;
  const offset = q.offset ?? 0;
  const limit = Math.min(q.limit ?? 50, 1000);
  return { total, offset, limit, urls: ids.slice(offset, offset + limit).map((id) => urlRow(L, id, q.fields)) };
}

export function urlDetails(L: Loaded, url: string) {
  const id = L.ctx.byUrl.get(url) ?? L.ctx.byUrl.get(url.replace(/\/$/, "")) ?? L.ctx.byUrl.get(url + "/");
  if (id === undefined) throw new Error(`URL not in this crawl: ${url}`);
  const r = L.result.records[id];
  const d = L.a.derived[id];
  const filters = L.filters.filter((f) => f.name !== "All" && f.urls.includes(id)).map((f) => ({ filter: f.id, name: `${f.tab}: ${f.name}`, issueType: f.issue?.type ?? null, priority: f.issue?.priority ?? null }));
  const ins = L.a.inlinksTo.get(id) ?? [];
  const outs = L.a.outlinksFrom.get(id) ?? [];
  const p = r.page;
  return {
    row: internalRow(L.result, L.a, id),
    derived: { ...d },
    headers: Object.fromEntries(r.headers.map(([k, v]) => [k, v])),
    page: p ? {
      titles: p.titles, metaDescriptions: p.metaDescriptions, h1: p.h1, h2: p.h2.slice(0, 20), headingOrder: p.headingSeq.slice(0, 60),
      metaRobots: p.metaRobots, canonicals: p.canonicals, hreflang: p.hreflang, lang: p.lang, viewport: p.viewport,
      og: p.og, twitter: p.twitter, structuredData: { jsonld: p.jsonld, microdata: p.microdataTypes, rdfa: p.rdfaTypes },
      images: p.images.slice(0, 100), wordCount: p.wordCount, sentenceCount: p.sentenceCount, flesch: +p.flesch.toFixed(2),
      readability: p.readability, textSample: p.contentSample, validation: p.validation,
    } : null,
    inFilters: filters,
    inlinks: { total: ins.length, sample: ins.slice(0, 25).map((e) => ({ from: L.result.records[e.from].url, type: e.type, anchor: e.anchor, alt: e.alt, nofollow: e.nofollow, position: e.position })) },
    outlinks: { total: outs.length, sample: outs.slice(0, 25).map((e) => ({ to: L.result.records[e.to].url, status: L.result.records[e.to].status, type: e.type, anchor: e.anchor, nofollow: e.nofollow, position: e.position })) },
    redirectChain: d.redirectChain,
    rendering: r.render ? { ...r.render, findings: renderFindings(r.render) } : null,
    nearDuplicates: L.a.nearDuplicatePairs.filter(([x, y]) => x === id || y === id).map(([x, y, s]) => ({ url: L.result.records[x === id ? y : x].url, similarity: +s.toFixed(3) })),
  };
}

export function linkList(L: Loaded, url: string, direction: "in" | "out", type?: string, limit = 100, offset = 0) {
  const id = L.ctx.byUrl.get(url);
  if (id === undefined) throw new Error(`URL not in this crawl: ${url}`);
  const list = (direction === "in" ? L.a.inlinksTo.get(id) : L.a.outlinksFrom.get(id)) ?? [];
  const f = type ? list.filter((e) => e.type === type) : list;
  return {
    total: f.length, offset, limit,
    links: f.slice(offset, offset + limit).map((e) => {
      const other = L.result.records[direction === "in" ? e.from : e.to];
      return { url: other.url, status: other.status, type: e.type, anchor: e.anchor, alt: e.alt, rel: e.rel, nofollow: e.nofollow, target: e.target, position: e.position };
    }),
  };
}

/** Differences between two crawls of the same site: URLs, status, indexability, titles and issue counts. */
export function compareCrawls(A: Loaded, B: Loaded) {
  const map = (L: Loaded) => new Map(L.result.records.filter((r) => r.internal && !r.custom.notCrawled).map((r) => [r.url, r]));
  const ma = map(A), mb = map(B);
  const added = [...mb.keys()].filter((u) => !ma.has(u));
  const removed = [...ma.keys()].filter((u) => !mb.has(u));
  const changed: { url: string; field: string; before: string | number | boolean | null; after: string | number | boolean | null }[] = [];
  for (const [u, rb] of mb) {
    const ra = ma.get(u);
    if (!ra) continue;
    const da = A.a.derived[ra.id], db = B.a.derived[rb.id];
    const push = (field: string, x: string | number | boolean | null, y: string | number | boolean | null) => { if (x !== y) changed.push({ url: u, field, before: x, after: y }); };
    push("status", ra.status, rb.status);
    push("indexable", da.indexable, db.indexable);
    push("indexability", da.indexabilityStatus, db.indexabilityStatus);
    push("title", ra.page?.titles[0]?.text ?? null, rb.page?.titles[0]?.text ?? null);
    push("metaDescription", ra.page?.metaDescriptions[0]?.text ?? null, rb.page?.metaDescriptions[0]?.text ?? null);
    push("h1", ra.page?.h1[0] ?? null, rb.page?.h1[0] ?? null);
    push("canonical", da.canonicalUrl, db.canonicalUrl);
    push("depth", da.crawlDepth, db.crawlDepth);
  }
  const ia = new Map(issues(A.ctx).map((i) => [i.id, i.count]));
  const ib = new Map(issues(B.ctx).map((i) => [i.id, i.count]));
  const issueDelta = [...new Set([...ia.keys(), ...ib.keys()])].map((k) => ({ filter: k, before: ia.get(k) ?? 0, after: ib.get(k) ?? 0 })).filter((x) => x.before !== x.after).sort((x, y) => Math.abs(y.after - y.before) - Math.abs(x.after - x.before));
  return { added: added.length, removed: removed.length, changedFields: changed.length, addedUrls: added.slice(0, 200), removedUrls: removed.slice(0, 200), changes: changed.slice(0, 500), issueDelta };
}

/** XML sitemap of indexable internal HTML pages. */
export function sitemapXml(L: Loaded): string {
  const urls = L.a.htmlPages.filter((id) => L.a.derived[id].indexable).map((id) => L.result.records[id]);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lines = urls.map((r) => {
    const lm = r.lastModified ? new Date(r.lastModified) : null;
    return `  <url><loc>${esc(r.url)}</loc>${lm && !Number.isNaN(lm.getTime()) ? `<lastmod>${lm.toISOString().slice(0, 10)}</lastmod>` : ""}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${lines.join("\n")}\n</urlset>\n`;
}

export function isPage(r: UrlRecord): boolean {
  return isHtmlPage(r);
}

export { short };
