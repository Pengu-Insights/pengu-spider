/**
 * DNS report of a site's host: addresses (IPv4, IPv6), CNAME, name servers and CAA, with findings. The lookups run in
 * a runtime adapter (node/dns.ts); this file only holds the types and the judgement, so it stays portable.
 */

export interface DnsReport {
  host: string;
  checkedAt: string;
  /** Set when the host does not resolve at all. */
  error: string | null;
  a: string[];
  aaaa: string[];
  /** False when this network's DNS returns no IPv6 address even for a host known to have one: no AAAA then proves nothing. */
  ipv6Checked: boolean;
  cname: string[];
  /** Name servers of the closest zone that has NS records. */
  ns: { zone: string; servers: string[] } | null;
  /** CAA of the closest name that has CAA records: which certificate authorities may issue for the host. */
  caa: { zone: string; issue: string[]; issuewild: string[] } | null;
  findings: DnsFinding[];
}

export interface DnsFinding {
  level: "error" | "warning" | "notice";
  code: string;
  text: string;
}

/** CAA domain of the certificate authorities seen most often, matched against the TLS issuer's name. */
const CA_DOMAINS: [RegExp, string[]][] = [
  [/let'?s encrypt|isrg/i, ["letsencrypt.org"]],
  [/google trust|gts/i, ["pki.goog"]],
  [/digicert|geotrust|rapidssl|thawte/i, ["digicert.com", "www.digicert.com"]],
  [/sectigo|comodo|zerossl|usertrust/i, ["sectigo.com", "comodoca.com", "usertrust.com"]],
  [/globalsign/i, ["globalsign.com"]],
  [/amazon/i, ["amazon.com", "amazontrust.com", "awstrust.com", "amazonaws.com"]],
  [/microsoft|azure/i, ["microsoft.com"]],
  [/cloudflare/i, ["pki.goog", "letsencrypt.org", "digicert.com", "ssl.com", "comodoca.com"]],
  [/ssl\.com/i, ["ssl.com"]],
  [/entrust/i, ["entrust.net"]],
  [/godaddy|starfield/i, ["godaddy.com", "starfieldtech.com"]],
];

/** Findings for a report; issuer is the TLS certificate's issuer, to check it against CAA. */
export function dnsFindings(r: Omit<DnsReport, "findings">, issuer?: string | null): DnsFinding[] {
  const out: DnsFinding[] = [];
  if (r.error || (!r.a.length && !r.aaaa.length)) {
    out.push({ level: "error", code: "no_address", text: `${r.host} does not resolve to any address${r.error ? ` (${r.error})` : ""}.` });
    return out;
  }
  if (!r.aaaa.length && !r.ipv6Checked) out.push({ level: "notice", code: "ipv6_unknown", text: "IPv6 not checked: the DNS of the network this ran on returns no IPv6 addresses even for www.google.com, so a missing AAAA record proves nothing here." });
  else if (!r.aaaa.length) out.push({ level: "notice", code: "no_ipv6", text: `${r.host} has no IPv6 (AAAA) address. Visitors and crawlers on IPv6-only networks reach it through translation, if at all.` });
  if (r.ns && r.ns.servers.length === 1) out.push({ level: "warning", code: "single_ns", text: `${r.ns.zone} has a single name server; if it fails, the site disappears. Two or more are the norm (RFC 1034).` });
  if (r.caa && issuer) {
    const known = CA_DOMAINS.find(([re]) => re.test(issuer));
    const allowed = r.caa.issue.map((v) => v.split(";")[0].trim().toLowerCase()).filter(Boolean);
    if (known && allowed.length && !allowed.some((d) => known[1].includes(d))) {
      out.push({ level: "warning", code: "caa_mismatch", text: `CAA on ${r.caa.zone} allows ${allowed.join(", ")}, but the current certificate comes from ${issuer}. Its renewal will fail unless CAA lists ${known[1][0]}.` });
    }
  }
  return out;
}
