/** URL helpers: resolution, normalisation, scope and content categories. */

export type Category = "html" | "js" | "css" | "image" | "media" | "font" | "xml" | "pdf" | "plugin" | "other" | "unknown";

/** Resolves an href against a base and normalises it. Returns null for non-crawlable schemes. */
export function resolveUrl(href: string, base: string): { url: string; fragment: string } | null {
  const raw = href.trim().replace(/[\t\n\r]/g, "");
  if (!raw || /^(javascript|mailto|tel|sms|data|blob|about|file|ftp|whatsapp|skype|callto|geo|intent|market):/i.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw, base);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const fragment = u.hash ? u.hash.slice(1) : "";
  u.hash = "";
  return { url: u.toString(), fragment };
}

/** Normalises a URL typed by a user or read from a list. */
export function normalizeInput(input: string): string | null {
  const t = input.trim();
  if (!t) return null;
  const withScheme = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  const r = resolveUrl(withScheme, withScheme);
  return r ? r.url : null;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function stripWww(host: string): string {
  return host.replace(/^www\./, "");
}

/** Registrable-ish root: last two labels, or three for common second-level ccTLDs. */
export function rootDomain(host: string): string {
  const parts = stripWww(host).split(".");
  if (parts.length <= 2) return parts.join(".");
  const sld = parts[parts.length - 2];
  const twoLevel = /^(co|com|org|net|gov|edu|ac|gob|nic)$/.test(sld) && parts[parts.length - 1].length === 2;
  return parts.slice(twoLevel ? -3 : -2).join(".");
}

export interface Scope {
  startUrl: string;
  startHost: string;
  crawlSubdomains: boolean;
  /** When set, only URLs under this path prefix are crawled (others are still checked). */
  folder: string | null;
}

export function makeScope(startUrl: string, crawlSubdomains: boolean, crawlOutsideFolder: boolean): Scope {
  const u = new URL(startUrl);
  let folder: string | null = null;
  if (!crawlOutsideFolder) {
    const p = u.pathname;
    const dir = p.endsWith("/") ? p : p.slice(0, p.lastIndexOf("/") + 1);
    if (dir && dir !== "/") folder = dir;
  }
  return { startUrl, startHost: u.hostname.toLowerCase(), crawlSubdomains, folder };
}

/** Same site as the start URL. www and the bare domain count as the same host. */
export function isInternal(url: string, scope: Scope): boolean {
  const h = hostOf(url);
  if (!h) return false;
  if (stripWww(h) === stripWww(scope.startHost)) return true;
  if (scope.crawlSubdomains) return rootDomain(h) === rootDomain(scope.startHost);
  return false;
}

export function inFolder(url: string, scope: Scope): boolean {
  if (!scope.folder) return true;
  try {
    return new URL(url).pathname.startsWith(scope.folder);
  } catch {
    return false;
  }
}

export function categorize(contentType: string, url: string): Category {
  const ct = contentType.toLowerCase().split(";")[0].trim();
  if (ct) {
    if (ct === "text/html" || ct === "application/xhtml+xml") return "html";
    if (ct.includes("javascript") || ct.includes("ecmascript")) return "js";
    if (ct === "text/css") return "css";
    if (ct.startsWith("image/")) return "image";
    if (ct.startsWith("audio/") || ct.startsWith("video/")) return "media";
    if (ct.startsWith("font/") || ct.includes("font-") || ct.includes("woff")) return "font";
    if (ct === "application/pdf") return "pdf";
    if (ct.includes("shockwave") || ct.includes("x-java") || ct.includes("silverlight")) return "plugin";
    if (ct === "text/xml" || ct === "application/xml" || ct.endsWith("+xml")) return "xml";
    return "other";
  }
  return "unknown";
}

/** Category guessed from the extension, used before a URL has been fetched. */
export function guessCategory(url: string): Category | null {
  let path = "";
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return null;
  }
  const ext = path.slice(path.lastIndexOf(".") + 1);
  if (path.lastIndexOf(".") < path.lastIndexOf("/")) return null;
  if (["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "ico", "bmp", "tif", "tiff"].includes(ext)) return "image";
  if (["js", "mjs"].includes(ext)) return "js";
  if (ext === "css") return "css";
  if (["mp4", "webm", "mp3", "ogg", "wav", "mov", "m4a"].includes(ext)) return "media";
  if (["woff", "woff2", "ttf", "otf", "eot"].includes(ext)) return "font";
  if (ext === "pdf") return "pdf";
  if (ext === "xml") return "xml";
  return null;
}

export function folderDepth(url: string): number {
  try {
    const segs = new URL(url).pathname.split("/").filter(Boolean);
    const path = new URL(url).pathname;
    // A trailing file name is not a folder.
    return path.endsWith("/") ? segs.length : Math.max(0, segs.length - 1);
  } catch {
    return 0;
  }
}
