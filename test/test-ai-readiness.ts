// Checks the bot and AI readiness features against an in-memory site with known answers.
// Usage: node test/test-ai-readiness.ts
import { Crawler, retryAfterMs } from "../core/crawler.ts";
import { fetchAdapter, FetchFailure, type Fetcher, type FetchResponse } from "../core/fetcher.ts";
import { aiReadiness, botViews, siteProbes } from "../core/ai-readiness.ts";
import { load, findFilter } from "../core/report.ts";
import { detectChallenge, detectJsShell } from "../core/signals.ts";

const enc = new TextEncoder();
const page = (title: string, body: string, head = "") =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="d">${head}</head><body><h1>${title}</h1>${body}</body></html>`;
const filler = " Real words about the product and the service we sell to customers every day.".repeat(20);

let hits429 = 0;
const requests: { url: string; ua: string }[] = [];
const site: Record<string, (ua: string) => Partial<FetchResponse> & { html?: string; text?: string }> = {
  "https://shop.test/robots.txt": () => ({ text: "User-agent: *\nDisallow: /og\n\nUser-agent: GPTBot\nDisallow: /\n\nUser-agent: Google-Extended\nDisallow: /\n" }),
  "https://shop.test/": () => ({ html: page("Home", `<a href="/about">About</a><a href="/app">App</a><a href="/blocked">B</a><a href="/check">C</a><a href="/busy">Busy</a><a href="/copy">Copy</a><a href="/terms">Terms</a>${filler}`, `<meta property="og:image" content="https://shop.test/og?title=Home"><noscript><img height="1" width="1" src="https://www.facebook.com/tr?id=1"/></noscript><link rel="canonical" href="https://shop.test/">`) }),
  "https://shop.test/about": () => ({ html: page("About", filler) }),
  "https://shop.test/app": () => ({ html: `<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/main.js"></script></body></html>` }),
  "https://shop.test/blocked": () => ({ status: 403, headers: [["content-type", "text/html"], ["cf-mitigated", "challenge"]], html: "<html><head><title>Just a moment...</title></head><body></body></html>" }),
  "https://shop.test/check": () => ({ html: "<html><head><title>One moment, please...</title></head><body>Checking your browser</body></html>" }),
  "https://shop.test/busy": () => (hits429++ === 0 ? { status: 429, headers: [["content-type", "text/html"], ["retry-after", "1"]], html: "slow down" } : { html: page("Busy", filler) }),
  "https://shop.test/copy": () => ({ html: page("Copy", `<p>A design system with real content in it, not lorem ipsum in a grid.</p>${filler}`) }),
  "https://shop.test/terms": () => ({ html: page("Terms", `<p>Lorem Ipsum is simply dummy text of the printing and typesetting industry.</p>${filler}`) }),
  "https://shop.test/llms.txt": () => ({ headers: [["content-type", "text/plain"]], text: "# Shop\n\n> A shop.\n\n- [About](https://shop.test/about)\n- [App](https://shop.test/app)\n" }),
  "http://shop.test/": () => ({ status: 301, headers: [["location", "https://shop.test/"]] }),
};

const fetcher: Fetcher = async (req) => {
  requests.push({ url: req.url, ua: req.headers["user-agent"] ?? "" });
  if (req.url.startsWith("https://www.shop.test/")) throw new FetchFailure("dns", "ENOTFOUND www.shop.test");
  const h = site[req.url];
  const r = h ? h(req.headers["user-agent"] ?? "") : { status: 200, html: page("Anything", "We show a page for every URL.") };
  // The firewall blocks the GPTBot user agent on the home page.
  if (req.url === "https://shop.test/" && /GPTBot/.test(req.headers["user-agent"] ?? "")) {
    return { status: 403, statusText: "Forbidden", headers: [["content-type", "text/html"]], body: enc.encode("<html><head><title>403 Forbidden</title></head></html>"), transferredBytes: null, httpVersion: "1.1", timeMs: 1, truncated: false };
  }
  const bodyText = r.html ?? r.text ?? "";
  const headers = r.headers ?? [["content-type", r.html ? "text/html; charset=utf-8" : "text/plain"]];
  return { status: r.status ?? 200, statusText: "", headers, body: req.readBody ? enc.encode(bodyText) : null, transferredBytes: null, httpVersion: "1.1", timeMs: 1, truncated: false };
};

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); if (!ok) failed++; };

