// Checks the HTML to Markdown conversion, the export file names and the crawl option, offline.
// Usage: node test/test-markdown.ts
import { htmlToMarkdown, markdownDocument, markdownFileName } from "../core/markdown.ts";
import { Crawler } from "../core/crawler.ts";
import type { Fetcher } from "../core/fetcher.ts";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); if (!ok) failed++; };
const md = (html: string, base = "https://ex.com/a/") => htmlToMarkdown(html, base);

const page = `<!doctype html><html><head><title>Test &amp; page</title><base href="/sub/"></head><body>
<header><nav><a href="/">Home</a><a href="/b">Blog</a></nav><a class="skip-link" href="#c">Skip</a></header>
<div id="cookie-notice">We use cookies <button>OK</button></div>
<main id=c><h1>Main  <em>title</em></h1><p>First para with <a href="page?x=1">a link</a>, <strong>bold </strong>and snake_case.<br>Second line.
<p>Unclosed para two <img src="img.png" alt="An image"> end.
<ul><li>One<li>Two<ul><li>Nested <code>x*y</code></ul><li>Three</ul>
<ol start=3><li>Three<li>Four</ol>
<table><tr><th>Name<th>Price</tr><tr><td>A | B<td>10 €</table>
<pre><code class="language-js">const a = 1;
if (a) { go(); }</code></pre>
<blockquote><p>Quote one</p><p>Quote two</p></blockquote>
<dl><dt>Term<dd>Definition</dl>
<p>1. not a list</p><form><label>Email</label><input name=e><p>Form note</p><button>Send</button></form>
<span style="display:none">hidden css</span><span aria-hidden="true">hidden aria</span><span class="sr-only">screen reader</span>
<script>var x='<p>no script</p>'</script><noscript><img src="px.gif"></noscript>
<img src="data:image/gif;base64,R0l" data-src="/lazy.jpg" alt="Lazy"><img src="/pixel.gif" width="1" height="1" alt="">
<a href="javascript:void(0)">JS link</a> <a href="#top">Top</a> <a href="mailto:a@b.c">Mail</a>
</main><footer>Footer stuff</footer></body></html>`;
const r = md(page);
const out = r.markdown;
check("root is <main>", r.root === "main");
check("title read from <title> with entities", r.title === "Test & page", r.title);
check("h1 with emphasis", out.startsWith("# Main *title*\n"));
check("links absolute against <base href>", out.includes("[a link](https://ex.com/sub/page?x=1)"));
check("bold keeps the space outside the marks", out.includes("**bold** and"));
check("underscore escaped", out.includes("snake\\_case"));
check("<br> is a line break", out.includes("snake\\_case.\nSecond line."));
check("unclosed <p> closes at the next <p>", out.includes("\n\nUnclosed para two ![An image](https://ex.com/sub/img.png) end."));
check("nested list", out.includes("- One\n- Two\n  - Nested `x*y`\n- Three"));
check("ordered list keeps start", out.includes("3. Three\n4. Four"));
check("table with header and escaped pipe", out.includes("| Name | Price |\n| --- | --- |\n| A \\| B | 10 € |"));
check("pre becomes a fenced block with language", out.includes("```js\nconst a = 1;\nif (a) { go(); }\n```"));
check("blockquote", out.includes("> Quote one\n>\n> Quote two"));
check("definition list", out.includes("**Term**\nDefinition"));
check("text that looks like a list item is escaped", out.includes("1\\. not a list"));
check("form controls dropped, form text kept", !out.includes("Email") && !out.includes("Send") && out.includes("Form note"));
check("hidden, aria-hidden and screen-reader text dropped", !/hidden css|hidden aria|screen reader/.test(out));
check("script and noscript dropped", !out.includes("no script") && !out.includes("px.gif"));
check("lazy image uses data-src", out.includes("![Lazy](https://ex.com/lazy.jpg)"));
check("1x1 tracking pixel dropped", !out.includes("pixel.gif"));
check("javascript: and #fragment links keep only text", out.includes("JS link Top") && !out.includes("javascript:"));
check("mailto link kept", out.includes("[Mail](mailto:a@b.c)"));
check("nav, header, footer and cookie notice outside", !/Home|Blog|Skip|cookies|Footer stuff/.test(out));

