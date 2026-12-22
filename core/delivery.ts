/**
 * How the site is delivered: compression and caching. One probe at the end of the crawl asks the landing page with
 * Brotli and Zstandard only (the crawl itself asks for gzip and deflate, like the reference crawler), and helpers read the
 * Cache-Control and Expires headers of crawled responses.
 */
import type { Fetcher } from "./fetcher.ts";

export interface CompressionCheck {
  url: string;
  /** Content-Encoding answered to "Accept-Encoding: zstd, br"; empty when the server sent the page uncompressed. */
  modern: string;
}

export async function probeCompression(fetcher: Fetcher, url: string, userAgent: string, timeoutMs: number): Promise<CompressionCheck | null> {
  try {
    const res = await fetcher({ url, method: "GET", timeoutMs, readBody: false, maxBodyBytes: 0, headers: { "user-agent": userAgent, "accept-encoding": "zstd, br" } });
    const enc = res.headers.find(([n]) => n === "content-encoding")?.[1] ?? "";
    return { url, modern: enc.trim().toLowerCase() };
  } catch {
    return null;
  }
}

const TEXT = /^(text\/|application\/(javascript|x-javascript|ecmascript|json|ld\+json|manifest\+json|xml|rss\+xml|atom\+xml|xhtml\+xml)|image\/svg\+xml)/i;

export function isTextType(contentType: string): boolean {
  return TEXT.test(contentType);
}

const header = (headers: [string, string][], name: string) => headers.find(([n]) => n === name)?.[1] ?? "";

/** Seconds a response may be cached for, from Cache-Control (max-age, s-maxage, immutable) or Expires. 0 when not cacheable. */
export function cacheSeconds(headers: [string, string][], crawledAt: string): number {
  const cc = header(headers, "cache-control").toLowerCase();
  if (/no-store|no-cache/.test(cc)) return 0;
  const m = /(?:^|[,\s])(?:s-maxage|max-age)\s*=\s*(\d+)/.exec(cc);
  if (m) return Number(m[1]);
  if (/immutable/.test(cc)) return 365 * 86400;
  const exp = Date.parse(header(headers, "expires"));
  const now = Date.parse(header(headers, "date")) || Date.parse(crawledAt);
  return Number.isFinite(exp) && Number.isFinite(now) ? Math.max(0, Math.round((exp - now) / 1000)) : 0;
}
