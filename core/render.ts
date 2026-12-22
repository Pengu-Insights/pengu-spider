/**
 * JavaScript rendering: the types the crawler and a runtime's renderer share, and the comparison between the HTML
 * as served (original) and the HTML after JavaScript ran (rendered). No runtime APIs here: the browser lives in
 * node/render.ts and is passed to the crawler as a hook.
 */
import type { PageData } from "./page.ts";

export interface RenderRequest {
  url: string;
  /** The response the crawler already has: the browser is served this instead of requesting the page again. */
  status: number;
  headers: [string, string][];
  body: Uint8Array;
  userAgent: string;
  /** Wait after the load event for the network to go quiet, at most this long (the reference crawler's AJAX timeout, 5 s). */
  waitMs: number;
  timeoutMs: number;
  /** robots.txt rule that blocks a resource the page asks for, or null. Blocked resources are not loaded. */
  blocked: (url: string) => Promise<string | null>;
}

export interface RenderResult {
  /** Serialised DOM after rendering; empty when rendering failed. */
  html: string;
  error: string | null;
  /** Set when the page navigated to another URL by itself (location change, not history.pushState). */
  navigatedTo: string | null;
  timeMs: number;
  errors: string[];
  warnings: string[];
  blocked: { url: string; rule: string }[];
  failed: { url: string; status: number; error: string; type: string }[];
  /** Requests the page made (images, media and fonts are not loaded, see node/render.ts). */
  requests: number;
  /** Chrome DevTools "Issues" (mixed content, cookies, CSP, deprecations...): issue code and kind. */
  issues: string[];
}

/** The few elements compared between the original and the rendered HTML. */
export interface RenderSide {
  title: string | null;
  description: string | null;
  h1: string | null;
  canonical: string | null;
  noindex: boolean;
  nofollow: boolean;
  wordCount: number;
  links: number;
}

/** What the crawl keeps about the rendering of one page (UrlRecord.render). */
export interface RenderSummary {
  ok: boolean;
  error: string | null;
  timeMs: number;
  /** Where JavaScript sent the browser. A meta refresh in the HTML as served is not counted: it is reported as a Meta Refresh redirect. */
  jsRedirect: string | null;
  errors: string[];
  warnings: string[];
  errorCount: number;
  warningCount: number;
  blocked: { url: string; rule: string }[];
  failed: { url: string; status: number; error: string; type: string }[];
  requests: number;
  issues: string[];
  issueCount: number;
  /** Hyperlinks that exist only in the rendered HTML (absolute URLs, at most 50 kept). */
  jsLinks: string[];
  jsLinkCount: number;
  original: RenderSide;
  rendered: RenderSide | null;
}

const KEEP = 20;

function robotsHas(p: PageData, word: string): boolean {
  return p.metaRobots.some((m) => (m.name === "robots" || m.name === "googlebot") && new RegExp(`(^|[\\s,])${word}([\\s,]|$)`, "i").test(m.content) || /(^|[\s,])none([\s,]|$)/i.test(m.content));
}

/** The compared elements of a parsed page; wordCount comes from the caller (it uses the crawler's word splitter). */
export function renderSide(p: PageData, wordCount: number): RenderSide {
  return {
    title: p.titles[0]?.text ?? null,
    description: p.metaDescriptions[0]?.text ?? null,
    h1: p.h1[0] ?? null,
    canonical: p.canonicals[0]?.url ?? null,
    noindex: robotsHas(p, "noindex"),
    nofollow: robotsHas(p, "nofollow"),
    wordCount,
    links: p.links.filter((l) => l.type === "hyperlink").length,
  };
}