// Unit checks
check("Retry-After seconds", retryAfterMs("2") === 2000);
check("Retry-After date in the past is 0", retryAfterMs("Wed, 21 Oct 2015 07:28:00 GMT") === 0);
check("normal Cloudflare page is not a challenge", detectChallenge([["server", "cloudflare"]], `<html><head><title>Shop</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></head></html>`) === null);
check("Vercel checkpoint header", detectChallenge([["x-vercel-mitigated", "challenge"]], "") === "Vercel");
check("SSR Next.js page is not a shell", !detectJsShell(`<div id="__next"><main>${filler}</main></div>`, 300));

// Crawl
const t0 = Date.now();
const crawler = new Crawler({ startUrl: "https://shop.test/", maxUrls: 50, concurrency: 2, checkExternal: false }, fetcher);
const result = await crawler.run();
const byPath = (p: string) => result.records.find((r) => r.url === `https://shop.test${p}`)!;
check("429 retried after Retry-After, page ends 200", byPath("/busy").status === 200 && byPath("/busy").custom.retries === 1, `status ${byPath("/busy").status}, retries ${byPath("/busy").custom.retries}`);
check("retry waited about 1 s", Date.now() - t0 >= 900, `${Date.now() - t0} ms`);
check("403 with cf-mitigated is a Cloudflare challenge", byPath("/blocked").custom.challenge === "Cloudflare");
check("200 'One moment, please...' is an Imunify360 challenge", byPath("/check").custom.challenge === "Imunify360");
check("empty #root page flagged as JS shell", byPath("/app").page?.jsShell === true);
check("text page not flagged as JS shell", byPath("/about").page?.jsShell === false);
check("noscript img in head is not an invalid head element", (byPath("/").page?.validation.invalidHeadElements.length ?? -1) === 0);
check("'not lorem ipsum' copy is not placeholder text", byPath("/copy").page?.lorem === false);
check("lipsum.com English blurb is placeholder text", byPath("/terms").page?.lorem === true);

const L = load(result);
const count = (key: string) => findFilter(L, key)?.count ?? -1;
check("filter Internal Bot Challenge Page = 2", count("response_codes.internal.bot_challenge_page") === 2, String(count("response_codes.internal.bot_challenge_page")));
check("filter Empty Without JavaScript = 1", count("content.js_shell") === 1, String(count("content.js_shell")));

// Site checks (requests made after the crawl)
const sc = result.siteChecks;
check("site checks ran", !!sc);
check("llms.txt present with 2 links", sc?.llmsTxt.present === true && sc.llmsTxt.links === 2 && sc.llmsTxt.startsWithH1, sc?.llmsTxt.note);
check("soft 404 detected (unknown URL answers 200)", sc?.soft404Probe.verdict === "soft-404", sc?.soft404Probe.note);
const httpV = sc?.hostVariants.find((v) => v.url === "http://shop.test/");
const wwwV = sc?.hostVariants.find((v) => v.url === "https://www.shop.test/");
check("http variant 301 to https is ok", httpV?.verdict === "ok", httpV?.note);
check("www twin that does not resolve is 'unreachable'", wwwV?.verdict === "unreachable", wwwV?.note);

