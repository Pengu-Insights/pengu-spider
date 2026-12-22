/**
 * Every tab and filter of the report: which URLs it looks at and the rule it applies.
 *
 * Names, scopes and thresholds stay close to what desktop SEO crawlers report, so numbers can be compared between
 * tools. How serious each finding is comes from severity.ts.
 */
import type { CrawlResult, UrlRecord } from "./crawler.ts";
import { SEVERITY, type IssueType, type Priority, type Severity } from "./severity.ts";
import { hasJsContent } from "./render.ts";
import { cacheSeconds, isTextType } from "./delivery.ts";
import { type Analysis, directives, isHtmlPage, validCanonicals } from "./analyze.ts";
import { ISO_639_1, ISO_3166 } from "./codes.ts";

export type { IssueType, Priority } from "./severity.ts";

/** Which URLs a filter looks at; also the denominator of its percentage. */
export type Scope = "all" | "internal" | "external" | "internal-2xx" | "internal-html-any" | "html" | "images";

export interface Ctx {
  result: CrawlResult;
  a: Analysis;
  recs: UrlRecord[];
  byUrl: Map<string, number>;
  /** Config thresholds, editable per crawl. */
  t: Thresholds;
}

export interface Thresholds {
  titleMaxChars: number; titleMinChars: number; titleMaxPx: number; titleMinPx: number;
  descMaxChars: number; descMinChars: number; descMaxPx: number; descMinPx: number;
  headingMaxChars: number; urlMaxChars: number; imageMaxKb: number; altMaxChars: number;
  lowContentWords: number; highExternalOutlinks: number; highInternalOutlinks: number; highCrawlDepth: number;
  nonDescriptiveAnchors: string[];
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  titleMaxChars: 60, titleMinChars: 30, titleMaxPx: 561, titleMinPx: 200,
  descMaxChars: 155, descMinChars: 70, descMaxPx: 985, descMinPx: 400,
  headingMaxChars: 70, urlMaxChars: 115, imageMaxKb: 100, altMaxChars: 100,
  lowContentWords: 200,
  // VERIFIED: indexable pages with more than 10 external outlinks (69 of 69 on the reference crawl).
  highExternalOutlinks: 10,
  // Not verified: the reference crawl had no page above either value.
  highInternalOutlinks: 1000,
  highCrawlDepth: 3,
  nonDescriptiveAnchors: ["click here", "click", "here", "read more", "more", "learn more", "this", "link", "this page", "this link", "go", "continue", "continue reading", "see more", "more info", "find out more"],
};

export interface FilterDef {
  id: string;
  tab: string;
  name: string;
  scope: Scope;
  /** Only indexable pages are tested (VERIFIED for page element filters). */
  indexableOnly?: boolean;
  test: (c: Ctx, id: number) => boolean;
  /** Set from severity.ts. */
  issue?: Severity;
  description: string;
  fix?: string;
  /** Always 0 unless the crawl rendered JavaScript. */
  needsRender?: boolean;
}

// ───────────────────────── helpers ─────────────────────────

const page = (c: Ctx, id: number) => c.recs[id].page!;
const der = (c: Ctx, id: number) => c.a.derived[id];
const isInt = (c: Ctx, id: number) => c.recs[id].internal;
const status = (c: Ctx, id: number) => c.recs[id].status;
const variantCache = new WeakMap<Ctx, Map<string, number>>();
/** Number of distinct query strings seen per path, among internal URLs reached through hyperlinks (not images or scripts: an image resizer such as /_next/image?url=... is not a trap). */
const paramVariants = (c: Ctx) => {
  let m = variantCache.get(c);
  if (!m) {
    const sets = new Map<string, Set<string>>();
    for (const [id, r] of c.recs.entries()) {
      if (!r.internal || !(c.a.inlinksTo.get(id) ?? []).some((e) => e.type === "hyperlink")) continue;
      const q = r.url.indexOf("?");
      if (q < 0) continue;
      const k = r.url.slice(0, q);
      (sets.get(k) ?? sets.set(k, new Set()).get(k)!).add(r.url.slice(q));
    }
    m = new Map([...sets].map(([k, v]) => [k, v.size]));
    variantCache.set(c, m);
  }
  return m;
};
const blockedCache = new WeakMap<Ctx, Set<string>>();
const blockedResources = (c: Ctx) => {
  let s = blockedCache.get(c);
  if (!s) { s = new Set(c.recs.flatMap((r) => r.render?.blocked.map((b) => b.url) ?? [])); blockedCache.set(c, s); }
  return s;
};
const hyperIn = (c: Ctx, id: number) => (c.a.inlinksTo.get(id) ?? []).filter((e) => e.type === "hyperlink");
const outOf = (c: Ctx, id: number, type?: string) => (c.a.outlinksFrom.get(id) ?? []).filter((e) => !type || e.type === type);
const targetOf = (c: Ctx, url: string | null | undefined) => (url ? c.byUrl.get(url) : undefined);
// The page itself must be in the group: a page left out of the grouping (page 2+ of a series) is not a duplicate
// even when its value repeats.
const dupIn = (id: number, m: Map<string, number[]>, key: string | undefined) => { const g = key ? m.get(key.trim()) : undefined; return !!g && g.length > 1 && g.includes(id); };
const ogVal = (c: Ctx, id: number, prop: string) => page(c, id).og.find((o) => o.property === prop)?.content;
const twVal = (c: Ctx, id: number, name: string) => page(c, id).twitter.find((o) => o.name === name)?.content;
const non200 = (c: Ctx, url: string | null | undefined) => {
  const t = targetOf(c, url);
  return t !== undefined && !c.recs[t].custom.notCrawled && c.recs[t].status !== 200;
};
const header = (r: UrlRecord, name: string) => r.headers.find(([k]) => k === name)?.[1];
const absUrl = (c: Ctx, id: number, v: string | undefined): string | undefined => { if (!v) return undefined; try { const u = new URL(v.trim(), c.recs[id].url); u.hash = ""; return u.href; } catch { return undefined; } };
/** True when the page has inlinks of the given types and no <a href> from another page. */
const onlyReachedBy = (c: Ctx, id: number, types: string[]) => {
  const ins = c.a.inlinksTo.get(id) ?? [];
  return ins.some((e) => e.from !== id && types.includes(e.type)) && !ins.some((e) => e.from !== id && e.type === "hyperlink");
};
const usesHl = new WeakMap<Ctx, boolean>();
const siteUsesHreflang = (c: Ctx) => { let v = usesHl.get(c); if (v === undefined) { v = c.recs.some((r) => r.internal && (r.page?.hreflang.some((h) => h.inHead) || r.httpHreflang.length > 0)); usesHl.set(c, v); } return v; };
const hreflangOf = (c: Ctx, id: number) => {
  const r = c.recs[id];
  const html = r.page?.hreflang.filter((h) => h.inHead).map((h) => ({ lang: h.lang, url: h.url, inHead: h.inHead })) ?? [];
  return [...html, ...r.httpHreflang.map((h) => ({ lang: h.lang, url: h.url as string | null, inHead: true }))];
};
const langPart = (s: string) => s.toLowerCase().split(/[-_]/)[0];
function validHreflang(code: string): boolean {
  const c = code.toLowerCase();
  if (c === "x-default") return true;
  const [lang, region, ...rest] = c.split("-");
  if (rest.length) return false;
  if (!ISO_639_1.has(lang)) return false;
  if (region !== undefined && !ISO_3166.has(region)) return false;
  return true;
}
const headings = (c: Ctx, id: number) => page(c, id).headingSeq;
function imgAttrs(c: Ctx, imageId: number) {
  const url = c.recs[imageId].url;
  const out: { alt: string | null; title: string | null; hasWidth: boolean; hasHeight: boolean }[] = [];
  for (const e of c.a.inlinksTo.get(imageId) ?? []) {
    if (e.type !== "image") continue;
    const src = c.recs[e.from].page;
    if (!src) continue;
    for (const im of src.images) if (im.url === url) out.push(im);
  }
  return out;
}

// ───────────────────────── the catalogue ─────────────────────────

const F: FilterDef[] = [];
const add = (f: FilterDef) => F.push(f);

// Internal / External by type
for (const [tab, scope] of [["Internal", "internal"], ["External", "external"]] as const) {
  add({ id: `${tab.toLowerCase()}.all`, tab, name: "All", scope, test: () => true, description: `Every ${tab.toLowerCase()} URL found.` });
  for (const [name, cat] of [["HTML", "html"], ["JavaScript", "js"], ["CSS", "css"], ["Images", "image"], ["Media", "media"], ["Fonts", "font"], ["XML", "xml"], ["PDF", "pdf"], ["Plugins", "plugin"], ["Other", "other"], ["Unknown", "unknown"]] as const) {
    add({ id: `${tab.toLowerCase()}.${cat}`, tab, name, scope, test: (c, id) => c.recs[id].category === cat, description: `${tab} URLs of type ${name}.` });
  }
}

