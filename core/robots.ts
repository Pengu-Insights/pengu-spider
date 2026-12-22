/**
 * robots.txt parsing and matching (RFC 9309, as Google applies it): the group for the most
 * specific matching user-agent wins, then the longest matching rule; on a tie, Allow wins.
 * Supports * and $ in paths. A 4xx robots.txt allows everything; 5xx or no answer is treated
 * as full disallow only when `strict5xx` is set (default: allow, as most desktop crawlers do).
 */

interface Rule {
  allow: boolean;
  path: string;
  re: RegExp;
}

interface Group {
  agents: string[];
  rules: Rule[];
}

export interface Robots {
  status: number;
  groups: Group[];
  sitemaps: string[];
  raw: string;
}

function toRegex(path: string): RegExp {
  let src = "";
  for (let i = 0; i < path.length; i++) {
    const c = path[i];
    if (c === "*") src += ".*";
    else if (c === "$" && i === path.length - 1) src += "$";
    else src += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + src);
}

export function parseRobots(text: string, status = 200): Robots {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") {
      sitemaps.push(value);
      continue;
    }
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      if (key === "disallow" && value === "") continue; // empty Disallow allows everything
      let path = value;
      try { path = decodeURIComponent(value); } catch { /* keep raw */ }
      current.rules.push({ allow: key === "allow", path, re: toRegex(path) });
    }
  }
  return { status, groups, sitemaps, raw: text };
}

/** groupFor results per parsed robots.txt and token: the merge runs once, not once per URL checked. */
const groupCache = new WeakMap<Robots, Map<string, Group | null>>();

function groupFor(robots: Robots, userAgent: string): Group | null {
  const ua = userAgent.toLowerCase();
  let cache = groupCache.get(robots);
  if (!cache) { cache = new Map(); groupCache.set(robots, cache); }
  if (cache.has(ua)) return cache.get(ua)!;
  const g = mergeGroups(robots, ua);
  cache.set(ua, g);
  return g;
}

function mergeGroups(robots: Robots, ua: string): Group | null {
  let best: Group | null = null;
  let bestLen = -1;
  const merged: Group = { agents: [], rules: [] };
  for (const g of robots.groups) {
    for (const a of g.agents) {
      if (a === "*") {
        if (bestLen < 0) { bestLen = 0; best = g; }
      } else if (ua.includes(a) && a.length > bestLen) {
        bestLen = a.length;
        best = g;
      }
    }
  }
  if (!best) return null;
  // Several groups may name the same agent: merge their rules.
  const key = bestLen === 0 ? "*" : best.agents.find((a) => ua.includes(a) && a.length === bestLen) ?? "*";
  for (const g of robots.groups) if (g.agents.includes(key)) merged.rules.push(...g.rules);
  return merged;
}

export interface RobotsVerdict {
  allowed: boolean;
  rule: string | null;
}

export function isAllowed(robots: Robots | null, url: string, userAgentToken: string): RobotsVerdict {
  if (!robots || robots.status >= 400) return { allowed: true, rule: null };
  let path = "/";
  try {
    const u = new URL(url);
    path = decodeURIComponent(u.pathname) + u.search;
  } catch {
    try { const u = new URL(url); path = u.pathname + u.search; } catch { return { allowed: true, rule: null }; }
  }
  if (path === "/robots.txt") return { allowed: true, rule: null };
  const group = groupFor(robots, userAgentToken);
  if (!group) return { allowed: true, rule: null };
  let best: Rule | null = null;
  for (const r of group.rules) {
    if (!r.re.test(path)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow && !best.allow)) best = r;
  }
  if (!best) return { allowed: true, rule: null };
  return { allowed: best.allow, rule: `${best.allow ? "Allow" : "Disallow"}: ${best.path}` };
}

/** The user-agent line of the group that governs this token: a named agent, "*", or null when no group applies. */
export function governingAgent(robots: Robots | null, userAgentToken: string): string | null {
  if (!robots || robots.status >= 400) return null;
  const ua = userAgentToken.toLowerCase();
  let best: string | null = null;
  for (const g of robots.groups) {
    for (const a of g.agents) {
      if (a === "*") { if (best === null) best = "*"; }
      else if (ua.includes(a) && (best === null || best === "*" || a.length > best.length)) best = a;
    }
  }
  return best;
}
