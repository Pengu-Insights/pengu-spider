/**
 * AI and bot readiness: what AI crawlers, search crawlers and social preview bots are allowed to fetch,
 * what a site answers for URLs that should not exist and for its host variants, whether it has an
 * llms.txt, and (on request) what it serves to each bot's user agent.
 *
 * What the robots.txt part can and cannot say: it reads the rules the site publishes. Whether a given
 * operator honours them, and how its user-triggered fetchers treat them, is that operator's policy and
 * is not checked here.
 */
import type { CrawlResult, UrlRecord } from "./crawler.ts";
import { FetchFailure, type Fetcher, type FetchResponse } from "./fetcher.ts";
import { parseRobots, isAllowed, governingAgent, type Robots } from "./robots.ts";
import { decodeBody, detectChallenge, detectJsShell } from "./signals.ts";

export type BotUse = "training" | "search" | "user-fetch" | "index" | "control";

export interface BotDef {
  token: string;
  owner: string;
  use: BotUse;
  /** User-Agent for bot_views; null for control tokens, which never fetch. */
  ua: string | null;
}

const generic = (token: string) => `Mozilla/5.0 (compatible; ${token}/1.0)`;

/** Robots.txt product tokens published by each operator. */
export const AI_BOTS: BotDef[] = [
  { token: "GPTBot", owner: "OpenAI", use: "training", ua: generic("GPTBot") },
  { token: "OAI-SearchBot", owner: "OpenAI", use: "search", ua: generic("OAI-SearchBot") },
  { token: "ChatGPT-User", owner: "OpenAI", use: "user-fetch", ua: generic("ChatGPT-User") },
  { token: "ClaudeBot", owner: "Anthropic", use: "training", ua: generic("ClaudeBot") },
  { token: "Claude-SearchBot", owner: "Anthropic", use: "search", ua: generic("Claude-SearchBot") },
  { token: "Claude-User", owner: "Anthropic", use: "user-fetch", ua: generic("Claude-User") },
  { token: "PerplexityBot", owner: "Perplexity", use: "search", ua: generic("PerplexityBot") },
  { token: "Perplexity-User", owner: "Perplexity", use: "user-fetch", ua: generic("Perplexity-User") },
  { token: "Google-Extended", owner: "Google", use: "control", ua: null },
  { token: "Applebot-Extended", owner: "Apple", use: "control", ua: null },
  { token: "Meta-ExternalAgent", owner: "Meta", use: "training", ua: generic("meta-externalagent") },
  { token: "CCBot", owner: "Common Crawl", use: "training", ua: generic("CCBot") },
  { token: "Bytespider", owner: "ByteDance", use: "training", ua: generic("Bytespider") },
  { token: "Amazonbot", owner: "Amazon", use: "training", ua: generic("Amazonbot") },
];

