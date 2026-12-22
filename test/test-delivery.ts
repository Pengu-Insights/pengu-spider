// Checks DNS findings, compression and cache rules, the server-version and parameter-variant filters, offline.
// Usage: node test/test-delivery.ts
import { dnsFindings, type DnsReport } from "../core/dns.ts";
import { cacheSeconds, isTextType } from "../core/delivery.ts";
import { Crawler } from "../core/crawler.ts";
import { analyze } from "../core/analyze.ts";
import { makeCtx, runFilters } from "../core/filters.ts";
import type { Fetcher } from "../core/fetcher.ts";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); if (!ok) failed++; };

type Base = Omit<DnsReport, "findings">;
const dns: Base = { host: "ex.com", checkedAt: "", error: null, a: ["1.2.3.4"], aaaa: ["2001:db8::1"], ipv6Checked: true, cname: [], ns: { zone: "ex.com", servers: ["a.ns", "b.ns"] }, caa: null };
const codes = (b: Partial<Base>, issuer?: string) => dnsFindings({ ...dns, ...b }, issuer).map((f) => f.code).join(",");
check("healthy DNS has no findings", codes({}) === "");
check("no address", codes({ a: [], aaaa: [], error: "ENOTFOUND" }) === "no_address");
check("no IPv6", codes({ aaaa: [] }) === "no_ipv6");
check("IPv6 not checkable on this network", codes({ aaaa: [], ipv6Checked: false }) === "ipv6_unknown");
check("single name server", codes({ ns: { zone: "ex.com", servers: ["a.ns"] } }) === "single_ns");
check("CAA allows the issuer", codes({ caa: { zone: "ex.com", issue: ["letsencrypt.org"], issuewild: [] } }, "Let's Encrypt R11") === "");
check("CAA excludes the issuer", codes({ caa: { zone: "ex.com", issue: ["digicert.com"], issuewild: [] } }, "Let's Encrypt R11") === "caa_mismatch");
check("CAA with parameters", codes({ caa: { zone: "ex.com", issue: ["letsencrypt.org; validationmethods=dns-01"], issuewild: [] } }, "Let's Encrypt E5") === "");
check("unknown issuer is not judged", codes({ caa: { zone: "ex.com", issue: ["digicert.com"], issuewild: [] } }, "Some Private CA") === "");

const now = "2026-12-20T10:00:00.000Z";
check("max-age read", cacheSeconds([["cache-control", "public, max-age=31536000, immutable"]], now) === 31536000);
check("s-maxage read", cacheSeconds([["cache-control", "s-maxage=600"]], now) === 600);
check("no-cache is 0", cacheSeconds([["cache-control", "no-cache"]], now) === 0);
check("immutable alone is long", cacheSeconds([["cache-control", "immutable"]], now) > 30 * 86400);
check("Expires against Date", cacheSeconds([["date", "Sun, 20 Dec 2026 10:00:00 GMT"], ["expires", "Sun, 27 Dec 2026 10:00:00 GMT"]], now) === 7 * 86400);
check("nothing is 0", cacheSeconds([], now) === 0);
check("text types", isTextType("text/html; charset=utf-8") && isTextType("application/javascript") && isTextType("image/svg+xml") && !isTextType("image/png"));

// A small site with known delivery problems.
const enc = new TextEncoder();
const big = "x".repeat(4000);
const links = Array.from({ length: 22 }, (_, i) => `<a href="/shop?sort=${i}">s${i}</a>`).join("");
const site: Record<string, { type: string; body: string; headers?: [string, string][] }> = {
  "https://d.test/": { type: "text/html; charset=utf-8", body: `<html><head><title>Home</title><link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css"><script src="/app.js"></script></head><body><h1>Home</h1><img src="/big.jpg" alt="b"><img src="/small.webp" alt="s">${links}${big}</body></html>`, headers: [["server", "Apache/2.4.41 (Ubuntu)"], ["content-encoding", "gzip"]] },
  "https://d.test/a.css": { type: "text/css", body: big, headers: [["cache-control", "max-age=31536000"], ["content-encoding", "gzip"]] },
  "https://d.test/b.css": { type: "text/css", body: big, headers: [["cache-control", "max-age=3600"]] },
  "https://d.test/app.js": { type: "application/javascript", body: big, headers: [["cache-control", "public, max-age=31536000, immutable"], ["content-encoding", "br"]] },
  "https://d.test/big.jpg": { type: "image/jpeg", body: "y".repeat(80 * 1024), headers: [["cache-control", "max-age=31536000"]] },
  "https://d.test/small.webp": { type: "image/webp", body: "z".repeat(90 * 1024), headers: [["cache-control", "max-age=31536000"]] },
};
const fetcher: Fetcher = async (req) => {
  const p = site[req.url] ?? (req.url.startsWith("https://d.test/shop?") ? { type: "text/html", body: `<html><head><title>Shop</title></head><body><h1>Shop</h1>${big}</body></html>`, headers: [["server", "nginx"], ["content-encoding", "gzip"]] as [string, string][] } : null);
  if (!p) return { status: 404, statusText: "", headers: [["content-type", "text/plain"]], body: req.readBody ? enc.encode("") : null, transferredBytes: null, httpVersion: "1.1", timeMs: 1, truncated: false };
  return { status: 200, statusText: "", headers: [["content-type", p.type], ...(p.headers ?? [])], body: req.readBody ? enc.encode(p.body) : null, transferredBytes: null, httpVersion: "1.1", timeMs: 1, truncated: false };
};
const result = await new Crawler({ startUrl: "https://d.test/", maxUrls: 100, checkExternal: false, siteChecks: false }, fetcher).run();
const res = runFilters(makeCtx(result, analyze(result)));
const urls = (name: string) => res.find((f) => `${f.tab}: ${f.name}` === name)!.urls.map((id) => result.records[id].url.replace("https://d.test", "")).sort();
check("uncompressed text: only b.css", JSON.stringify(urls("Delivery: Text Not Compressed")) === '["/b.css"]', urls("Delivery: Text Not Compressed").join());
check("short cache: only b.css", JSON.stringify(urls("Delivery: Static Files Without Long Cache")) === '["/b.css"]', urls("Delivery: Static Files Without Long Cache").join());
check("large legacy image: only big.jpg", JSON.stringify(urls("Delivery: Large Images Not WebP or AVIF")) === '["/big.jpg"]', urls("Delivery: Large Images Not WebP or AVIF").join());
check("server version: home only (nginx has no version)", JSON.stringify(urls("Security: Server Version Exposed")) === '["/"]', urls("Security: Server Version Exposed").join());
check("22 sort variants flagged", urls("URL: Many Parameter Variants").length === 22, String(urls("URL: Many Parameter Variants").length));

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
