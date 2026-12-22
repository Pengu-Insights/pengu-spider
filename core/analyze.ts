/**
 * Post-crawl analysis: link counts, depth, indexability, duplicates, canonical/hreflang
 * checks, link score. Runs on a finished (or stopped) CrawlResult and never touches the network.
 *
 * Rules marked VERIFIED gave the same numbers as the reference crawler (another desktop SEO crawler) on a real site.
 */
import type { CrawlResult, Edge, UrlRecord } from "./crawler.ts";
import { similarity } from "./metrics.ts";
import { folderDepth } from "./url.ts";

export interface Derived {
  /** VERIFIED: inlinks count only <a href> links, from every crawled page, self links included. */
  inlinks: number;
  uniqueInlinks: number;
  /** VERIFIED: unique inlinks / internal HTML 2xx pages x 100. */
  pctOfTotal: number;
  /** VERIFIED: internal <a href> links on the page (self links included), and distinct targets. */
  outlinks: number;
  uniqueOutlinks: number;
  externalOutlinks: number;
  uniqueExternalOutlinks: number;
  /** External <a href> links that pass link equity: no rel=nofollow on the link, no nofollow on the page. The reference crawler's
   *  "High External Outlinks" counts these (matched on five sites; it counts every external link in its column). */
  followedExternalOutlinks: number;
  crawlDepth: number | null;
  folderDepth: number;
  linkScore: number | null;
  indexable: boolean;
  indexabilityStatus: string;
  nearDuplicates: number;
  closestNearDuplicate: number | null;
  exactDuplicates: number;
  noindex: boolean;
  nofollow: boolean;
  canonicalUrl: string | null;
  canonicalised: boolean;
  redirectChain: string[];
  redirectFinal: string | null;
  redirectLoop: boolean;
  inSitemap: boolean;
}

export interface Analysis {
  derived: Derived[];
  /** Internal HTML pages with a 2xx answer: the denominator of most page-level filters. */
  htmlPages: number[];
  inlinksTo: Map<number, Edge[]>;
  outlinksFrom: Map<number, Edge[]>;
  nearDuplicateThreshold: number;
  duplicates: {
    title: Map<string, number[]>;
    description: Map<string, number[]>;
    keywords: Map<string, number[]>;
    h1: Map<string, number[]>;
    h2: Map<string, number[]>;
    ogTitle: Map<string, number[]>;
    ogDescription: Map<string, number[]>;
    twitterTitle: Map<string, number[]>;
    twitterDescription: Map<string, number[]>;
    hash: Map<string, number[]>;
  };
  nearDuplicatePairs: [number, number, number][];
}

const FOLLOW_TYPES = new Set(["hyperlink", "image", "css", "js", "media", "plugin", "iframe", "canonical", "http-canonical",
  "hreflang", "http-hreflang", "next", "prev", "http-next", "http-prev", "amphtml", "meta-refresh", "redirect",
  "og-image", "twitter-image", "mobile-alternate"]);

export function isHtmlPage(r: UrlRecord): boolean {
  return r.internal && r.category === "html" && r.status >= 200 && r.status < 300 && r.page !== null;
}

function robotsDirectives(r: UrlRecord): Set<string> {
  const out = new Set<string>();
  const add = (s: string) => s.toLowerCase().split(",").map((t) => t.trim()).filter(Boolean).forEach((t) => out.add(t.split(":")[0].trim()));
  for (const m of r.page?.metaRobots ?? []) if (m.name === "robots" || m.name === "googlebot") add(m.content);
  for (const x of r.xRobotsTag) {
    // "googlebot: noindex" or "noindex"
    const m = /^\s*([a-z-]+)\s*:\s*(.+)$/i.exec(x);
    if (m && !["unavailable_after", "max-snippet", "max-image-preview", "max-video-preview"].includes(m[1].toLowerCase())) {
      if (["googlebot", "robots"].includes(m[1].toLowerCase())) add(m[2]);
    } else add(x);
  }
  return out;
}

export function directives(r: UrlRecord): Set<string> {
  return robotsDirectives(r);
}

