/**
 * HTML to Markdown for RAG and agents: the main content of a page with headings, lists, tables,
 * code, emphasis and absolute links, without the site header, footer, menus, forms and scripts.
 * No dependencies: a small tree is built from the shared tokenizer, with the implied end tags
 * HTML needs most (p, li, dt/dd, table rows and cells, option).
 *
 * Which part of the page counts as content: the first <main> (or role="main"); else the only
 * <article>; else <body> without the banner header, footer, aside, nav and cookie notices.
 */
import { tokenize, type Attrs } from "./html.ts";
import { resolveUrl } from "./url.ts";

interface El { tag: string; attrs: Attrs; children: Node[]; parent: El | null }
type Node = El | string;

export interface MarkdownOptions {
  /** Keep images as ![alt](url). Default true. */
  images?: boolean;
  /** Keep links as [text](url); false keeps only their text. Default true. */
  links?: boolean;
}

export interface MarkdownResult {
  markdown: string;
  title: string;
  /** The part of the page converted: "main", "article" or "body". */
  root: "main" | "article" | "body";
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "body", "center", "dd", "details", "dialog", "dir", "div", "dl", "dt", "fieldset",
  "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "html", "li", "main",
  "menu", "nav", "ol", "p", "pre", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);
const CLOSES_P = new Set([
  "address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure", "footer", "form",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "main", "menu", "nav", "ol", "p", "pre", "section", "table", "ul",
]);
const NEVER = new Set([
  "head", "title", "meta", "link", "base", "script", "style", "noscript", "template", "svg", "math", "canvas", "iframe", "object",
  "embed", "video", "audio", "map", "button", "input", "select", "option", "optgroup", "textarea", "label", "datalist", "output",
  "progress", "meter", "dialog", "frameset", "frame",
]);
const LANDMARK_SCOPE = new Set(["article", "aside", "main", "nav", "section"]);
const SKIP_ROLES = /^(navigation|banner|contentinfo|complementary|search|dialog|alertdialog)$/i;
const HIDDEN_CLASS = /(^|\s)(sr-only|screen-reader-text|visually-hidden|visuallyhidden|skip-link)(\s|$)/i;
const COOKIE = /(^|[\s_-])(cookies?|consent|gdpr|cmplz|cookieyes|onetrust)([\s_-]|$)/i;

function build(html: string): { root: El; title: string; base: string | null } {
  const root: El = { tag: "#root", attrs: {}, children: [], parent: null };
  const stack: El[] = [root];
  let title = "";
  let base: string | null = null;
  const top = () => stack[stack.length - 1];
  const closeUntil = (name: string | Set<string>, stopAt: Set<string>) => {
    for (let i = stack.length - 1; i > 0; i--) {
      const t = stack[i].tag;
      if (typeof name === "string" ? t === name : name.has(t)) { stack.length = i; return; }
      if (stopAt.has(t)) return;
    }
  };
  tokenize(html, {
    start(name, attrs, selfClosing) {
      if (name === "base" && base === null && attrs.href) base = attrs.href;
      if (CLOSES_P.has(name)) closeUntil("p", new Set(["table", "td", "th", "caption", "button", "template", "li", "dd", "dt"]));
      if (name === "li") closeUntil("li", new Set(["ul", "ol", "menu", "table"]));
      if (name === "dt" || name === "dd") closeUntil(new Set(["dt", "dd"]), new Set(["dl", "table"]));
      if (name === "tr") closeUntil(new Set(["tr"]), new Set(["table", "thead", "tbody", "tfoot"]));
      if (name === "td" || name === "th") closeUntil(new Set(["td", "th"]), new Set(["tr", "table"]));
      if (name === "thead" || name === "tbody" || name === "tfoot") closeUntil(new Set(["thead", "tbody", "tfoot"]), new Set(["table"]));
      if (name === "option") closeUntil("option", new Set(["select", "datalist"]));
      const el: El = { tag: name, attrs, children: [], parent: top() };
      top().children.push(el);
      if (!VOID.has(name) && !selfClosing) stack.push(el);
    },
    end(name) {
      if (name === "br") { top().children.push({ tag: "br", attrs: {}, children: [], parent: top() }); return; }
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === name) { stack.length = i; return; }
      }
    },
    text(t) { top().children.push(t); },
    raw(name, _attrs, content) { if (name === "title" && !title) title = content.replace(/\s+/g, " ").trim(); },
  });
  return { root, title, base };
}