// AI readiness (no requests)
const ai = aiReadiness(result);
const bot = (t: string) => [...ai.aiBots, ...ai.searchBots].find((b) => b.token === t)!;
check("GPTBot blocked by its own group", bot("GPTBot").verdict === "blocked" && bot("GPTBot").group === "gptbot");
check("ClaudeBot allowed under *", bot("ClaudeBot").verdict === "allowed" && bot("ClaudeBot").group === "*", JSON.stringify(bot("ClaudeBot")));
check("Google-Extended disallowed is reported as a control token", ai.findings.some((f) => f.startsWith("Google-Extended is disallowed")));
check("Googlebot allowed", bot("Googlebot").verdict === "allowed");
const tw = ai.socialPreviews.find((s) => s.bot === "Twitterbot")!;
check("Twitterbot may not fetch the og:image under Disallow: /og", tw.imagesBlocked === 1 && tw.pagesAffected === 1, JSON.stringify(tw.sample[0]));
check("challenge pages counted", ai.challengePages.count === 2);
check("findings mention the JS shell", ai.findings.some((f) => f.includes("empty shell")));

// Bot views
const before = requests.length;
// A start URL that redirects to another host: the site checks run on the host it lands on.
{
  const www: Fetcher = async (req) => {
    const u = new URL(req.url);
    const mk = (status: number, headers: [string, string][], body = ""): FetchResponse => ({ status, statusText: "", headers, body: enc.encode(body), transferredBytes: null, httpVersion: "1.1", timeMs: 1, truncated: false });
    if (u.hostname === "apex.test") return mk(308, [["location", "https://www.apex.test" + u.pathname]]);
    if (u.protocol === "http:") return mk(301, [["location", "https://www.apex.test" + u.pathname]]);
    if (u.pathname === "/") return mk(200, [["content-type", "text/html"]], page("Apex", filler));
    if (u.pathname === "/robots.txt") return mk(200, [["content-type", "text/plain"]], "User-agent: *\nAllow: /\n");
    return mk(404, [["content-type", "text/html"]], "not found");
  };
  const cr = new Crawler({ startUrl: "https://apex.test/", maxUrls: 5, concurrency: 1, checkExternal: false }, www);
  const res = await cr.run();
  const s2 = res.siteChecks;
  check("redirecting start: soft 404 probe follows the hop to the same path and finds a 404", s2?.soft404Probe.verdict === "ok" && s2.soft404Probe.status === 404 && s2.soft404Probe.url.startsWith("https://www.apex.test/"), JSON.stringify(s2?.soft404Probe));
  check("redirecting start: llms.txt is looked up on the landing host", s2?.llmsTxt.url === "https://www.apex.test/llms.txt", s2?.llmsTxt.url);
  check("redirecting start: the apex is a variant that redirects, not a duplicate host", !!s2 && s2.hostVariants.some((v) => v.url === "https://apex.test/" && v.verdict === "ok") && s2.findings.length === 0, JSON.stringify(s2?.hostVariants.map((v) => [v.url, v.verdict])) + " " + JSON.stringify(s2?.findings));
}

const bv = await botViews(fetcher, ["https://shop.test/"], { timeoutMs: 5000, agents: ["GPTBot", "ClaudeBot"], delayMs: 0 });
check("bot views: 3 requests (browser + 2 bots)", requests.length - before === 3 && bv.requests === 3);
check("bot views: GPTBot 403 reported as a server-side block", bv.urls[0].differences.some((d) => d.startsWith("GPTBot: answers 403")), bv.urls[0].differences.join(" | "));
check("bot views: ClaudeBot same as browser", !bv.urls[0].differences.some((d) => d.startsWith("ClaudeBot")));
check("bot views: findings name GPTBot", bv.findings[0].includes("GPTBot"), bv.findings[0]);
check("bot views: lists split blocked / no answer / different", bv.blocked.join() === "GPTBot" && !bv.noAnswer.length && !bv.different.length, JSON.stringify({ b: bv.blocked, n: bv.noAnswer, d: bv.different }));