const two = md(`<body><header class=site><a href=/>Logo</a></header><article><header><h1>Post</h1><p>By me</p></header><p>Body text.</p><footer>Tags: x</footer></article><article><p>Other</p></article><aside>Sidebar</aside><footer>Site footer</footer></body>`);
check("two <article>: whole body", two.root === "body");
check("body mode drops the site header, footer and aside", !/Logo|Sidebar|Site footer/.test(two.markdown));
check("body mode keeps an article's own header and footer", two.markdown.includes("# Post") && two.markdown.includes("By me") && two.markdown.includes("Tags: x"));
const one = md(`<body><div class=menu><a href=/x>X</a></div><article><h1>Only</h1><p>Text</p></article></body>`);
check("one <article> is the root", one.root === "article" && one.markdown === "# Only\n\nText\n");
const layout = md(`<body><table><tr><td><h2>Layout</h2><p>Cell text</p></td></tr></table></body>`);
check("one-column table read as blocks", layout.markdown === "## Layout\n\nCell text\n", JSON.stringify(layout.markdown));
const card = md(`<main><a href="/card"><div><h3>Card</h3><p>Text</p></div></a></main>`);
check("link around blocks keeps the blocks", card.markdown === "### Card\n\nText\n", JSON.stringify(card.markdown));
const glued = (h: string) => md(`<main><p>${h}</p></main>`).markdown.trim();
check("adjacent label elements get a space", glued("<strong>Before</strong><span>Our demo</span>") === "**Before** Our demo");
check("split lowercase word stays joined", glued("<span>Your website</span><span>yourcompany.com</span>") === "Your websiteyourcompany.com");
check("letter-by-letter spans stay one word", glued("<span>H</span><span>e</span><span>llo</span> <span>W</span><span>orld</span>") === "Hello World");
check("text then element is not split", glued("Pengu<span>Insights</span>") === "PenguInsights");
check("empty page gives empty Markdown", md("<html><body><script>x</script></body></html>").markdown === "");

const used = new Set<string>();
check("file name: home is index.md", markdownFileName("https://ex.com/", used, "ex.com") === "index.md");
check("file name: path joined with __", markdownFileName("https://ex.com/blog/post-1/", used, "ex.com") === "blog__post-1.md");
check("file name: case-insensitive collision gets -2", markdownFileName("https://ex.com/BLOG/post-1", used, "ex.com") === "BLOG__post-1-2.md");
check("file name: query adds a hash", /^a-q[0-9a-f]{8}\.md$/.test(markdownFileName("https://ex.com/a?x=1", used, "ex.com")));
check("file name: other host prefixed", markdownFileName("https://sub.ex.com/x", used, "ex.com") === "sub.ex.com__x.md");
check("file name: Windows reserved name", markdownFileName("https://ex.com/con", used, "ex.com") === "_con.md");
check("file name: no leading dot", markdownFileName("https://ex.com/.env", used, "ex.com") === "_env.md");
const doc = markdownDocument({ url: "https://ex.com/", title: 'A: "quoted"', description: "", crawledAt: "2026-12-20T10:00:00Z" }, "# Hi\n");
check("front matter quotes the title", doc.startsWith('---\nurl: "https://ex.com/"\ntitle: "A: \\"quoted\\""\ncrawled: "2026-12-20T10:00:00Z"\n---\n\n# Hi\n'), JSON.stringify(doc));

// The crawl option keeps Markdown for internal HTML pages only.
const enc = new TextEncoder();
const site: Record<string, string> = {
  "https://md.test/": `<html><head><title>Home</title></head><body><nav><a href="/about">About</a></nav><main><h1>Home</h1><p>Welcome. <a href="/about">About us</a></p></main></body></html>`,
  "https://md.test/about": `<html><head><title>About</title></head><body><main><h1>About</h1><p>We sell things.</p></main></body></html>`,
};
const fetcher: Fetcher = async (req) => {
  const html = site[req.url];
  const body = html ?? (req.url.endsWith("robots.txt") ? "" : "missing");
  return { status: html ? 200 : 404, statusText: "", headers: [["content-type", html ? "text/html; charset=utf-8" : "text/plain"]], body: req.readBody ? enc.encode(body) : null, transferredBytes: null, httpVersion: "1.1", timeMs: 1, truncated: false };
};
const res = await new Crawler({ startUrl: "https://md.test/", maxUrls: 10, checkExternal: false, siteChecks: false, storeMarkdown: true }, fetcher).run();
const home = res.records.find((x) => x.url === "https://md.test/");
check("crawl keeps Markdown with markdown option", home?.markdown === "# Home\n\nWelcome. [About us](https://md.test/about)\n", JSON.stringify(home?.markdown));
const plain = await new Crawler({ startUrl: "https://md.test/", maxUrls: 10, checkExternal: false, siteChecks: false }, fetcher).run();
check("no Markdown without the option", plain.records.every((x) => x.markdown === undefined));

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
