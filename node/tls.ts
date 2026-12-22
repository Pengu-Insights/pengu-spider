/**
 * TLS check for Node: one handshake to read the certificate, its chain, the protocol and ALPN,
 * then one handshake each limited to TLS 1.0 and TLS 1.1 to see whether the server still accepts
 * them. Three connections, no HTTP request.
 */
import tls from "node:tls";
import { X509Certificate } from "node:crypto";
import { daysUntil, tlsFindings, type LegacyVerdict, type TlsChainLink, type TlsReport } from "../core/tls.ts";

const dn = (o: Record<string, string | string[]> | undefined): string => {
  if (!o) return "";
  const pick = (k: string) => (Array.isArray(o[k]) ? (o[k] as string[]).join(", ") : (o[k] as string | undefined));
  return pick("CN") ?? pick("O") ?? Object.values(o).flat().join(", ");
};

/** "Let's Encrypt YE2": organisation and common name, as people name an issuer. */
const issuerName = (o: Record<string, string | string[]> | undefined): string => {
  if (!o) return "";
  const org = Array.isArray(o.O) ? o.O.join(", ") : o.O;
  const cn = Array.isArray(o.CN) ? o.CN.join(", ") : o.CN;
  return org && cn && org !== cn ? `${org} ${cn}` : cn ?? org ?? dn(o);
};

function sigAlg(raw: Buffer | undefined): string {
  if (!raw) return "";
  try {
    const x = new X509Certificate(raw) as X509Certificate & { signatureAlgorithm?: string };
    return x.signatureAlgorithm ?? "";
  } catch { return ""; }
}

function keyType(raw: Buffer | undefined): string {
  if (!raw) return "";
  try { return new X509Certificate(raw).publicKey.asymmetricKeyType ?? ""; } catch { return ""; }
}

function connect(host: string, port: number, timeoutMs: number, extra: tls.ConnectionOptions = {}): Promise<{ socket: tls.TLSSocket } | { error: NodeJS.ErrnoException }> {
  return new Promise((resolve) => {
    // Verification is read, not enforced: a broken certificate is what this check reports. The hostname is checked
    // separately so that authorizationError only speaks about the chain.
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false, checkServerIdentity: () => undefined, ALPNProtocols: ["h2", "http/1.1"], ...extra });
    const timer = setTimeout(() => { socket.destroy(); resolve({ error: Object.assign(new Error(`timed out after ${timeoutMs} ms`), { code: "ETIMEDOUT" }) }); }, timeoutMs);
    socket.once("secureConnect", () => { clearTimeout(timer); resolve({ socket }); });
    socket.once("error", (e: NodeJS.ErrnoException) => { clearTimeout(timer); socket.destroy(); resolve({ error: e }); });
  });
}

async function legacy(host: string, port: number, version: "TLSv1" | "TLSv1.1", timeoutMs: number): Promise<LegacyVerdict> {
  // SECLEVEL=0 lets this client offer the old protocols at all; without it OpenSSL 3 refuses to try.
  const r = await connect(host, port, timeoutMs, { minVersion: version, maxVersion: version, ciphers: "DEFAULT@SECLEVEL=0" });
  if ("socket" in r) { r.socket.end(); return r.socket.getProtocol() === version ? "accepted" : "refused"; }
  const code = String(r.error.code ?? r.error.message);
  if (/NO_PROTOCOLS_AVAILABLE|NO_CIPHERS|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i.test(code)) return "not tested";
  return "refused";
}

/** Checks the TLS setup of host:port. Never throws: a failed connection comes back in error and findings. */
export async function checkTls(host: string, opts: { port?: number; timeoutMs?: number } = {}): Promise<TlsReport> {
  const port = opts.port ?? 443;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const base: Omit<TlsReport, "findings"> = {
    host, port, checkedAt: new Date().toISOString(), error: null, protocol: null, cipher: null, alpn: null,
    trusted: null, trustError: null, hostnameMatch: null, certificate: null, chain: [],
    legacyProtocols: { "TLSv1": "not tested", "TLSv1.1": "not tested" },
  };
  const r = await connect(host, port, timeoutMs);
  if ("error" in r) {
    base.error = String(r.error.code ?? r.error.message);
    // A server that speaks only TLS 1.0 or 1.1 fails the modern handshake: say which old protocol it takes.
    if (/UNSUPPORTED_PROTOCOL|PROTOCOL_VERSION|VERSION_TOO_LOW|WRONG_VERSION/i.test(base.error)) {
      base.legacyProtocols = { "TLSv1": await legacy(host, port, "TLSv1", timeoutMs), "TLSv1.1": await legacy(host, port, "TLSv1.1", timeoutMs) };
    }
    return { ...base, findings: tlsFindings(base) };
  }
  const s = r.socket;
  const cert = s.getPeerCertificate(true);
  base.protocol = s.getProtocol();
  base.cipher = s.getCipher()?.name ?? null;
  base.alpn = s.alpnProtocol || "";
  base.trusted = s.authorized;
  base.trustError = s.authorized ? null : String(s.authorizationError ?? "unknown");
  if (cert && cert.raw) {
    base.hostnameMatch = tls.checkServerIdentity(host, cert) === undefined;
    base.certificate = {
      subject: dn(cert.subject as unknown as Record<string, string>),
      altNames: (cert.subjectaltname ?? "").split(/,\s*/).filter((x) => x.startsWith("DNS:")).map((x) => x.slice(4)),
      issuer: issuerName(cert.issuer as unknown as Record<string, string>),
      validFrom: cert.valid_from,
      validTo: cert.valid_to,
      daysLeft: daysUntil(cert.valid_to),
      keyType: keyType(cert.raw),
      keyBits: typeof cert.bits === "number" ? cert.bits : null,
      signatureAlgorithm: sigAlg(cert.raw),
      serialNumber: cert.serialNumber,
      fingerprint256: cert.fingerprint256,
    };
    const chain: TlsChainLink[] = [];
    const seen = new Set<string>();
    let cur: tls.DetailedPeerCertificate | undefined = cert;
    while (cur && cur.raw && !seen.has(cur.fingerprint256) && chain.length < 10) {
      seen.add(cur.fingerprint256);
      const next: tls.DetailedPeerCertificate | undefined = cur.issuerCertificate;
      chain.push({
        subject: dn(cur.subject as unknown as Record<string, string>),
        issuer: issuerName(cur.issuer as unknown as Record<string, string>),
        validTo: cur.valid_to,
        signatureAlgorithm: sigAlg(cur.raw),
        selfSigned: !next || next.fingerprint256 === cur.fingerprint256,
      });
      cur = next;
    }
    base.chain = chain;
  }
  s.end();
  base.legacyProtocols = {
    "TLSv1": await legacy(host, port, "TLSv1", timeoutMs),
    "TLSv1.1": await legacy(host, port, "TLSv1.1", timeoutMs),
  };
  return { ...base, findings: tlsFindings(base) };
}
