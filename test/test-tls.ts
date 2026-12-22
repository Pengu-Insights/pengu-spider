// Checks the TLS findings offline; with --live also checks real hosts on badssl.com, a public test
// service with one broken setup per host name.
// Usage: node test/test-tls.ts [--live]
import { tlsFindings, daysUntil, type TlsReport } from "../core/tls.ts";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); if (!ok) failed++; };

type Base = Omit<TlsReport, "findings">;
const good: Base = {
  host: "ex.com", port: 443, checkedAt: "", error: null, protocol: "TLSv1.3", cipher: "TLS_AES_256_GCM_SHA384", alpn: "h2",
  trusted: true, trustError: null, hostnameMatch: true,
  certificate: { subject: "ex.com", altNames: ["ex.com", "www.ex.com"], issuer: "Let's Encrypt", validFrom: "", validTo: "Mar  1 20:02:52 2027 GMT", daysLeft: 70, keyType: "ec", keyBits: 256, signatureAlgorithm: "ecdsa-with-SHA384", serialNumber: "1", fingerprint256: "AA" },
  chain: [
    { subject: "ex.com", issuer: "E7", validTo: "", signatureAlgorithm: "ecdsa-with-SHA384", selfSigned: false },
    { subject: "E7", issuer: "ISRG Root X1", validTo: "", signatureAlgorithm: "sha256WithRSAEncryption", selfSigned: false },
    { subject: "ISRG Root X1", issuer: "ISRG Root X1", validTo: "", signatureAlgorithm: "sha256WithRSAEncryption", selfSigned: true },
  ],
  legacyProtocols: { "TLSv1": "refused", "TLSv1.1": "refused" },
};
const codes = (b: Partial<Base>) => tlsFindings({ ...good, ...b }).map((f) => `${f.level}:${f.code}`);
const cert = (c: Partial<NonNullable<Base["certificate"]>>) => ({ certificate: { ...good.certificate!, ...c } });

check("good setup has no findings", codes({}).length === 0, codes({}).join(","));
check("connection error", codes({ error: "ECONNREFUSED" }).join() === "error:no_tls");
check("only TLS 1.0 spoken", codes({ error: "ERR_SSL_UNSUPPORTED_PROTOCOL", legacyProtocols: { "TLSv1": "accepted", "TLSv1.1": "refused" } }).join() === "error:legacy_only");
check("expired", codes(cert({ daysLeft: -3 })).includes("error:expired"));
check("expires in 10 days is an error", codes(cert({ daysLeft: 10 })).includes("error:expires_soon"));
check("expires in 20 days is a warning", codes(cert({ daysLeft: 20 })).includes("warning:expires_soon"));
check("expires in 40 days is fine", !codes(cert({ daysLeft: 40 })).some((c) => c.includes("expires")));
check("expired chain error not repeated as untrusted", codes({ ...cert({ daysLeft: -3 }), trusted: false, trustError: "CERT_HAS_EXPIRED" }).filter((c) => c.startsWith("error")).join() === "error:expired");
check("hostname mismatch", codes({ hostnameMatch: false }).includes("error:hostname_mismatch"));
const missing = tlsFindings({ ...good, trusted: false, trustError: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });
check("missing intermediate explained", missing[0]?.code === "untrusted" && missing[0].text.includes("intermediate"), missing[0]?.text);
check("TLS 1.0 accepted is a warning", codes({ legacyProtocols: { "TLSv1": "accepted", "TLSv1.1": "accepted" } }).includes("warning:legacy_protocols"));
check("not tested is not a finding", codes({ legacyProtocols: { "TLSv1": "not tested", "TLSv1.1": "not tested" } }).length === 0);
check("RSA 1024 is weak", codes(cert({ keyType: "rsa", keyBits: 1024 })).includes("warning:weak_key"));
check("EC 256 is not weak", !codes(cert({ keyType: "ec", keyBits: 256 })).includes("warning:weak_key"));
check("SHA-1 intermediate is weak", codes({ chain: [good.chain[0], { ...good.chain[1], signatureAlgorithm: "sha1WithRSAEncryption" }, good.chain[2]] }).includes("warning:weak_signature"));
check("SHA-1 self-signed root is ignored", !codes({ chain: [good.chain[0], good.chain[1], { ...good.chain[2], signatureAlgorithm: "sha1WithRSAEncryption" }] }).includes("warning:weak_signature"));
check("SHA-256 is not mistaken for SHA-1", !codes(cert({ signatureAlgorithm: "sha256WithRSAEncryption" })).includes("warning:weak_signature"));
check("TLS 1.2 only is a notice", codes({ protocol: "TLSv1.2" }).join() === "notice:no_tls13");
check("no HTTP/2 is a notice", codes({ alpn: "http/1.1" }).join() === "notice:no_http2");
check("findings worst first", tlsFindings({ ...good, protocol: "TLSv1.2", hostnameMatch: false })[0].level === "error");
check("daysUntil reads OpenSSL dates", daysUntil("Mar  1 20:02:52 2027 GMT", Date.parse("2027-02-28T20:02:52Z")) === 1);

if (process.argv.includes("--live")) {
  const { checkTls } = await import("../node/tls.ts");
  const live: [string, number, (r: TlsReport) => boolean, string][] = [
    ["badssl.com", 443, (r) => r.trusted === true && r.hostnameMatch === true && !r.findings.some((f) => f.level === "error"), "trusted, no errors"],
    ["expired.badssl.com", 443, (r) => r.findings.some((f) => f.code === "expired"), "expired"],
    ["self-signed.badssl.com", 443, (r) => r.trustError === "DEPTH_ZERO_SELF_SIGNED_CERT" && r.findings.some((f) => f.code === "untrusted"), "self-signed"],
    ["wrong.host.badssl.com", 443, (r) => r.findings.some((f) => f.code === "hostname_mismatch"), "name mismatch"],
    ["incomplete-chain.badssl.com", 443, (r) => r.trustError === "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "missing intermediate"],
    ["tls-v1-0.badssl.com", 1010, (r) => r.legacyProtocols.TLSv1 === "accepted" && r.findings[0]?.code === "legacy_only", "speaks only TLS 1.0"],
    ["tls-v1-2.badssl.com", 1012, (r) => r.legacyProtocols.TLSv1 === "refused" && r.legacyProtocols["TLSv1.1"] === "refused", "refuses TLS 1.0 and 1.1"],
    ["does-not-exist.invalid", 443, (r) => r.error !== null && r.findings[0]?.code === "no_tls", "no connection"],
  ];
  for (const [host, port, ok, what] of live) {
    const r = await checkTls(host, { port, timeoutMs: 10_000 });
    check(`live ${host}:${port} ${what}`, ok(r), r.error ?? r.findings.map((f) => f.code).join(",") ?? "");
  }
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
