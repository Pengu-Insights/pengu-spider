/** DNS lookups for core/dns.ts with Node's resolver (the system's DNS servers). Never throws. */
import { Resolver } from "node:dns/promises";
import { isIP } from "node:net";
import { dnsFindings, type DnsReport } from "../core/dns.ts";

const parents = (host: string) => {
  const parts = host.split(".");
  const out: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) out.push(parts.slice(i).join("."));
  return out;
};

export async function checkDns(host: string, opts: { issuer?: string | null; timeoutMs?: number } = {}): Promise<DnsReport> {
  const res = new Resolver({ timeout: opts.timeoutMs ?? 5000, tries: 2 });
  const h = host.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  // An IP address or localhost has no DNS to check.
  if (isIP(h) || h === "localhost" || h.endsWith(".localhost")) {
    const v6 = isIP(h) === 6;
    return { host: h, checkedAt: new Date().toISOString(), error: null, a: v6 || !isIP(h) ? [] : [h], aaaa: v6 ? [h] : [], ipv6Checked: true, cname: [], ns: null, caa: null, findings: [{ level: "notice", code: "not_a_domain", text: `${h} is an IP address or localhost: there is no DNS to check.` }] };
  }
  const quiet = async <T>(p: Promise<T>, empty: T): Promise<T> => { try { return await p; } catch { return empty; } };
  let error: string | null = null;
  const [a, aaaa, cname] = await Promise.all([
    res.resolve4(h).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENODATA") error = e.code ?? e.message; return [] as string[]; }),
    quiet(res.resolve6(h), [] as string[]),
    quiet(res.resolveCname(h), [] as string[]),
  ]);
  if (aaaa.length) error = null;
  // Some networks strip AAAA answers. A host that certainly has IPv6 tells whether an empty answer means anything.
  const ipv6Checked = aaaa.length > 0 || (await quiet(res.resolve6("www.google.com"), [] as string[])).length > 0;
  let ns: DnsReport["ns"] = null;
  for (const zone of parents(h)) {
    const servers = await quiet(res.resolveNs(zone), [] as string[]);
    if (servers.length) { ns = { zone, servers: servers.sort() }; break; }
  }
  let caa: DnsReport["caa"] = null;
  for (const zone of parents(h)) {
    const records = await quiet(res.resolveCaa(zone), [] as { critical: number; issue?: string; issuewild?: string }[]);
    if (records.length) {
      caa = { zone, issue: records.flatMap((r) => (r.issue !== undefined ? [r.issue] : [])), issuewild: records.flatMap((r) => (r.issuewild !== undefined ? [r.issuewild] : [])) };
      break;
    }
  }
  const base = { host: h, checkedAt: new Date().toISOString(), error, a: a.sort(), aaaa: aaaa.sort(), ipv6Checked, cname, ns, caa };
  return { ...base, findings: dnsFindings(base, opts.issuer) };
}
