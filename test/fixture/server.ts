/**
 * Local test site with known faults, to crawl with Pengu Spider.
 *
 *   node test/fixture/server.ts [port]        (default 8899, bound to 127.0.0.1)
 *
 * Start URL: http://127.0.0.1:8899/ . Links to http://localhost:8899/... are a different host,
 * so the crawler treats them as external links whose responses we also control.
 * Every page is generated from the table below; nothing is random between runs.
 */
import { createServer, type ServerResponse } from "node:http";

const PORT = Number(process.argv[2] ?? 8899);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const EXT = `http://localhost:${PORT}`;

// ---------- deterministic filler text, different on every page ----------
const VOCAB = ("time day way man thing life child world school state family group country problem hand part place case week company system program question work government number night point home water room mother area money story fact month lot right study book eye job word business issue side kind head house service friend father power hour game line end member law car city community name team minute idea kid body information back parent face others level office door health person art war history party result change morning reason research girl guy moment air teacher force education foot boy age policy process music market sense nation plan college interest death experience effect use class control care field development role effort rate heart drug show leader light voice wife police mind price report decision son view relationship town road arm difference value building action model season society tax director position player record paper space ground form event official matter center couple site project activity star table need court oil situation cost industry figure street image phone data picture practice piece land product doctor wall patient worker news test movie north love support technology step baby computer type attention film tree source organization hair window evidence population truth song store wind chance").split(" ");
const VERBS = "takes makes finds gives tells feels leaves calls keeps holds brings shows hears plays runs moves likes lives builds sends opens reads grows wins pays meets".split(" ");
function rng(seed: string) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 1_000_000) / 1_000_000; };
}
function filler(seed: string, words = 260): string {
  const r = rng(seed);
  const pick = (a: string[]) => a[Math.floor(r() * a.length)];
  const out: string[] = [];
  let n = 0;
  while (n < words) {
    const len = 7 + Math.floor(r() * 6);
    const w = [pick(VOCAB), pick(VERBS)];
    while (w.length < len) w.push(pick(VOCAB));
    w[0] = w[0][0].toUpperCase() + w[0].slice(1);
    out.push(w.join(" ") + ".");
    n += w.length;
  }
  const paras: string[] = [];
  for (let i = 0; i < out.length; i += 5) paras.push(`<p>${out.slice(i, i + 5).join(" ")}</p>`);
  return paras.join("\n");
}

// ---------- page builder ----------
interface P {
  title?: string | null;          // null: no <title>
  desc?: string | null;           // null: no meta description
  h1?: string | null;
  h2?: string | null;
  canonical?: string | null;      // default: self; null: none
  lang?: string | null;
  head?: string;                  // extra head markup
  body?: string;                  // replaces the default body content after the headings
  text?: string | null;           // replaces filler; null: no filler
  viewport?: boolean;
  raw?: string;                   // complete document, used as is
  status?: number;
  headers?: Record<string, string>;
  nav?: boolean;
}
interface Route { status: number; headers: Record<string, string>; body: string | Buffer; destroy?: boolean }
const routes = new Map<string, Route>();

function html(path: string, p: P): void {
  const self = ORIGIN + path;
  const t = p.title === undefined ? `Test site page ${path} with a known result` : p.title;
  const d = p.desc === undefined ? `Test page ${path} used to check crawler output on a site whose faults are known in advance.` : p.desc;
  const h1 = p.h1 === undefined ? `Heading for ${path}` : p.h1;
  const h2 = p.h2 === undefined ? `Section of ${path}` : p.h2;
  const canon = p.canonical === undefined ? self : p.canonical;
  const body = p.raw ?? `<!DOCTYPE html>
<html${p.lang === null ? "" : ` lang="${p.lang ?? "en"}"`}>
<head>
<meta charset="utf-8">
${p.viewport === false ? "" : `<meta name="viewport" content="width=device-width, initial-scale=1">`}
${t === null ? "" : `<title>${t}</title>`}
${d === null ? "" : `<meta name="description" content="${d}">`}
${canon === null ? "" : `<link rel="canonical" href="${canon}">`}
${p.head ?? ""}
</head>
<body>
${p.nav === false ? "" : `<header><nav><a href="/">Home</a></nav></header>`}
<main>
${h1 === null ? "" : `<h1>${h1}</h1>`}
${h2 === null ? "" : `<h2>${h2}</h2>`}
${p.body ?? ""}
${p.text === null ? "" : p.text ?? filler(path)}
</main>
</body>
</html>`;
  routes.set(path, { status: p.status ?? 200, headers: { "content-type": "text/html; charset=utf-8", ...(p.headers ?? {}) }, body });
}
function redirect(path: string, status: number, to: string): void {
  routes.set(path, { status, headers: { location: to, "content-type": "text/html; charset=utf-8" }, body: `<html><body>Moved to <a href="${to}">${to}</a></body></html>` });
}
function plain(path: string, status: number, body = "", type = "text/html; charset=utf-8", headers: Record<string, string> = {}): void {
  routes.set(path, { status, headers: { "content-type": type, ...headers }, body });
}
const sections: Record<string, string[]> = {};
function section(name: string, paths: string[], extra = ""): void {
  sections[name] = paths;
  html(`/${name}/`, { title: `Section ${name} of the fixture site`, desc: `Index of the ${name} pages of the test site with known faults.`, h1: `Section ${name}`, body: `<ul>${paths.map((p) => `<li><a href="${p}">${p}</a></li>`).join("")}</ul>${extra}` });
}

