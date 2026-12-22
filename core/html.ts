/**
 * Minimal streaming HTML tokenizer. No dependencies, runs in Node, Deno and browsers.
 *
 * It is not a full HTML5 tree builder: it emits start tags, end tags and text in source
 * order, decodes entities, and treats script/style/title/textarea/noscript as raw text so
 * markup inside them is never mistaken for links. Tree-level rules the crawler needs
 * (where <head> ends, nav/footer containment) are applied by the page extractor.
 */

export type Attrs = Record<string, string>;

export interface TokenHandler {
  start(name: string, attrs: Attrs, selfClosing: boolean, pos: number): void;
  end(name: string, pos: number): void;
  text(text: string, pos: number): void;
  /** Content of raw-text elements (script, style, title, textarea, noscript...). */
  raw(name: string, attrs: Attrs, content: string, pos: number): void;
  comment?(text: string, pos: number): void;
}

// noscript and template are parsed as markup, as jsoup (and so the reference crawler) does: links inside them count.
const RAW_TEXT = new Set(["script", "style", "title", "textarea", "xmp", "noembed", "noframes"]);
const RCDATA = new Set(["title", "textarea"]);

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", reg: "®", trade: "™",
  hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", sbquo: "‚",
  bdquo: "„", laquo: "«", raquo: "»", bull: "•", middot: "·", deg: "°", times: "×", divide: "÷",
  euro: "€", pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶", iexcl: "¡", iquest: "¿",
  shy: "\u00ad", zwj: "\u200d", zwnj: "\u200c", thinsp: "\u2009", ensp: "\u2002", emsp: "\u2003",
  aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", yacute: "ý", ntilde: "ñ",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Yacute: "Ý", Ntilde: "Ñ",
  agrave: "à", egrave: "è", igrave: "ì", ograve: "ò", ugrave: "ù", Agrave: "À", Egrave: "È",
  acirc: "â", ecirc: "ê", icirc: "î", ocirc: "ô", ucirc: "û", Acirc: "Â", Ecirc: "Ê", Ocirc: "Ô",
  auml: "ä", euml: "ë", iuml: "ï", ouml: "ö", uuml: "ü", yuml: "ÿ", Auml: "Ä", Euml: "Ë", Ouml: "Ö", Uuml: "Ü",
  atilde: "ã", otilde: "õ", Atilde: "Ã", Otilde: "Õ", aring: "å", Aring: "Å", aelig: "æ", AElig: "Æ",
  ccedil: "ç", Ccedil: "Ç", oslash: "ø", Oslash: "Ø", szlig: "ß", ordf: "ª", ordm: "º",
  rarr: "→", larr: "←", uarr: "↑", darr: "↓", harr: "↔", check: "✓", star: "☆", hearts: "♥",
  frac12: "½", frac14: "¼", frac34: "¾", sup2: "²", sup3: "³", plusmn: "±", micro: "µ",
};

const ENTITY_RE = /&(#[xX][0-9a-fA-F]{1,6};?|#[0-9]{1,7};?|[a-zA-Z][a-zA-Z0-9]{1,31};)/g;

export function decodeEntities(s: string): string {
  if (s.indexOf("&") < 0) return s;
  return s.replace(ENTITY_RE, (m, body: string) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const n = parseInt(body.slice(hex ? 2 : 1).replace(";", ""), hex ? 16 : 10);
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return "\ufffd";
      return String.fromCodePoint(n);
    }
    const name = body.slice(0, -1);
    return NAMED[name] ?? m;
  });
}

function isLetter(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}
function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 12 || c === 13;
}

export function tokenize(html: string, h: TokenHandler): void {
  const n = html.length;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      h.text(decodeEntities(html.slice(i)), i);
      break;
    }
    if (lt > i) h.text(decodeEntities(html.slice(i, lt)), i);
    const c = html.charCodeAt(lt + 1);
    // Comment
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (h.comment) h.comment(html.slice(lt + 4, end < 0 ? n : end), lt);
      i = end < 0 ? n : end + 3;
      continue;
    }
    // Doctype, CDATA, processing instruction
    if (c === 33 /* ! */ || c === 63 /* ? */) {
      const end = html.indexOf(">", lt);
      i = end < 0 ? n : end + 1;
      continue;
    }
    // End tag
    if (c === 47 /* / */) {
      if (isLetter(html.charCodeAt(lt + 2))) {
        let j = lt + 2;
        while (j < n && !isSpace(html.charCodeAt(j)) && html[j] !== ">" && html[j] !== "/") j++;
        const name = html.slice(lt + 2, j).toLowerCase();
        const end = html.indexOf(">", j);
        h.end(name, lt);
        i = end < 0 ? n : end + 1;
      } else {
        const end = html.indexOf(">", lt);
        i = end < 0 ? n : end + 1; // bogus comment
      }
      continue;
    }
    if (!isLetter(c)) {
      h.text("<", lt);
      i = lt + 1;
      continue;
    }
    // Start tag
    let j = lt + 1;
    while (j < n && !isSpace(html.charCodeAt(j)) && html[j] !== ">" && html[j] !== "/") j++;
    const name = html.slice(lt + 1, j).toLowerCase();
    const attrs: Attrs = {};
    let selfClosing = false;
    for (;;) {
      while (j < n && (isSpace(html.charCodeAt(j)) || (html[j] === "/" && html[j + 1] !== ">"))) j++;
      if (j >= n) break;
      if (html[j] === ">") { j++; break; }
      if (html[j] === "/" && html[j + 1] === ">") { selfClosing = true; j += 2; break; }
      const ns = j;
      while (j < n && !isSpace(html.charCodeAt(j)) && html[j] !== "=" && html[j] !== ">" && !(html[j] === "/" && html[j + 1] === ">")) j++;
      const an = html.slice(ns, j).toLowerCase();
      while (j < n && isSpace(html.charCodeAt(j))) j++;
      let value = "";
      if (html[j] === "=") {
        j++;
        while (j < n && isSpace(html.charCodeAt(j))) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const close = html.indexOf(q, j + 1);
          value = html.slice(j + 1, close < 0 ? n : close);
          j = close < 0 ? n : close + 1;
        } else {
          const vs = j;
          while (j < n && !isSpace(html.charCodeAt(j)) && html[j] !== ">") j++;
          value = html.slice(vs, j);
        }
      }
      if (an && !(an in attrs)) attrs[an] = decodeEntities(value);
    }
    h.start(name, attrs, selfClosing, lt);
    if (RAW_TEXT.has(name) && !selfClosing) {
      const re = new RegExp(`</${name}[\\s/>]`, "ig");
      re.lastIndex = j;
      const m = re.exec(html);
      const endAt = m ? m.index : n;
      const content = html.slice(j, endAt);
      h.raw(name, attrs, RCDATA.has(name) ? decodeEntities(content) : content, j);
      h.end(name, endAt);
      const gt = m ? html.indexOf(">", m.index) : -1;
      i = gt < 0 ? n : gt + 1;
    } else {
      i = j;
    }
  }
}

/** Collapses runs of whitespace (including NBSP) and trims. */
export function squash(s: string): string {
  return s.replace(/[\s\u00a0]+/g, " ").trim();
}