// Security
add({ id: "security.http_urls", tab: "Security", name: "HTTP URLs", scope: "internal", test: (c, id) => c.recs[id].url.startsWith("http:"), description: "Internal URLs served over plain HTTP.", fix: "Serve every URL over HTTPS and 301 the HTTP version to it." });
add({ id: "security.https_urls", tab: "Security", name: "HTTPS URLs", scope: "internal", test: (c, id) => c.recs[id].url.startsWith("https:"), description: "Internal URLs served over HTTPS." });
add({ id: "security.mixed_content", tab: "Security", name: "Mixed Content", scope: "internal", test: (c, id) => (c.recs[id].page?.mixedContent.length ?? 0) > 0, description: "HTTPS pages that load images, scripts or styles over HTTP. Browsers block or warn about them.", fix: "Load every resource over HTTPS." });
add({ id: "security.form_url_insecure", tab: "Security", name: "Form URL Insecure", scope: "internal", test: (c, id) => c.recs[id].page?.forms.some((f) => f.url?.startsWith("http:")) ?? false, description: "Pages with a form that submits to an HTTP URL, on HTTP pages too.", fix: "Point form actions at HTTPS URLs." });
add({ id: "security.form_on_http", tab: "Security", name: "Form on HTTP URL", scope: "internal", test: (c, id) => c.recs[id].url.startsWith("http:") && (c.recs[id].page?.forms.length ?? 0) > 0, description: "Forms on pages served over HTTP: whatever users type travels unencrypted.", fix: "Serve the page over HTTPS." });
add({ id: "security.unsafe_cross_origin", tab: "Security", name: "Unsafe Cross-Origin Links", scope: "internal", test: (c, id) => (c.recs[id].page?.unsafeCrossOrigin.length ?? 0) > 0, description: "Links with target=\"_blank\" to other sites without rel=\"noopener\" or \"noreferrer\".", fix: "Add rel=\"noopener\" to links that open a new tab." });
add({ id: "security.protocol_relative", tab: "Security", name: "Protocol-Relative Resource Links", scope: "internal", test: (c, id) => (c.recs[id].page?.protocolRelative.length ?? 0) > 0, description: "Resources loaded with protocol-relative URLs (//host/path).", fix: "Use absolute https:// URLs." });
// Observed on the test site (plain HTTP, no security headers): the reference crawler flags CSP and X-Frame-Options on
// every internal HTML 2xx page, and X-Content-Type-Options and Referrer-Policy on every internal 2xx response of any
// type, whatever the protocol. HSTS only means something over HTTPS and has never been seen flagged: kept as a rule.
const is2xx = (c: Ctx, id: number) => c.recs[id].status >= 200 && c.recs[id].status < 300;
const secHeader = (h: string, name: string, opts: { htmlOnly: boolean; httpsOnly?: boolean; extra?: (v: string) => boolean }): FilterDef => ({
  id: `security.missing_${h}`, tab: "Security", name, scope: "internal",
  test: (c, id) => (opts.htmlOnly ? isHtmlPage(c.recs[id]) : is2xx(c, id)) && (!opts.httpsOnly || c.recs[id].url.startsWith("https:"))
    && (() => { const v = header(c.recs[id], h); return v === undefined || (opts.extra ? opts.extra(v) : false); })(),
  description: `${opts.htmlOnly ? "Internal HTML pages" : "Internal 2xx responses"} answered without a ${name.replace(/^Missing (Secure )?/, "").replace(/ Header$/, "")} header.`,
});
// Scope as the other response headers (every internal 2xx over HTTPS, not only HTML): the reference crawler flagged 443 of 443
// and 417 of 419 internal URLs on two sites without HSTS.
add(secHeader("strict-transport-security", "Missing HSTS Header", { htmlOnly: false, httpsOnly: true }));
add(secHeader("content-security-policy", "Missing Content-Security-Policy Header", { htmlOnly: true }));
add(secHeader("x-content-type-options", "Missing X-Content-Type-Options Header", { htmlOnly: false, extra: (v) => v.toLowerCase().trim() !== "nosniff" }));
add({ ...secHeader("x-frame-options", "Missing X-Frame-Options Header", { htmlOnly: true }), test: (c, id) => isHtmlPage(c.recs[id]) && header(c.recs[id], "x-frame-options") === undefined && !/frame-ancestors/i.test(header(c.recs[id], "content-security-policy") ?? "") });
add(secHeader("referrer-policy", "Missing Secure Referrer-Policy Header", { htmlOnly: false, extra: (v) => /unsafe-url|no-referrer-when-downgrade/i.test(v) }));
// The reference crawler flags scripts served as application/x-javascript (6 and 75 URLs on two sites) and leaves
// application/javascript alone (three sites). Its other case seen once, an RSS feed at /rss.xml, is not reproduced.
const JS_MIME = new Set(["text/javascript", "application/javascript"]);
add({ id: "security.bad_content_type", tab: "Security", name: "Bad Content Type", scope: "internal", test: (c, id) => {
  const r = c.recs[id];
  if (!(r.status >= 200 && r.status < 300)) return false;
  if (!r.contentType) return true;
  const mime = r.contentType.split(";")[0].trim().toLowerCase();
  const asScript = r.category === "js" || (c.a.inlinksTo.get(id) ?? []).some((e) => e.type === "js");
  return asScript && !JS_MIME.has(mime);
}, description: "2xx responses without a Content-Type header, and scripts served with an outdated or wrong type (application/x-javascript instead of text/javascript).", fix: "Serve JavaScript as text/javascript." });

add({ id: "security.server_version", tab: "Security", name: "Server Version Exposed", scope: "internal", test: (c, id) => { const r = c.recs[id]; if (r.category !== "html") return false; return r.headers.some(([n, v]) => (n === "server" || n === "x-powered-by") && /[\/ ]v?\d+(\.\d+)+/.test(v)); }, description: "HTML pages whose Server or X-Powered-By header names a software version (Apache/2.4.41, PHP/8.1.2). It tells attackers which known vulnerabilities to try.", fix: "Hide the version (ServerTokens Prod, server_tokens off, expose_php = Off)." });

// Delivery (own tab): compression and caching of what the crawl downloaded.
const DL = "Delivery";
const ok2xx = (c: Ctx, id: number) => c.recs[id].status >= 200 && c.recs[id].status < 300;
add({ id: "delivery.uncompressed_text", tab: DL, name: "Text Not Compressed", scope: "internal", test: (c, id) => { const r = c.recs[id]; return ok2xx(c, id) && isTextType(r.contentType) && (r.bodyBytes ?? r.size) > 1024 && !r.headers.some(([n, v]) => n === "content-encoding" && v.trim() && v.trim().toLowerCase() !== "identity"); }, description: "HTML, CSS, JavaScript, JSON, XML and SVG over 1 KB sent without compression, although the crawler asked for gzip. Compression usually cuts text to a quarter.", fix: "Turn on gzip, and Brotli where the server or CDN supports it." });
add({ id: "delivery.short_cache_static", tab: DL, name: "Static Files Without Long Cache", scope: "internal", test: (c, id) => { const r = c.recs[id]; return ok2xx(c, id) && (r.category === "css" || r.category === "js" || r.category === "image" || r.category === "font") && cacheSeconds(r.headers, r.crawledAt) < 7 * 86400; }, description: "CSS, JavaScript, images and fonts that browsers may keep for less than 7 days (Cache-Control max-age, or Expires). Returning visitors ask the server for each one again, and download it again unless the server answers 304.", fix: "Serve versioned static files with Cache-Control: public, max-age=31536000, immutable." });
add({ id: "delivery.legacy_image_format", tab: DL, name: "Large Images Not WebP or AVIF", scope: "internal", test: (c, id) => { const r = c.recs[id]; return ok2xx(c, id) && r.category === "image" && /image\/(jpeg|jpg|png|gif|bmp|tiff)/i.test(r.contentType) && (r.bodyBytes ?? r.size) > 50 * 1024; }, description: "JPEG, PNG and GIF images over 50 KB. WebP or AVIF usually makes them 25 to 50% smaller at the same quality.", fix: "Serve WebP or AVIF (a <picture> element or the CDN's automatic format)." });

// Response codes
type RcSet = "all" | "internal" | "external";
for (const [prefix, sc] of [["", "all"], ["Internal ", "internal"], ["External ", "external"]] as [string, RcSet][]) {
  const scope: Scope = "all"; // VERIFIED: every Response Codes filter uses all crawled URLs as denominator
  const inSet = (c: Ctx, id: number) => sc === "all" || (sc === "internal") === c.recs[id].internal;
  const base = prefix.trim().toLowerCase() || "all";
  const mk = (name: string, test: FilterDef["test"], description = "") =>
    add({ id: `response_codes.${base}.${name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`, tab: "Response Codes", name: prefix + name, scope, test: (c, id) => inSet(c, id) && test(c, id), description: description || `${prefix}URLs: ${name}.` });
  mk("All", () => true);
  mk("Blocked by Robots.txt", (c, id) => c.recs[id].blockedByRobots, "URLs the crawler did not request because robots.txt disallows them.");
  mk("Blocked Resource", (c, id) => blockedResources(c).has(c.recs[id].url), "Resources that rendered pages asked for and that robots.txt blocks, so the renderer did not load them. Only the crawl's own hosts are checked. Needs JavaScript rendering.");
  mk("No Response", (c, id) => !c.recs[id].blockedByRobots && !c.recs[id].custom.notCrawled && c.recs[id].status === 0, "URLs that returned no HTTP answer: timeout, DNS or connection failure.");
  mk("Success (2xx)", (c, id) => status(c, id) >= 200 && status(c, id) < 300);
  mk("Redirection (3xx)", (c, id) => status(c, id) >= 300 && status(c, id) < 400);
  mk("Redirection (JavaScript)", (c, id) => c.recs[id].redirectType === "JavaScript Redirect", "Pages that send the browser to another URL by themselves once JavaScript runs (a location change, not history.pushState). Needs JavaScript rendering.");
  mk("Redirection (Meta Refresh)", (c, id) => c.recs[id].redirectType === "Meta Refresh");
  mk("Redirection (HTTP Refresh)", (c, id) => c.recs[id].redirectType === "HTTP Refresh");
  if (prefix === "Internal ") {
    mk("Redirect Chain", (c, id) => der(c, id).redirectChain.length > 1, "Internal URLs that redirect more than once before reaching the final URL.");
    mk("Bot Challenge Page", (c, id) => typeof c.recs[id].custom.challenge === "string", "Internal URLs that answered with a firewall bot check or block page (Cloudflare, Imunify360, SiteGround, Sucuri, DataDome, Imperva, HUMAN, AWS WAF, Akamai, Vercel) instead of the page, whatever the status code. What was audited there is the check page, not the site.");
    mk("Redirect Loop", (c, id) => der(c, id).redirectLoop, "Internal redirects that end up back where they started.");
  }
  mk("Client Error (4xx)", (c, id) => status(c, id) >= 400 && status(c, id) < 500);
  mk("Server Error (5xx)", (c, id) => status(c, id) >= 500 && status(c, id) < 600);
}