// ---------- tiny binary assets ----------
const PNG_1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const bigPng = Buffer.concat([PNG_1x1, Buffer.alloc(150 * 1024, 7)]);     // 150 KiB, over 100 kB
const hugePng = Buffer.concat([PNG_1x1, Buffer.alloc(2200 * 1024, 7)]);   // over 2 MB
routes.set("/img/ok.png", { status: 200, headers: { "content-type": "image/png" }, body: PNG_1x1 });
routes.set("/img/ok2.png", { status: 200, headers: { "content-type": "image/png" }, body: PNG_1x1 });
routes.set("/img/big.png", { status: 200, headers: { "content-type": "image/png" }, body: bigPng });
routes.set("/img/huge.png", { status: 200, headers: { "content-type": "image/png" }, body: hugePng });
routes.set("/img/og.png", { status: 200, headers: { "content-type": "image/png" }, body: PNG_1x1 });
plain("/img/missing.png", 404, "<html><body>Not found</body></html>");
plain("/assets/site.css", 200, "body{font-family:sans-serif}", "text/css");
plain("/assets/app.js", 200, "console.log('fixture');", "application/javascript");

// ---------- titles ----------
const T = "/titles";
html(`${T}/missing`, { title: null });
html(`${T}/dup-a`, { title: "Duplicated title shared by two fixture pages" });
html(`${T}/dup-b`, { title: "Duplicated title shared by two fixture pages" });
html(`${T}/long`, { title: "This title is deliberately written to be much longer than sixty characters for testing" });
html(`${T}/short`, { title: "Short" });
html(`${T}/same-as-h1`, { title: "Identical title and heading text", h1: "Identical title and heading text" });
html(`${T}/multiple`, { head: "<title>Second title tag on the same page</title>" });
html(`${T}/outside-head`, { title: null, body: "<title>Title placed inside the body element</title>" });
html(`${T}/wide`, { title: "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW" });
section("titles", [`${T}/missing`, `${T}/dup-a`, `${T}/dup-b`, `${T}/long`, `${T}/short`, `${T}/same-as-h1`, `${T}/multiple`, `${T}/outside-head`, `${T}/wide`]);

// ---------- meta description ----------
const M = "/meta";
html(`${M}/missing`, { desc: null });
html(`${M}/dup-a`, { desc: "This meta description is shared by two different fixture pages on purpose for the test." });
html(`${M}/dup-b`, { desc: "This meta description is shared by two different fixture pages on purpose for the test." });
html(`${M}/long`, { desc: "This meta description is deliberately far longer than the usual limit of one hundred and fifty five characters, so that every crawler should flag it as being over the length limit for descriptions." });
html(`${M}/short`, { desc: "Too short." });
html(`${M}/multiple`, { head: `<meta name="description" content="A second meta description on the same page for the multiple test.">` });
html(`${M}/outside-head`, { desc: null, body: `<meta name="description" content="Meta description placed in the body element for the outside head test.">` });
html(`${M}/keywords`, { head: `<meta name="keywords" content="crawler, fixture, test">` });
html(`${M}/keywords-multiple`, { head: `<meta name="keywords" content="one, two"><meta name="keywords" content="three, four">` });
section("meta", [`${M}/missing`, `${M}/dup-a`, `${M}/dup-b`, `${M}/long`, `${M}/short`, `${M}/multiple`, `${M}/outside-head`, `${M}/keywords`, `${M}/keywords-multiple`]);