function find(el: El, test: (e: El) => boolean): El[] {
  const out: El[] = [];
  const walk = (n: El) => {
    for (const c of n.children) {
      if (typeof c === "string") continue;
      if (test(c)) out.push(c);
      walk(c);
    }
  };
  walk(el);
  return out;
}

function hidden(e: El): boolean {
  const a = e.attrs;
  if ("hidden" in a || a["aria-hidden"] === "true") return true;
  if (a.style && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(a.style)) return true;
  if (a.class && HIDDEN_CLASS.test(a.class)) return true;
  return false;
}

function hasLandmarkAncestor(e: El): boolean {
  for (let p = e.parent; p; p = p.parent) if (LANDMARK_SCOPE.has(p.tag)) return true;
  return false;
}

class Converter {
  private readonly base: string;
  private readonly opts: Required<MarkdownOptions>;
  private readonly bodyMode: boolean;

  constructor(base: string, opts: Required<MarkdownOptions>, bodyMode: boolean) {
    this.base = base;
    this.opts = opts;
    this.bodyMode = bodyMode;
  }

  skip(e: El): boolean {
    if (NEVER.has(e.tag) || hidden(e)) return true;
    if (e.attrs.role && SKIP_ROLES.test(e.attrs.role)) return true;
    if (e.tag === "nav") return true;
    if (this.bodyMode && (e.tag === "header" || e.tag === "footer" || e.tag === "aside") && !hasLandmarkAncestor(e)) return true;
    if ((e.tag === "div" || e.tag === "section" || e.tag === "aside") && COOKIE.test(`${e.attrs.id ?? ""} ${e.attrs.class ?? ""}`)) return true;
    return false;
  }

  containsBlock(e: El): boolean {
    for (const c of e.children) {
      if (typeof c === "string" || this.skip(c)) continue;
      if (BLOCK.has(c.tag) || this.containsBlock(c)) return true;
    }
    return false;
  }

  url(href: string | undefined): string | null {
    if (!href) return null;
    const h = href.trim();
    if (!h || h.startsWith("#") || /^(javascript|data|blob):/i.test(h)) return null;
    if (/^(mailto|tel):/i.test(h)) return h;
    const r = resolveUrl(h, this.base);
    if (!r) return null;
    return (r.url + (r.fragment ? `#${r.fragment}` : "")).replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
  }

  /** Block strings for a list of nodes; runs of text and inline elements become paragraphs. */
  blocks(nodes: Node[]): string[] {
    const out: string[] = [];
    let inline = "";
    const flush = () => {
      const para = finishInline(inline);
      if (para) out.push(para);
      inline = "";
    };
    let prevEl = false;
    for (const n of nodes) {
      if (typeof n === "string") { inline += escapeText(collapse(n)); prevEl = false; continue; }
      if (this.skip(n)) continue;
      if (BLOCK.has(n.tag) || (n.tag !== "br" && this.containsBlock(n))) {
        flush();
        out.push(...this.block(n));
        prevEl = false;
      } else { inline = joinInline(inline, this.inline(n), prevEl); prevEl = n.tag !== "br"; }
    }
    flush();
    return out;
  }