// Bot views: a timeout is asked again, a lasting one is "no answer" (not a block), another title is "different".
{
  let gptTries = 0;
  const flaky: Fetcher = async (req) => {
    const ua = req.headers?.["user-agent"] ?? "";
    if (ua.includes("GPTBot") && gptTries++ === 0) throw new FetchFailure("timeout", "Timed out after 5000 ms");
    if (ua.includes("ClaudeBot")) throw new FetchFailure("timeout", "Timed out after 5000 ms");
    const html = ua.includes("PerplexityBot") ? page("Other", filler) : page("Home", filler);
    const res: FetchResponse = { status: 200, statusText: "OK", headers: [["content-type", "text/html"]], body: enc.encode(html), transferredBytes: html.length, httpVersion: "1.1", timeMs: 1, truncated: false };
    return res;
  };
  const r = await botViews(flaky, ["https://shop.test/"], { timeoutMs: 5000, agents: ["GPTBot", "ClaudeBot", "PerplexityBot"], delayMs: 0 });
  const views = Object.fromEntries(r.urls[0].views.map((v) => [v.agent, v]));
  check("bot views: a single timeout is retried and then counts as served", views.GPTBot.status === 200 && !r.noAnswer.includes("GPTBot") && r.requests === 6, `GPTBot ${views.GPTBot.status}, ${r.requests} requests`);
  check("bot views: a lasting timeout is 'no answer', not a block", r.noAnswer.join() === "ClaudeBot" && !r.blocked.length && r.findings.some((f) => f.startsWith("No answer, twice, for ClaudeBot")), r.findings.join(" | "));
  check("bot views: another title is 'different'", r.different.join() === "PerplexityBot" && r.findings.some((f) => f.includes("Served something different") && f.includes("PerplexityBot")));
  check("bot views: no 'same answer' finding when something differs", !r.findings.some((f) => f.startsWith("Every bot")));
}