// ---------- headings ----------
const H = "/headings";
html(`${H}/h1-missing`, { h1: null });
html(`${H}/h1-dup-a`, { h1: "Duplicated main heading on two pages" });
html(`${H}/h1-dup-b`, { h1: "Duplicated main heading on two pages" });
html(`${H}/h1-multiple`, { body: "<h1>A second main heading on this page</h1>" });
html(`${H}/h1-long`, { h1: "This main heading is written to be far longer than seventy characters in total length" });
html(`${H}/h1-alt`, { h1: null, body: `<h1><img src="/img/ok.png" alt="Heading text that only exists as image alt text" width="1" height="1"></h1>` });
html(`${H}/h1-non-sequential`, { h1: null, h2: null, body: "<h2>Second level heading appears first</h2><h1>Main heading comes after</h1>" });
html(`${H}/h2-missing`, { h2: null });
html(`${H}/h2-dup-a`, { h2: "Duplicated second level heading text" });
html(`${H}/h2-dup-b`, { h2: "Duplicated second level heading text" });
html(`${H}/h2-multiple`, { body: "<h2>Another second level heading</h2>" });
html(`${H}/h2-long`, { h2: "This second level heading is written to be far longer than seventy characters in length" });
html(`${H}/h2-non-sequential`, { h2: null, body: "<h3>Third level heading before any second level</h3><h2>Second level heading after</h2>" });
section("headings", [`${H}/h1-missing`, `${H}/h1-dup-a`, `${H}/h1-dup-b`, `${H}/h1-multiple`, `${H}/h1-long`, `${H}/h1-alt`, `${H}/h1-non-sequential`, `${H}/h2-missing`, `${H}/h2-dup-a`, `${H}/h2-dup-b`, `${H}/h2-multiple`, `${H}/h2-long`, `${H}/h2-non-sequential`]);

// ---------- content ----------
const C = "/content";
const dupText = filler("shared-duplicate-text");
// exact duplicates: byte-identical HTML and no canonical, so both stay indexable
html(`${C}/exact-a`, { title: "Exact duplicate page", desc: "Exact duplicate page used twice", h1: "Exact duplicate", h2: "Body", canonical: null, text: dupText });
html(`${C}/low`, { text: "<p>Only a few words on this page.</p>" });
html(`${C}/lorem`, { text: `<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>${filler("lorem")}` });
html(`${C}/near-a`, { text: filler("near-base") });
html(`${C}/near-b`, { text: filler("near-base").replace("<p>", "<p>One extra sentence makes this page slightly different. ") });
html(`${C}/difficult`, { text: `<p>${Array.from({ length: 40 }, (_, i) => `Institutional organizational interdependencies necessitate comprehensive administrative reconsideration ${i % 2 ? "internationally" : "systematically"}.`).join(" ")}</p>` });
html(`${C}/soft-404`, { title: "Page not found", h1: "404 page not found", text: "<p>Sorry, the page you are looking for could not be found.</p>" });
section("content", [`${C}/exact-a`, `${C}/exact-b`, `${C}/low`, `${C}/lorem`, `${C}/near-a`, `${C}/near-b`, `${C}/difficult`, `${C}/soft-404`]);
{
  const a = routes.get(`${C}/exact-a`)!;
  routes.set(`${C}/exact-b`, { ...a });
}

// ---------- text measurement (word, sentence, readability calibration) ----------
const X = "/text";
const textPages: Record<string, string> = {
  plain: "<p>The cat sat on the mat. The dog ran to the park. Birds sing in the morning.</p>",
  list: "<ul><li>Fast setup</li><li>Clear reports</li><li>Low price</li></ul><p>Pick the plan you like.</p>",
  inline: "<p>Pen<span>gu</span> Spider <b>crawls</b> sites<i>quickly</i> and well.</p>",
  headings: "<h3>Plans and prices</h3><p>Every plan includes support.</p><h3>Questions</h3><p>Ask us anything.</p>",
  abbrev: "<p>Dr. Smith went to Washington. He arrived at 3.5 p.m. on Monday. It was e.g. very cold.</p>",
  numbers: "<p>It costs 39 USD. Version 2.0 is out. We had 1,200 users in 2026.</p>",
  br: "<p>First line here<br>Second line here<br>Third line here</p>",
  punct: "<p>Wow!! Really?! Yes... I think so. Done</p>",
  table: "<table><tr><td>Name</td><td>Price</td></tr><tr><td>Basic plan</td><td>Ten dollars</td></tr></table><p>Prices include tax.</p>",
  navfooter: "<p>Main content sentence one. Main content sentence two.</p></main><nav><a href=\"/\">Navigation words here</a></nav><footer>Footer words that should not count. Copyright line.</footer><main>",
  "syl-silent-e": "<p>make take bake cake lake stone home bone rope hope.</p>",
  "syl-ed": "<p>wanted needed jumped walked played started ended looked asked called.</p>",
  "syl-es": "<p>boxes wishes horses makes takes roses buses glasses dishes changes.</p>",
  "syl-y": "<p>happy lucky yellow beyond yesterday system rhythm city party funny.</p>",
  "syl-vowels": "<p>queue beautiful idea area poem science quiet create reality video.</p>",
  "syl-long": "<p>international organization responsibility opportunity university relationship information communication administration environmental.</p>",
  "syl-short": "<p>a an the it is on in at to by.</p>",
};
for (const [k, v] of Object.entries(textPages)) html(`${X}/${k}`, { h1: null, h2: null, text: v, title: `Text calibration page ${k}`, desc: `Calibration page ${k} for word and sentence counting.` });
section("text", Object.keys(textPages).map((k) => `${X}/${k}`));