  block(e: El): string[] {
    const t = e.tag;
    if (/^h[1-6]$/.test(t)) {
      const text = squashInline(this.inlineOf(e.children));
      return text ? [`${"#".repeat(Number(t[1]))} ${text}`] : [];
    }
    if (t === "ul" || t === "ol" || t === "menu" || t === "dir") return this.list(e);
    if (t === "blockquote") {
      const inner = this.blocks(e.children).join("\n\n");
      return inner ? [inner.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n")] : [];
    }
    if (t === "pre") return this.pre(e);
    if (t === "hr") return ["---"];
    if (t === "table") return this.table(e);
    if (t === "dl") {
      const lines: string[] = [];
      for (const c of e.children) {
        if (typeof c === "string" || this.skip(c)) continue;
        const text = squashInline(this.blocks(c.children).join(" "));
        if (!text) continue;
        lines.push(c.tag === "dt" ? `**${text}**` : text);
      }
      return lines.length ? [lines.join("\n")] : [];
    }
    return this.blocks(e.children);
  }

  list(e: El): string[] {
    const ordered = e.tag === "ol";
    let n = ordered ? Math.max(0, Number(e.attrs.start) || 1) : 0;
    const items: string[] = [];
    for (const c of e.children) {
      if (typeof c === "string" || this.skip(c)) continue;
      const body = c.tag === "li" ? this.blocks(c.children).join("\n") : this.block(c).join("\n");
      if (!body.trim()) continue;
      const marker = ordered ? `${n++}. ` : "- ";
      const pad = " ".repeat(marker.length);
      items.push(body.split("\n").map((l, i) => (i === 0 ? marker + l : l ? pad + l : l)).join("\n"));
    }
    return items.length ? [items.join("\n")] : [];
  }

  pre(e: El): string[] {
    const text = rawText(e).replace(/^\n/, "").replace(/\s+$/, "");
    if (!text) return [];
    const codeEl = e.children.find((c): c is El => typeof c !== "string" && c.tag === "code");
    const cls = `${e.attrs.class ?? ""} ${codeEl?.attrs.class ?? ""}`;
    const lang = /(?:language|lang)-([\w+#.-]+)/.exec(cls)?.[1] ?? "";
    const fence = text.includes("```") ? "~~~" : "```";
    return [`${fence}${lang}\n${text}\n${fence}`];
  }

  table(e: El): string[] {
    const rows: El[] = [];
    const collect = (n: El) => {
      for (const c of n.children) {
        if (typeof c === "string") continue;
        if (c.tag === "tr") rows.push(c);
        else if (c.tag === "thead" || c.tag === "tbody" || c.tag === "tfoot") collect(c);
      }
    };
    collect(e);
    const cells = rows.map((r) => r.children.filter((c): c is El => typeof c !== "string" && (c.tag === "td" || c.tag === "th") && !this.skip(c)));
    const width = Math.max(0, ...cells.map((r) => r.length));
    // A layout table (one column, or tables inside it) reads better as plain blocks.
    if (width < 2 || find(e, (x) => x.tag === "table").length) return this.blocks(e.children);
    const text = cells.map((r) => {
      const row = r.map((c) => squashInline(this.blocks(c.children).join(" ")).replace(/\|/g, "\\|"));
      while (row.length < width) row.push("");
      return row;
    }).filter((r) => r.some((c) => c));
    if (!text.length) return [];
    const line = (r: string[]) => `| ${r.join(" | ")} |`;
    return [[line(text[0]), line(text[0].map(() => "---")), ...text.slice(1).map(line)].join("\n")];
  }

  inlineOf(nodes: Node[]): string {
    let s = "";
    let prevEl = false;
    for (const n of nodes) {
      if (typeof n === "string") { s += escapeText(collapse(n)); prevEl = false; }
      else if (!this.skip(n)) {
        if (BLOCK.has(n.tag)) { s += ` ${this.inlineOf(n.children)} `; prevEl = false; }
        else { s = joinInline(s, this.inline(n), prevEl); prevEl = n.tag !== "br"; }
      }
    }
    return s;
  }

  inline(e: El): string {
    const t = e.tag;
    if (t === "br") return BR;
    if (t === "img") return this.image(e);
    if (t === "a") {
      const inner = squashInline(this.inlineOf(e.children)) || escapeText(collapse(e.attrs["aria-label"] ?? e.attrs.title ?? "")).trim();
      const href = this.opts.links ? this.url(e.attrs.href) : null;
      if (!inner) return "";
      return href ? `[${inner}](${href})` : inner;
    }
    if (t === "code" || t === "kbd" || t === "samp") {
      const code = collapse(rawText(e)).trim();
      if (!code) return "";
      const tick = code.includes("`") ? "``" : "`";
      return `${tick}${code}${tick}`;
    }
    const inner = this.inlineOf(e.children);
    if (t === "strong" || t === "b") return wrap(inner, "**");
    if (t === "em" || t === "i" || t === "cite") return wrap(inner, "*");
    if (t === "del" || t === "s" || t === "strike") return wrap(inner, "~~");
    return inner;
  }

  image(e: El): string {
    if (!this.opts.images) return "";
    const a = e.attrs;
    if ((a.width === "1" || a.width === "0") && (a.height === "1" || a.height === "0")) return "";
    const srcset = (a.srcset ?? a["data-srcset"] ?? "").split(",")[0]?.trim().split(/\s+/)[0];
    const src = this.url([a["data-src"], a["data-lazy-src"], a.src, srcset].find((x) => x && !x.startsWith("data:")));
    if (!src) return "";
    const alt = collapse(a.alt ?? "").trim().replace(/[\[\]]/g, "");
    return `![${alt}](${src})`;
  }
}

const BR = "\u0000br\u0000";

/**
 * Appends an inline element. Two elements with nothing between them (<strong>Before</strong><span>Our demo</span>) are
 * often laid out as separate lines by CSS; a space goes between them when the second starts with a capital or a digit,
 * so labels do not run together while split words ("your" + "company.com", letter-by-letter animations) stay joined.
 */
function joinInline(buf: string, piece: string, prevWasElement: boolean): string {
  if (prevWasElement && /[\p{L}\p{N}*)\]]$/u.test(buf) && /^(?:\*{1,2}|~~|\[|!\[)?[\p{Lu}\p{N}]/u.test(piece)) return `${buf} ${piece}`;
  return buf + piece;
}

function collapse(s: string): string {
  return s.replace(/[\s\u00a0]+/g, " ");
}

function escapeText(s: string): string {
  return s.replace(/([\\`*_[\]])/g, "\\$1");
}

function rawText(e: El): string {
  let s = "";
  for (const c of e.children) s += typeof c === "string" ? c : c.tag === "br" ? "\n" : rawText(c);
  return s;
}

function wrap(inner: string, mark: string): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!;
  return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : inner;
}

function squashInline(s: string): string {
  return s.replace(new RegExp(BR, "g"), " ").replace(/ {2,}/g, " ").trim();
}

function finishInline(s: string): string {
  const lines = s.split(BR).map((l) => l.replace(/ {2,}/g, " ").trim());
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  while (lines.length && !lines[0]) lines.shift();
  const out = lines.join("\n");
  // A paragraph that starts like Markdown syntax would turn into a heading, quote or list item.
  return out.replace(/^(#{1,6}\s|>|[-+]\s)/gm, "\\$1").replace(/^(\d+)([.)]\s)/gm, "$1\\$2");
}

/** Converts a page to Markdown. baseUrl resolves relative links (a <base href> in the page wins). */
export function htmlToMarkdown(html: string, baseUrl: string, options: MarkdownOptions = {}): MarkdownResult {
  const opts: Required<MarkdownOptions> = { images: options.images ?? true, links: options.links ?? true };
  const { root, title, base } = build(html);
  const resolvedBase = base ? resolveUrl(base, baseUrl)?.url ?? baseUrl : baseUrl;
  const body = find(root, (e) => e.tag === "body")[0] ?? root;
  const visible = (e: El) => !hidden(e);
  const main = find(body, (e) => (e.tag === "main" || e.attrs.role === "main") && visible(e))[0];
  const articles = main ? [] : find(body, (e) => e.tag === "article" && visible(e));
  const pick: { el: El; root: MarkdownResult["root"] } = main ? { el: main, root: "main" } : articles.length === 1 ? { el: articles[0], root: "article" } : { el: body, root: "body" };
  const conv = new Converter(resolvedBase, opts, pick.root === "body");
  const md = conv.blocks(pick.el.children).join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  return { markdown: md ? md + "\n" : "", title, root: pick.root };
}

/** One page as a Markdown document: YAML front matter (url, title, description, crawled) then the content. */
export function markdownDocument(meta: { url: string; title: string; description: string; crawledAt: string }, markdown: string): string {
  // JSON strings are valid YAML double-quoted scalars, so quotes and colons in titles stay safe.
  const fm = [`url: ${JSON.stringify(meta.url)}`, `title: ${JSON.stringify(meta.title)}`];
  if (meta.description) fm.push(`description: ${JSON.stringify(meta.description)}`);
  if (meta.crawledAt) fm.push(`crawled: ${JSON.stringify(meta.crawledAt)}`);
  return `---\n${fm.join("\n")}\n---\n\n${markdown}`;
}

/** A file name for a page URL that is safe on Windows, macOS and Linux and unique within used. */
export function markdownFileName(url: string, used: Set<string>, mainHost = ""): string {
  let u: URL;
  try { u = new URL(url); } catch { u = new URL("https://invalid/"); }
  let slug = decodeURIComponentSafe(u.pathname).replace(/^\/+|\/+$/g, "").replace(/\/+/g, "__").replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/_{3,}/g, "__").slice(0, 120) || "index";
  if (mainHost && u.hostname !== mainHost) slug = `${u.hostname}__${slug}`;
  if (u.search) slug += `-q${hash(u.search)}`;
  slug = slug.replace(/^[.-]+/, "_");
  // Windows refuses these names even with an extension.
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(slug)) slug = `_${slug}`;
  let name = `${slug}.md`;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${slug}-${n}.md`;
  used.add(name.toLowerCase());
  return name;
}

function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, "0");
}
