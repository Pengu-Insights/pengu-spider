/**
 * Reads one HTML document into the facts an SEO crawler needs: head elements, headings,
 * links of every type with anchor text and position, images, structured data, text for
 * word counts and readability, and HTML validation signals.
 */
import { tokenize, squash, type Attrs } from "./html.ts";
import { resolveUrl } from "./url.ts";

export type LinkType =
  | "hyperlink" | "image" | "canonical" | "hreflang" | "next" | "prev" | "amphtml" | "meta-refresh"
  | "js" | "css" | "iframe" | "media" | "icon" | "og-image" | "twitter-image" | "form" | "plugin"
  | "preload" | "mobile-alternate" | "redirect" | "http-canonical" | "http-hreflang" | "http-next" | "http-prev";

export type LinkPosition = "head" | "nav" | "header" | "footer" | "aside" | "content";

export interface RawLink {
  type: LinkType;
  url: string;
  href: string;
  fragment: string;
  anchor: string;
  alt: string | null;
  rel: string;
  nofollow: boolean;
  target: string;
  position: LinkPosition;
  hreflang?: string;
}

export interface ImageRef {
  url: string;
  href: string;
  alt: string | null;
  title: string | null;
  hasWidth: boolean;
  hasHeight: boolean;
  inAnchor: boolean;
}

export interface HeadItem {
  text: string;
  inHead: boolean;
}

export interface PageData {
  titles: HeadItem[];
  metaDescriptions: HeadItem[];
  metaKeywords: HeadItem[];
  h1: string[];
  h2: string[];
  /** Heading levels in document order, e.g. [1, 2, 2, 3]. */
  headingSeq: number[];
  /** An H1 whose only text comes from an image alt attribute. */
  h1FromAlt: boolean;
  /** <meta name="fragment" content="!">: the old AJAX crawling scheme. */
  metaFragment: boolean;
  metaRobots: { name: string; content: string; inHead: boolean }[];
  metaRefresh: { content: string; url: string | null; inHead: boolean }[];
  canonicals: { href: string; url: string | null; fragment: string; inHead: boolean; relative: boolean; invalidAttr: boolean }[];
  relNext: { href: string; url: string | null; inHead: boolean }[];
  relPrev: { href: string; url: string | null; inHead: boolean }[];
  amphtml: string | null;
  htmlAmpAttr: boolean;
  hreflang: { lang: string; href: string; url: string | null; inHead: boolean }[];
  mobileAlternate: string | null;
  lang: string;
  charset: string;
  viewport: string | null;
  base: string | null;
  og: { property: string; content: string; inHead: boolean }[];
  twitter: { name: string; content: string; inHead: boolean; viaProperty: boolean }[];
  jsonld: { valid: boolean; types: string[]; error?: string }[];
  microdataTypes: string[];
  rdfaTypes: string[];
  links: RawLink[];
  images: ImageRef[];
  forms: { action: string; url: string | null; method: string }[];
  /** Text outside script/style, with block boundaries as newlines. */
  allText: string;
  /** Same, without the elements excluded from the content area (nav, footer by default). */
  contentText: string;
  validation: {
    htmlTags: number;
    headTags: number;
    bodyTags: number;
    bodyBeforeHtml: boolean;
    headNotFirst: boolean;
    invalidHeadElements: string[];
  };
  mixedContent: string[];
  protocolRelative: string[];
  unsafeCrossOrigin: string[];
  emptyAnchors: number;
  hasJsLinks: boolean;
}