// ---------- images ----------
const I = "/images";
html(`${I}/alt-missing`, { body: `<img src="/img/ok.png" width="1" height="1">` });
html(`${I}/alt-empty`, { body: `<img src="/img/ok2.png" alt="" width="1" height="1">` });
html(`${I}/alt-long`, { body: `<img src="/img/ok.png" width="1" height="1" alt="This alternative text is deliberately written to be considerably longer than one hundred characters in total length">` });
html(`${I}/no-size`, { body: `<img src="/img/ok2.png" alt="Image without width and height">` });
html(`${I}/title`, { body: `<img src="/img/ok.png" alt="Image with title" title="Image title" width="1" height="1">` });
html(`${I}/big`, { body: `<img src="/img/big.png" alt="Large image" width="10" height="10">` });
html(`${I}/huge`, { body: `<img src="/img/huge.png" alt="Huge image" width="10" height="10">` });
html(`${I}/broken`, { body: `<img src="/img/missing.png" alt="Broken image" width="10" height="10">` });
html(`${I}/linked`, { body: `<a href="/content/low"><img src="/img/ok.png" width="1" height="1"></a>` });
section("images", [`${I}/alt-missing`, `${I}/alt-empty`, `${I}/alt-long`, `${I}/no-size`, `${I}/title`, `${I}/big`, `${I}/huge`, `${I}/broken`, `${I}/linked`]);

// ---------- canonicals ----------
const K = "/canonicals";
html(`${K}/missing`, { canonical: null });
html(`${K}/canonicalised`, { canonical: `${ORIGIN}${K}/target` });
html(`${K}/target`, {});
html(`${K}/to-404`, { canonical: `${ORIGIN}/codes/404` });
html(`${K}/to-redirect`, { canonical: `${ORIGIN}/codes/301` });
html(`${K}/to-noindex`, { canonical: `${ORIGIN}/directives/noindex` });
html(`${K}/multiple-same`, { head: `<link rel="canonical" href="${ORIGIN}${K}/multiple-same">` });
html(`${K}/multiple-conflict`, { head: `<link rel="canonical" href="${ORIGIN}${K}/target">` });
html(`${K}/relative`, { canonical: `${K}/relative` });
html(`${K}/outside-head`, { canonical: null, body: `<link rel="canonical" href="${ORIGIN}${K}/outside-head">` });
html(`${K}/fragment`, { canonical: `${ORIGIN}${K}/fragment#top` });
html(`${K}/unlinked-source`, { canonical: `${ORIGIN}${K}/unlinked-target` });
html(`${K}/unlinked-target`, {});
html(`${K}/http-header`, { canonical: null, headers: { link: `<${ORIGIN}${K}/target>; rel="canonical"` } });
html(`${K}/invalid-attr`, { canonical: null, head: `<link rel="canonical" href="${ORIGIN}${K}/invalid-attr" hreflang="en">` });
section("canonicals", [`${K}/missing`, `${K}/canonicalised`, `${K}/target`, `${K}/to-404`, `${K}/to-redirect`, `${K}/to-noindex`, `${K}/multiple-same`, `${K}/multiple-conflict`, `${K}/relative`, `${K}/outside-head`, `${K}/fragment`, `${K}/unlinked-source`, `${K}/http-header`, `${K}/invalid-attr`]);

// ---------- pagination ----------
const G = "/pagination";
html(`${G}/p1`, { head: `<link rel="next" href="${ORIGIN}${G}/p2">`, body: `<a href="${G}/p2">Next</a>` });
html(`${G}/p2`, { head: `<link rel="prev" href="${ORIGIN}${G}/p1"><link rel="next" href="${ORIGIN}${G}/p3">`, body: `<a href="${G}/p1">Prev</a> <a href="${G}/p3">Next</a>` });
html(`${G}/p3`, { head: `<link rel="prev" href="${ORIGIN}${G}/p2">`, body: `<a href="${G}/p2">Prev</a>` });
html(`${G}/to-404`, { head: `<link rel="next" href="${ORIGIN}/codes/404">` });
html(`${G}/unlinked`, { head: `<link rel="next" href="${ORIGIN}${G}/unlinked-next">` });
html(`${G}/unlinked-next`, { head: `<link rel="prev" href="${ORIGIN}${G}/unlinked">` });
html(`${G}/noindex`, { head: `<meta name="robots" content="noindex"><link rel="next" href="${ORIGIN}${G}/p3">` });
html(`${G}/multiple`, { head: `<link rel="next" href="${ORIGIN}${G}/p2"><link rel="next" href="${ORIGIN}${G}/p3">` });
section("pagination", [`${G}/p1`, `${G}/to-404`, `${G}/unlinked`, `${G}/noindex`, `${G}/multiple`]);