function group(map: Map<string, number[]>, key: string | undefined, id: number): void {
  if (key === undefined || key === "") return;
  const k = key.trim();
  if (!k) return;
  const list = map.get(k);
  if (list) list.push(id);
  else map.set(k, [id]);
}

/** Canonical URLs that count: link elements inside <head> without an hreflang attribute, then the HTTP header. */
export function validCanonicals(r: UrlRecord): string[] {
  const out = (r.page?.canonicals ?? []).filter((c) => c.url && c.inHead && !c.invalidAttr).map((c) => c.url as string);
  if (r.httpCanonical) out.push(r.httpCanonical);
  return out;
}

export function analyze(result: CrawlResult, opts: { nearDuplicateThreshold?: number } = {}): Analysis {
  const recs = result.records;
  const threshold = opts.nearDuplicateThreshold ?? 0.9;
  const inlinksTo = new Map<number, Edge[]>();
  const outlinksFrom = new Map<number, Edge[]>();
  for (const e of result.edges) {
    (inlinksTo.get(e.to) ?? inlinksTo.set(e.to, []).get(e.to)!).push(e);
    (outlinksFrom.get(e.from) ?? outlinksFrom.set(e.from, []).get(e.from)!).push(e);
  }
  const htmlPages = recs.filter(isHtmlPage).map((r) => r.id);
  const htmlCount = htmlPages.length;

  // ── Depth: shortest path over the links the crawl followed (as the reference crawler counts it: a nofollow link, or an
  // hreflang/pagination link when those are not crawled, does not shorten the path).
  const cfg = result.config;
  const followed = (e: Edge, internal: boolean): boolean => {
    switch (e.type) {
      case "hyperlink": return !e.nofollow || (internal ? cfg.followInternalNofollow : cfg.followExternalNofollow);
      case "hreflang": case "http-hreflang": return cfg.crawlHreflang !== false;
      case "next": case "prev": case "http-next": case "http-prev": return cfg.crawlPagination !== false;
      case "mobile-alternate": return cfg.crawlMobileAlternate !== false;
      case "canonical": case "http-canonical": return cfg.crawlCanonicals !== false;
      default: return true;
    }
  };
  const depth = new Array<number | null>(recs.length).fill(null);
  const queue: number[] = [];
  for (const r of recs) if (r.discoveredBy === "start" || r.discoveredBy === "list") { depth[r.id] = 0; queue.push(r.id); }
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    for (const e of outlinksFrom.get(id) ?? []) {
      if (!FOLLOW_TYPES.has(e.type) || !followed(e, recs[e.to].internal)) continue;
      const to = recs[e.to];
      if (to.custom.notCrawled) continue;
      if (depth[e.to] === null) { depth[e.to] = (depth[id] as number) + 1; queue.push(e.to); }
    }
  }

  const byUrl = new Map(recs.map((r) => [r.url, r.id]));
  // ── Redirect chains.
  const chainOf = (start: UrlRecord): { chain: string[]; final: string | null; loop: boolean } => {
    const chain: string[] = [];
    const seen = new Set<number>([start.id]);
    let cur: UrlRecord | undefined = start;
    while (cur && cur.redirectUrl) {
      chain.push(cur.redirectUrl);
      const nextId = byUrl.get(cur.redirectUrl);
      if (nextId === undefined) return { chain, final: cur.redirectUrl, loop: false };
      if (seen.has(nextId)) return { chain, final: null, loop: true };
      seen.add(nextId);
      cur = recs[nextId];
      if (chain.length > 20) break;
    }
    return { chain, final: chain.length ? chain[chain.length - 1] : null, loop: false };
  };

  const derived: Derived[] = recs.map((r) => {
    const ins = (inlinksTo.get(r.id) ?? []).filter((e) => e.type === "hyperlink");
    const outs = (outlinksFrom.get(r.id) ?? []).filter((e) => e.type === "hyperlink");
    const intOuts = outs.filter((e) => recs[e.to].internal);
    const extOuts = outs.filter((e) => !recs[e.to].internal);
    const uniqueIn = new Set(ins.map((e) => e.from)).size;
    const dirs = robotsDirectives(r);
    const noindex = dirs.has("noindex") || dirs.has("none");
    const nofollow = dirs.has("nofollow") || dirs.has("none");
    // The reference crawler ignores a canonical outside <head> or carrying an hreflang attribute, and treats a page
    // with several canonicals as canonicalised when any of them points elsewhere (all observed on the test site).
    const valid = validCanonicals(r);
    const elsewhere = valid.find((u) => u !== r.url);
    const canonical = elsewhere ?? valid[0] ?? null;
    const canonicalised = !!canonical && canonical !== r.url;
    let status = "";
    let indexable = true;
    if (r.blockedByRobots) { status = "Blocked by robots.txt"; indexable = false; }
    else if (r.custom.notCrawled) { status = "Not Crawled"; indexable = false; }
    else if (r.status === 0) { status = "No Response"; indexable = false; }
    else if (r.status >= 300 && r.status < 400) { status = "Redirected"; indexable = false; }
    else if (r.status >= 400 && r.status < 500) { status = "Client Error"; indexable = false; }
    else if (r.status >= 500) { status = "Server Error"; indexable = false; }
    else if ((r.redirectType === "Meta Refresh" || r.redirectType === "HTTP Refresh") && r.redirectUrl !== r.url) { status = "Redirected"; indexable = false; }
    else if (noindex) { status = "noindex"; indexable = false; }
    else if (canonicalised && r.category === "html") { status = "Canonicalised"; indexable = false; }
    const chain = r.redirectUrl ? chainOf(r) : { chain: [], final: null, loop: false };
    return {
      inlinks: ins.length,
      uniqueInlinks: uniqueIn,
      pctOfTotal: htmlCount && r.internal ? (uniqueIn / htmlCount) * 100 : 0,
      outlinks: intOuts.length,
      uniqueOutlinks: new Set(intOuts.map((e) => e.to)).size,
      externalOutlinks: extOuts.length,
      uniqueExternalOutlinks: new Set(extOuts.map((e) => e.to)).size,
      followedExternalOutlinks: nofollow ? 0 : extOuts.filter((e) => !e.nofollow).length,
      crawlDepth: depth[r.id],
      folderDepth: folderDepth(r.url),
      linkScore: null,
      indexable,
      indexabilityStatus: status,
      nearDuplicates: 0,
      closestNearDuplicate: null,
      exactDuplicates: 0,
      noindex,
      nofollow,
      canonicalUrl: canonical,
      canonicalised,
      redirectChain: chain.chain,
      redirectFinal: chain.final,
      redirectLoop: chain.loop,
      inSitemap: r.sitemaps.length > 0,
    };
  });

  // ── Link score: PageRank over internal hyperlinks between HTML pages, 30 iterations,
  // scaled to 0-100 on a log curve. Own metric: the reference crawler's formula is not published.
  {
    const nodes = recs.filter((r) => r.internal && !r.custom.notCrawled).map((r) => r.id);
    const idx = new Map(nodes.map((id, i) => [id, i]));
    const n = nodes.length;
    if (n) {
      const outAdj: number[][] = nodes.map(() => []);
      for (const id of nodes) {
        const seen = new Set<number>();
        for (const e of outlinksFrom.get(id) ?? []) {
          if (e.type !== "hyperlink" && e.type !== "redirect" && e.type !== "canonical") continue;
          if (e.nofollow) continue;
          const target = e.to;
          const j = idx.get(target);
          if (j === undefined || seen.has(target)) continue;
          seen.add(target);
          outAdj[idx.get(id)!].push(j);
        }
      }
      let pr = new Array<number>(n).fill(1 / n);
      const d = 0.85;
      for (let it = 0; it < 30; it++) {
        const next = new Array<number>(n).fill((1 - d) / n);
        let dangling = 0;
        for (let i = 0; i < n; i++) {
          if (!outAdj[i].length) { dangling += pr[i]; continue; }
          const share = (d * pr[i]) / outAdj[i].length;
          for (const j of outAdj[i]) next[j] += share;
        }
        for (let i = 0; i < n; i++) next[i] += (d * dangling) / n;
        pr = next;
      }
      const max = Math.max(...pr);
      const min = Math.min(...pr);
      for (let i = 0; i < n; i++) {
        const v = max > min ? (Math.log(pr[i] / min) / Math.log(max / min)) * 99 + 1 : 100;
        derived[nodes[i]].linkScore = Math.round(v);
      }
    }
  }

  // ── Duplicates among indexable HTML pages (VERIFIED for titles and meta keywords).
  const dup = {
    title: new Map<string, number[]>(), description: new Map<string, number[]>(), keywords: new Map<string, number[]>(),
    h1: new Map<string, number[]>(), h2: new Map<string, number[]>(), ogTitle: new Map<string, number[]>(),
    ogDescription: new Map<string, number[]>(), twitterTitle: new Map<string, number[]>(),
    twitterDescription: new Map<string, number[]>(), hash: new Map<string, number[]>(),
  };
  for (const id of htmlPages) {
    const r = recs[id];
    const p = r.page!;
    if (!derived[id].indexable) continue;
    // Page 2+ of a paginated series (rel="prev") does not count as a duplicate title, description or social title:
    // The reference crawler left /blog/page/2/ out while flagging /blog/ and /category/blog/ (identical titles, all indexable).
    const paginated = p.relPrev.length > 0 || (outlinksFrom.get(id) ?? []).some((e) => e.type === "http-prev");
    if (!paginated) {
      group(dup.title, p.titles[0]?.text, id);
      group(dup.description, p.metaDescriptions[0]?.text, id);
    }
    group(dup.keywords, p.metaKeywords[0]?.text, id);
    group(dup.h1, p.h1[0], id);
    for (const h of new Set(p.h2.slice(0, 2))) group(dup.h2, h, id);
    if (!paginated) {
      group(dup.ogTitle, p.og.find((o) => o.property === "og:title")?.content, id);
      group(dup.ogDescription, p.og.find((o) => o.property === "og:description")?.content, id);
      group(dup.twitterTitle, p.twitter.find((o) => o.name === "twitter:title")?.content, id);
      group(dup.twitterDescription, p.twitter.find((o) => o.name === "twitter:description")?.content, id);
    }
    group(dup.hash, r.hash, id);
  }
  for (const ids of dup.hash.values()) if (ids.length > 1) for (const id of ids) derived[id].exactDuplicates = ids.length - 1;

  // ── Near duplicates: MinHash + LSH (16 bands x 4 rows), then exact signature similarity.
  const pairs: [number, number, number][] = [];
  {
    const cand = htmlPages.filter((id) => derived[id].indexable && recs[id].page!.signature.length);
    const buckets = new Map<string, number[]>();
    for (const id of cand) {
      const sig = recs[id].page!.signature;
      for (let b = 0; b < 16; b++) {
        const key = `${b}:${sig[b * 4]}:${sig[b * 4 + 1]}:${sig[b * 4 + 2]}:${sig[b * 4 + 3]}`;
        (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(id);
      }
    }
    const done = new Set<string>();
    for (const ids of buckets.values()) {
      if (ids.length < 2 || ids.length > 500) continue;
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i], b = ids[j];
        const key = a < b ? `${a}-${b}` : `${b}-${a}`;
        if (done.has(key)) continue;
        done.add(key);
        if (recs[a].hash && recs[a].hash === recs[b].hash) continue; // exact duplicates are reported separately
        const s = similarity(recs[a].page!.signature, recs[b].page!.signature);
        if (s >= threshold) pairs.push([a, b, s]);
      }
    }
    for (const [a, b, s] of pairs) {
      for (const [x] of [[a], [b]]) {
        derived[x].nearDuplicates++;
        derived[x].closestNearDuplicate = Math.max(derived[x].closestNearDuplicate ?? 0, s);
      }
    }
  }
  return { derived, htmlPages, inlinksTo, outlinksFrom, nearDuplicateThreshold: threshold, duplicates: dup, nearDuplicatePairs: pairs };
}