// URL (VERIFIED: URL filters test internal HTML URLs only, whatever their status)
const urlF = (name: string, test: (u: URL, raw: string) => boolean, description = "") =>
  add({ id: `url.${name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`, tab: "URL", name, scope: "internal",
    test: (c, id) => { const r = c.recs[id]; if (r.category !== "html") return false; try { return test(new URL(r.url), r.url); } catch { return false; } },
    description });
urlF("Non ASCII Characters", (_u, raw) => { try { return /[^\x00-\x7F]/.test(decodeURI(raw)); } catch { return true; } }, "URLs with characters outside ASCII.");
urlF("Underscores", (u) => (u.pathname + u.search).includes("_"), "URLs that use underscores between words; hyphens are the usual separator.");
urlF("Uppercase", (u) => /[A-Z]/.test((u.pathname + u.search).replace(/%[0-9A-F]{2}/gi, "")), "URLs with capital letters, which can create duplicate URLs.");
urlF("Multiple Slashes", (u) => u.pathname.includes("//"), "URLs with two or more slashes in a row in the path.");
add({ id: "url.parameter_variants", tab: "URL", name: "Many Parameter Variants", scope: "internal", test: (c, id) => { const r = c.recs[id]; const q = r.url.indexOf("?"); return q > 0 && (c.a.inlinksTo.get(id) ?? []).some((e) => e.type === "hyperlink") && (paramVariants(c).get(r.url.slice(0, q)) ?? 0) >= 20; }, description: "URLs with a query string whose path appears with 20 or more different query strings in the crawl: filters, sorting, calendars or session ids that multiply into a crawl trap and waste crawl budget.", fix: "Link to the parameter-free URL, canonicalise the variants to it, or keep crawlers out of the parameters in robots.txt." });
urlF("Repetitive Path", (u) => { const s = u.pathname.split("/").filter(Boolean); for (let i = 1; i < s.length; i++) if (s[i] === s[i - 1]) return true; return false; }, "URLs where a folder repeats right after itself (/a/a/).");
urlF("Contains Space", (_u, raw) => / |%20/.test(raw), "URLs containing spaces.");
// The reference crawler flags /search?q=crawler but not /search without a query (seen in its UI on the test site). The parameter
// names it recognises beyond "q" are not known; s, query, search and keyword are our guess.
urlF("Internal Search", (u) => /[?&](s|q|query|search|keyword)=/i.test(u.search), "URLs with a search query parameter (q, s, query, search, keyword).");
urlF("Parameters", (u) => u.search.length > 1, "URLs with query string parameters.");
add({ id: "url.broken_bookmark", tab: "URL", name: "Broken Bookmark", scope: "internal", description: "Pages that receive links to a #fragment that no element on the page has.",
  test: (c, id) => { const p = c.recs[id].page; if (!p) return false; const ids = new Set(p.ids); return hyperIn(c, id).some((e) => e.fragment && e.fragment !== "top" && !ids.has(decodeURIComponent(e.fragment))); } });
urlF("GA Tracking Parameters", (u) => /[?&]utm_[a-z]+=/i.test(u.search), "Internal links tagged with utm_ parameters, which split analytics sessions.");
urlF(`Over 115 Characters`, (_u, raw) => raw.length > 115, "URLs longer than 115 characters.");

// Page titles (VERIFIED: tested on indexable pages only)
const T = "Page Titles";
const title = (c: Ctx, id: number) => page(c, id).titles[0]?.text ?? "";
const titlePx = (c: Ctx, id: number) => page(c, id).titlePx[0] ?? 0;
add({ id: "page_titles.missing", tab: T, name: "Missing", scope: "html", indexableOnly: true, test: (c, id) => !title(c, id), description: "Pages with no title or an empty one.", fix: "Write a unique title that says what the page is about." });
add({ id: "page_titles.duplicate", tab: T, name: "Duplicate", scope: "html", indexableOnly: true, test: (c, id) => dupIn(id, c.a.duplicates.title, title(c, id)), description: "Indexable pages that share the same title.", fix: "Give each page its own title." });
add({ id: "page_titles.over_chars", tab: T, name: "Over 60 Characters", scope: "html", indexableOnly: true, test: (c, id) => title(c, id).length > c.t.titleMaxChars, description: "Titles longer than 60 characters, likely cut in results." });
add({ id: "page_titles.below_chars", tab: T, name: "Below 30 Characters", scope: "html", indexableOnly: true, test: (c, id) => { const n = title(c, id).length; return n > 0 && n < c.t.titleMinChars; }, description: "Short titles that may waste space to describe the page." });
add({ id: "page_titles.over_px", tab: T, name: "Over 561 Pixels", scope: "html", indexableOnly: true, test: (c, id) => titlePx(c, id) > c.t.titleMaxPx, description: "Titles wider than 561 pixels, likely truncated in Google." });
add({ id: "page_titles.below_px", tab: T, name: "Below 200 Pixels", scope: "html", indexableOnly: true, test: (c, id) => { const n = titlePx(c, id); return n > 0 && n < c.t.titleMinPx; }, description: "Titles narrower than 200 pixels." });
add({ id: "page_titles.same_as_h1", tab: T, name: "Same as H1", scope: "html", indexableOnly: true, test: (c, id) => !!title(c, id) && title(c, id).toLowerCase() === (page(c, id).h1[0] ?? "").toLowerCase(), description: "Pages whose title repeats the H1 word for word." });
add({ id: "page_titles.multiple", tab: T, name: "Multiple", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).titles.length > 1, description: "Pages with more than one <title> element." });
add({ id: "page_titles.outside_head", tab: T, name: "Outside <head>", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).titles.some((t) => !t.inHead), description: "Titles placed in the <body>, which search engines may ignore." });

// Meta description
const MD = "Meta Description";
const desc = (c: Ctx, id: number) => page(c, id).metaDescriptions[0]?.text ?? "";
const descPx = (c: Ctx, id: number) => page(c, id).descriptionPx[0] ?? 0;
add({ id: "meta_description.missing", tab: MD, name: "Missing", scope: "html", indexableOnly: true, test: (c, id) => !desc(c, id), description: "Pages without a meta description; Google writes its own snippet." });
add({ id: "meta_description.duplicate", tab: MD, name: "Duplicate", scope: "html", indexableOnly: true, test: (c, id) => dupIn(id, c.a.duplicates.description, desc(c, id)), description: "Indexable pages that share a meta description." });
add({ id: "meta_description.over_chars", tab: MD, name: "Over 155 Characters", scope: "html", indexableOnly: true, test: (c, id) => desc(c, id).length > c.t.descMaxChars, description: "Descriptions longer than 155 characters." });
add({ id: "meta_description.below_chars", tab: MD, name: "Below 70 Characters", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).metaDescriptions.some((d) => d.text.length > 0 && d.text.length < c.t.descMinChars), description: "Pages with a meta description shorter than 70 characters (any of them, when there are several)." });
add({ id: "meta_description.over_px", tab: MD, name: "Over 985 Pixels", scope: "html", indexableOnly: true, test: (c, id) => descPx(c, id) > c.t.descMaxPx, description: "Descriptions wider than 985 pixels, likely truncated." });
add({ id: "meta_description.below_px", tab: MD, name: "Below 400 Pixels", scope: "html", indexableOnly: true, test: (c, id) => { const n = descPx(c, id); return n > 0 && n < c.t.descMinPx; }, description: "Descriptions narrower than 400 pixels." });
add({ id: "meta_description.multiple", tab: MD, name: "Multiple", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).metaDescriptions.length > 1, description: "Pages with more than one meta description." });
add({ id: "meta_description.outside_head", tab: MD, name: "Outside <head>", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).metaDescriptions.some((t) => !t.inHead), description: "Meta descriptions placed in the <body>." });