// ---------- directives ----------
const D = "/directives";
const robotsPages: Record<string, string> = { noindex: "noindex", nofollow: "nofollow", none: "none", noarchive: "noarchive", nosnippet: "nosnippet", noodp: "noodp", noydir: "noydir", noimageindex: "noimageindex", notranslate: "notranslate", "unavailable-after": "unavailable_after: 25 Jun 2030 15:00:00 PST", "max-snippet": "max-snippet:50", "max-image-preview": "max-image-preview:standard", "max-video-preview": "max-video-preview:10", "index-follow": "index, follow" };
for (const [k, v] of Object.entries(robotsPages)) html(`${D}/${k}`, { head: `<meta name="robots" content="${v}">` });
html(`${D}/x-robots-noindex`, { headers: { "x-robots-tag": "noindex" } });
html(`${D}/googlebot-noindex`, { head: `<meta name="googlebot" content="noindex">` });
html(`${D}/outside-head`, { body: `<meta name="robots" content="noindex">` });
html(`${D}/refresh`, { head: `<meta http-equiv="refresh" content="30">` });
html(`${D}/noindex-linker`, { head: `<meta name="robots" content="noindex">`, body: `<a href="${D}/only-from-noindex">Linked only from a noindex page</a>` });
html(`${D}/only-from-noindex`, {});
section("directives", [...Object.keys(robotsPages).map((k) => `${D}/${k}`), `${D}/x-robots-noindex`, `${D}/googlebot-noindex`, `${D}/outside-head`, `${D}/refresh`, `${D}/noindex-linker`]);

// ---------- response codes ----------
const R = "/codes";
redirect(`${R}/301`, 301, `${ORIGIN}${R}/final`);
redirect(`${R}/302`, 302, `${ORIGIN}${R}/final`);
redirect(`${R}/307`, 307, `${ORIGIN}${R}/final`);
redirect(`${R}/308`, 308, `${ORIGIN}${R}/final`);
redirect(`${R}/chain-1`, 301, `${ORIGIN}${R}/chain-2`);
redirect(`${R}/chain-2`, 301, `${ORIGIN}${R}/chain-3`);
redirect(`${R}/chain-3`, 301, `${ORIGIN}${R}/final`);
redirect(`${R}/loop-a`, 301, `${ORIGIN}${R}/loop-b`);
redirect(`${R}/loop-b`, 301, `${ORIGIN}${R}/loop-a`);
redirect(`${R}/to-external`, 301, `${EXT}/ext/ok`);
html(`${R}/final`, {});
plain(`${R}/404`, 404, "<html><head><title>Not found</title></head><body><h1>Not found</h1></body></html>");
plain(`${R}/410`, 410, "<html><head><title>Gone</title></head><body><h1>Gone</h1></body></html>");
plain(`${R}/500`, 500, "<html><head><title>Error</title></head><body><h1>Server error</h1></body></html>");
plain(`${R}/503`, 503, "<html><head><title>Unavailable</title></head><body><h1>Unavailable</h1></body></html>");
html(`${R}/meta-refresh`, { head: `<meta http-equiv="refresh" content="0; url=${ORIGIN}${R}/final">` });
html(`${R}/http-refresh`, { headers: { refresh: `0; url=${ORIGIN}${R}/final` } });
routes.set(`${R}/no-response`, { status: 0, headers: {}, body: "", destroy: true });
html(`/private/blocked`, {});
section("codes", [`${R}/301`, `${R}/302`, `${R}/307`, `${R}/308`, `${R}/chain-1`, `${R}/loop-a`, `${R}/to-external`, `${R}/404`, `${R}/410`, `${R}/500`, `${R}/503`, `${R}/meta-refresh`, `${R}/http-refresh`, `${R}/no-response`, `/private/blocked`]);

// ---------- external links (different host: localhost) ----------
html(`/ext/ok`, {});
plain(`/ext/404`, 404, "<html><body>Not found</body></html>");
plain(`/ext/500`, 500, "<html><body>Error</body></html>");
redirect(`/ext/301`, 301, `${EXT}/ext/ok`);
routes.set(`/ext/no-response`, { status: 0, headers: {}, body: "", destroy: true });
html(`/external-links`, { title: "Page with external links of every status", body: [`${EXT}/ext/ok`, `${EXT}/ext/404`, `${EXT}/ext/500`, `${EXT}/ext/301`, `${EXT}/ext/no-response`].map((u) => `<a href="${u}">${u}</a>`).join(" ") });