/** Search engine crawlers whose index AI answers also draw on. */
export const SEARCH_BOTS: BotDef[] = [
  { token: "Googlebot", owner: "Google", use: "index", ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" },
  { token: "Bingbot", owner: "Microsoft", use: "index", ua: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)" },
  { token: "Applebot", owner: "Apple", use: "index", ua: generic("Applebot") },
];

/** Bots that fetch og:image / twitter:image to draw link previews. */
export const SOCIAL_BOTS = ["Twitterbot", "facebookexternalhit", "LinkedInBot"];

export const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const USE_LABEL: Record<BotUse, string> = {
  training: "collects pages to train models",
  search: "indexes pages for AI search answers",
  "user-fetch": "fetches a page when a user asks about it",
  index: "search index that AI answers also draw on",
  control: "not a crawler: robots.txt token that controls use for AI training",
};

function startOf(result: CrawlResult): string {
  return result.config.startUrl || result.config.urls[0] || result.records[0]?.url || "";
}

/** Where the start URL lands after its redirects, through the crawled records (at most 10 hops). */
export function landingOf(result: CrawlResult): string {
  const start = startOf(result);
  const byUrl = new Map(result.records.map((x) => [x.url, x] as const));
  let rec = result.records.find((x) => x.discoveredBy === "start") ?? byUrl.get(start);
  for (let hops = 0; rec?.redirectUrl && hops < 10; hops++) {
    const next = byUrl.get(rec.redirectUrl);
    if (!next) return rec.redirectUrl;
    rec = next;
  }
  return rec?.url ?? start;
}

/** robots.txt that did not answer, or answered 429 or 5xx: RFC 9309 and Google then assume everything is disallowed. */
const unavailable = (status: number) => status === 0 || status === 429 || status >= 500;

/** Parsed robots.txt per crawl and origin: parsed once, not once per image or page checked. */
const parsedRobots = new WeakMap<CrawlResult, Map<string, Robots | null>>();

function robotsOf(result: CrawlResult, url: string): Robots | null {
  let origin: string;
  try { origin = new URL(url).origin; } catch { return null; }
  let cache = parsedRobots.get(result);
  if (!cache) { cache = new Map(); parsedRobots.set(result, cache); }
  if (cache.has(origin)) return cache.get(origin)!;
  const r = result.robots[origin];
  // Not fetched yet (a report asked for during the crawl): do not remember that.
  if (!r) return null;
  const parsed = r.status === 0 ? null : parseRobots(r.raw, r.status);
  cache.set(origin, parsed);
  return parsed;
}

/** Internal HTML pages, plus URLs blocked by robots.txt that a hyperlink, canonical, hreflang or sitemap points at (not blocked images or scripts). */
function pagesOf(result: CrawlResult): UrlRecord[] {
  const linkedAsPage = new Set<number>();
  for (const e of result.edges) if (e.type === "hyperlink" || e.type === "canonical" || e.type === "hreflang" || e.type === "redirect") linkedAsPage.add(e.to);
  return result.records.filter((r) => r.internal && !r.custom.notCrawled && (r.category === "html" || (r.blockedByRobots && (linkedAsPage.has(r.id) || r.sitemaps.length > 0 || r.discoveredBy === "start"))));
}

export interface BotAccess {
  token: string;
  owner: string;
  use: BotUse;
  what: string;
  /** robots.txt group that applies: a named agent, "*", or null when robots.txt has no rule for it. */
  group: string | null;
  /** null when robots.txt could not be read. */
  homeAllowed: boolean | null;
  homeRule: string | null;
  pagesChecked: number;
  pagesBlocked: number;
  sampleBlocked: { url: string; rule: string | null }[];
  /** unknown: robots.txt did not answer, or answered 429 or a server error. */
  verdict: "allowed" | "partly-blocked" | "blocked" | "unknown";
}

function access(bot: BotDef, robots: Robots | null, start: string, pages: UrlRecord[], robotsFor: (url: string) => Robots | null, robotsDown: boolean): BotAccess {
  if (robotsDown) {
    return {
      token: bot.token, owner: bot.owner, use: bot.use, what: USE_LABEL[bot.use], group: null,
      homeAllowed: null, homeRule: null, pagesChecked: pages.length, pagesBlocked: 0, sampleBlocked: [], verdict: "unknown",
    };
  }
  const home = isAllowed(robots, start, bot.token);
  const blocked: { url: string; rule: string | null }[] = [];
  for (const p of pages) {
    // Each page under its own host's robots.txt (a site on two hosts has two files).
    const v = isAllowed(robotsFor(p.url) ?? robots, p.url, bot.token);
    if (!v.allowed) blocked.push({ url: p.url, rule: v.rule });
  }
  const verdict = !home.allowed || (pages.length > 0 && blocked.length === pages.length) ? "blocked" : blocked.length ? "partly-blocked" : "allowed";
  return {
    token: bot.token, owner: bot.owner, use: bot.use, what: USE_LABEL[bot.use], group: governingAgent(robots, bot.token),
    homeAllowed: home.allowed, homeRule: home.rule, pagesChecked: pages.length, pagesBlocked: blocked.length,
    sampleBlocked: blocked.slice(0, 3), verdict,
  };
}

export interface SocialImageAccess {
  bot: string;
  imagesChecked: number;
  imagesBlocked: number;
  pagesAffected: number;
  sample: { page: string; image: string; rule: string | null }[];
}

/** og:image / twitter:image URLs that a preview bot may not fetch under the image host's robots.txt. */
function socialAccess(result: CrawlResult): SocialImageAccess[] {
  const recs = result.records;
  const pairs: { page: string; image: string }[] = [];
  const seen = new Set<string>();
  for (const e of result.edges) {
    if (e.type !== "og-image" && e.type !== "twitter-image") continue;
    const from = recs[e.from];
    if (!from?.internal) continue;
    const key = `${e.from}|${e.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ page: from.url, image: recs[e.to].url });
  }
  return SOCIAL_BOTS.map((bot) => {
    const images = new Map<string, string | null>();
    const pages = new Set<string>();
    const sample: SocialImageAccess["sample"] = [];
    let checked = 0;
    const checkedImages = new Set<string>();
    for (const p of pairs) {
      const robots = robotsOf(result, p.image);
      if (!robots) continue; // image host's robots.txt not fetched (external host): not checked
      if (!checkedImages.has(p.image)) { checkedImages.add(p.image); checked++; }
      const v = isAllowed(robots, p.image, bot);
      if (v.allowed) continue;
      images.set(p.image, v.rule);
      pages.add(p.page);
      if (sample.length < 3) sample.push({ ...p, rule: v.rule });
    }
    return { bot, imagesChecked: checked, imagesBlocked: images.size, pagesAffected: pages.size, sample };
  });
}

export interface AiReadiness {
  site: string;
  robotsTxt: { url: string; status: number | null; note: string };
  aiBots: BotAccess[];
  searchBots: BotAccess[];
  socialPreviews: SocialImageAccess[];
  jsShellPages: { count: number; sample: string[] };
  challengePages: { count: number; vendors: Record<string, number>; sample: string[] };
  siteChecks: SiteChecks | null;
  findings: string[];
  caveats: string[];
}

/** Everything derivable from a finished crawl, without new requests. */
export function aiReadiness(result: CrawlResult): AiReadiness {
  const start = startOf(result);
  // The home verdict and the robots.txt shown are those of the host the start URL lands on (example.com that
  // redirects to www.example.com is judged by www's robots.txt); the start host's file is the fallback.
  const landing = landingOf(result);
  const originOf2 = (u: string) => { try { return new URL(u).origin; } catch { return ""; } };
  const origin = result.robots[originOf2(landing)] ? originOf2(landing) : originOf2(start);
  const home = result.robots[originOf2(landing)] ? landing : start;
  const raw = result.robots[origin];
  const robots = robotsOf(result, home);
  const robotsDown = !!raw && unavailable(raw.status);
  const pages = pagesOf(result);
  const forUrl = (u: string) => robotsOf(result, u);
  const aiBots = AI_BOTS.map((b) => access(b, robots, home, pages, forUrl, robotsDown));
  const searchBots = SEARCH_BOTS.map((b) => access(b, robots, home, pages, forUrl, robotsDown));
  const socialPreviews = socialAccess(result);
  const shells = pages.filter((r) => r.page?.jsShell);
  const challenged = result.records.filter((r) => r.internal && typeof r.custom.challenge === "string");
  const vendors: Record<string, number> = {};
  for (const r of challenged) vendors[String(r.custom.challenge)] = (vendors[String(r.custom.challenge)] ?? 0) + 1;

  const via = raw?.redirectedTo ? ` (after redirecting to ${raw.redirectedTo})` : "";
  const robotsNote = !raw ? "robots.txt was not requested (robots.txt was ignored for this crawl)."
    : raw.status === 0 ? "robots.txt did not answer: RFC 9309 and Google then treat the whole site as disallowed, so every bot verdict is unknown."
    : unavailable(raw.status) ? `robots.txt answered ${raw.status}${via}: RFC 9309 and Google treat that as \"disallow everything\" until it recovers, so every bot verdict is unknown.`
    : raw.status >= 400 ? `robots.txt answered ${raw.status}${via}: no rules, everything allowed.`
    : raw.status >= 300 ? `robots.txt still redirects after five hops${via}: treated as no rules.`
    : `robots.txt found and read${via}.`;

  const findings: string[] = [];
  const checks = result.siteChecks ?? null;
  if (robotsDown) findings.push(`robots.txt could not be read (${raw!.status ? `status ${raw!.status}` : "no answer"}): crawlers that follow RFC 9309, Google included, treat the whole site as disallowed until it answers again.`);
  const startRec = result.records.find((r) => r.url === start || r.discoveredBy === "start");
  if (startRec && typeof startRec.custom.challenge === "string") findings.push(`The start page is a ${startRec.custom.challenge} bot check, not the site: this audit describes the check page. Allow the crawler in the firewall and crawl again.`);
  if (challenged.length) findings.push(`${challenged.length} URL(s) answered with a bot check page (${Object.entries(vendors).map(([v, n]) => `${v} ${n}`).join(", ")}).`);
  for (const b of aiBots.filter((x) => x.use !== "control" && x.verdict === "blocked")) findings.push(`${b.token} (${b.owner}, ${b.what}) is blocked by robots.txt${b.homeRule ? ` (${b.homeRule})` : ""}.`);
  for (const b of aiBots.filter((x) => x.use === "control" && x.verdict === "blocked")) findings.push(`${b.token} is disallowed: ${b.owner} is asked not to use the pages for AI training. Crawling and search are not affected by this token.`);
  for (const b of [...aiBots, ...searchBots].filter((x) => x.use !== "control" && x.verdict === "partly-blocked")) findings.push(`${b.token} is blocked on ${b.pagesBlocked} of ${b.pagesChecked} crawled pages.`);
  for (const b of searchBots.filter((x) => x.verdict === "blocked")) findings.push(`${b.token} is blocked by robots.txt: the site cannot appear in ${b.owner}'s search or the AI answers built on it.`);
  for (const s of socialPreviews.filter((x) => x.imagesBlocked)) findings.push(`${s.bot} may not fetch ${s.imagesBlocked} share image(s) used on ${s.pagesAffected} page(s) (${s.sample[0]?.rule ?? "robots.txt"}): link previews on that network can show no image.`);
  if (shells.length) findings.push(`${shells.length} page(s) are an empty shell without JavaScript; crawlers that do not run JavaScript, which include most AI crawlers, see no content there.`);
  if (checks) findings.push(...checks.findings);

  return {
    site: start,
    robotsTxt: { url: origin ? `${origin}/robots.txt` : "", status: raw ? raw.status : null, note: robotsNote },
    aiBots, searchBots, socialPreviews,
    jsShellPages: { count: shells.length, sample: shells.slice(0, 5).map((r) => r.url) },
    challengePages: { count: challenged.length, vendors, sample: challenged.slice(0, 5).map((r) => r.url) },
    siteChecks: checks,
    findings,
    caveats: [
      "robots.txt rules are what the site publishes; whether each operator honours them, and how its user-triggered fetchers treat them, is its own policy.",
      "Pages are judged from the HTML as served, without running JavaScript, which is what most AI crawlers receive. A page that fills only part of its content in the browser is not detected.",
      `Only the ${pages.length} pages reached in this crawl were checked.`,
    ],
  };
}

// ───────────────────────── checks that make requests ─────────────────────────

export interface ProbeResult { url: string; status: number; location: string | null; error: string | null }

export interface SiteChecks {
  llmsTxt: { url: string; status: number; present: boolean; contentType: string; bytes: number; startsWithH1: boolean; links: number; note: string };
  soft404Probe: ProbeResult & { verdict: "ok" | "soft-404" | "redirects" | "error"; note: string };
  hostVariants: (ProbeResult & { verdict: "ok" | "temporary-redirect" | "duplicate-host" | "other-page" | "wrong-target" | "unreachable" | "error"; note: string })[];
  findings: string[];
}

interface ProbeOpts {
  userAgent: string;
  timeoutMs: number;
  /** Absolute time (ms since the epoch) after which no probe starts. */
  deadline?: number;
  /** Title of the landing page, to tell a copy of the site from a parked page on a host variant. */
  landingTitle?: string;
}

async function probe(fetcher: Fetcher, url: string, o: ProbeOpts, readBody = false, maxBodyBytes = 512 * 1024): Promise<{ res: FetchResponse | null; error: string | null }> {
  // Past the deadline no probe starts, and one that starts gets only the time left.
  const left = o.deadline ? o.deadline - Date.now() - 100 : Infinity;
  if (left < 1000) return { res: null, error: "not requested: out of time" };
  try {
    const res = await fetcher({ url, method: "GET", timeoutMs: Math.min(o.timeoutMs, left), readBody, maxBodyBytes, headers: { "user-agent": o.userAgent, accept: "text/html,text/plain,*/*;q=0.8", "accept-encoding": "gzip, deflate" } });
    return { res, error: null };
  } catch (e) {
    return { res: null, error: e instanceof FetchFailure ? `${e.kind}: ${e.message}` : String(e) };
  }
}

const header = (res: FetchResponse | null, name: string) => res?.headers.find(([k]) => k === name)?.[1] ?? null;

const originOf = (u: string | null) => { try { return u ? new URL(u).origin : ""; } catch { return ""; } };
const hostOf = (u: string | null) => { try { return u ? new URL(u).hostname : ""; } catch { return ""; } };

/** Titles compared without case, entities, punctuation or spacing, which two parsers can treat differently. */
const looseTitle = (t: string) => t.toLowerCase().replace(/&[#a-z0-9]+;/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function resolveLoc(loc: string | null, base: string): string | null {
  if (!loc) return null;
  try { return new URL(loc, base).toString(); } catch { return loc; }
}

/**
 * Five small requests after a crawl: /llms.txt, one URL that cannot exist (soft 404), and the http and
 * www/bare variants of the start URL's host.
 */
export async function siteProbes(fetcher: Fetcher, startUrl: string, o: ProbeOpts): Promise<SiteChecks> {
  const start = new URL(startUrl);
  const origin = start.origin;
  const findings: string[] = [];

  // llms.txt
  // Redirects are followed (up to five, each through the fetcher and its guard): a file moved to a docs host counts.
  let llmsUrl = `${origin}/llms.txt`;
  let llms = await probe(fetcher, llmsUrl, o, true);
  for (let hops = 0; hops < 5 && llms.res && llms.res.status >= 300 && llms.res.status < 400; hops++) {
    const next = resolveLoc(header(llms.res, "location"), llmsUrl);
    if (!next || next === llmsUrl) break;
    llmsUrl = next;
    llms = await probe(fetcher, llmsUrl, o, true);
  }
  const llmsText = llms.res?.body && llms.res.status === 200 ? decodeBody(llms.res.body, header(llms.res, "content-type") ?? "") : "";
  const ct = header(llms.res, "content-type") ?? "";
  const looksHtml = /text\/html/i.test(ct) || /^\s*<(?:!doctype|html)/i.test(llmsText);
  const present = llms.res?.status === 200 && !looksHtml && llmsText.trim().length > 0;
  const startsWithH1 = /^\s*#\s+\S/.test(llmsText);
  const links = present ? (llmsText.match(/\[[^\]]+\]\([^)]+\)/g) ?? []).length : 0;
  const llmsNote = !llms.res ? `No answer (${llms.error}).`
    : llms.res.status === 200 && looksHtml ? "Answers 200 with an HTML page, not a text file: the server serves a page for unknown paths."
    : present ? (startsWithH1 ? `Present: starts with a # title and lists ${links} Markdown link(s).` : "Present, but it does not start with a # title as the llms.txt proposal describes.")
    : `Not present (${llms.res.status}).`;
  if (llms.res?.status === 200 && looksHtml) findings.push("/llms.txt answers 200 with an HTML page instead of a text file.");

  // Soft 404 probe
  const token = Math.random().toString(36).slice(2, 10);
  const missingUrl = `${origin}/pengu-spider-check-${token}`;
  // A redirect that keeps the made-up path (http to https, another host, a trailing slash, a locale prefix such as
  // /en/) is followed: what counts is what the missing URL ends on, not the hop to the main host.
  let probed = missingUrl;
  let miss = await probe(fetcher, probed, o);
  for (let hops = 0; hops < 3 && miss.res && miss.res.status >= 300 && miss.res.status < 400; hops++) {
    const next = resolveLoc(header(miss.res, "location"), probed);
    if (!next || next === probed || !next.includes(token)) break;
    probed = next;
    miss = await probe(fetcher, probed, o);
  }
  const missLoc = resolveLoc(header(miss.res, "location"), probed);
  const soft404 = !miss.res
    ? { url: probed, status: 0, location: null, error: miss.error, verdict: "error" as const, note: `No answer for a URL that should not exist (${miss.error}).` }
    : miss.res.status === 404 || miss.res.status === 410
      ? { url: probed, status: miss.res.status, location: null, error: null, verdict: "ok" as const, note: `URLs that do not exist answer ${miss.res.status}.` }
      : miss.res.status >= 300 && miss.res.status < 400
        ? { url: probed, status: miss.res.status, location: missLoc, error: null, verdict: "redirects" as const, note: `URLs that do not exist redirect to ${missLoc}; search engines usually treat that as a soft 404.` }
        : miss.res.status >= 200 && miss.res.status < 300
          ? { url: probed, status: miss.res.status, location: null, error: null, verdict: "soft-404" as const, note: `URLs that do not exist answer ${miss.res.status}: every mistyped or deleted URL looks like a real page.` }
          : { url: probed, status: miss.res.status, location: null, error: null, verdict: "ok" as const, note: `URLs that do not exist answer ${miss.res.status}.` };
  if (soft404.verdict === "soft-404") findings.push(`A URL that cannot exist answers ${soft404.status} instead of 404 (soft 404).`);
  if (soft404.verdict === "redirects") findings.push(`A URL that cannot exist redirects (${soft404.status}) to ${soft404.location} instead of answering 404.`);

  // Host variants
  const host = start.hostname;
  const isIp = /^\d+\.\d+\.\d+\.\d+$|:/.test(host);
  const variants: string[] = [];
  if (start.protocol === "https:") variants.push(`http://${start.host}/`);
  if (!isIp && host.split(".").length >= 2) {
    const twin = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
    variants.push(`${start.protocol}//${twin}/`);
  }
  const canonicalOrigin = origin;
  const hostVariants: SiteChecks["hostVariants"] = [];
  for (const v of variants) {
    const r = await probe(fetcher, v, o, true, 64 * 1024);
    const loc = resolveLoc(header(r.res, "location"), v);
    let verdict: SiteChecks["hostVariants"][number]["verdict"];
    let note: string;
    if (!r.res) {
      const dns = r.error?.startsWith("dns");
      verdict = dns ? "unreachable" : "error";
      note = dns ? "Does not resolve: nobody can reach this variant, which is fine." : `No answer (${r.error}).`;
    } else if (r.res.status >= 300 && r.res.status < 400) {
      const temporary = r.res.status === 302 || r.res.status === 303 || r.res.status === 307;
      const toOrigin = originOf(loc);
      const sameHostHop = toOrigin !== "" && toOrigin !== canonicalOrigin && hostOf(loc) === hostOf(v);
      if (toOrigin === canonicalOrigin) {
        verdict = temporary ? "temporary-redirect" : "ok";
        note = temporary ? `Redirects with a temporary ${r.res.status} to ${loc}; a permanent 301 or 308 passes signals to the main host.` : `Redirects permanently (${r.res.status}) to ${loc}.`;
      } else if (sameHostHop) {
        verdict = temporary ? "temporary-redirect" : "ok";
        note = `Redirects (${r.res.status}) to ${loc}, which must redirect again to reach ${canonicalOrigin}: a chain of two hops.`;
      } else {
        verdict = "wrong-target";
        note = `Redirects (${r.res.status}) to ${loc}, not to ${canonicalOrigin}.`;
      }
    } else if (r.res.status >= 200 && r.res.status < 300) {
      const title = r.res.body ? quickText(decodeBody(r.res.body, header(r.res, "content-type") ?? "")).title : "";
      if (o.landingTitle && looseTitle(title) !== looseTitle(o.landingTitle)) {
        verdict = "other-page";
        note = `Answers ${r.res.status} with another page (title ${title ? `"${title}"` : "empty"}), not the site: a parked or default page, so visitors who type this host do not reach the site.`;
      } else {
        verdict = "duplicate-host"; note = `Answers ${r.res.status} without redirecting: the same site is reachable on two hosts.`;
      }
    } else {
      verdict = "ok"; note = `Answers ${r.res.status}.`;
    }
    hostVariants.push({ url: v, status: r.res?.status ?? 0, location: loc, error: r.error, verdict, note });
    if (verdict === "duplicate-host" || verdict === "other-page" || verdict === "temporary-redirect" || verdict === "wrong-target") findings.push(`${v}: ${note}`);
  }

  return {
    llmsTxt: { url: llmsUrl, status: llms.res?.status ?? 0, present, contentType: ct, bytes: llms.res?.body?.length ?? 0, startsWithH1, links, note: llmsNote },
    soft404Probe: soft404,
    hostVariants,
    findings,
  };
}

export interface BotView {
  agent: string;
  status: number;
  error: string | null;
  bytes: number;
  title: string;
  words: number;
  challenge: string | null;
  jsShell: boolean;
  location: string | null;
}

export interface BotViewsResult {
  urls: { url: string; views: BotView[]; differences: string[] }[];
  findings: string[];
  caveats: string[];
  requests: number;
  /** Agents not requested because the deadline passed. */
  skipped: string[];
  /** Agents answered 401, 403, a server error other than 503, or a bot check, while a browser got a page. */
  blocked: string[];
  /** Agents answered 429 or 503 twice while a browser got a page: a rate limit, inconclusive. */
  rateLimited: string[];
  /** URLs where the browser user agent itself got no normal page, so nothing could be compared. */
  inconclusive: string[];
  /** Agents that got no answer at all (asked twice when time allowed) while a browser got one. */
  noAnswer: string[];
  /** Agents served another status, much less text or another title. */
  different: string[];
}

function quickText(html: string): { title: string; words: number } {
  const title = (/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim()
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n))).replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const body = html.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ");
  return { title, words: body.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length };
}