// Meta keywords
add({ id: "meta_keywords.missing", tab: "Meta Keywords", name: "Missing", scope: "html", indexableOnly: true, test: (c, id) => !page(c, id).metaKeywords[0]?.text, description: "Pages without meta keywords (Google ignores this tag)." });
add({ id: "meta_keywords.duplicate", tab: "Meta Keywords", name: "Duplicate", scope: "html", indexableOnly: true, test: (c, id) => dupIn(id, c.a.duplicates.keywords, page(c, id).metaKeywords[0]?.text), description: "Pages sharing the same meta keywords." });
add({ id: "meta_keywords.multiple", tab: "Meta Keywords", name: "Multiple", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).metaKeywords.length > 1, description: "Pages with more than one meta keywords tag." });

// H1
add({ id: "h1.missing", tab: "H1", name: "Missing", scope: "html", indexableOnly: true, test: (c, id) => !page(c, id).h1.some((h) => h), description: "Pages without an H1 heading." });
add({ id: "h1.duplicate", tab: "H1", name: "Duplicate", scope: "html", indexableOnly: true, test: (c, id) => dupIn(id, c.a.duplicates.h1, page(c, id).h1[0]), description: "Indexable pages that share the same first H1." });
add({ id: "h1.over_chars", tab: "H1", name: "Over 70 Characters", scope: "html", indexableOnly: true, test: (c, id) => (page(c, id).h1[0] ?? "").length > c.t.headingMaxChars, description: "H1 headings longer than 70 characters." });
add({ id: "h1.multiple", tab: "H1", name: "Multiple", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).h1.length > 1, description: "Pages with more than one H1." });
add({ id: "h1.alt_text", tab: "H1", name: "Alt Text in H1", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).h1FromAlt, description: "H1 headings whose only text is an image alt attribute." });
add({ id: "h1.non_sequential", tab: "H1", name: "Non-Sequential", scope: "html", indexableOnly: true, test: (c, id) => { const s = headings(c, id); return s.includes(1) && s[0] !== 1; }, description: "Pages with an H1 where another heading comes before it. Pages without an H1 are not flagged here." });

// H2
const h2s = (c: Ctx, id: number) => page(c, id).h2.slice(0, 2);
add({ id: "h2.missing", tab: "H2", name: "Missing", scope: "html", indexableOnly: true, test: (c, id) => !page(c, id).h2.some((h) => h), description: "Pages without an H2." });
add({ id: "h2.duplicate", tab: "H2", name: "Duplicate", scope: "html", indexableOnly: true, test: (c, id) => h2s(c, id).some((h) => dupIn(id, c.a.duplicates.h2, h)), description: "Indexable pages whose first or second H2 is shared with another page." });
add({ id: "h2.over_chars", tab: "H2", name: "Over 70 Characters", scope: "html", indexableOnly: true, test: (c, id) => h2s(c, id).some((h) => h.length > c.t.headingMaxChars), description: "First or second H2 longer than 70 characters." });
add({ id: "h2.multiple", tab: "H2", name: "Multiple", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).h2.length > 1, description: "Pages with more than one H2 (usually fine)." });
add({ id: "h2.non_sequential", tab: "H2", name: "Non-Sequential", scope: "html", indexableOnly: true, test: (c, id) => { const s = headings(c, id); const i2 = s.indexOf(2); return i2 >= 0 && s.slice(0, i2).some((l) => l > 2); }, description: "Pages where an H3 or lower comes before the first H2." });