// ---------- URLs ----------
const U = "/url";
const urlPages = [`${U}/under_score`, `${U}/UpperCase`, `${U}/caf%C3%A9`, `${U}//double-slash`, `${U}/with%20space`, `${U}/params?utm_source=test&utm_medium=email`, `${U}/params?id=1&sort=asc`, `${U}/${"long-segment-".repeat(9)}end`, `${U}/rep/rep/rep/page`, `/search?q=crawler`];
for (const p of urlPages) html(p.split("?")[0], {});
section("url", urlPages, `<a href="${U}/under_score#no-such-anchor">Broken bookmark</a>`);

// ---------- links ----------
const L = "/links";
html(`${L}/no-outlinks`, { nav: false, body: "" });
html(`${L}/nofollow`, { body: `<a href="${L}/target" rel="nofollow">Nofollow link</a> <a href="${L}/target2">Follow link</a>` });
html(`${L}/target`, {});
html(`${L}/target2`, { body: `<a href="${L}/target">Also follow link to target</a>` });
html(`${L}/nofollow-only-source`, { body: `<a href="${L}/nofollow-only" rel="nofollow">Only nofollow</a>` });
html(`${L}/nofollow-only`, {});
html(`${L}/no-anchor`, { body: `<a href="${L}/target"></a> <a href="${L}/target2"><img src="/img/ok.png" width="1" height="1"></a>` });
html(`${L}/click-here`, { body: `<a href="${L}/target">click here</a> <a href="${L}/target2">read more</a>` });
html(`${L}/empty-anchor`, { body: `<a>Anchor without href</a> <a href="">Empty href</a>` });
html(`${L}/uncrawlable`, { body: `<a onclick="location='/links/target'">Script link</a> <a href="javascript:void(0)">JS href</a>` });
html(`${L}/localhost`, { body: `<a href="http://localhost/admin">Local admin</a>` });
html(`${L}/high-external`, { body: Array.from({ length: 12 }, (_, i) => `<a href="${EXT}/ext/ok?n=${i}">External ${i}</a>`).join(" ") });
html(`${L}/high-internal`, { body: Array.from({ length: 1100 }, (_, i) => `<a href="${L}/target${i % 2 ? "" : "2"}">Repeated link ${i}</a>`).join(" ") });
html(`${L}/unsafe-blank`, { body: `<a href="${EXT}/ext/ok" target="_blank">New window without noopener</a>` });
html(`${L}/protocol-relative`, { head: `<script src="//127.0.0.1:${PORT}/assets/app.js"></script>` });
html(`${L}/form`, { body: `<form action="/search" method="get"><input name="q"><button>Go</button></form>` });
html(`${L}/assets`, { head: `<link rel="stylesheet" href="/assets/site.css"><script src="/assets/app.js"></script>` });
// depth chain: /links/deep/1 ... /links/deep/12
for (let i = 1; i <= 12; i++) html(`${L}/deep/${i}`, { body: i < 12 ? `<a href="${L}/deep/${i + 1}">Deeper</a>` : "" });
section("links", [`${L}/no-outlinks`, `${L}/nofollow`, `${L}/target2`, `${L}/nofollow-only-source`, `${L}/no-anchor`, `${L}/click-here`, `${L}/empty-anchor`, `${L}/uncrawlable`, `${L}/localhost`, `${L}/high-external`, `${L}/high-internal`, `${L}/unsafe-blank`, `${L}/protocol-relative`, `${L}/form`, `${L}/assets`, `${L}/deep/1`]);