/**
 * Requests each URL as a browser and as each bot user agent, and reports where the answers differ:
 * blocks, bot checks, other content. Sequential, with a pause, so a small site is not flooded.
 */
export async function botViews(fetcher: Fetcher, urls: string[], o: { timeoutMs: number; agents?: string[]; delayMs?: number; deadline?: number; maxBodyBytes?: number }): Promise<BotViewsResult> {
  const bots = [...AI_BOTS, ...SEARCH_BOTS].filter((b) => b.ua && (!o.agents?.length || o.agents.some((a) => a.toLowerCase() === b.token.toLowerCase())));
  const agents: { name: string; ua: string }[] = [{ name: "Browser", ua: BROWSER_UA }, ...bots.map((b) => ({ name: b.token, ua: b.ua as string }))];
  const out: BotViewsResult["urls"] = [];
  const findings: string[] = [];
  let requests = 0;
  const skipped = new Set<string>();
  const retried = new Set<string>();
  const blockedAgents = new Set<string>();
  const silentAgents = new Set<string>();
  const otherAgents = new Set<string>();
  const limitedAgents = new Set<string>();
  const inconclusive: string[] = [];
  for (const url of urls) {
    const views: BotView[] = [];
    const view = async (a: { name: string; ua: string }): Promise<BotView> => {
      if (requests && (o.delayMs ?? 300) > 0) await new Promise((r) => setTimeout(r, o.delayMs ?? 300));
      requests++;
      // Every agent reads the same number of bytes, so a cap keeps the comparison fair.
      // The very first request (the browser baseline) is never cut short; the others get the time left, at least 1 s.
      const left = o.deadline === undefined ? Infinity : o.deadline - Date.now();
      const timeoutMs = requests > 1 ? Math.max(1000, Math.min(o.timeoutMs, left)) : o.timeoutMs;
      const r = await probe(fetcher, url, { userAgent: a.ua, timeoutMs }, true, o.maxBodyBytes);
      const html = r.res?.body ? decodeBody(r.res.body, header(r.res, "content-type") ?? "") : "";
      const t = quickText(html);
      return {
        agent: a.name, status: r.res?.status ?? 0, error: r.error, bytes: r.res?.body?.length ?? 0, title: t.title, words: t.words,
        challenge: r.res ? detectChallenge(r.res.headers, html) : null, jsShell: detectJsShell(html, t.words),
        location: resolveLoc(header(r.res, "location"), url),
      };
    };
    const timeLeft = () => o.deadline === undefined || Date.now() < o.deadline;
    for (const a of agents) {
      // Past the deadline no new request starts; the browser view of a URL always runs, so there is a baseline.
      if (views.length > 0 && !timeLeft()) { skipped.add(a.name); continue; }
      views.push(await view(a));
    }
    // No answer, a rate limit (429) or a server error is asked once more after a pause: one slow or busy answer is
    // not a block.
    const retryable = (v: BotView) => !v.challenge && (v.status === 0 || v.status === 429 || v.status >= 500);
    for (let i = 0; i < views.length; i++) {
      if (!retryable(views[i]) || !timeLeft()) continue;
      if (views[i].status === 429 || views[i].status === 503) await new Promise((r) => setTimeout(r, 2000));
      const again = await view(agents.find((a) => a.name === views[i].agent)!);
      views[i] = !retryable(again) ? again : { ...again, error: views[i].error && again.error ? `${views[i].error}; again: ${again.error}` : again.error };
      retried.add(views[i].agent);
    }
    const base = views[0];
    const diffs: string[] = [];
    const baseOk = base.status >= 200 && base.status < 400 && !base.challenge;
    if (!baseOk) inconclusive.push(url);
    for (const v of views.slice(1)) {
      const limited = !v.challenge && (v.status === 429 || v.status === 503);
      const blocked = !limited && (v.status === 401 || v.status === 403 || v.status >= 500 || !!v.challenge);
      if (baseOk && limited) { limitedAgents.add(v.agent); diffs.push(`${v.agent}: answers ${v.status} (rate limit or overload) while a browser got ${base.status}: inconclusive.`); }
      else if (baseOk && blocked) { blockedAgents.add(v.agent); diffs.push(`${v.agent}: ${v.challenge ? `${v.challenge} bot check` : `answers ${v.status}`} while a browser gets ${base.status}.`); }
      else if (baseOk && v.status === 0) { silentAgents.add(v.agent); diffs.push(`${v.agent}: no answer (${v.error}) while a browser gets ${base.status}.`); }
      else if (!baseOk) continue;
      else if (base.status !== v.status) { otherAgents.add(v.agent); diffs.push(`${v.agent}: status ${v.status}, browser ${base.status}.`); }
      else if (base.words > 50 && v.words < base.words * 0.5) { otherAgents.add(v.agent); diffs.push(`${v.agent}: ${v.words} words, browser ${base.words}: the bot gets much less text.`); }
      else if (base.title && v.title && base.title !== v.title) { otherAgents.add(v.agent); diffs.push(`${v.agent}: title "${v.title}", browser "${base.title}".`); }
    }
    if (base.challenge) diffs.unshift(`Even the browser user agent gets a ${base.challenge} bot check: the bot views cannot be compared.`);
    else if (!baseOk) diffs.unshift(`The browser user agent gets ${base.status ? `status ${base.status}` : `no answer (${base.error})`}: the bot views cannot be compared.`);
    // Rate limits seen: ask as a browser once more, to tell a limit on everyone from one on bots.
    if (baseOk && limitedAgents.size && timeLeft()) {
      const again = await view(agents[0]);
      if (again.status === 429 || again.status === 503) diffs.push(`The browser user agent, asked again at the end, got ${again.status} too: the server limits repeated requests from one address, whoever sends them.`);
    }
    out.push({ url, views, differences: diffs });
  }
  if (inconclusive.length) findings.push(`Bot views inconclusive: the browser user agent itself got no normal page (${out.filter((u) => inconclusive.includes(u.url)).map((u) => u.differences[0]).join(" ")}). A firewall may block requests from data centres; this says nothing about the real bots.`);
  if (blockedAgents.size) findings.push(`Blocked or challenged by the server (not robots.txt): ${[...blockedAgents].join(", ")}.`);
  if (silentAgents.size) findings.push(`No answer${[...silentAgents].some((a) => retried.has(a)) ? ", twice," : ""} for ${[...silentAgents].join(", ")} while a browser got one: a slow server or a block that drops the connection; check the firewall or CDN logs.`);
  if (limitedAgents.size) findings.push(`Rate-limited (429 or 503) for ${[...limitedAgents].join(", ")} after several requests in a row: inconclusive, not a block.`);
  if (otherAgents.size) findings.push(`Served something different from what a browser gets: ${[...otherAgents].join(", ")} (see differences).`);
  if (!inconclusive.length && !blockedAgents.size && !silentAgents.size && !limitedAgents.size && !otherAgents.size) findings.push(`Every bot user agent${skipped.size ? " tested" : ""} got the same answer as a browser on the sampled URLs.`);
  if (skipped.size) findings.push(`Not tested, out of time: ${[...skipped].join(", ")}.`);
  return {
    urls: out,
    findings,
    caveats: [
      "Requests come from this machine with each bot's user agent, not from the bot's own network. Firewalls that verify bots by IP block these imitations even when the real bot gets through, so a block here is a lead to check in the firewall, not proof that the real bot is blocked.",
      "User agents are short strings that contain each bot's token, which is what firewalls match on; they are not byte-for-byte copies of the real ones.",
    ],
    requests,
    skipped: [...skipped],
    blocked: [...blockedAgents],
    rateLimited: [...limitedAgents],
    inconclusive,
    noAnswer: [...silentAgents],
    different: [...otherAgents],
  };
}