// Content
const read = (c: Ctx, id: number) => page(c, id).flesch;
add({ id: "content.exact_duplicates", tab: "Content", name: "Exact Duplicates", scope: "html", indexableOnly: true, test: (c, id) => der(c, id).exactDuplicates > 0, description: "Indexable pages whose HTML is byte for byte identical to another page (same MD5)." });
add({ id: "content.near_duplicates", tab: "Content", name: "Near Duplicates", scope: "html", indexableOnly: true, test: (c, id) => der(c, id).nearDuplicates > 0, description: "Indexable pages whose main text is at least 90% similar to another page (MinHash over 3-word shingles)." });
add({ id: "content.low_content", tab: "Content", name: "Low Content Pages", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).wordCount < c.t.lowContentWords, description: "Indexable pages with fewer than 200 words in the main content." });
add({ id: "content.soft_404", tab: "Content", name: "Soft 404 Pages", scope: "html", indexableOnly: true, test: (c, id) => /\b(not found|page (?:doesn'?t|does not|cannot be) (?:exist|found)|no encontrad[ao]|no existe)\b/i.test(`${title(c, id)} ${page(c, id).h1[0] ?? ""}`), description: "Pages that answer 200 but say they were not found." });
add({ id: "content.js_shell", tab: "Content", name: "Empty Without JavaScript", scope: "html", test: (c, id) => page(c, id).jsShell, description: "Pages that, as served, have almost no text and the markers of a client-side app (an empty #root, #__next or <app-root>, or a <noscript> asking for JavaScript). Crawlers that do not run JavaScript, which include most AI crawlers, see nothing there.", fix: "Render the content on the server (SSR or static generation) so the HTML already contains it." });
add({ id: "content.readability_difficult", tab: "Content", name: "Readability Difficult", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).wordCount > 0 && read(c, id) >= 30 && read(c, id) < 50, description: "Flesch reading ease between 30 and 50. Syllables and sentences are estimated, so scores near a band edge can fall either side; less exact on languages other than English." });
add({ id: "content.readability_very_difficult", tab: "Content", name: "Readability Very Difficult", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).wordCount > 0 && read(c, id) < 30, description: "Flesch reading ease under 30." });
add({ id: "content.lorem_ipsum", tab: "Content", name: "Lorem Ipsum Placeholder", scope: "html", indexableOnly: true, test: (c, id) => page(c, id).lorem, description: "Pages that still contain lorem ipsum placeholder text." });

// Images (internal image URLs; attributes from every <img> that points at them)
const I = "Images";
add({ id: "images.over_kb", tab: I, name: "Over 100 kB", scope: "images", test: (c, id) => (c.recs[id].bodyBytes ?? c.recs[id].size) > c.t.imageMaxKb * 1024, description: "Images heavier than 100 KB (1 KB = 1024 bytes)." });
add({ id: "images.missing_alt_text", tab: I, name: "Missing Alt Text", scope: "images", test: (c, id) => imgAttrs(c, id).some((x) => x.alt !== null && x.alt.trim() === ""), description: "Images used at least once with an empty alt attribute." });
add({ id: "images.missing_alt_attribute", tab: I, name: "Missing Alt Attribute", scope: "images", test: (c, id) => imgAttrs(c, id).some((x) => x.alt === null), description: "Images used at least once without any alt attribute." });
add({ id: "images.alt_over_chars", tab: I, name: "Alt Text Over 100 Characters", scope: "images", test: (c, id) => imgAttrs(c, id).some((x) => (x.alt ?? "").length > c.t.altMaxChars), description: "Alt text longer than 100 characters." });
add({ id: "images.missing_size_attributes", tab: I, name: "Missing Size Attributes", scope: "images", test: (c, id) => imgAttrs(c, id).some((x) => !x.hasWidth || !x.hasHeight), description: "Images used without width and height attributes, which causes layout shift." });
add({ id: "images.missing_title", tab: I, name: "Missing Image Title", scope: "images", test: (c, id) => imgAttrs(c, id).some((x) => x.title === null), description: "Images without a title attribute (minor)." });

// Canonicals (all internal HTML 2xx pages, indexable or not)
const C = "Canonicals";
const canon = (c: Ctx, id: number) => page(c, id).canonicals;
/** Canonicals the reference crawler honours: link elements in <head> without hreflang/media attributes, then the HTTP header. */
const canonUrls = (c: Ctx, id: number) => validCanonicals(c.recs[id]);
add({ id: "canonicals.contains", tab: C, name: "Contains Canonical", scope: "html", test: (c, id) => canonUrls(c, id).length > 0, description: "Pages with a valid canonical: a link element in <head> without hreflang or media attributes, or an HTTP Link header." });
add({ id: "canonicals.self", tab: C, name: "Self Referencing", scope: "html", test: (c, id) => canonUrls(c, id)[0] === c.recs[id].url, description: "Pages whose first canonical is their own URL, also when a second canonical points elsewhere and canonicalises the page." });
add({ id: "canonicals.canonicalised", tab: C, name: "Canonicalised", scope: "html", test: (c, id) => der(c, id).canonicalised, description: "Pages whose canonical points to another URL, so they are not indexed themselves.", fix: "Link to the canonical URL instead, or make the page self-canonical if it should rank." });
add({ id: "canonicals.missing", tab: C, name: "Missing", scope: "html", test: (c, id) => canonUrls(c, id).length === 0 && !der(c, id).noindex, description: "Pages without a canonical, leaving out noindex pages." });
add({ id: "canonicals.multiple", tab: C, name: "Multiple", scope: "html", test: (c, id) => canonUrls(c, id).length > 1, description: "Pages with more than one canonical." });
add({ id: "canonicals.multiple_conflicting", tab: C, name: "Multiple Conflicting", scope: "html", test: (c, id) => new Set(canonUrls(c, id)).size > 1, description: "Pages with canonicals that point to different URLs." });
add({ id: "canonicals.non_indexable", tab: C, name: "Non-Indexable Canonical", scope: "html", test: (c, id) => { const t = targetOf(c, der(c, id).canonicalUrl); return t !== undefined && t !== id && !c.recs[t].custom.notCrawled && !der(c, t).indexable; }, description: "Canonicals that point to a URL which is itself not indexable (redirect, error, noindex or canonicalised)." });
add({ id: "canonicals.relative", tab: C, name: "Canonical Is Relative", scope: "html", test: (c, id) => canon(c, id).some((x) => x.relative), description: "Canonicals written as relative URLs." });
add({ id: "canonicals.unlinked", tab: C, name: "Unlinked", scope: "html", test: (c, id) => onlyReachedBy(c, id, ["canonical", "http-canonical"]), description: "Pages that another page names as its canonical but that no internal <a href> links to." });
add({ id: "canonicals.invalid_attribute", tab: C, name: "Invalid Attribute In Annotation", scope: "html", test: (c, id) => canon(c, id).some((x) => x.invalidAttr), description: "Canonical link elements that also carry hreflang, media, lang or type." });
add({ id: "canonicals.fragment", tab: C, name: "Contains Fragment URL", scope: "html", test: (c, id) => canon(c, id).some((x) => !!x.fragment), description: "Canonicals with a #fragment." });
add({ id: "canonicals.outside_head", tab: C, name: "Outside <head>", scope: "html", test: (c, id) => canon(c, id).some((x) => !x.inHead), description: "Canonicals in the <body>, which Google ignores." });

// Pagination
const P = "Pagination";
const nexts = (c: Ctx, id: number) => [...page(c, id).relNext.map((x) => x.url), ...outOf(c, id, "http-next").map((e) => c.recs[e.to].url)].filter((u): u is string => !!u);
const prevs = (c: Ctx, id: number) => [...page(c, id).relPrev.map((x) => x.url), ...outOf(c, id, "http-prev").map((e) => c.recs[e.to].url)].filter((u): u is string => !!u);
add({ id: "pagination.contains", tab: P, name: "Contains Pagination", scope: "html", test: (c, id) => nexts(c, id).length + prevs(c, id).length > 0, description: "Pages with rel=\"next\" or rel=\"prev\"." });
add({ id: "pagination.first", tab: P, name: "First Page", scope: "html", test: (c, id) => nexts(c, id).length > 0 && prevs(c, id).length === 0, description: "First page of a series: has next, no prev." });
add({ id: "pagination.2plus", tab: P, name: "Paginated 2+ Pages", scope: "html", test: (c, id) => prevs(c, id).length > 0, description: "Pages 2 and later in a series." });
add({ id: "pagination.not_in_anchor", tab: P, name: "Pagination URL Not in Anchor Tag", scope: "html", test: (c, id) => { const linked = new Set(outOf(c, id, "hyperlink").map((e) => c.recs[e.to].url)); return [...nexts(c, id), ...prevs(c, id)].some((u) => !linked.has(u)); }, description: "Next/prev URLs that the page does not also link to with <a href>." });
add({ id: "pagination.non_200", tab: P, name: "Non-200 Pagination URLs", scope: "html", test: (c, id) => [...nexts(c, id), ...prevs(c, id)].some((u) => non200(c, u)), description: "Next/prev URLs that do not answer 200." });
add({ id: "pagination.unlinked", tab: P, name: "Unlinked Pagination URLs", scope: "html", test: (c, id) => onlyReachedBy(c, id, ["next", "prev", "http-next", "http-prev"]), description: "Pages reached only through rel=\"next\"/\"prev\", with no <a href> to them. Needs pagination crawling on (off by default)." });
add({ id: "pagination.non_indexable", tab: P, name: "Non-Indexable", scope: "html", test: (c, id) => nexts(c, id).length + prevs(c, id).length > 0 && !der(c, id).indexable, description: "Paginated pages that are not indexable." });
add({ id: "pagination.multiple", tab: P, name: "Multiple Pagination URLs", scope: "html", test: (c, id) => nexts(c, id).length > 1 || prevs(c, id).length > 1, description: "Pages with more than one next or prev." });
add({ id: "pagination.loop", tab: P, name: "Pagination Loop", scope: "html", test: (c, id) => nexts(c, id).some((u) => { const t = targetOf(c, u); return t !== undefined && c.recs[t].page !== null && nexts(c, t).includes(c.recs[id].url); }), description: "Series where next points back to an earlier page." });
add({ id: "pagination.sequence_error", tab: P, name: "Sequence Error", scope: "html", test: (c, id) => nexts(c, id).some((u) => { const t = targetOf(c, u); return t !== undefined && c.recs[t].page !== null && !prevs(c, t).includes(c.recs[id].url); }), description: "Pages whose next page does not point back with prev." });

// Directives (internal 2xx URLs; meta robots, googlebot meta and X-Robots-Tag)
const D = "Directives";
const dir = (name: string, token: string) =>
  add({ id: `directives.${token}`, tab: D, name, scope: "internal-2xx", test: (c, id) => directives(c.recs[id]).has(token), description: `URLs with the ${token} directive.` });
dir("Index", "index");
dir("Noindex", "noindex");
dir("Follow", "follow");
dir("Nofollow", "nofollow");
dir("None", "none");
dir("NoArchive", "noarchive");
dir("NoSnippet", "nosnippet");
dir("Max-Snippet", "max-snippet");
dir("Max-Image-Preview", "max-image-preview");
dir("Max-Video-Preview", "max-video-preview");
dir("NoODP", "noodp");
dir("NoYDIR", "noydir");
dir("NoImageIndex", "noimageindex");
dir("NoTranslate", "notranslate");
dir("Unavailable_After", "unavailable_after");
add({ id: "directives.refresh", tab: D, name: "Refresh", scope: "internal-html-any", test: (c, id) => (c.recs[id].page?.metaRefresh.length ?? 0) > 0, description: "Pages with a meta refresh." });
add({ id: "directives.outside_head", tab: D, name: "Outside <head>", scope: "internal-2xx", test: (c, id) => c.recs[id].page?.metaRobots.some((m) => !m.inHead) ?? false, description: "Meta robots in the <body>, which may be ignored." });

// Hreflang
const H = "Hreflang";
const hl = hreflangOf;
const hasHl = (c: Ctx, id: number) => hl(c, id).length > 0;
/** VERIFIED: a page's own entry is the one for its URL or, failing that, for its canonical URL. */
const selfUrls = (c: Ctx, id: number) => new Set([c.recs[id].url, der(c, id).canonicalUrl ?? c.recs[id].url]);
const selfHl = (c: Ctx, id: number) => { const exact = hl(c, id).filter((h) => h.url === c.recs[id].url); if (exact.length) return exact; const can = der(c, id).canonicalUrl; return can ? hl(c, id).filter((h) => h.url === can) : []; };
const hlTargets = (c: Ctx, id: number) => { const me = selfUrls(c, id); return hl(c, id).filter((h) => h.url && !me.has(h.url) && h.lang.toLowerCase() !== "x-default"); };
add({ id: "hreflang.contains", tab: H, name: "Contains hreflang", scope: "html", test: (c, id) => hasHl(c, id), description: "Pages with hreflang annotations." });
add({ id: "hreflang.non_200", tab: H, name: "Non-200 hreflang URLs", scope: "html", test: (c, id) => hl(c, id).some((h) => non200(c, h.url)), description: "Hreflang URLs that do not answer 200." });
add({ id: "hreflang.unlinked", tab: H, name: "Unlinked hreflang URLs", scope: "html", test: (c, id) => onlyReachedBy(c, id, ["hreflang", "http-hreflang"]), description: "Pages reached only through hreflang, with no <a href> to them. Needs hreflang crawling on (off by default)." });
add({ id: "hreflang.missing_return", tab: H, name: "Missing Return Links", scope: "html", test: (c, id) => hlTargets(c, id).some((h) => { const t = targetOf(c, h.url); const me = selfUrls(c, id); return t !== undefined && c.recs[t].page !== null && !hl(c, t).some((x) => !!x.url && me.has(x.url)); }), description: "Pages that list an alternate which does not list them back." });
add({ id: "hreflang.inconsistent_return", tab: H, name: "Inconsistent Language & Region Return Links", scope: "html", test: (c, id) => { const mine = selfHl(c, id).find((h) => h.lang.toLowerCase() !== "x-default")?.lang.toLowerCase(); if (!mine) return false; return hlTargets(c, id).some((h) => { const t = targetOf(c, h.url); const me = selfUrls(c, id); return t !== undefined && c.recs[t].page !== null && hl(c, t).some((x) => !!x.url && me.has(x.url) && x.lang.toLowerCase() !== "x-default" && x.lang.toLowerCase() !== mine); }); }, description: "Alternates that link back with a different language code than the page gives itself." });
add({ id: "hreflang.non_canonical_return", tab: H, name: "Non-Canonical Return Links", scope: "html", test: (c, id) => hl(c, id).some((h) => { const t = targetOf(c, h.url); return t !== undefined && der(c, t).canonicalised; }), description: "Hreflang URLs that are canonicalised to another URL." });
add({ id: "hreflang.noindex_return", tab: H, name: "Noindex Return Links", scope: "html", test: (c, id) => hl(c, id).some((h) => { const t = targetOf(c, h.url); return t !== undefined && der(c, t).noindex; }), description: "Hreflang URLs that are noindex." });
add({ id: "hreflang.incorrect_codes", tab: H, name: "Incorrect Language & Region Codes", scope: "html", test: (c, id) => hl(c, id).some((h) => !validHreflang(h.lang)), description: "Hreflang values that are not ISO 639-1 language (plus optional ISO 3166-1 region) codes." });
add({ id: "hreflang.multiple_entries", tab: H, name: "Multiple Entries", scope: "html", test: (c, id) => { const m = new Map<string, Set<string>>(); for (const h of hl(c, id)) { const k = h.lang.toLowerCase(); (m.get(k) ?? m.set(k, new Set()).get(k)!).add(h.url ?? ""); } return [...m.values()].some((s) => s.size > 1); }, description: "The same language code pointing to more than one URL." });
add({ id: "hreflang.missing_self", tab: H, name: "Missing Self Reference", scope: "html", test: (c, id) => hasHl(c, id) && selfHl(c, id).length === 0, description: "Pages with hreflang that do not include themselves." });
add({ id: "hreflang.self_only", tab: H, name: "Self Reference Only", scope: "html", test: (c, id) => { const me = selfUrls(c, id); const all = hl(c, id); return all.length === 1 && !!all[0].url && me.has(all[0].url); }, description: "Pages whose only hreflang points to themselves." });
add({ id: "hreflang.lang_mismatch", tab: H, name: "Mismatch with HTML Lang Attribute", scope: "html", test: (c, id) => { const s = selfHl(c, id).find((h) => h.lang.toLowerCase() !== "x-default"); const lang = page(c, id).lang; return !!s && !!lang && langPart(s.lang) !== langPart(lang); }, description: "Pages whose own hreflang language (the entry for the page, or for its canonical) differs from the <html lang> attribute." });
add({ id: "hreflang.not_using_canonical", tab: H, name: "Not Using Canonical", scope: "html", test: (c, id) => hasHl(c, id) && der(c, id).canonicalised && !hl(c, id).some((h) => h.url === der(c, id).canonicalUrl), description: "Canonicalised pages whose hreflang does not include their canonical URL." });
add({ id: "hreflang.missing_x_default", tab: H, name: "Missing X-Default", scope: "html", test: (c, id) => hasHl(c, id) && !hl(c, id).some((h) => h.lang.toLowerCase() === "x-default"), description: "Pages with hreflang but no x-default." });
add({ id: "hreflang.missing", tab: H, name: "Missing", scope: "html", test: (c, id) => !hasHl(c, id) && siteUsesHreflang(c), description: "Pages without hreflang on a site where other pages have it." });
add({ id: "hreflang.outside_head", tab: H, name: "Outside <head>", scope: "html", test: (c, id) => (c.recs[id].page?.hreflang ?? []).some((h) => !h.inHead), description: "Hreflang link elements in the <body>." });

// JavaScript tab: the HTML as served (original) against the HTML after JavaScript ran (rendered). Every filter but the
// two old AJAX ones needs a crawl with render: "javascript"; without it they stay at 0, as in the reference crawler.
const J = "JavaScript";
const rnd = (c: Ctx, id: number) => c.recs[id].render;
const sides = (c: Ctx, id: number) => { const r = rnd(c, id); return r?.rendered ? { o: r.original, n: r.rendered } : null; };
const onlyRendered = (k: "title" | "description" | "h1" | "canonical") => (c: Ctx, id: number) => { const s = sides(c, id); return !!s && !s.o[k] && !!s.n[k]; };
const updated = (k: "title" | "description" | "h1" | "canonical") => (c: Ctx, id: number) => { const s = sides(c, id); return !!s && !!s.o[k] && !!s.n[k] && s.o[k] !== s.n[k]; };
const addJ = (id: string, name: string, test: FilterDef["test"], description: string, fix?: string, needsRender = true) =>
  add({ id: `javascript.${id}`, tab: J, name, scope: "html", test, description, fix, needsRender });
addJ("blocked_resources", "Pages with Blocked Resources", (c, id) => (rnd(c, id)?.blocked.length ?? 0) > 0, "Pages whose scripts, styles or data requests are blocked by robots.txt, so search engines render them without those files. Only the crawl's own hosts are checked.", "Allow in robots.txt the files pages need to render.");
addJ("contains_js_links", "Contains JavaScript Links", (c, id) => (rnd(c, id)?.jsLinkCount ?? 0) > 0, "Pages with hyperlinks that exist only after JavaScript runs. Crawlers that do not run JavaScript, which include most AI crawlers, do not find them.", "Put important links in the HTML as served.");
add({ id: "javascript.contains_js_content", tab: J, name: "Contains JavaScript Content", scope: "html", test: (c, id) => { const r = rnd(c, id); return !!r && hasJsContent(r); }, needsRender: true, description: "Pages with text that exists only after JavaScript runs: at least 10 more words and 10% more than the HTML as served (our threshold; the reference crawler does not publish one). Sliders that clone their slides also add words. AI crawlers that do not run JavaScript miss that text.", fix: "Render the text on the server." });
addJ("noindex_only_original", "Noindex Only in Original HTML", (c, id) => { const s = sides(c, id); return !!s && s.o.noindex && !s.n.noindex; }, "Pages with noindex in the HTML as served that JavaScript removes. Google does not render pages that are noindex as served, so the removal never counts.", "Decide on one value and serve it in the HTML.");
addJ("nofollow_only_original", "Nofollow Only in Original HTML", (c, id) => { const s = sides(c, id); return !!s && s.o.nofollow && !s.n.nofollow; }, "Pages with nofollow in the HTML as served that JavaScript removes.", "Decide on one value and serve it in the HTML.");
addJ("canonical_only_rendered", "Canonical Only in Rendered HTML", onlyRendered("canonical"), "Pages whose canonical is added by JavaScript.", "Serve the canonical in the HTML.");
addJ("canonical_mismatch", "Canonical Mismatch", updated("canonical"), "Pages whose canonical in the HTML as served differs from the one after JavaScript runs.", "Serve one canonical, the same in both.");
addJ("title_only_rendered", "Page Title Only in Rendered HTML", onlyRendered("title"), "Pages whose title is set only by JavaScript.", "Serve the title in the HTML.");
addJ("title_updated", "Page Title Updated by JavaScript", updated("title"), "Pages whose title JavaScript changes.", "Serve the final title in the HTML.");
addJ("description_only_rendered", "Meta Description Only in Rendered HTML", onlyRendered("description"), "Pages whose meta description is set only by JavaScript.", "Serve the description in the HTML.");
addJ("description_updated", "Meta Description Updated by JavaScript", updated("description"), "Pages whose meta description JavaScript changes.", "Serve the final description in the HTML.");
addJ("h1_only_rendered", "H1 Only in Rendered HTML", onlyRendered("h1"), "Pages whose first H1 exists only after JavaScript runs.", "Serve the H1 in the HTML.");
addJ("h1_updated", "H1 Updated by JavaScript", updated("h1"), "Pages whose first H1 JavaScript changes.", "Serve the final H1 in the HTML.");
addJ("ajax_urls", "Uses Old AJAX Crawling Scheme URLs", (c, id) => hyperIn(c, id).some((e) => e.fragment.startsWith("!")), "Pages linked with a #! fragment, the AJAX crawling scheme Google retired in 2015.", "Use real URLs (the History API) instead of #! fragments.", false);
addJ("ajax_meta_fragment", "Uses Old AJAX Crawling Scheme Meta Fragment Tag", (c, id) => page(c, id).metaFragment, "Pages with <meta name=\"fragment\" content=\"!\">, part of the retired AJAX crawling scheme.", "Remove the tag and serve the content at the page's own URL.", false);
addJ("js_errors", "Pages with JavaScript Errors", (c, id) => (rnd(c, id)?.errorCount ?? 0) > 0, "Pages that throw an uncaught exception or log an error to the console while rendering.");
addJ("chrome_issues", "Pages with Chrome Issues", (c, id) => (rnd(c, id)?.issueCount ?? 0) > 0, "Pages that raise entries in Chrome DevTools' Issues panel while rendering: mixed content, cookie, Content-Security-Policy, deprecation and similar problems.");
addJ("js_warnings", "Pages with JavaScript Warnings", (c, id) => (rnd(c, id)?.warningCount ?? 0) > 0, "Pages that log a warning to the console while rendering (deprecations and interventions included).");
add({ id: "javascript.render_failed", tab: J, name: "Rendering Failed", scope: "html", test: (c, id) => !!rnd(c, id) && !rnd(c, id)!.ok, needsRender: true, description: "Pages the browser could not render (timeout or browser error); their HTML as served was analysed instead." });

// Links
const L = "Links";
const intHyperOut = (c: Ctx, id: number) => outOf(c, id, "hyperlink").filter((e) => c.recs[e.to].internal);
add({ id: "links.uncrawlable", tab: L, name: "Pages With Uncrawlable Internal Outlinks", scope: "html", test: (c, id) => !!c.recs[id].page?.hasJsLinks, description: "Pages with <a> elements whose href is javascript: (not followable)." });
add({ id: "links.high_crawl_depth", tab: L, name: "Pages With High Crawl Depth", scope: "html", indexableOnly: true, test: (c, id) => (der(c, id).crawlDepth ?? 0) > c.t.highCrawlDepth, description: "Indexable pages more than 3 clicks from the start URL." });
add({ id: "links.no_internal_outlinks", tab: L, name: "Pages Without Internal Outlinks", scope: "html", indexableOnly: true, test: (c, id) => intHyperOut(c, id).length === 0, description: "Pages with no internal <a href> links: a dead end for users and crawlers." });
add({ id: "links.internal_nofollow_outlinks", tab: L, name: "Internal Nofollow Outlinks", scope: "html", test: (c, id) => intHyperOut(c, id).some((e) => e.nofollow), description: "Pages that link to internal URLs with rel=\"nofollow\"." });
add({ id: "links.no_anchor_text", tab: L, name: "Internal Outlinks With No Anchor Text", scope: "html", test: (c, id) => intHyperOut(c, id).some((e) => !e.anchor && !(e.alt && e.alt.trim())), description: "Internal links without anchor text or image alt text." });
add({ id: "links.non_descriptive_anchor", tab: L, name: "Non-Descriptive Anchor Text In Internal Outlinks", scope: "html", test: (c, id) => { const set = new Set(c.t.nonDescriptiveAnchors); return intHyperOut(c, id).some((e) => set.has(e.anchor.toLowerCase().replace(/[.…!?:]+$/, "").trim())); }, description: "Internal links with generic anchors such as \"click here\" or \"read more\"." });
add({ id: "links.empty_anchor_tags", tab: L, name: "Pages With Empty Anchor Tags", scope: "html", test: (c, id) => (c.recs[id].page?.emptyAnchors ?? 0) > 0 && intHyperOut(c, id).some((e) => !e.anchor && e.alt == null), description: "Pages with internal <a href> links that hold neither text nor an image. Icon links to other sites are not counted." });
add({ id: "links.high_external_outlinks", tab: L, name: "Pages With High External Outlinks", scope: "html", indexableOnly: true, test: (c, id) => der(c, id).followedExternalOutlinks > c.t.highExternalOutlinks, description: "Indexable pages with more than 10 followed external links (nofollow links do not count)." });
add({ id: "links.high_internal_outlinks", tab: L, name: "Pages With High Internal Outlinks", scope: "html", indexableOnly: true, test: (c, id) => der(c, id).outlinks > c.t.highInternalOutlinks, description: "Indexable pages with a very large number of internal links (threshold not yet verified)." });
add({ id: "links.follow_and_nofollow_inlinks", tab: L, name: "Follow & Nofollow Internal Inlinks To Page", scope: "html", test: (c, id) => { const ins = hyperIn(c, id).filter((e) => c.recs[e.from].internal); return ins.some((e) => e.nofollow) && ins.some((e) => !e.nofollow); }, description: "Pages linked internally both with and without nofollow." });
add({ id: "links.nofollow_inlinks_only", tab: L, name: "Internal Nofollow Inlinks Only", scope: "html", test: (c, id) => { const ins = hyperIn(c, id).filter((e) => c.recs[e.from].internal); return ins.length > 0 && ins.every((e) => e.nofollow); }, description: "Pages only linked internally with nofollow." });
add({ id: "links.localhost", tab: L, name: "Outlinks To Localhost", scope: "html", test: (c, id) => outOf(c, id).some((e) => { try { return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(c.recs[e.to].url).hostname); } catch { return false; } }), description: "Links that point to localhost (left over from development)." });
add({ id: "links.non_indexable_inlinks_only", tab: L, name: "Non-Indexable Page Inlinks Only", scope: "html", indexableOnly: true, test: (c, id) => { const ins = hyperIn(c, id).filter((e) => c.recs[e.from].internal && e.from !== id); return ins.length > 0 && ins.every((e) => !der(c, e.from).indexable); }, description: "Indexable pages that are only linked from non-indexable pages." });

// Structured data (the reference crawler extracts it only when enabled; we extract by default)
const SD = "Structured Data";
const sd = (c: Ctx, id: number) => page(c, id);
add({ id: "structured_data.contains", tab: SD, name: "Contains Structured Data", scope: "html", test: (c, id) => sd(c, id).jsonld.length + sd(c, id).microdataTypes.length + sd(c, id).rdfaTypes.length > 0, description: "Pages with JSON-LD, microdata or RDFa." });
add({ id: "structured_data.missing", tab: SD, name: "Missing", scope: "html", indexableOnly: true, test: (c, id) => sd(c, id).jsonld.length + sd(c, id).microdataTypes.length + sd(c, id).rdfaTypes.length === 0, description: "Indexable pages without structured data." });
add({ id: "structured_data.parse_errors", tab: SD, name: "Parse Errors", scope: "html", test: (c, id) => sd(c, id).jsonld.some((j) => !j.valid), description: "JSON-LD blocks that are not valid JSON." });
add({ id: "structured_data.jsonld", tab: SD, name: "JSON-LD URLs", scope: "html", test: (c, id) => sd(c, id).jsonld.length > 0, description: "Pages with JSON-LD." });
add({ id: "structured_data.microdata", tab: SD, name: "Microdata URLs", scope: "html", test: (c, id) => sd(c, id).microdataTypes.length > 0, description: "Pages with microdata." });
add({ id: "structured_data.rdfa", tab: SD, name: "RDFa URLs", scope: "html", test: (c, id) => sd(c, id).rdfaTypes.length > 0, description: "Pages with RDFa." });

// Social (Open Graph and X cards)
const S = "Social";
const ogs = (c: Ctx, id: number) => page(c, id).og;
const tws = (c: Ctx, id: number) => page(c, id).twitter;
const OG_REQUIRED = ["og:title", "og:description", "og:image", "og:url", "og:type"];
const TW_REQUIRED = ["twitter:card", "twitter:title", "twitter:description", "twitter:image"];
add({ id: "social.missing_og", tab: S, name: "Missing OG Tags", scope: "html", indexableOnly: true, test: (c, id) => ogs(c, id).length === 0, description: "Pages without Open Graph tags." });
add({ id: "social.incomplete_og", tab: S, name: "Incomplete OG Tags", scope: "html", indexableOnly: true, test: (c, id) => ogs(c, id).length > 0 && OG_REQUIRED.some((p) => !ogVal(c, id, p)), description: "Pages with Open Graph tags but without one of og:title, og:description, og:image, og:url or og:type." });
add({ id: "social.dup_og_title", tab: S, name: "Duplicate OG Title", scope: "html", indexableOnly: true, test: (c, id) => dupIn(id, c.a.duplicates.ogTitle, ogVal(c, id, "og:title")), description: "Pages sharing an og:title." });
add({ id: "social.dup_og_description", tab: S, name: "Duplicate OG Description", scope: "html", indexableOnly: true, test: (c, id) => dupIn(id, c.a.duplicates.ogDescription, ogVal(c, id, "og:description")), description: "Pages sharing an og:description." });
add({ id: "social.multiple_og", tab: S, name: "Multiple OG Tags", scope: "html", indexableOnly: true, test: (c, id) => ["og:title", "og:description", "og:url", "og:type"].some((p) => ogs(c, id).filter((o) => o.property === p).length > 1), description: "Pages that repeat og:title, og:description, og:url or og:type." });
add({ id: "social.non_canonical_og_url", tab: S, name: "Non-Canonical OG URL", scope: "html", indexableOnly: true, test: (c, id) => { const u = ogVal(c, id, "og:url"); if (!u) return false; let n: string; try { n = new URL(u, c.recs[id].url).href; } catch { return true; } return n !== (der(c, id).canonicalUrl ?? c.recs[id].url); }, description: "og:url differs from the page's canonical URL." });
add({ id: "social.non_200_og_image", tab: S, name: "Non-200 OG Image URL", scope: "html", indexableOnly: true, test: (c, id) => non200(c, absUrl(c, id, ogVal(c, id, "og:image"))), description: "og:image URLs, resolved against the page, that do not answer 200." });
add({ id: "social.relative_og_image", tab: S, name: "Relative OG Image URL", scope: "html", indexableOnly: true, test: (c, id) => { const v = ogVal(c, id, "og:image"); return !!v && !/^https?:\/\//i.test(v); }, description: "og:image written as a relative URL." });
add({ id: "social.og_outside_head", tab: S, name: "OG Tags Outside <head>", scope: "html", indexableOnly: true, test: (c, id) => ogs(c, id).some((o) => !o.inHead), description: "Open Graph tags in the <body>." });
add({ id: "social.missing_x", tab: S, name: "Missing X Cards", scope: "html", indexableOnly: true, test: (c, id) => tws(c, id).length === 0, description: "Pages without twitter: card tags." });
add({ id: "social.incomplete_x", tab: S, name: "Incomplete X Cards", scope: "html", indexableOnly: true, test: (c, id) => tws(c, id).length > 0 && TW_REQUIRED.some((n) => !twVal(c, id, n)), description: "Pages with X card tags but without one of twitter:card, title, description or image." });
add({ id: "social.dup_x_title", tab: S, name: "Duplicate X Card Title", scope: "html", indexableOnly: true, test: (c, id) => dupIn(id, c.a.duplicates.twitterTitle, twVal(c, id, "twitter:title")), description: "Pages sharing a twitter:title." });
add({ id: "social.dup_x_description", tab: S, name: "Duplicate X Card Description", scope: "html", indexableOnly: true, test: (c, id) => dupIn(id, c.a.duplicates.twitterDescription, twVal(c, id, "twitter:description")), description: "Pages sharing a twitter:description." });
add({ id: "social.multiple_x", tab: S, name: "Multiple X Cards", scope: "html", indexableOnly: true, test: (c, id) => TW_REQUIRED.some((n) => tws(c, id).filter((o) => o.name === n).length > 1), description: "Pages that repeat an X card tag." });
add({ id: "social.x_using_property", tab: S, name: "X Cards Using Property", scope: "html", indexableOnly: true, test: (c, id) => tws(c, id).some((o) => o.viaProperty), description: "X card tags written with property= instead of name=." });
add({ id: "social.non_200_x_image", tab: S, name: "Non-200 X Card Image URL", scope: "html", indexableOnly: true, test: (c, id) => non200(c, absUrl(c, id, twVal(c, id, "twitter:image"))), description: "twitter:image URLs, resolved against the page, that do not answer 200." });
add({ id: "social.relative_x_image", tab: S, name: "Relative X Card Image URL", scope: "html", indexableOnly: true, test: (c, id) => { const v = twVal(c, id, "twitter:image"); return !!v && !/^https?:\/\//i.test(v); }, description: "twitter:image written as a relative URL." });
add({ id: "social.x_outside_head", tab: S, name: "X Cards Outside <head>", scope: "html", indexableOnly: true, test: (c, id) => tws(c, id).some((o) => !o.inHead), description: "X card tags in the <body>." });

// Sitemaps (only meaningful when the crawl audited sitemaps)
const SM = "Sitemaps";
add({ id: "sitemaps.in", tab: SM, name: "URLs in Sitemap", scope: "internal-html-any", test: (c, id) => der(c, id).inSitemap, description: "Internal HTML URLs listed in an XML sitemap." });
add({ id: "sitemaps.not_in", tab: SM, name: "URLs not in Sitemap", scope: "internal-html-any", test: (c, id) => c.result.sitemapFiles.length > 0 && der(c, id).indexable && isHtmlPage(c.recs[id]) && !der(c, id).inSitemap, description: "Indexable pages that no sitemap lists." });
add({ id: "sitemaps.orphan", tab: SM, name: "Orphan URLs", scope: "internal-html-any", test: (c, id) => der(c, id).inSitemap && hyperIn(c, id).filter((e) => e.from !== id).length === 0, description: "Sitemap URLs that no crawled page links to." });
add({ id: "sitemaps.non_indexable", tab: SM, name: "Non-Indexable URLs in Sitemap", scope: "internal-html-any", test: (c, id) => der(c, id).inSitemap && !der(c, id).indexable, description: "Sitemap URLs that redirect, fail, are noindex or canonicalised." });
add({ id: "sitemaps.multiple", tab: SM, name: "URLs in Multiple Sitemaps", scope: "internal-html-any", test: (c, id) => c.recs[id].sitemaps.length > 1, description: "URLs listed in more than one sitemap." });

// Mobile (the reference crawler needs PageSpeed Insights for this tab; viewport is checked from the HTML here)
add({ id: "mobile.viewport_not_set", tab: "Mobile", name: "Viewport Not Set", scope: "html", indexableOnly: true, test: (c, id) => !page(c, id).viewport, description: "Pages without a meta viewport, read from the HTML." });
add({ id: "mobile.alternate_link", tab: "Mobile", name: "Mobile Alternate Link", scope: "html", test: (c, id) => !!page(c, id).mobileAlternate, description: "Pages that point to a separate mobile URL." });

// Validation (all internal URLs)
const V = "Validation";
const val = (c: Ctx, id: number) => c.recs[id].page?.validation;
add({ id: "validation.invalid_head_elements", tab: V, name: "Invalid HTML Elements in <head>", scope: "internal", test: (c, id) => (val(c, id)?.invalidHeadElements.length ?? 0) > 0, description: "Elements that do not belong in <head> (such as <div> or <img>). Browsers close the head early there, so tags after them are treated as body. Content inside <noscript> in the head (such as the Meta Pixel image) is not counted: with JavaScript on, browsers read it as text." });
add({ id: "validation.body_before_html", tab: V, name: "<body> Element Preceding <html>", scope: "internal", test: (c, id) => !!val(c, id)?.bodyBeforeHtml, description: "A <body> start tag before <html>." });
add({ id: "validation.head_not_first", tab: V, name: "<head> Not First In <html> Element", scope: "internal", test: (c, id) => !!val(c, id)?.headNotFirst, description: "Something other than <head> opens right after <html>." });
add({ id: "validation.missing_head", tab: V, name: "Missing <head> Tag", scope: "internal", test: (c, id) => val(c, id)?.headTags === 0, description: "HTML pages without a <head> tag." });
add({ id: "validation.multiple_head", tab: V, name: "Multiple <head> Tags", scope: "internal", test: (c, id) => (val(c, id)?.headTags ?? 0) > 1, description: "HTML pages with more than one <head>." });
add({ id: "validation.missing_body", tab: V, name: "Missing <body> Tag", scope: "internal", test: (c, id) => val(c, id)?.bodyTags === 0, description: "HTML pages without a <body> tag." });
add({ id: "validation.multiple_body", tab: V, name: "Multiple <body> Tags", scope: "internal", test: (c, id) => (val(c, id)?.bodyTags ?? 0) > 1, description: "HTML pages with more than one <body>." });
add({ id: "validation.html_over_2mb", tab: V, name: "HTML Document Over 2MB", scope: "internal", test: (c, id) => c.recs[id].category === "html" && (c.recs[id].bodyBytes ?? c.recs[id].size) > 2 * 1024 * 1024, description: "HTML documents larger than 2 MB; Google processes only the first 2 MB of an HTML file." });
add({ id: "validation.resource_over_2mb", tab: V, name: "Resource Over 2MB", scope: "internal", test: (c, id) => c.recs[id].category !== "html" && (c.recs[id].bodyBytes ?? c.recs[id].size) > 2 * 1024 * 1024, description: "Non-HTML files larger than 2 MB." });

for (const f of F) {
  if (f.tab === "Response Codes" && /Blocked Resource|Redirection \(JavaScript\)/.test(f.name)) f.needsRender = true;
  f.issue = SEVERITY.get(f.id);
}
for (const id of SEVERITY.keys()) if (!F.some((f) => f.id === id)) throw new Error(`severity.ts lists an unknown filter: ${id}`);

export const FILTERS: readonly FilterDef[] = F;

// ───────────────────────── evaluation ─────────────────────────

export function scopeIds(c: Ctx, scope: Scope): number[] {
  const out: number[] = [];
  for (const r of c.recs) {
    if (r.custom.notCrawled) continue;
    switch (scope) {
      case "all": out.push(r.id); break;
      case "internal": if (r.internal) out.push(r.id); break;
      case "external": if (!r.internal) out.push(r.id); break;
      case "internal-2xx": if (r.internal && r.status >= 200 && r.status < 300) out.push(r.id); break;
      case "internal-html-any": if (r.internal && r.category === "html") out.push(r.id); break;
      case "html": if (isHtmlPage(r)) out.push(r.id); break;
      // External images too: the reference crawler lists them in Images and flags them (avatars from a reviews widget, 7 URLs).
      case "images": if (r.category === "image") out.push(r.id); break;
    }
  }
  return out;
}

export interface FilterResult {
  id: string;
  tab: string;
  name: string;
  count: number;
  denominator: number;
  pct: number;
  urls: number[];
  issue?: FilterDef["issue"];
  description: string;
  fix?: string;
  needsRender?: boolean;
}

export function makeCtx(result: CrawlResult, a: Analysis, t: Partial<Thresholds> = {}): Ctx {
  return { result, a, recs: result.records, byUrl: new Map(result.records.map((r) => [r.url, r.id])), t: { ...DEFAULT_THRESHOLDS, ...t } };
}

export function runFilters(c: Ctx, only?: (f: FilterDef) => boolean): FilterResult[] {
  const cache = new Map<Scope, number[]>();
  const out: FilterResult[] = [];
  for (const f of FILTERS) {
    if (only && !only(f)) continue;
    const ids = cache.get(f.scope) ?? cache.set(f.scope, scopeIds(c, f.scope)).get(f.scope)!;
    const urls: number[] = [];
    for (const id of ids) {
      if (f.indexableOnly && !c.a.derived[id].indexable) continue;
      try { if (f.test(c, id)) urls.push(id); } catch { /* a filter never breaks the report */ }
    }
    out.push({ id: f.id, tab: f.tab, name: f.name, count: urls.length, denominator: ids.length, pct: ids.length ? (urls.length / ids.length) * 100 : 0, urls, issue: f.issue, description: f.description, fix: f.fix, needsRender: f.needsRender });
  }
  return out;
}

/** The Issues tab: every filter with an issue type that has at least one URL, sorted by (type, priority, count). */
export function issues(c: Ctx): FilterResult[] {
  const all = runFilters(c, (f) => !!f.issue).filter((r) => r.count > 0);
  const typeRank: Record<IssueType, number> = { Issue: 0, Warning: 1, Opportunity: 2 };
  const prioRank: Record<Priority, number> = { High: 0, Medium: 1, Low: 2 };
  // Response code issues use all crawled URLs as the denominator (VERIFIED), page issues their tab's scope.
  const total = scopeIds(c, "all").length;
  for (const r of all) if (r.tab === "Response Codes") { r.denominator = total; r.pct = (r.count / total) * 100; }
  return all.sort((x, y) => typeRank[x.issue!.type] - typeRank[y.issue!.type] || prioRank[x.issue!.priority] - prioRank[y.issue!.priority] || y.count - x.count);
}