export function summarizeRender(r: RenderResult, original: PageData, originalWords: number, rendered: PageData | null, renderedWords: number): RenderSummary {
  const before = new Set(original.links.filter((l) => l.type === "hyperlink").map((l) => l.url));
  const jsLinks = rendered ? [...new Set(rendered.links.filter((l) => l.type === "hyperlink" && !before.has(l.url)).map((l) => l.url))] : [];
  const cut = (s: string) => (s.length > 300 ? s.slice(0, 300) + "…" : s);
  return {
    ok: !r.error,
    error: r.error,
    timeMs: r.timeMs,
    jsRedirect: original.metaRefresh.length ? null : r.navigatedTo,
    errors: r.errors.slice(0, KEEP).map(cut),
    warnings: r.warnings.slice(0, KEEP).map(cut),
    errorCount: r.errors.length,
    warningCount: r.warnings.length,
    blocked: r.blocked.slice(0, 50),
    failed: r.failed.slice(0, 50),
    requests: r.requests,
    issues: [...new Set(r.issues)].slice(0, KEEP),
    issueCount: r.issues.length,
    jsLinks: jsLinks.slice(0, 50),
    jsLinkCount: jsLinks.length,
    original: renderSide(original, originalWords),
    rendered: rendered ? renderSide(rendered, renderedWords) : null,
  };
}

/** Text only in the rendered page: at least 10 more words and 10% more than the original (own threshold). */
export function hasJsContent(s: RenderSummary): boolean {
  if (!s.rendered) return false;
  const gain = s.rendered.wordCount - s.original.wordCount;
  return gain >= 10 && gain >= s.original.wordCount * 0.1;
}

/** What JavaScript changes on a page, in plain words, worst first. */
export function renderFindings(s: RenderSummary): string[] {
  const out: string[] = [];
  if (!s.ok) return [`Rendering failed: ${s.error}. The HTML as served was analysed instead.`];
  if (s.jsRedirect) out.push(`JavaScript sends the browser to ${s.jsRedirect}.`);
  const o = s.original, n = s.rendered;
  if (n) {
    if (o.noindex && !n.noindex) out.push("noindex in the HTML as served is removed by JavaScript; Google does not render noindex pages, so the page stays out of the index.");
    if (!o.noindex && n.noindex) out.push("JavaScript adds noindex.");
    if (o.nofollow && !n.nofollow) out.push("nofollow in the HTML as served is removed by JavaScript.");
    for (const [k, label] of [["title", "Title"], ["description", "Meta description"], ["h1", "H1"], ["canonical", "Canonical"]] as const) {
      if (!o[k] && n[k]) out.push(`${label} exists only after JavaScript: "${n[k]}".`);
      else if (o[k] && n[k] && o[k] !== n[k]) out.push(`${label} changed by JavaScript: "${o[k]}" -> "${n[k]}".`);
      else if (o[k] && !n[k]) out.push(`${label} removed by JavaScript.`);
    }
    if (hasJsContent(s)) out.push(`Crawlers that do not run JavaScript (most AI crawlers) see ${o.wordCount} words; after JavaScript there are ${n.wordCount}.`);
    if (s.jsLinkCount) out.push(`${s.jsLinkCount} link(s) exist only after JavaScript, e.g. ${s.jsLinks.slice(0, 3).join(", ")}.`);
  }
  if (s.blocked.length) out.push(`${s.blocked.length} resource(s) blocked by robots.txt, e.g. ${s.blocked[0].url} (${s.blocked[0].rule}).`);
  if (s.errorCount) out.push(`${s.errorCount} JavaScript error(s), e.g. ${s.errors[0]}`);
  if (s.failed.length) out.push(`${s.failed.length} request(s) failed, e.g. ${s.failed[0].url} (${s.failed[0].status || s.failed[0].error}).`);
  if (s.issueCount) out.push(`Chrome issues: ${s.issues.slice(0, 3).join("; ")}.`);
  if (s.warningCount) out.push(`${s.warningCount} console warning(s).`);
  if (!out.length) out.push("JavaScript does not change the title, description, H1, canonical, robots directives, links or text in a way that matters.");
  return out;
}