// Cases found by an independent review (22 December).
{
  const H = { "content-type": "text/html" };
  const textPage = (title: string, links = "") => `<html><head><title>${title}</title></head><body>${"word ".repeat(100)}${links}</body></html>`;
  const crawlWith = async (f: (u: URL) => Response, start = "https://example.com/", maxUrls = 5) => {
    const cr = new Crawler({ startUrl: start, maxUrls, concurrency: 1, checkExternal: false, siteChecks: false }, fetchAdapter((async (i: any) => f(new URL(String(i)))) as typeof fetch));
    return aiReadiness(await cr.run());
  };

  // robots.txt redirects (example.com to www) and the rules are on www.
  let ai = await crawlWith((u) => u.hostname === "example.com" ? new Response(null, { status: 301, headers: { location: `https://www.example.com${u.pathname}` } })
    : u.pathname === "/robots.txt" ? new Response("User-agent: GPTBot\nDisallow: /\n", { status: 200, headers: { "content-type": "text/plain" } })
    : new Response(textPage("Home"), { status: 200, headers: H }));
  check("review: robots.txt redirect followed, GPTBot blocked by www's rules", ai.aiBots.find((b) => b.token === "GPTBot")?.verdict === "blocked" && ai.robotsTxt.url === "https://www.example.com/robots.txt", ai.robotsTxt.note);

  // robots.txt answering 503: unknown, not allowed.
  ai = await crawlWith((u) => u.pathname === "/robots.txt" ? new Response("busy", { status: 503 }) : new Response(textPage("Home"), { status: 200, headers: H }));
  check("review: robots.txt 503 gives unknown verdicts and a finding", ai.aiBots.every((b) => b.verdict === "unknown") && ai.findings.some((f) => f.startsWith("robots.txt could not be read")), ai.robotsTxt.note);

  // A robots.txt over 100 KB with the GPTBot group at the end.
  const longRobots = "User-agent: *\nAllow: /\n" + "# filler line to make the file long ...........................................\n".repeat(1400) + "User-agent: GPTBot\nDisallow: /\n";
  ai = await crawlWith((u) => u.pathname === "/robots.txt" ? new Response(longRobots, { status: 200, headers: { "content-type": "text/plain" } }) : new Response(textPage("Home"), { status: 200, headers: H }));
  check("review: a 113 KB robots.txt is read to the end", ai.aiBots.find((b) => b.token === "GPTBot")?.verdict === "blocked", `${longRobots.length} bytes`);

  // Vendor scripts on ordinary pages are not bot checks; their challenge pages still are.
  const normal = `<html><head><title>Shop</title><script>window._pxAppId="PX1";</script><script src="/_Incapsula_Resource?x=1"></script><script src="https://abc.token.awswaf.com/challenge.js"></script></head><body>${"real product text ".repeat(200)}</body></html>`;
  check("review: sensor scripts on a normal page are not a bot check", detectChallenge([], normal) === null);
  check("review: a tiny Imperva challenge page still is", detectChallenge([], '<html><head><script src="/_Incapsula_Resource?SWJIYLWA=1"></script></head><body></body></html>') === "Imperva");

  // Bot views: every agent challenged (the browser too) is inconclusive, never an all-clear.
  let r = await botViews(fetchAdapter((async () => new Response("<html><head><title>Just a moment...</title></head><body></body></html>", { status: 403, headers: { "content-type": "text/html", "cf-mitigated": "challenge" } })) as typeof fetch), ["https://example.com/"], { timeoutMs: 1000, delayMs: 0, agents: ["GPTBot", "ClaudeBot"] });
  check("review: a challenged browser makes the bot views inconclusive", r.inconclusive.length === 1 && !r.findings.some((f) => f.startsWith("Every bot")) && r.blocked.length === 0, r.findings[0]);

  // A rate limit after a few requests is reported as such, not as a block.
  let n = 0;
  r = await botViews(fetchAdapter((async () => (++n > 3 ? new Response("Too Many Requests", { status: 429 }) : new Response(textPage("Home"), { status: 200, headers: H }))) as typeof fetch), ["https://example.com/"], { timeoutMs: 1000, delayMs: 0, agents: ["GPTBot", "ClaudeBot", "PerplexityBot", "Googlebot"] });
  check("review: 429 after a few requests is a rate limit, not a block", r.blocked.length === 0 && r.rateLimited.length > 0 && r.findings.some((f) => f.startsWith("Rate-limited")), r.findings.join(" | "));

  // Site probes: llms.txt moved to a docs host, a locale prefix before the 404, a parked page on the bare host.
  const sc = await siteProbes(fetchAdapter((async (i: any) => {
    const u = new URL(String(i));
    if (u.hostname === "docs.example.com") return new Response("# Example\n\n- [Docs](https://docs.example.com/)\n", { status: 200, headers: { "content-type": "text/plain" } });
    if (u.hostname === "example.com") return new Response("<html><head><title>Domain parked</title></head><body>This domain is parked.</body></html>", { status: 200, headers: H });
    if (u.protocol === "http:") return new Response(null, { status: 301, headers: { location: `https://www.example.com${u.pathname}` } });
    if (u.pathname === "/llms.txt") return new Response(null, { status: 301, headers: { location: "https://docs.example.com/llms.txt" } });
    if (u.pathname.startsWith("/en/")) return new Response("<html><title>Not found</title></html>", { status: 404, headers: H });
    return new Response(null, { status: 307, headers: { location: `/en${u.pathname}` } });
  }) as typeof fetch), "https://www.example.com/en/", { userAgent: "x", timeoutMs: 2000, landingTitle: "Example, the site" });
  check("review: llms.txt moved to another host is found", sc.llmsTxt.present && sc.llmsTxt.url === "https://docs.example.com/llms.txt", sc.llmsTxt.note);
  check("review: a locale prefix before the 404 is not a soft 404", sc.soft404Probe.verdict === "ok" && sc.soft404Probe.status === 404, sc.soft404Probe.url);
  const bare = sc.hostVariants.find((v) => v.url === "https://example.com/");
  check("review: a parked page on the bare host is not called a copy of the site", bare?.verdict === "other-page", bare?.note);

  // Deadline: no probe starts once it has passed.
  let asked = 0;
  const late = await siteProbes(fetchAdapter((async () => { asked++; return new Response("x", { status: 404 }); }) as typeof fetch), "https://example.com/", { userAgent: "x", timeoutMs: 2000, deadline: Date.now() - 1 });
  check("review: past the deadline no site probe is sent", asked === 0 && late.soft404Probe.verdict === "error", late.soft404Probe.note);
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
