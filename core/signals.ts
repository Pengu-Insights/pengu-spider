/**
 * Page-level signals: firewall challenge pages, and pages that are an empty shell until JavaScript runs. Tuned to avoid
 * false alarms:
 * a signal fires only on markers that appear on the challenge or shell page itself, never on markers
 * a normal page can carry (Cloudflare injects /cdn-cgi/challenge-platform/ scripts into ordinary pages,
 * so that path alone is not used).
 */

const CHALLENGE_HEADERS: [string, RegExp, string][] = [
  ["cf-mitigated", /challenge/i, "Cloudflare"],
  ["x-vercel-mitigated", /challenge/i, "Vercel"],
];

const CHALLENGE_BODY: [RegExp, string][] = [
  [/<title>\s*(?:Just a moment\.\.\.|Attention Required! \| Cloudflare)\s*<\/title>|window\._cf_chl_opt\s*=/i, "Cloudflare"],
  [/<title>\s*Vercel Security Checkpoint\s*<\/title>/i, "Vercel"],
  [/<title>\s*One moment, please\.\.\.\s*<\/title>|imunify360-webshield|\/\.well-known\/imunify/i, "Imunify360"],
  [/\/\.well-known\/sgcaptcha\//i, "SiteGround"],
  [/Sucuri WebSite Firewall - (?:Access Denied|CloudProxy)/i, "Sucuri"],
  [/geo\.captcha-delivery\.com|ct\.captcha-delivery\.com/i, "DataDome"],
  [/Incapsula incident ID/i, "Imperva"],
  [/id=["']px-captcha["']/i, "HUMAN"],
  [/<title>\s*Access Denied\s*<\/title>[\s\S]{0,3000}errors\.edgesuite\.net/i, "Akamai"],
];

/**
 * Markers that these vendors also put on ordinary pages (an injected resource, the sensor script, the WAF SDK): they
 * count only on a small page with almost no text, which is what their challenge pages are.
 */
const CHALLENGE_SMALL_PAGE: [RegExp, string][] = [
  [/_Incapsula_Resource/i, "Imperva"],
  [/window\._pxAppId/i, "HUMAN"],
  [/token\.awswaf\.com|AwsWafIntegration\.(?:getToken|checkForceRefresh)/i, "AWS WAF"],
];

const visibleWords = (html: string) => html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;

/** Vendor name when the response is a bot check or block page instead of the real page, else null. */
export function detectChallenge(headers: [string, string][], html: string): string | null {
  for (const [name, re, vendor] of CHALLENGE_HEADERS) {
    if (headers.some(([k, v]) => k === name && re.test(v))) return vendor;
  }
  // Challenge pages are small and carry these markers near the top; searching further only costs time.
  const head = html.length > 65_536 ? html.slice(0, 65_536) : html;
  for (const [re, vendor] of CHALLENGE_BODY) if (re.test(head)) return vendor;
  if (html.length < 30_000) {
    for (const [re, vendor] of CHALLENGE_SMALL_PAGE) if (re.test(html) && visibleWords(html) < 60) return vendor;
  }
  return null;
}

const EMPTY_MOUNT = /<div\b[^>]*\bid\s*=\s*["'](?:root|app|__next|__nuxt|___gatsby|svelte|q-app|main-app)["'][^>]*>\s*<\/div>|<(app-root|ng-app)\b[^>]*>\s*<\/\1>/i;
const NOSCRIPT_JS = /<noscript\b[^>]*>[\s\S]{0,400}?(?:enable javascript|javascript (?:is )?(?:required|disabled|needed)|turn on javascript|activa(?:r)? javascript|habilita(?:r)? javascript)/i;

/**
 * True when the HTML as served has almost no text and the markers of a client-side app: an empty mount
 * node, or a <noscript> asking for JavaScript. Crawlers that do not run JavaScript see nothing there.
 * It only catches whole-page shells; a page that renders part of its content in the browser is not detected.
 */
export function detectJsShell(html: string, wordCount: number): boolean {
  if (wordCount >= 50) return false;
  return EMPTY_MOUNT.test(html) || NOSCRIPT_JS.test(html);
}

/** Decodes an HTML body with the charset from Content-Type, then <meta charset>, then UTF-8. */
export function decodeBody(body: Uint8Array, contentType: string): string {
  let charset = /charset=([\w-]+)/i.exec(contentType)?.[1]?.toLowerCase() ?? "";
  if (!charset) {
    const head = new TextDecoder("latin1").decode(body.subarray(0, 2048));
    charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1]?.toLowerCase() ?? "utf-8";
  }
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}