const HEAD_OK = new Set(["base", "basefont", "bgsound", "link", "meta", "title", "noscript", "noframes", "style", "script", "template", "head", "html"]);
const INLINE = new Set([
  "a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "i", "kbd", "mark", "q", "s", "samp",
  "small", "span", "strong", "sub", "sup", "time", "u", "var", "font", "label", "wbr",
]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

export interface PageOptions {
  /** Elements whose text is left out of contentText (word count, near duplicates). */
  excludeFromContent: string[];
  extractSrcset: boolean;
  /** Unused, kept for old callers: inline boundaries are always marked with U+0001. */
  inlineBoundaries?: boolean;
}

export const DEFAULT_PAGE_OPTIONS: PageOptions = { excludeFromContent: ["nav", "footer"], extractSrcset: false };

function relTokens(rel: string): Set<string> {
  return new Set(rel.toLowerCase().split(/\s+/).filter(Boolean));
}

export function parsePage(html: string, pageUrl: string, opts: PageOptions = DEFAULT_PAGE_OPTIONS): PageData {
  const p: PageData = {
    titles: [], metaDescriptions: [], metaKeywords: [], h1: [], h2: [], headingSeq: [], h1FromAlt: false, metaFragment: false,
    metaRobots: [], metaRefresh: [], canonicals: [], relNext: [], relPrev: [], amphtml: null, htmlAmpAttr: false,
    hreflang: [], mobileAlternate: null, lang: "", charset: "", viewport: null, base: null, og: [], twitter: [],
    jsonld: [], microdataTypes: [], rdfaTypes: [], links: [], images: [], forms: [], allText: "", contentText: "",
    validation: { htmlTags: 0, headTags: 0, bodyTags: 0, bodyBeforeHtml: false, headNotFirst: false, invalidHeadElements: [] },
    mixedContent: [], protocolRelative: [], unsafeCrossOrigin: [], emptyAnchors: 0, hasJsLinks: false,
  };
  const pageIsHttps = pageUrl.startsWith("https:");
  const pageHost = (() => { try { return new URL(pageUrl).hostname.replace(/^www\./, ""); } catch { return ""; } })();
  let base = pageUrl;

  // Tree state
  let headOpen = true; // implicit head until body content appears
  let explicitHeadOpen = false;
  // With scripting on (every browser, and Google's renderer) <noscript> in <head> is raw text, so a
  // tracking-pixel <img> inside it (the Meta Pixel snippet) does not close the head. Own rule.
  let headNoscript = false;
  let bodyStarted = false;
  let sawHtml = false;
  let firstChildOfHtmlSeen = false;
  const depth: Record<string, number> = { nav: 0, header: 0, footer: 0, aside: 0 };
  const excluded = new Set(opts.excludeFromContent);
  let excludedDepth = 0;
  let svgDepth = 0;
  const all: string[] = [];
  const content: string[] = [];

  // Anchor in progress
  let anchor: { link: RawLink; text: string[]; alts: string[]; imgs: number; elems: number } | null = null;
  // Headings in progress
  let heading: { level: number; text: string[]; alts: string[] } | null = null;

  const position = (): LinkPosition => {
    if (headOpen) return "head";
    if (depth.nav > 0) return "nav";
    if (depth.footer > 0) return "footer";
    if (depth.header > 0) return "header";
    if (depth.aside > 0) return "aside";
    return "content";
  };

  const closeHead = () => {
    headOpen = false;
    explicitHeadOpen = false;
  };

  const addLink = (type: LinkType, href: string | undefined, extra: Partial<RawLink> = {}): RawLink | null => {
    if (href === undefined) return null;
    const trimmed = href.trim();
    if (/^javascript:/i.test(trimmed)) { p.hasJsLinks = true; return null; }
    const r = resolveUrl(trimmed, base);
    if (!r) return null;
    const rel = extra.rel ?? "";
    const link: RawLink = {
      type, url: r.url, href: trimmed, fragment: r.fragment, anchor: "", alt: null, rel,
      nofollow: relTokens(rel).has("nofollow"), target: "", position: position(), ...extra,
    };
    p.links.push(link);
    if (type !== "hyperlink" && type !== "canonical" && type !== "hreflang" && type !== "next" && type !== "prev"
      && type !== "amphtml" && type !== "og-image" && type !== "twitter-image" && type !== "form" && type !== "mobile-alternate") {
      if (pageIsHttps && r.url.startsWith("http:")) p.mixedContent.push(r.url);
      if (trimmed.startsWith("//")) p.protocolRelative.push(r.url);
    }
    return link;
  };

  const pushText = (t: string) => {
    if (!t) return;
    all.push(t);
    if (excludedDepth === 0) content.push(t);
    if (anchor) anchor.text.push(t);
    if (heading) heading.text.push(t);
  };
  const boundary = () => {
    all.push("\n");
    if (excludedDepth === 0) content.push("\n");
  };

  /** Table cells separate words but not sentences (the reference crawler counts a row, not a cell, as one: /text/table). */
  const cellBoundary = () => {
    all.push(" ");
    if (excludedDepth === 0) content.push(" ");
  };

  const softBoundary = () => {
    all.push("");
    if (excludedDepth === 0) content.push("");
  };

  const finishAnchor = () => {
    if (!anchor) return;
    const text = squash(anchor.text.join(""));
    const alt = anchor.alts.length ? anchor.alts.join(" ") : null;
    anchor.link.anchor = text;
    // An image inside the link without alt gives alt "" (not null): the link is not empty for the reference crawler.
    anchor.link.alt = alt ?? (anchor.imgs > 0 ? "" : null);
    // Empty means nothing inside at all: the reference crawler does not count a link holding only an icon element
    // (<a><span class="icon"></span></a>, 41 pages of a WooCommerce site) as an empty anchor tag.
    if (!text && anchor.imgs === 0 && anchor.elems === 0) p.emptyAnchors++;
    anchor = null;
  };

  const finishHeading = () => {
    if (!heading) return;
    const text = squash(heading.text.join(""));
    if (heading.level === 1) {
      const t = text || squash(heading.alts.join(" "));
      if (!text && t) p.h1FromAlt = true;
      p.h1.push(t);
    } else if (heading.level === 2) {
      p.h2.push(text);
    }
    heading = null;
  };

  tokenize(html, {
    start(name, a: Attrs, self) {
      // html / head / body bookkeeping
      if (name === "html") {
        p.validation.htmlTags++;
        if (bodyStarted && !sawHtml) p.validation.bodyBeforeHtml = true;
        sawHtml = true;
        if (a.lang && !p.lang) p.lang = a.lang.trim();
        if ("amp" in a || "⚡" in a) p.htmlAmpAttr = true;
        return;
      }
      if (sawHtml && !firstChildOfHtmlSeen) {
        firstChildOfHtmlSeen = true;
        if (name !== "head") p.validation.headNotFirst = true;
      }
      if (name === "head") {
        p.validation.headTags++;
        if (!bodyStarted) { headOpen = true; explicitHeadOpen = true; }
        return;
      }
      if (name === "body") {
        p.validation.bodyTags++;
        closeHead();
        bodyStarted = true;
        return;
      }
      if (headOpen && name === "noscript" && !self) headNoscript = true;
      if (headOpen && !headNoscript && !HEAD_OK.has(name)) {
        if (explicitHeadOpen) p.validation.invalidHeadElements.push(name);
        closeHead();
        bodyStarted = true;
      }

      if (name === "td" || name === "th") cellBoundary();
      else if (!INLINE.has(name)) boundary();
      else softBoundary();
      if (name === "svg" && !self) svgDepth++;
      if (name in depth && !self) depth[name]++;
      if (excluded.has(name) && !self && !VOID.has(name)) excludedDepth++;

      // Microdata / RDFa
      if ("itemscope" in a && a.itemtype) p.microdataTypes.push(...a.itemtype.split(/\s+/).filter(Boolean).map((t) => t.replace(/^https?:\/\/schema\.org\//, "")));
      else if ("itemscope" in a) p.microdataTypes.push("(untyped)");
      if (a.typeof) p.rdfaTypes.push(...a.typeof.split(/\s+/).filter(Boolean));
      if (anchor && name !== "a") anchor.elems++;

      switch (name) {
        case "base":
          if (a.href && !p.base) {
            p.base = a.href;
            const r = resolveUrl(a.href, pageUrl);
            if (r) base = r.url;
          }
          break;
        case "meta": {
          const inHead = headOpen;
          const metaName = (a.name ?? "").toLowerCase().trim();
          const property = (a.property ?? "").toLowerCase().trim();
          const equiv = (a["http-equiv"] ?? "").toLowerCase().trim();
          const contentAttr = a.content ?? "";
          if (a.charset) p.charset = a.charset;
          if (equiv === "content-type" && !p.charset) {
            const m = /charset=([\w-]+)/i.exec(contentAttr);
            if (m) p.charset = m[1];
          }
          if (metaName === "description") p.metaDescriptions.push({ text: squash(contentAttr), inHead });
          else if (metaName === "keywords") p.metaKeywords.push({ text: squash(contentAttr), inHead });
          else if (metaName === "viewport") p.viewport = contentAttr;
          else if (metaName === "fragment" && contentAttr.trim() === "!") p.metaFragment = true;
          else if (metaName === "robots" || metaName === "googlebot" || metaName === "bingbot" || metaName === "googlebot-news")
            p.metaRobots.push({ name: metaName, content: squash(contentAttr), inHead });
          if (equiv === "refresh") {
            const m = /url\s*=\s*['"]?([^'"]+)/i.exec(contentAttr);
            const target = m ? resolveUrl(m[1], base) : null;
            p.metaRefresh.push({ content: contentAttr, url: target ? target.url : null, inHead });
            if (m) addLink("meta-refresh", m[1]);
          }
          if (property.startsWith("og:")) {
            p.og.push({ property, content: contentAttr.trim(), inHead });
            if (property === "og:image" || property === "og:image:url" || property === "og:image:secure_url") addLink("og-image", contentAttr);
          }
          if (metaName.startsWith("twitter:")) {
            p.twitter.push({ name: metaName, content: contentAttr.trim(), inHead, viaProperty: false });
            if (metaName === "twitter:image" || metaName === "twitter:image:src") addLink("twitter-image", contentAttr);
          } else if (property.startsWith("twitter:")) {
            p.twitter.push({ name: property, content: contentAttr.trim(), inHead, viaProperty: true });
          }
          break;
        }
        case "link": {
          const rel = relTokens(a.rel ?? "");
          const href = a.href;
          const inHead = headOpen;
          if (href === undefined) break;
          if (rel.has("canonical")) {
            const r = resolveUrl(href, base);
            const extraAttrs = Object.keys(a).filter((k) => !["rel", "href"].includes(k));
            p.canonicals.push({
              href, url: r ? r.url : null, fragment: r ? r.fragment : "", inHead,
              relative: !/^https?:\/\//i.test(href.trim()),
              invalidAttr: extraAttrs.some((k) => ["hreflang", "media", "lang", "type"].includes(k)),
            });
            addLink("canonical", href, { rel: a.rel });
          }
          if (rel.has("alternate") && a.hreflang) {
            const r = resolveUrl(href, base);
            p.hreflang.push({ lang: a.hreflang.trim(), href, url: r ? r.url : null, inHead });
            addLink("hreflang", href, { rel: a.rel, hreflang: a.hreflang.trim() });
          } else if (rel.has("alternate") && a.media && /max-width/i.test(a.media)) {
            const r = resolveUrl(href, base);
            p.mobileAlternate = r ? r.url : href;
            addLink("mobile-alternate", href, { rel: a.rel });
          }
          if (rel.has("next")) {
            const r = resolveUrl(href, base);
            p.relNext.push({ href, url: r ? r.url : null, inHead });
            addLink("next", href, { rel: a.rel });
          }
          if (rel.has("prev") || rel.has("previous")) {
            const r = resolveUrl(href, base);
            p.relPrev.push({ href, url: r ? r.url : null, inHead });
            addLink("prev", href, { rel: a.rel });
          }
          if (rel.has("amphtml")) {
            const r = resolveUrl(href, base);
            p.amphtml = r ? r.url : href;
            addLink("amphtml", href, { rel: a.rel });
          }
          if (rel.has("stylesheet")) addLink("css", href, { rel: a.rel });
          if (rel.has("icon") || rel.has("apple-touch-icon") || rel.has("shortcut")) addLink("icon", href, { rel: a.rel });
          if (rel.has("preload") || rel.has("modulepreload")) addLink("preload", href, { rel: a.rel, alt: (a.as ?? (rel.has("modulepreload") ? "script" : "")).toLowerCase() });
          break;
        }
        case "a":
        case "area": {
          finishAnchor();
          if (a.href === undefined) break;
          const link = addLink("hyperlink", a.href !== undefined && a.href.trim() === "" ? pageUrl : a.href, { rel: a.rel ?? "", target: (a.target ?? "").toLowerCase() });
          if (link) {
            if (link.target === "_blank") {
              const rel = relTokens(link.rel);
              const host = (() => { try { return new URL(link.url).hostname.replace(/^www\./, ""); } catch { return ""; } })();
              if (host !== pageHost && !rel.has("noopener") && !rel.has("noreferrer")) p.unsafeCrossOrigin.push(link.url);
            }
            if (name === "a" && !self) anchor = { link, text: [], alts: [], imgs: 0, elems: 0 };
          }
          break;
        }
        case "img": {
          const src = a.src;
          const alt = "alt" in a ? a.alt : null;
          if (anchor) anchor.imgs++;
          if (anchor && alt) anchor.alts.push(alt);
          if (heading && alt) heading.alts.push(alt);
          if (src !== undefined && src.trim() && !/^data:/i.test(src.trim())) {
            const link = addLink("image", src, { alt });
            if (link) {
              p.images.push({ url: link.url, href: src, alt, title: "title" in a ? a.title : null, hasWidth: "width" in a, hasHeight: "height" in a, inAnchor: !!anchor });
            }
          }
          if (opts.extractSrcset && a.srcset) {
            for (const part of a.srcset.split(",")) {
              const u = part.trim().split(/\s+/)[0];
              if (u) addLink("image", u, { alt });
            }
          }
          break;
        }
        case "script":
          if (a.src) addLink("js", a.src);
          break;
        case "iframe":
        case "frame":
          if (a.src) addLink("iframe", a.src);
          break;
        case "embed":
        case "object":
          if (a.src || a.data) addLink("plugin", a.src ?? a.data);
          break;
        case "video":
        case "audio":
          if (a.src) addLink("media", a.src);
          break;
        case "source":
          if (a.src) addLink("media", a.src);
          break;
        case "form":
          p.forms.push({ action: a.action ?? "", url: a.action ? resolveUrl(a.action, base)?.url ?? null : pageUrl, method: (a.method ?? "get").toLowerCase() });
          break;
        case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
          finishHeading();
          p.headingSeq.push(Number(name[1]));
          heading = { level: Number(name[1]), text: [], alts: [] };
          break;
        case "br":
          pushText(" ");
          break;
      }
    },
    end(name) {
      if (name === "head") { closeHead(); return; }
      if (name === "noscript") headNoscript = false;
      if (name === "html" || name === "body") return;
      if (name === "svg" && svgDepth > 0) svgDepth--;
      if (name === "a") finishAnchor();
      if (heading && name === `h${heading.level}`) finishHeading();
      if (name in depth && depth[name] > 0) depth[name]--;
      if (excluded.has(name) && excludedDepth > 0) excludedDepth--;
      if (name === "td" || name === "th") cellBoundary();
      else if (!INLINE.has(name)) boundary();
      else softBoundary();
    },
    text(t) {
      if (headOpen) {
        if (!t.trim()) return;
        closeHead();
        bodyStarted = true;
      }
      pushText(t);
    },
    raw(name, a, content) {
      if (name === "title") {
        if (svgDepth > 0) return;
        // An SVG <title> inside the body is not the document title.
        if (headOpen || !bodyStarted) p.titles.push({ text: squash(content), inHead: headOpen });
        else if (!heading && !anchor) p.titles.push({ text: squash(content), inHead: false });
        return;
      }
      if (name === "script" && (a.type ?? "").toLowerCase().includes("ld+json")) {
        try {
          const parsed = JSON.parse(content.trim());
          const types: string[] = [];
          const walk = (v: unknown) => {
            if (Array.isArray(v)) { v.forEach(walk); return; }
            if (v && typeof v === "object") {
              const o = v as Record<string, unknown>;
              const t = o["@type"];
              if (typeof t === "string") types.push(t);
              else if (Array.isArray(t)) types.push(...t.filter((x): x is string => typeof x === "string"));
              if (o["@graph"]) walk(o["@graph"]);
            }
          };
          walk(parsed);
          p.jsonld.push({ valid: true, types });
        } catch (e) {
          p.jsonld.push({ valid: false, types: [], error: e instanceof Error ? e.message : "parse error" });
        }
        return;
      }
      if (name === "textarea") pushText(content);
    },
  });
  finishAnchor();
  finishHeading();
  p.allText = all.join("");
  p.contentText = content.join("");
  return p;
}
