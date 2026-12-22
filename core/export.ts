/**
 * CSV exports with the column names and number formats of common desktop crawlers, so existing
 * spreadsheets and scripts keep working), plus JSON for agents.
 */
import type { CrawlResult, UrlRecord } from "./crawler.ts";
import type { Analysis } from "./analyze.ts";
import { co2mg } from "./metrics.ts";

const REASON: Record<number, string> = {
  200: "OK", 201: "Created", 202: "Accepted", 203: "Non-Authoritative Information", 204: "No Content", 206: "Partial Content",
  300: "Multiple Choices", 301: "Moved Permanently", 302: "Found", 303: "See Other", 304: "Not Modified", 307: "Temporary Redirect",
  308: "Permanent Redirect", 400: "Bad Request", 401: "Unauthorized", 402: "Payment Required", 403: "Forbidden", 404: "Not Found",
  405: "Method Not Allowed", 406: "Not Acceptable", 408: "Request Timeout", 410: "Gone", 429: "Too Many Requests",
  451: "Unavailable For Legal Reasons", 500: "Internal Server Error", 501: "Not Implemented", 502: "Bad Gateway",
  503: "Service Unavailable", 504: "Gateway Timeout",
};

/** The reference crawler prints addresses as IRIs: non-ASCII characters decoded (café), ASCII escapes such as %20 kept. */
export function iri(url: string): string {
  return url.replace(/(?:%[89A-F][0-9A-F])+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
}

export function statusText(r: UrlRecord): string {
  if (r.blockedByRobots) return "Blocked by robots.txt";
  if (r.status === 0) return r.statusText || "No Response";
  return REASON[r.status] ?? r.statusText ?? "";
}

const f3 = (n: number) => n.toFixed(3);
const pad = (n: number) => String(n).padStart(2, "0");
function timestamp(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const INTERNAL_COLUMNS = [
  "Address", "Content Type", "Status Code", "Status", "Indexability", "Indexability Status", "Title 1", "Title 1 Length",
  "Title 1 Pixel Width", "Meta Description 1", "Meta Description 1 Length", "Meta Description 1 Pixel Width", "Meta Keywords 1",
  "Meta Keywords 1 Length", "H1-1", "H1-1 Length", "H2-1", "H2-1 Length", "H2-2", "H2-2 Length", "Meta Robots 1", "Meta Robots 2",
  "X-Robots-Tag 1", "Meta Refresh 1", "Canonical Link Element 1", 'rel="next" 1', 'rel="prev" 1', 'HTTP rel="next" 1', 'HTTP rel="prev" 1',
  "amphtml Link Element", "Size (Bytes)", "Transferred (Bytes)", "Total Transferred (Bytes)", "CO2 (mg)", "Carbon Rating",
  "Word Count", "Sentence Count", "Average Words Per Sentence", "Flesch Reading Ease Score", "Readability", "Text Ratio",
  "Crawl Depth", "Folder Depth", "Link Score", "Inlinks", "Unique Inlinks", "Unique JS Inlinks", "% of Total", "Outlinks",
  "Unique Outlinks", "Unique JS Outlinks", "External Outlinks", "Unique External Outlinks", "Unique External JS Outlinks",
  "Closest Near Duplicate Match", "No. Near Duplicates", "Spelling Errors", "Grammar Errors", "Hash", "Response Time",
  "Last Modified", "Redirect URL", "Redirect Type", "Cookies", "Language", "HTTP Version", "Mobile Alternate Link",
  "Closest Semantically Similar Address", "Semantic Similarity Score", "No. Semantically Similar", "Semantic Relevance Score",
  "URL Encoded Address", "Crawl Timestamp",
] as const;

/** One row of the Internal tab, keyed by column name. */
export function internalRow(result: CrawlResult, a: Analysis, id: number): Record<string, string> {
  const r = result.records[id];
  const d = a.derived[id];
  const p = r.page;
  const isHtml = !!p;
  const title = p?.titles[0]?.text ?? "";
  const desc = p?.metaDescriptions[0]?.text ?? "";
  const kw = p?.metaKeywords[0]?.text ?? "";
  const h1 = p?.h1[0] ?? "";
  const h2a = p?.h2[0] ?? "";
  const h2b = p?.h2[1] ?? "";
  const robots = p?.metaRobots ?? [];
  const rel = (t: string) => result.edges.find((e) => e.from === id && e.type === t);
  const wc = p?.wordCount ?? 0;
  const row: Record<string, string> = {
    "Address": iri(r.url),
    "Content Type": r.contentType,
    "Status Code": String(r.status),
    "Status": statusText(r),
    "Indexability": d.indexable ? "Indexable" : "Non-Indexable",
    "Indexability Status": d.indexabilityStatus,
    "Title 1": title,
    "Title 1 Length": String(title.length),
    "Title 1 Pixel Width": String(p?.titlePx[0] ?? 0),
    "Meta Description 1": desc,
    "Meta Description 1 Length": String(desc.length),
    "Meta Description 1 Pixel Width": String(p?.descriptionPx[0] ?? 0),
    "Meta Keywords 1": kw,
    "Meta Keywords 1 Length": String(kw.length),
    "H1-1": h1,
    "H1-1 Length": String(h1.length),
    "H2-1": h2a,
    "H2-1 Length": String(h2a.length),
    "H2-2": h2b,
    "H2-2 Length": String(h2b.length),
    "Meta Robots 1": robots[0]?.content ?? "",
    "Meta Robots 2": robots[1]?.content ?? "",
    "X-Robots-Tag 1": r.xRobotsTag[0] ?? "",
    "Meta Refresh 1": p?.metaRefresh[0]?.content ?? "",
    "Canonical Link Element 1": iri(p?.canonicals.find((c) => c.url && c.inHead && !c.invalidAttr)?.url ?? ""),
    'rel="next" 1': p?.relNext[0]?.url ?? "",
    'rel="prev" 1': p?.relPrev[0]?.url ?? "",
    'HTTP rel="next" 1': rel("http-next") ? result.records[rel("http-next")!.to].url : "",
    'HTTP rel="prev" 1': rel("http-prev") ? result.records[rel("http-prev")!.to].url : "",
    "amphtml Link Element": p?.amphtml ?? "",
    "Size (Bytes)": String(r.size),
    "Transferred (Bytes)": String(r.transferred),
    "Total Transferred (Bytes)": String(r.transferred),
    "CO2 (mg)": f3(co2mg(r.transferred)),
    "Carbon Rating": "",
    "Word Count": String(wc),
    "Sentence Count": isHtml && wc ? String(p!.sentenceCount) : "",
    "Average Words Per Sentence": isHtml && wc ? f3(p!.avgWordsPerSentence) : "",
    "Flesch Reading Ease Score": isHtml && wc ? f3(p!.flesch) : "",
    "Readability": isHtml && wc ? p!.readability : "",
    "Text Ratio": f3(p?.textRatio ?? 0),
    "Crawl Depth": d.crawlDepth === null ? "" : String(d.crawlDepth),
    "Folder Depth": String(d.folderDepth),
    "Link Score": d.linkScore === null ? "" : String(d.linkScore),
    "Inlinks": String(d.inlinks),
    "Unique Inlinks": String(d.uniqueInlinks),
    "Unique JS Inlinks": "0",
    "% of Total": f3(Math.round(d.pctOfTotal * 100) / 100), // The reference crawler rounds to 2 decimals, prints 3
    "Outlinks": String(d.outlinks),
    "Unique Outlinks": String(d.uniqueOutlinks),
    "Unique JS Outlinks": "0",
    "External Outlinks": String(d.externalOutlinks),
    "Unique External Outlinks": String(d.uniqueExternalOutlinks),
    "Unique External JS Outlinks": "0",
    "Closest Near Duplicate Match": d.closestNearDuplicate === null ? "" : (d.closestNearDuplicate * 100).toFixed(0) + "%",
    "No. Near Duplicates": d.nearDuplicates ? String(d.nearDuplicates) : "",
    "Spelling Errors": "",
    "Grammar Errors": "",
    // The reference crawler prints the MD5 as a number: leading zeros dropped (VERIFIED).
    "Hash": r.hash.replace(/^0+(?=.)/, ""),
    "Response Time": r.status ? f3(r.responseTimeMs / 1000) : "",
    "Last Modified": r.lastModified,
    "Redirect URL": iri(r.redirectUrl ?? ""),
    // The reference crawler's wording: "HTTP Redirect", "Meta Refresh Redirect", "HTTP Refresh Redirect".
    "Redirect Type": r.redirectType === "Meta Refresh" || r.redirectType === "HTTP Refresh" ? `${r.redirectType} Redirect` : r.redirectType ?? "",
    "Cookies": "",
    "Language": p?.lang ?? "",
    "HTTP Version": r.blockedByRobots ? "None" : r.httpVersion,
    "Mobile Alternate Link": p?.mobileAlternate ?? "",
    "Closest Semantically Similar Address": "",
    "Semantic Similarity Score": "",
    "No. Semantically Similar": "",
    "Semantic Relevance Score": "",
    "URL Encoded Address": r.url,
    "Crawl Timestamp": timestamp(r.crawledAt),
  };
  return row;
}

export function csvEscape(v: string): string {
  return `"${v.replace(/"/g, '""')}"`;
}

export function toCsv(columns: readonly string[], rows: Record<string, string>[]): string {
  const lines = [columns.map(csvEscape).join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvEscape(row[c] ?? "")).join(","));
  return "\uFEFF" + lines.join("\n") + "\n";
}

export function internalCsv(result: CrawlResult, a: Analysis, ids?: number[]): string {
  const list = ids ?? result.records.filter((r) => r.internal && !r.custom.notCrawled).map((r) => r.id);
  return toCsv(INTERNAL_COLUMNS, list.map((id) => internalRow(result, a, id)));
}

export const EXTERNAL_COLUMNS = ["Address", "Content Type", "Status Code", "Status", "Crawl Depth", "Inlinks", "Unique Inlinks", "Response Time", "Crawl Timestamp"] as const;

export function externalCsv(result: CrawlResult, a: Analysis): string {
  const rows = result.records.filter((r) => !r.internal && !r.custom.notCrawled).map((r) => ({
    "Address": iri(r.url), "Content Type": r.contentType, "Status Code": String(r.status), "Status": statusText(r),
    "Crawl Depth": a.derived[r.id].crawlDepth === null ? "" : String(a.derived[r.id].crawlDepth),
    "Inlinks": String(a.derived[r.id].inlinks), "Unique Inlinks": String(a.derived[r.id].uniqueInlinks),
    "Response Time": r.status ? f3(r.responseTimeMs / 1000) : "", "Crawl Timestamp": timestamp(r.crawledAt),
  }));
  return toCsv(EXTERNAL_COLUMNS, rows);
}

/** Bulk export: every link with source, destination, type, anchor, alt, follow and position. */
export const LINK_COLUMNS = ["Type", "Source", "Destination", "Alt Text", "Anchor", "Status Code", "Status", "Follow", "Target", "Rel", "Path Type", "Link Position"] as const;

export function linksCsv(result: CrawlResult, filter?: (e: CrawlResult["edges"][number]) => boolean): string {
  const typeName: Record<string, string> = { hyperlink: "Hyperlink", image: "Image", css: "CSS", js: "JavaScript", canonical: "Canonical", hreflang: "Hreflang", redirect: "HTTP Redirect", "meta-refresh": "Meta Refresh", iframe: "IFrame", media: "Media", next: "Rel Next", prev: "Rel Prev", amphtml: "AMP", "og-image": "Open Graph Image", "twitter-image": "Twitter Image" };
  const pos: Record<string, string> = { head: "Head", nav: "Navigation", header: "Header", footer: "Footer", aside: "Aside", content: "Content" };
  const rows = result.edges.filter((e) => (filter ? filter(e) : true)).map((e) => {
    const to = result.records[e.to];
    return {
      "Type": typeName[e.type] ?? e.type, "Source": result.records[e.from].url, "Destination": to.url, "Alt Text": e.alt ?? "",
      "Anchor": e.anchor, "Status Code": String(to.status), "Status": statusText(to), "Follow": e.nofollow ? "FALSE" : "TRUE",
      "Target": e.target, "Rel": e.rel, "Path Type": "Absolute", "Link Position": pos[e.position] ?? e.position,
    };
  });
  return toCsv(LINK_COLUMNS, rows);
}
