// Checks JavaScript rendering end to end: a local site with one case per JavaScript-tab filter, crawled with
// render: "javascript" through the real headless browser (Chrome, Edge or Chromium must be installed).
// Usage: node test/test-render.ts
import http from "node:http";
import { Crawler } from "../core/crawler.ts";
import { analyze } from "../core/analyze.ts";
import { makeCtx, runFilters } from "../core/filters.ts";
import { htmlToMarkdown } from "../core/markdown.ts";
import { nodeFetcher } from "../node/fetch-node.ts";
import { createRenderer, findBrowser, browsersClosed } from "../node/render.ts";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); if (!ok) failed++; };
if (!findBrowser()) { console.log("SKIP  no Chrome, Edge or Chromium on this machine"); process.exit(0); }

const filler = "Plain words about the product we sell. ".repeat(12);
const doc = (title: string, body: string, head = "", script = "") =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="description" content="d">${head}</head><body>${body}${script ? `<script>${script}</script>` : ""}</body></html>`;
const pages: Record<string, string> = {
  "/": doc("Home", `<h1>Home</h1><p>${filler}</p><a href="/static">Static</a><a href="/js-title">t</a><a href="/js-shell">s</a><a href="/noindex-removed">n</a><a href="/canonical-added">c</a><a href="/errors">e</a><a href="/blocked">b</a><a href="/js-redirect">r</a><a href="/ajax#!state">a</a>`),
  "/static": doc("Static page", `<h1>Static</h1><p>${filler}</p>`),
  "/js-title": doc("Original title", `<h1>Original H1</h1><p>${filler}</p>`, "", "document.title='Changed title';document.querySelector('h1').textContent='Changed H1';"),
  "/js-shell": doc("Shell", `<div id="root"></div>`, "", `document.getElementById('root').innerHTML='<h1>App</h1><p>${filler}</p><a href="/only-js">Only JS</a>';`),
  "/only-js": doc("Only reachable with JavaScript", `<h1>Hidden</h1><p>${filler}</p>`),
  "/noindex-removed": doc("Noindex", `<h1>N</h1><p>${filler}</p>`, `<meta name="robots" content="noindex">`, "document.querySelector('meta[name=robots]').remove();"),
  "/canonical-added": doc("Canonical", `<h1>C</h1><p>${filler}</p>`, "", "const l=document.createElement('link');l.rel='canonical';l.href='https://example.com/canonical';document.head.appendChild(l);"),
  "/errors": doc("Errors", `<h1>E</h1><p>${filler}</p>`, "", "console.warn('deprecated thing');null.boom;"),
  "/blocked": doc("Blocked", `<h1>B</h1><p>${filler}</p><script src="/private/app.js"></script>`),
  "/js-redirect": doc("Redirecting", `<h1>R</h1><p>${filler}</p>`, "", "location.href='/static';"),
  "/ajax": doc("Ajax", `<h1>A</h1><p>${filler}</p>`, `<meta name="fragment" content="!">`),
};
let pageHits = 0;
const srv = http.createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (path === "/robots.txt") { res.setHeader("content-type", "text/plain"); res.end("User-agent: *\nDisallow: /private/\n"); return; }
  const html = pages[path];
  if (!html) { res.statusCode = 404; res.end("not found"); return; }
  pageHits++;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(html);
}).listen(0);
const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

const renderer = createRenderer({ concurrency: 3 });
const t0 = Date.now();
let result;
try {
  result = await new Crawler({ startUrl: `${base}/`, maxUrls: 60, concurrency: 3, checkExternal: false, siteChecks: false, render: "javascript", renderWaitMs: 2000, storeMarkdown: true }, nodeFetcher, { render: (r) => renderer.render(r) }).run();
} finally {
  await renderer.close();
  srv.close();
}
console.log(`      crawled ${result.records.length} URLs in ${Date.now() - t0} ms with ${renderer.browser()}`);
const rec = (p: string) => result.records.find((r) => r.url === `${base}${p}`)!;
const res = runFilters(makeCtx(result, analyze(result)));
const inFilter = (name: string) => res.find((f) => `${f.tab}: ${f.name}` === name)!.urls.map((id) => result.records[id].url.replace(base, ""));

check("every HTML page was rendered", result.records.filter((r) => r.page).every((r) => r.render?.ok), result.records.filter((r) => r.page && !r.render?.ok).map((r) => r.url).join(","));
check("the browser is served the fetched page (one request per page)", pageHits === result.records.filter((r) => r.status === 200).length, `${pageHits} page hits`);
check("title updated by JavaScript", JSON.stringify(inFilter("JavaScript: Page Title Updated by JavaScript")) === '["/js-title"]', inFilter("JavaScript: Page Title Updated by JavaScript").join());
check("H1 updated by JavaScript", inFilter("JavaScript: H1 Updated by JavaScript").includes("/js-title"));
check("analysis uses the rendered title", rec("/js-title").page?.titles[0]?.text === "Changed title");
check("H1 only in rendered HTML", inFilter("JavaScript: H1 Only in Rendered HTML").includes("/js-shell"));
check("JavaScript content on the shell page", inFilter("JavaScript: Contains JavaScript Content").includes("/js-shell"));
check("JavaScript links on the shell page", JSON.stringify(inFilter("JavaScript: Contains JavaScript Links")) === '["/js-shell"]', inFilter("JavaScript: Contains JavaScript Links").join());
check("link that exists only after JavaScript is crawled", rec("/only-js")?.status === 200);
check("shell page is still empty without JavaScript (judged on the HTML as served)", inFilter("Content: Empty Without JavaScript").includes("/js-shell"));
check("noindex only in original HTML", JSON.stringify(inFilter("JavaScript: Noindex Only in Original HTML")) === '["/noindex-removed"]');
check("canonical only in rendered HTML", JSON.stringify(inFilter("JavaScript: Canonical Only in Rendered HTML")) === '["/canonical-added"]');
check("JavaScript errors", JSON.stringify(inFilter("JavaScript: Pages with JavaScript Errors")) === '["/errors"]', inFilter("JavaScript: Pages with JavaScript Errors").join());
check("error text kept", (rec("/errors").render?.errors[0] ?? "").includes("TypeError"), rec("/errors").render?.errors[0]);
check("JavaScript warnings", inFilter("JavaScript: Pages with JavaScript Warnings").includes("/errors"));
check("blocked resource reported on the page", JSON.stringify(inFilter("JavaScript: Pages with Blocked Resources")) === '["/blocked"]');
check("blocked resource rule", rec("/blocked").render?.blocked[0]?.rule === "Disallow: /private/", JSON.stringify(rec("/blocked").render?.blocked));
check("JavaScript redirect", rec("/js-redirect").redirectType === "JavaScript Redirect" && rec("/js-redirect").redirectUrl === `${base}/static`, `${rec("/js-redirect").redirectType} ${rec("/js-redirect").redirectUrl}`);
check("Redirection (JavaScript) filter", inFilter("Response Codes: Internal Redirection (JavaScript)").includes("/js-redirect"));
check("old AJAX #! link", JSON.stringify(inFilter("JavaScript: Uses Old AJAX Crawling Scheme URLs")) === '["/ajax"]');
check("old AJAX meta fragment", JSON.stringify(inFilter("JavaScript: Uses Old AJAX Crawling Scheme Meta Fragment Tag")) === '["/ajax"]');
check("static page clean", !res.filter((f) => f.tab === "JavaScript").some((f) => f.urls.some((id) => result.records[id].url === `${base}/static`)));
check("Markdown comes from the rendered page", (rec("/js-shell").markdown ?? "").includes("# App"), JSON.stringify(rec("/js-shell").markdown?.slice(0, 60)));
check("Markdown of the same page as served is empty", htmlToMarkdown(pages["/js-shell"], `${base}/js-shell`).markdown === "");
check("no rendering failures", inFilter("JavaScript: Rendering Failed").length === 0);

/* Pages that keep the browser busy or answer oddly must not hold a crawl, and waiting for a tab is not page time. */
{
  const r = createRenderer({ concurrency: 1 }), body = (b: string) => new TextEncoder().encode(doc("T", b));
  const req = { status: 200, headers: [["content-type", "text/html; charset=utf-8"]] as [string, string][], userAgent: "x", timeoutMs: 3000, waitMs: 600, blocked: async () => null };
  const busy = (ms: number) => `<p>x</p><script>const s=Date.now();while(Date.now()-s<${ms});</script>`;
  const queued = await Promise.all([1, 2, 3, 4, 5].map((i) => r.render({ ...req, url: `http://example.test/${i}`, body: body(busy(900)) })));
  check("waiting for a free tab is not page time", queued.every((x) => !x.error && !x.warnings.length && x.timeMs < 3000), queued.map((x) => x.timeMs).join(" "));
  const odd = await r.render({ ...req, headers: [...req.headers, ["bad name", "a\nb"]], url: "http://example.test/odd", body: body("<p>kept</p>") });
  check("a header the browser refuses does not lose the page", !odd.error && odd.html.includes("kept"), String(odd.error));
  const t0 = Date.now(), loop = await r.render({ ...req, url: "http://example.test/loop", body: body("<script>setTimeout(()=>{for(;;);},200)</script>") });
  check("an endless loop in a page ends as an error", !!loop.error && Date.now() - t0 < 15_000, `${loop.error}, ${Date.now() - t0} ms`);
  const after = await r.render({ ...req, url: "http://example.test/after", body: body("<p>next</p>") });
  check("the next page renders after it", after.html.includes("next"), String(after.error));
  void r.close();
  await browsersClosed();
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