// ---------- hreflang ----------
const F = "/hreflang";
const hl = (pairs: [string, string][]) => pairs.map(([l, u]) => `<link rel="alternate" hreflang="${l}" href="${u.startsWith("http") ? u : ORIGIN + u}">`).join("");
html(`${F}/en`, { head: hl([["en", `${F}/en`], ["es", `${F}/es`], ["x-default", `${F}/en`]]) });
html(`${F}/es`, { lang: "es", head: hl([["en", `${F}/en`], ["es", `${F}/es`], ["x-default", `${F}/en`]]) });
html(`${F}/lang-mismatch`, { lang: "en", head: hl([["fr", `${F}/lang-mismatch`], ["en", `${F}/en`], ["x-default", `${F}/en`]]) });
html(`${F}/missing-return`, { head: hl([["en", `${F}/missing-return`], ["de", `${F}/de-noreturn`], ["x-default", `${F}/missing-return`]]) });
html(`${F}/de-noreturn`, { lang: "de", head: hl([["de", `${F}/de-noreturn`], ["x-default", `${F}/de-noreturn`]]) });
html(`${F}/no-self`, { head: hl([["es", `${F}/es`], ["x-default", `${F}/en`]]) });
html(`${F}/self-only`, { head: hl([["en", `${F}/self-only`]]) });
html(`${F}/bad-codes`, { head: hl([["en", `${F}/bad-codes`], ["en-UK", `${F}/en`], ["xx", `${F}/es`], ["x-default", `${F}/bad-codes`]]) });
html(`${F}/non200`, { head: hl([["en", `${F}/non200`], ["it", "/codes/404"], ["x-default", `${F}/non200`]]) });
html(`${F}/noindex-return`, { head: hl([["en", `${F}/noindex-return`], ["pt", `${F}/pt-noindex`], ["x-default", `${F}/noindex-return`]]) });
html(`${F}/pt-noindex`, { lang: "pt", head: `<meta name="robots" content="noindex">` + hl([["pt", `${F}/pt-noindex`], ["en", `${F}/noindex-return`], ["x-default", `${F}/noindex-return`]]) });
html(`${F}/canonical-return`, { head: hl([["en", `${F}/canonical-return`], ["nl", `${F}/nl-canonicalised`], ["x-default", `${F}/canonical-return`]]) });
html(`${F}/nl-canonicalised`, { lang: "nl", canonical: `${ORIGIN}${F}/en`, head: hl([["nl", `${F}/nl-canonicalised`], ["en", `${F}/canonical-return`], ["x-default", `${F}/canonical-return`]]) });
html(`${F}/no-x-default`, { head: hl([["en", `${F}/no-x-default`], ["es", `${F}/es-no-x-default`]]) });
html(`${F}/es-no-x-default`, { lang: "es", head: hl([["en", `${F}/no-x-default`], ["es", `${F}/es-no-x-default`]]) });
html(`${F}/multiple`, { head: hl([["en", `${F}/multiple`], ["en", `${F}/en`], ["x-default", `${F}/multiple`]]) });
html(`${F}/outside-head`, { body: hl([["en", `${F}/outside-head`], ["x-default", `${F}/outside-head`]]) });
html(`${F}/unlinked-source`, { head: hl([["en", `${F}/unlinked-source`], ["fi", `${F}/fi-unlinked`], ["x-default", `${F}/unlinked-source`]]) });
html(`${F}/fi-unlinked`, { lang: "fi", head: hl([["fi", `${F}/fi-unlinked`], ["en", `${F}/unlinked-source`], ["x-default", `${F}/unlinked-source`]]) });
section("hreflang", [`${F}/en`, `${F}/es`, `${F}/lang-mismatch`, `${F}/missing-return`, `${F}/de-noreturn`, `${F}/no-self`, `${F}/self-only`, `${F}/bad-codes`, `${F}/non200`, `${F}/noindex-return`, `${F}/pt-noindex`, `${F}/canonical-return`, `${F}/nl-canonicalised`, `${F}/no-x-default`, `${F}/es-no-x-default`, `${F}/multiple`, `${F}/outside-head`, `${F}/unlinked-source`]);

// ---------- social ----------
const S = "/social";
const og = (p: string, title: string, desc: string, img = "/img/og.png") => `<meta property="og:title" content="${title}"><meta property="og:description" content="${desc}"><meta property="og:type" content="website"><meta property="og:url" content="${ORIGIN}${p}"><meta property="og:image" content="${img.startsWith("/") ? ORIGIN + img : img}">`;
const tw = (title: string, desc: string, img = `${ORIGIN}/img/og.png`, attr = "name") => `<meta ${attr}="twitter:card" content="summary_large_image"><meta ${attr}="twitter:title" content="${title}"><meta ${attr}="twitter:description" content="${desc}"><meta ${attr}="twitter:image" content="${img}">`;
html(`${S}/complete`, { head: og(`${S}/complete`, "Complete social tags", "Every Open Graph and X tag") + tw("Complete social tags", "Every Open Graph and X tag") });
html(`${S}/none`, {});
html(`${S}/incomplete`, { head: `<meta property="og:title" content="Only a title"><meta name="twitter:card" content="summary">` });
html(`${S}/dup-a`, { head: og(`${S}/dup-a`, "Duplicated social title", "Duplicated social description") + tw("Duplicated social title", "Duplicated social description") });
html(`${S}/dup-b`, { head: og(`${S}/dup-b`, "Duplicated social title", "Duplicated social description") + tw("Duplicated social title", "Duplicated social description") });
html(`${S}/relative-image`, { head: og(`${S}/relative-image`, "Relative image", "Relative image description", "img/og.png") + tw("Relative image", "Relative image description", "img/og.png") });
html(`${S}/image-404`, { head: og(`${S}/image-404`, "Missing image", "Image returns 404", "/img/missing.png") + tw("Missing image", "Image returns 404", `${ORIGIN}/img/missing.png`) });
html(`${S}/non-canonical-url`, { head: og(`${S}/other`, "Non canonical og url", "og:url points elsewhere") + tw("Non canonical og url", "og:url points elsewhere") });
html(`${S}/twitter-property`, { head: og(`${S}/twitter-property`, "Property attribute", "X tags use property") + tw("Property attribute", "X tags use property", `${ORIGIN}/img/og.png`, "property") });
html(`${S}/outside-head`, { body: og(`${S}/outside-head`, "Outside head", "Social tags in body") + tw("Outside head", "Social tags in body") });
html(`${S}/multiple`, { head: og(`${S}/multiple`, "First og title", "First og description") + `<meta property="og:title" content="Second og title">` + tw("First x title", "First x description") + `<meta name="twitter:title" content="Second x title">` });
section("social", [`${S}/complete`, `${S}/none`, `${S}/incomplete`, `${S}/dup-a`, `${S}/dup-b`, `${S}/relative-image`, `${S}/image-404`, `${S}/non-canonical-url`, `${S}/twitter-property`, `${S}/outside-head`, `${S}/multiple`]);

