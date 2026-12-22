/**
 * TLS report of a host: the certificate, its chain, the protocol negotiated and whether
 * deprecated protocols are still accepted. The handshake itself needs a TLS socket, so it
 * lives in the runtime layer (node/tls.ts); this file holds the shape and the findings,
 * which are plain logic and run anywhere.
 */

/** "accepted" or "refused" by the server; "not tested" when this client could not offer the protocol. */
export type LegacyVerdict = "accepted" | "refused" | "not tested";

export interface TlsCertificate {
  subject: string;
  altNames: string[];
  issuer: string;
  validFrom: string;
  validTo: string;
  daysLeft: number;
  keyType: string;
  keyBits: number | null;
  signatureAlgorithm: string;
  serialNumber: string;
  fingerprint256: string;
}

export interface TlsChainLink {
  subject: string;
  issuer: string;
  validTo: string;
  signatureAlgorithm: string;
  selfSigned: boolean;
}

export interface TlsFinding {
  level: "error" | "warning" | "notice";
  code: string;
  text: string;
}

export interface TlsReport {
  host: string;
  port: number;
  checkedAt: string;
  /** Set when no TLS connection could be made at all. */
  error: string | null;
  protocol: string | null;
  cipher: string | null;
  /** Protocol chosen through ALPN: "h2" means the server offers HTTP/2. */
  alpn: string | null;
  /** The chain verifies against the client's CA store (Mozilla's, bundled with Node). */
  trusted: boolean | null;
  trustError: string | null;
  hostnameMatch: boolean | null;
  certificate: TlsCertificate | null;
  /** Leaf first, as the server sent it, completed from the CA store where the client could. */
  chain: TlsChainLink[];
  legacyProtocols: { "TLSv1": LegacyVerdict; "TLSv1.1": LegacyVerdict };
  findings: TlsFinding[];
}

const TRUST_ERRORS: Record<string, string> = {
  CERT_HAS_EXPIRED: "the certificate has expired",
  CERT_NOT_YET_VALID: "the certificate is not valid yet",
  DEPTH_ZERO_SELF_SIGNED_CERT: "the certificate is self-signed",
  SELF_SIGNED_CERT_IN_CHAIN: "the chain ends in a self-signed certificate that is not a trusted root",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "the server does not send the intermediate certificate. Browsers often fetch it themselves; many bots, API clients and older devices do not and fail",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "the issuer is not in the trusted store, or the server does not send the intermediate certificate",
  UNABLE_TO_GET_ISSUER_CERT: "the issuer certificate could not be found",
  CERT_REVOKED: "the certificate is revoked",
};

/** Explains a TLS verification code in plain words. */
export function explainTrustError(code: string): string {
  return TRUST_ERRORS[code] ?? code;
}

const WEAK_SIGNATURE = /md5|sha1(?!\d)|sha-1/i;

/** Findings for a report, worst first. Thresholds: expiry within 14 days is an error, within 30 a warning. */
export function tlsFindings(r: Omit<TlsReport, "findings">): TlsFinding[] {
  const out: TlsFinding[] = [];
  const accepted = (["TLSv1", "TLSv1.1"] as const).filter((v) => r.legacyProtocols[v] === "accepted");
  const names = accepted.map((v) => (v === "TLSv1" ? "TLS 1.0" : "TLS 1.1")).join(" and ");
  if (r.error) {
    if (accepted.length) out.push({ level: "error", code: "legacy_only", text: `${r.host}:${r.port} speaks only ${names}; browsers and most clients refuse anything older than TLS 1.2.` });
    else out.push({ level: "error", code: "no_tls", text: `No TLS connection to ${r.host}:${r.port}: ${r.error}.` });
    return out;
  }
  const c = r.certificate;
  if (c) {
    if (c.daysLeft < 0) out.push({ level: "error", code: "expired", text: `The certificate expired on ${c.validTo}.` });
    else if (c.daysLeft < 14) out.push({ level: "error", code: "expires_soon", text: `The certificate expires in ${c.daysLeft} days (${c.validTo}).` });
    else if (c.daysLeft < 30) out.push({ level: "warning", code: "expires_soon", text: `The certificate expires in ${c.daysLeft} days (${c.validTo}).` });
  }
  if (r.hostnameMatch === false) out.push({ level: "error", code: "hostname_mismatch", text: `The certificate is not valid for ${r.host}: it covers ${c?.altNames.join(", ") || c?.subject || "other names"}.` });
  // Expiry is reported above; do not repeat it as a trust error.
  if (r.trusted === false && r.trustError !== "CERT_HAS_EXPIRED") out.push({ level: "error", code: "untrusted", text: `The chain is not trusted: ${explainTrustError(r.trustError ?? "unknown error")}.` });
  if (accepted.length) out.push({ level: "warning", code: "legacy_protocols", text: `The server still accepts ${names}, deprecated since 2021 (RFC 8996).` });
  if (c && c.keyType === "rsa" && c.keyBits !== null && c.keyBits < 2048) out.push({ level: "warning", code: "weak_key", text: `The certificate key is RSA ${c.keyBits} bits; 2048 is the minimum CAs issue.` });
  const weak = [c ? { subject: c.subject, signatureAlgorithm: c.signatureAlgorithm, selfSigned: false } : null, ...r.chain.slice(1)]
    .filter((x): x is { subject: string; signatureAlgorithm: string; selfSigned: boolean } => !!x && !x.selfSigned && WEAK_SIGNATURE.test(x.signatureAlgorithm));
  if (weak.length) out.push({ level: "warning", code: "weak_signature", text: `Weak signature algorithm in the chain: ${weak.map((w) => `${w.subject} (${w.signatureAlgorithm})`).join(", ")}.` });
  if (r.protocol && r.protocol !== "TLSv1.3") out.push({ level: "notice", code: "no_tls13", text: `TLS 1.3 was not negotiated (got ${r.protocol}).` });
  if (r.alpn !== null && r.alpn !== "h2") out.push({ level: "notice", code: "no_http2", text: "HTTP/2 is not offered (ALPN chose " + (r.alpn || "nothing") + ")." });
  return out;
}

/** Days from now until an OpenSSL-style date ("Mar  1 20:02:52 2027 GMT"). */
export function daysUntil(date: string, now = Date.now()): number {
  const t = Date.parse(date);
  return Number.isFinite(t) ? Math.floor((t - now) / 86_400_000) : NaN;
}