// ---------- mobile, structured data ----------
html(`/mobile/no-viewport`, { viewport: false });
html(`/mobile/alternate`, { head: `<link rel="alternate" media="only screen and (max-width: 640px)" href="${ORIGIN}/mobile/m">` });
html(`/mobile/m`, {});
html(`/schema/jsonld`, { head: `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Fixture"}</script>` });
html(`/schema/broken`, { head: `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization",</script>` });
html(`/schema/microdata`, { body: `<div itemscope itemtype="https://schema.org/Person"><span itemprop="name">Ada</span></div>` });
section("misc", [`/mobile/no-viewport`, `/mobile/alternate`, `/schema/jsonld`, `/schema/broken`, `/schema/microdata`]);

// ---------- validation ----------
const V = "/validation";
const vdoc = (s: string) => routes.set(s.split("|")[0], { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: s.split("|").slice(1).join("|") });
const fill = filler("validation");
vdoc(`${V}/invalid-head|<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Invalid element in head</title><div>Not allowed in head</div><meta name="description" content="Invalid head element page"></head><body><h1>Invalid head</h1>${fill}</body></html>`);
vdoc(`${V}/body-before-html|<!DOCTYPE html><body><p>Body before html</p></body><html lang="en"><head><title>Body before html</title></head><body><h1>Body before html</h1>${fill}</body></html>`);
vdoc(`${V}/head-not-first|<!DOCTYPE html><html lang="en"><p>Paragraph before head</p><head><title>Head not first</title></head><body><h1>Head not first</h1>${fill}</body></html>`);
vdoc(`${V}/no-head|<!DOCTYPE html><html lang="en"><title>No head tag</title><body><h1>No head</h1>${fill}</body></html>`);
vdoc(`${V}/two-heads|<!DOCTYPE html><html lang="en"><head><title>Two heads</title></head><head><meta name="description" content="Second head"></head><body><h1>Two heads</h1>${fill}</body></html>`);
vdoc(`${V}/no-body|<!DOCTYPE html><html lang="en"><head><title>No body tag</title></head><h1>No body</h1>${fill}</html>`);
vdoc(`${V}/two-bodies|<!DOCTYPE html><html lang="en"><head><title>Two bodies</title></head><body><h1>Two bodies</h1>${fill}</body><body><p>Second body</p></body></html>`);
vdoc(`${V}/huge|<!DOCTYPE html><html lang="en"><head><title>HTML over two megabytes</title></head><body><h1>Huge</h1>${fill}<!-- ${"x".repeat(2_200_000)} --></body></html>`);
section("validation", [`${V}/invalid-head`, `${V}/body-before-html`, `${V}/head-not-first`, `${V}/no-head`, `${V}/two-heads`, `${V}/no-body`, `${V}/two-bodies`, `${V}/huge`]);

// ---------- home ----------
html("/", {
  title: "Test site with known faults: home page",
  desc: "Home page of a local test site with known faults, used to check the crawler.",
  h1: "Test site with known faults",
  h2: "Sections",
  body: `<ul>${Object.keys(sections).map((s) => `<li><a href="/${s}/">${s}</a></li>`).join("")}<li><a href="/external-links">External links</a></li></ul>`,
});
plain("/robots.txt", 200, "User-agent: *\nDisallow: /private/\n", "text/plain; charset=utf-8");

// ---------- server ----------
function send(res: ServerResponse, r: Route): void {
  res.writeHead(r.status, r.headers);
  res.end(r.body);
}
const server = createServer((req, res) => {
  const u = new URL(req.url ?? "/", ORIGIN);
  const key = u.pathname.replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase());
  const r = routes.get(key);
  if (r?.destroy) { req.socket.destroy(); return; }
  if (r) { send(res, r); return; }
  plain("__404", 404, "<html><head><title>Not found</title></head><body><h1>Not found</h1></body></html>");
  send(res, routes.get("__404")!);
});
server.listen(PORT, "127.0.0.1", () => {
  process.stderr.write(`Fixture site on ${ORIGIN}/ (${routes.size} routes). External host: ${EXT}\n`);
});
