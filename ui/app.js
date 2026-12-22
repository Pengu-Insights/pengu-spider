"use strict";
// ───────────────────────── text ─────────────────────────
const TEXT = {
  en: {
    startUrl: "Start URL", maxUrls: "Max URLs", options: "Options", crawl: "Crawl", stop: "Stop", savedCrawls: "Saved crawls", del: "Delete", delTitle: "Delete this crawl",
    connect: "Connect an AI agent", oRender: "Run JavaScript (slower, needs Chrome or Edge)", oSitemaps: "Check XML sitemaps", oSubdomains: "Include subdomains", oExternal: "Check external links",
    oMarkdown: "Keep pages as Markdown", oRobots: "Obey robots.txt", oConcurrency: "Parallel requests", filter: "Filter", searchUrl: "Search in the URL", prev: "Previous page", next: "Next page", export: "Export",
    details: "Details", findings: "Findings", headers: "Headers", snippet: "Snippet", issues: "Issues", overview: "Overview", ai: "AI bots", close: "Close", cancel: "Cancel",
    noCrawls: "No saved crawls", running: "running", exportThis: "This filter (CSV)", exportIssues: "All issues (CSV)", exportLinks: "All links (CSV)", exportSitemap: "XML sitemap", exportMd: "Pages as Markdown",
    welcome: "Crawl your first site", welcomeText: "Type an address above and press Crawl. Everything runs on this computer: the only requests made are to the site you crawl and the links on it. Crawl only sites you own or may audit.",
    noUrls: "No URLs in this filter.", needsRender: "This filter needs a crawl with “Run JavaScript” turned on.", pick: "Select a URL in the table.", noLinks: "No links.", noHeaders: "No headers: this URL was not requested.",
    noFindings: "This URL has no findings.", noIssues: "No issues found.", of: "of", showing: "Showing", ready: "Ready", saved: "Saved crawl", done: "Done", stopped: "stopped", limit: "URL limit reached",
    showUrls: "Show URLs", fix: "How to fix it", type: "Type", from: "From", to: "To", status: "Status", position: "Position", severity: "Severity", noTitle: "(no title)", noDesc: "(no meta description)",
    snippetNote: (a, b, c, d) => `Title: ${a} characters, ${b} px (cut near 561 px). Description: ${c} characters, ${d} px (cut near 985 px). An approximation: search engines decide what they show.`,
    sums: ["URLs crawled", "Internal", "External", "Internal HTML pages", "Indexable", "Not indexable", "Blocked by robots.txt", "Seconds"], depth: "Pages by clicks from the start", filters: "All filters",
    severityNote: "Severity comes from general SEO practice. Weigh it against what each page is for.",
    use: { training: "collects pages to train models", search: "indexes pages for AI search answers", "user-fetch": "opens a page when a user asks about it", control: "robots.txt token about AI training, not a crawler", index: "search index that AI answers also use" },
    verdict: { allowed: "allowed", blocked: "blocked", "partly-blocked": "partly blocked", unknown: "unknown" }, aiBots: "AI crawlers in robots.txt", searchBots: "Search crawlers", aiNote: "This is what robots.txt says. A firewall can still turn a bot away.",
    llms: "llms.txt", present: "present", absent: "absent", shell: "Pages empty without JavaScript", challenge: "Pages behind a bot check", none: "none",
    savedAt: "Saved", rows: "rows", pages: "pages", open: "Show in folder", copy: "Copy", copied: "Copied", delAsk: (n) => `Delete the crawl ${n}? It cannot be undone.`,
    agentIntro: "Claude, Cursor and any other MCP client can run crawls and read the results. They use the same crawls you see here.", agentHttp: "While this window is open", agentHttpText: "Claude Code, in a terminal:",
    agentAny: "Any other client: Streamable HTTP server at", agentStdio: "Without this window", agentStdioText: "Clients that start servers themselves (Claude Desktop, Cursor) take this in their MCP settings:",
    failed: "Error",
  },
  es: {
    startUrl: "URL de inicio", maxUrls: "Máx. URLs", options: "Opciones", crawl: "Rastrear", stop: "Parar", savedCrawls: "Rastreos guardados", del: "Borrar", delTitle: "Borrar este rastreo",
    connect: "Conectar un agente de IA", oRender: "Ejecutar JavaScript (más lento, necesita Chrome o Edge)", oSitemaps: "Revisar sitemaps XML", oSubdomains: "Incluir subdominios", oExternal: "Comprobar enlaces externos",
    oMarkdown: "Guardar páginas en Markdown", oRobots: "Respetar robots.txt", oConcurrency: "Peticiones en paralelo", filter: "Filtro", searchUrl: "Buscar en la URL", prev: "Página anterior", next: "Página siguiente", export: "Exportar",
    details: "Detalles", findings: "Hallazgos", headers: "Cabeceras", snippet: "Fragmento", issues: "Problemas", overview: "Resumen", ai: "Bots de IA", close: "Cerrar", cancel: "Cancelar",
    noCrawls: "Sin rastreos guardados", running: "en curso", exportThis: "Este filtro (CSV)", exportIssues: "Todos los problemas (CSV)", exportLinks: "Todos los enlaces (CSV)", exportSitemap: "Sitemap XML", exportMd: "Páginas en Markdown",
    welcome: "Rastrea tu primer sitio", welcomeText: "Escribe una dirección arriba y pulsa Rastrear. Todo se ejecuta en este ordenador: solo se piden páginas al sitio que rastreas y a los enlaces que contiene. Rastrea solo sitios tuyos o que puedas auditar.",
    noUrls: "Ninguna URL en este filtro.", needsRender: "Este filtro necesita un rastreo con «Ejecutar JavaScript» activado.", pick: "Selecciona una URL de la tabla.", noLinks: "Sin enlaces.", noHeaders: "Sin cabeceras: esta URL no se pidió.",
    noFindings: "Esta URL no tiene hallazgos.", noIssues: "Sin problemas detectados.", of: "de", showing: "Mostrando", ready: "Listo", saved: "Rastreo guardado", done: "Terminado", stopped: "parado", limit: "límite de URLs alcanzado",
    showUrls: "Ver URLs", fix: "Cómo arreglarlo", type: "Tipo", from: "Desde", to: "Hacia", status: "Estado", position: "Posición", severity: "Gravedad", noTitle: "(sin título)", noDesc: "(sin meta description)",
    snippetNote: (a, b, c, d) => `Título: ${a} caracteres, ${b} px (se corta cerca de 561 px). Descripción: ${c} caracteres, ${d} px (se corta cerca de 985 px). Es una aproximación: el buscador decide qué muestra.`,
    sums: ["URLs rastreadas", "Internas", "Externas", "Páginas HTML internas", "Indexables", "No indexables", "Bloqueadas por robots.txt", "Segundos"], depth: "Páginas por clics desde el inicio", filters: "Todos los filtros",
    severityNote: "La gravedad sale de la práctica general de SEO. Pésala según para qué sirve cada página.",
    use: { training: "recoge páginas para entrenar modelos", search: "indexa páginas para respuestas de IA", "user-fetch": "abre una página cuando un usuario pregunta por ella", control: "token de robots.txt sobre entrenamiento, no es un rastreador", index: "índice de búsqueda que también usan las respuestas de IA" },
    verdict: { allowed: "permitido", blocked: "bloqueado", "partly-blocked": "bloqueado en parte", unknown: "sin datos" }, aiBots: "Rastreadores de IA en robots.txt", searchBots: "Rastreadores de búsqueda", aiNote: "Es lo que dice robots.txt. Un firewall puede rechazar a un bot igualmente.",
    llms: "llms.txt", present: "presente", absent: "no existe", shell: "Páginas vacías sin JavaScript", challenge: "Páginas tras un control antibots", none: "ninguna",
    savedAt: "Guardado", rows: "filas", pages: "páginas", open: "Ver en la carpeta", copy: "Copiar", copied: "Copiado", delAsk: (n) => `¿Borrar el rastreo ${n}? No se puede deshacer.`,
    agentIntro: "Claude, Cursor y cualquier otro cliente MCP pueden lanzar rastreos y leer los resultados. Usan los mismos rastreos que ves aquí.", agentHttp: "Con esta ventana abierta", agentHttpText: "Claude Code, en una terminal:",
    agentAny: "Cualquier otro cliente: servidor Streamable HTTP en", agentStdio: "Sin esta ventana", agentStdioText: "Los clientes que arrancan los servidores ellos mismos (Claude Desktop, Cursor) usan esto en su configuración MCP:",
    failed: "Error",
  },
};
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
let lang = store.get("lang") || (navigator.language.toLowerCase().startsWith("es") ? "es" : "en");
let T = TEXT[lang];

// ───────────────────────── helpers ─────────────────────────
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...kids.filter((k) => k !== null && k !== undefined));
  return e;
};
async function api(name, args = {}) {
  const r = await fetch("/api/" + name, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
function toast(msg, action) {
  const t = $("#toast");
  t.replaceChildren(el("span", { text: msg }), ...(action ? [el("button", { type: "button", text: action[0], onclick: action[1] })] : []));
  t.classList.add("show"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), action ? 9000 : 4500);
}
const empty = (text) => el("div", { class: "empty", text });
const statusClass = (code) => "s" + (Number(code) ? Math.floor(Number(code) / 100) : 0);
/** The desktop shell exposes window.pengu (preload); in a plain browser it does not exist. */
const shell = window.pengu || null;

function applyLang() {
  T = TEXT[lang]; document.documentElement.lang = lang; $("#lang").value = lang;
  for (const e of document.querySelectorAll("[data-i]")) for (const part of e.dataset.i.split(";")) {
    const [attr, key] = part.split(":");
    if (attr === "text") e.textContent = T[key]; else e.setAttribute(attr, T[key]);
  }
  $("#export").replaceChildren(el("option", { value: "", text: T.export }), ...[["filter", T.exportThis], ["issues", T.exportIssues], ["links", T.exportLinks], ["sitemap", T.exportSitemap], ["markdown", T.exportMd]].map(([v, t]) => el("option", { value: v, text: t })));
}

// ───────────────────────── table layout ─────────────────────────
const TAB_ORDER = ["Internal", "External", "Response Codes", "Page Titles", "Meta Description", "H1", "H2", "Content", "Images", "Canonicals", "Directives", "Hreflang", "Links", "URL", "Pagination", "Structured Data", "JavaScript", "Sitemaps", "Social", "Security", "Delivery", "Mobile", "Validation", "Meta Keywords"];
const BASE = ["Address", "Content Type", "Status Code", "Status", "Indexability", "Indexability Status"];
const COLS = {
  "Internal": ["Address", "Content Type", "Status Code", "Status", "Indexability", "Indexability Status", "Title 1", "Word Count", "Crawl Depth", "Unique Inlinks", "Response Time"],
  "External": ["Address", "Content Type", "Status Code", "Status", "Crawl Depth", "Inlinks", "Unique Inlinks", "Response Time"],
  "Response Codes": ["Address", "Content Type", "Status Code", "Status", "Indexability", "Redirect URL", "Redirect Type", "Response Time"],
  "URL": ["Address", "Content Type", "Status Code", "Indexability"],
  "Page Titles": ["Address", "Indexability", "Title 1", "Title 1 Length", "Title 1 Pixel Width"],
  "Meta Description": ["Address", "Indexability", "Meta Description 1", "Meta Description 1 Length", "Meta Description 1 Pixel Width"],
  "Meta Keywords": ["Address", "Indexability", "Meta Keywords 1", "Meta Keywords 1 Length"],
  "H1": ["Address", "Indexability", "H1-1", "H1-1 Length"],
  "H2": ["Address", "Indexability", "H2-1", "H2-1 Length", "H2-2", "H2-2 Length"],
  "Content": ["Address", "Word Count", "Sentence Count", "Average Words Per Sentence", "Flesch Reading Ease Score", "Readability", "Text Ratio", "Closest Near Duplicate Match", "No. Near Duplicates", "Hash"],
  "Images": ["Address", "Content Type", "Status Code", "Size (Bytes)", "Unique Inlinks"],
  "Canonicals": ["Address", "Indexability", "Indexability Status", "Canonical Link Element 1"],
  "Pagination": ["Address", "Indexability", "rel=\"next\" 1", "rel=\"prev\" 1"],
  "Directives": ["Address", "Indexability", "Meta Robots 1", "Meta Robots 2", "X-Robots-Tag 1", "Meta Refresh 1", "Canonical Link Element 1"],
  "Hreflang": ["Address", "Indexability", "Language"],
  "Links": ["Address", "Crawl Depth", "Link Score", "Inlinks", "Unique Inlinks", "Outlinks", "Unique Outlinks", "External Outlinks", "Unique External Outlinks"],
};
const NUMERIC = /Length|Width|Count|Words|Score|Ratio|Depth|Inlinks|Outlinks|Size|Time|Status Code|Near Duplicates/;
const PAGE = 200;
const S = { crawl: null, rendered: false, tab: "Internal", filter: null, search: "", sort: null, desc: false, offset: 0, total: 0, sel: null, dtab: "details", stab: "issues", filters: [], polling: null, seq: 0 };
const cur = () => S.filters.find((x) => x.filter === S.filter);

// ───────────────────────── crawls ─────────────────────────
async function loadCrawls(selectId) {
  const { crawls } = await api("list_crawls");
  const sel = $("#crawls"); sel.replaceChildren();
  if (!crawls.length) sel.append(el("option", { value: "", text: T.noCrawls }));
  for (const c of crawls) {
    const when = c.startedAt ? new Date(c.startedAt).toLocaleString(lang, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "";
    let host = c.id; try { host = new URL(c.site).host; } catch { /* list mode */ }
    sel.append(el("option", { value: c.id, title: c.id, text: `${host} · ${c.state === "running" ? T.running : when}` }));
  }
  if (selectId) sel.value = selectId;
  $("#delete").disabled = !crawls.length;
  return crawls;
}

function welcome() {
  S.crawl = null; S.filters = []; S.sel = null;
  $("#tabs").replaceChildren(); $("#side").replaceChildren(); $("#filter").replaceChildren(); $("#count").textContent = ""; $("#page").textContent = "";
  $("#toolbar").hidden = true;
  $("#tablewrap").replaceChildren(el("div", { class: "empty" }, el("h2", { text: T.welcome }), el("p", { text: T.welcomeText })));
  $("#status").textContent = T.ready; $("#durl").textContent = "";
  loadDetail();
}

async function openCrawl(id) {
  S.crawl = id || null; S.offset = 0; S.sel = null;
  if (!S.crawl) { welcome(); return; }
  $("#toolbar").hidden = false; $("#durl").textContent = "";
  loadDetail();
  await refreshAll();
}

async function refreshAll() {
  if (!S.crawl) return;
  const id = S.crawl;
  const { filters, rendered } = await api("list_filters", { crawl_id: id });
  if (id !== S.crawl) return;
  S.filters = filters; S.rendered = rendered;
  renderTabs(); renderFilterSelect();
  await Promise.all([loadTable(), renderSide()]);
}

const tabsPresent = () => TAB_ORDER.filter((t) => S.filters.some((f) => f.tab === t));

function renderTabs() {
  const nav = $("#tabs"), x = nav.scrollLeft;
  nav.replaceChildren(...tabsPresent().map((t) => el("button", { type: "button", role: "tab", "aria-selected": String(t === S.tab), class: t === S.tab ? "on" : "", text: t, onclick: () => setTab(t) })));
  nav.scrollLeft = x;
  nav.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function firstFilter(tab) {
  const fs = S.filters.filter((f) => f.tab === tab);
  return (fs.find((f) => f.name === "All") || fs.find((f) => f.urls > 0) || fs[0] || {}).filter || null;
}

function setTab(t, filterId) {
  S.tab = t; S.offset = 0; S.sort = null; S.desc = false; S.filter = filterId || firstFilter(t);
  renderTabs(); renderFilterSelect(); loadTable(); markSide();
}

function renderFilterSelect() {
  const fs = S.filters.filter((f) => f.tab === S.tab);
  if (!fs.some((f) => f.filter === S.filter)) S.filter = firstFilter(S.tab);
  $("#filter").replaceChildren(...fs.map((f) => el("option", { value: f.filter, text: `${f.name} (${f.urls})` })));
  $("#filter").value = S.filter || "";
}

async function loadTable() {
  if (!S.crawl || !S.filter) return;
  const seq = ++S.seq, fields = COLS[S.tab] || BASE;
  let res;
  try { res = await api("query_urls", { crawl_id: S.crawl, filter: S.filter, contains: S.search || undefined, sort: S.sort || undefined, desc: S.desc, fields, limit: PAGE, offset: S.offset }); }
  catch (e) { toast(e.message); return; }
  if (seq !== S.seq) return;
  S.total = res.total;
  $("#count").textContent = `${res.total.toLocaleString(lang)} URL${res.total === 1 ? "" : "s"}`;
  $("#page").textContent = `${Math.floor(S.offset / PAGE) + 1} / ${Math.max(1, Math.ceil(res.total / PAGE))}`;
  $("#prev").disabled = S.offset === 0; $("#next").disabled = S.offset + PAGE >= res.total;
  const wrap = $("#tablewrap");
  if (!res.urls.length) { wrap.replaceChildren(empty(cur()?.needsRender && !S.rendered ? T.needsRender : T.noUrls)); return; }
  const head = el("tr", {}, el("th", { text: "#" }));
  for (const c of fields) head.append(el("th", { text: c, class: S.sort === c ? "sorted" + (S.desc ? " desc" : "") : "", onclick: () => { if (S.sort === c) S.desc = !S.desc; else { S.sort = c; S.desc = NUMERIC.test(c); } S.offset = 0; loadTable(); } }));
  const tbody = el("tbody");
  res.urls.forEach((row, i) => {
    const tr = el("tr", { class: row.Address === S.sel ? "sel" : "", onclick: () => select(row.Address, tr) }, el("td", { class: "rn", text: String(S.offset + i + 1) }));
    for (const c of fields) {
      const v = String(row[c] ?? "");
      tr.append(el("td", { text: v, title: v.length > 60 ? v : null, class: c === "Status Code" ? "num " + statusClass(v) : NUMERIC.test(c) ? "num" : "" }));
    }
    tbody.append(tr);
  });
  const y = wrap.scrollTop, x = wrap.scrollLeft;
  wrap.replaceChildren(el("table", {}, el("thead", {}, head), tbody));
  wrap.scrollTop = y; wrap.scrollLeft = x;
}

function select(url, tr) {
  S.sel = url;
  document.querySelectorAll("#tablewrap tr.sel").forEach((x) => x.classList.remove("sel"));
  tr?.classList.add("sel");
  $("#durl").textContent = url; $("#durl").title = url;
  loadDetail();
}

// ───────────────────────── one URL ─────────────────────────
function kvTable(obj) {
  const tb = el("tbody");
  for (const [k, v] of Object.entries(obj)) if (v !== "" && v !== null && v !== undefined) tb.append(el("tr", {}, el("td", { text: k }), el("td", { text: typeof v === "object" ? JSON.stringify(v) : String(v) })));
  return el("table", { class: "kv" }, tb);
}
function listTable(cols, rows, onRow) {
  return el("table", {}, el("thead", {}, el("tr", {}, ...cols.map((c) => el("th", { text: c[0] })))), el("tbody", {}, ...rows.map((r) => el("tr", onRow ? { onclick: () => onRow(r) } : {},
    ...cols.map((c) => el("td", { text: r[c[1]] === null || r[c[1]] === undefined ? "" : String(r[c[1]]), class: c[1] === "status" ? "num " + statusClass(r[c[1]]) : "" }))))));
}

async function loadDetail() {
  const body = $("#dbody"), url = S.sel;
  document.querySelectorAll("#dtabs button").forEach((b) => b.classList.toggle("on", b.dataset.d === S.dtab));
  if (!url) { body.replaceChildren(empty(S.crawl ? T.pick : "")); return; }
  try {
    if (S.dtab === "in" || S.dtab === "out") {
      const r = await api("get_links", { crawl_id: S.crawl, url, direction: S.dtab, limit: 500 });
      if (url !== S.sel) return;
      if (!r.total) { body.replaceChildren(empty(T.noLinks)); return; }
      body.replaceChildren(listTable([[T.type, "type"], [S.dtab === "in" ? T.from : T.to, "url"], [T.status, "status"], ["Anchor", "anchor"], ["Alt", "alt"], ["Rel", "rel"], ["Nofollow", "nofollow"], [T.position, "position"]], r.links, (row) => { S.dtab = "details"; select(row.url); }));
      if (r.total > r.links.length) body.append(el("div", { class: "note", text: `${T.showing} ${r.links.length} ${T.of} ${r.total}.` }));
      return;
    }
    const d = await api("get_url", { crawl_id: S.crawl, url });
    if (url !== S.sel) return;
    if (S.dtab === "details") body.replaceChildren(kvTable(d.row));
    else if (S.dtab === "headers") body.replaceChildren(Object.keys(d.headers).length ? kvTable(d.headers) : empty(T.noHeaders));
    else if (S.dtab === "filters") {
      const own = d.inFilters.filter((f) => f.issueType);
      body.replaceChildren(own.length ? listTable([[T.findings, "name"], [T.type, "issueType"], [T.severity, "priority"]], own, (f) => { const t = S.filters.find((x) => x.filter === f.filter); if (t) setTab(t.tab, t.filter); }) : empty(T.noFindings));
    } else {
      const g = (k) => d.row[k] || "";
      body.replaceChildren(el("div", { class: "serp" }, el("div", { class: "a", text: url }), el("div", { class: "t", text: g("Title 1") || T.noTitle }), el("div", { class: "m", text: g("Meta Description 1") || T.noDesc })),
        el("div", { class: "note", text: T.snippetNote(g("Title 1 Length") || 0, g("Title 1 Pixel Width") || 0, g("Meta Description 1 Length") || 0, g("Meta Description 1 Pixel Width") || 0) }));
    }
  } catch (e) { body.replaceChildren(empty(e.message)); }
}

// ───────────────────────── side panel ─────────────────────────
const sumRow = (k, v) => el("div", { class: "sumrow" }, el("span", { class: "n", text: k }), el("span", { class: "c", text: String(v) }));

async function renderSide() {
  const side = $("#side"), id = S.crawl, tab = S.stab;
  document.querySelectorAll("#stabs button").forEach((b) => b.classList.toggle("on", b.dataset.s === tab));
  if (!id) { side.replaceChildren(); return; }
  /* read late: the user may open one while the data loads */
  const open = { has: (k) => [...side.querySelectorAll("details[open]")].some((d) => d.dataset.k === k) }, y = side.dataset.tab === tab ? side.scrollTop : 0;
  let kids;
  try { kids = await { issues: sideIssues, overview: sideOverview, ai: sideAi }[tab](id, open); } catch (e) { kids = [empty(e.message)]; }
  if (id !== S.crawl || tab !== S.stab) return;
  side.replaceChildren(...kids); side.dataset.tab = tab; side.scrollTop = y; markSide();
}

async function sideIssues(id, open) {
  const { issues } = await api("get_issues", { crawl_id: id });
  if (!issues.length) return [empty(T.noIssues)];
  return [...issues.map((i) => el("details", { class: "iss", "data-k": i.filter, open: open.has(i.filter) },
    el("summary", {}, el("span", { class: "n" }, i.name, el("br"), el("span", { class: "sev" }, el("b", { class: i.type, text: i.type }), ` · ${i.priority}`)), el("span", { class: "c", text: i.urls.toLocaleString(lang) })),
    el("div", { class: "body" }, el("p", { text: i.description }), i.fix ? el("p", {}, el("b", { text: T.fix + ": " }), i.fix) : null,
      el("button", { type: "button", text: T.showUrls, onclick: () => { const f = S.filters.find((x) => x.filter === i.filter); if (f) setTab(f.tab, f.filter); } })))), el("div", { class: "note", text: T.severityNote })];
}

async function sideOverview(id, open) {
  const o = await api("get_overview", { crawl_id: id }), s = o.summary;
  const vals = [s.urlsCrawled, s.internal, s.external, s.internalHtmlPages, s.indexable, s.nonIndexable, s.blockedByRobots, o.elapsedSeconds];
  return [el("div", { class: "sec", text: T.overview }), ...T.sums.map((k, i) => sumRow(k, vals[i])),
    el("div", { class: "sec", text: T.depth }), ...Object.entries(o.depth).map(([k, v]) => sumRow(k, v)),
    el("div", { class: "sec", text: T.filters }),
    ...tabsPresent().map((t) => {
      const fs = S.filters.filter((f) => f.tab === t), all = fs.find((f) => f.name === "All");
      return el("details", { class: "grp", "data-k": "tab:" + t, "data-tab": t, open: open.has("tab:" + t) || t === S.tab }, el("summary", {}, el("span", { class: "n", text: t }), el("span", { class: "c", text: all ? String(all.urls) : "" })),
        ...fs.map((f) => el("button", { type: "button", class: "f" + (f.urls ? "" : " zero"), "data-f": f.filter, title: f.description, onclick: () => setTab(t, f.filter) }, el("span", { class: "n", text: f.name }), el("span", { class: "c", text: String(f.urls) }))));
    })];
}

/** "X is blocked on..." once per bot reads badly: bots with the same finding share one line. */
function groupFindings(list) {
  const by = new Map();
  for (const f of list) { const m = f.match(/^(\S+) (is blocked .*)$/), k = m ? m[2] : f; by.set(k, m ? [...(by.get(k) || []), m[1]] : null); }
  return [...by].map(([k, bots]) => (!bots ? k : bots.length === 1 ? `${bots[0]} ${k}` : `${bots.join(", ")}: ${k.slice(3)}`));
}

async function sideAi(id) {
  const a = await api("get_ai_readiness", { crawl_id: id });
  const bot = (b) => { const v = T.verdict[b.verdict] ? b.verdict : "unknown"; return el("div", { class: "bot" }, el("b", { text: b.token }), el("span", { class: v, text: T.verdict[v] + (b.pagesBlocked && b.verdict !== "blocked" ? ` (${b.pagesBlocked})` : "") }), el("small", { text: `${b.owner}: ${T.use[b.use] || b.what}` })); };
  return [el("div", { class: "sec", text: T.findings }), el("ul", { class: "finds" }, ...groupFindings(a.findings).map((f) => el("li", { text: f }))),
    sumRow(T.llms, a.siteChecks ? (a.siteChecks.llmsTxt.present ? T.present : T.absent) : T.verdict.unknown), sumRow(T.shell, a.jsShellPages.count || T.none), sumRow(T.challenge, a.challengePages.count || T.none),
    el("div", { class: "sec", text: T.aiBots }), ...a.aiBots.map(bot), el("div", { class: "sec", text: T.searchBots }), ...a.searchBots.map(bot), el("div", { class: "note", text: T.aiNote })];
}

function markSide() {
  document.querySelectorAll("#side .f").forEach((x) => x.classList.toggle("on", x.dataset.f === S.filter));
  document.querySelectorAll("#side details.grp").forEach((d) => { if (d.dataset.tab === S.tab) d.open = true; });
}

// ───────────────────────── running a crawl ─────────────────────────
function busy(on) { $("#start").hidden = on; $("#stop").hidden = !on; $("#stop").disabled = false; }

function poll(id) {
  clearInterval(S.polling); busy(true);
  let tick = 0;
  const run = async () => {
    let st;
    try { st = await api("crawl_status", { crawl_id: id }); } catch (e) { clearInterval(S.polling); busy(false); $("#status").textContent = `${T.failed}: ${e.message}`; return; }
    if (st.state === "running") {
      $("#status").replaceChildren(el("progress", { max: String(Math.max(1, st.total)), value: String(st.done) }), `${st.done.toLocaleString(lang)} / ${st.total.toLocaleString(lang)} · ${st.urlsPerSecond.toFixed(1)} URL/s`);
      if (++tick % 4 === 0 && S.crawl === id) refreshAll();
      return;
    }
    clearInterval(S.polling); busy(false);
    $("#status").textContent = st.state === "failed" ? `${T.failed}: ${st.error}` : `${T.done} · ${st.urls.toLocaleString(lang)} URLs${st.stoppedReason === "max-urls" ? ` (${T.limit})` : st.stoppedReason === "stopped" ? ` (${T.stopped})` : ""}`;
    await loadCrawls(S.crawl);
    if (S.crawl === id) refreshAll();
  };
  S.polling = setInterval(run, 1000); run();
}

$("#crawlform").addEventListener("submit", async (e) => {
  e.preventDefault();
  let u = $("#url").value.trim();
  if (!u) { $("#url").focus(); return; }
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    const on = (i) => $("#o-" + i).checked;
    const r = await api("crawl_site", { url: u, max_urls: Number($("#max").value) || 500, wait: false, render: on("render") ? "javascript" : "none", audit_sitemaps: on("sitemaps"), crawl_subdomains: on("subdomains"), check_external: on("external"), markdown: on("markdown"), respect_robots: on("robots"), concurrency: Number($("#o-concurrency").value) || 5 });
    S.tab = "Internal"; S.filter = null;
    await loadCrawls(r.crawl_id); await openCrawl(r.crawl_id); poll(r.crawl_id);
  } catch (err) { toast(err.message); }
});
$("#stop").addEventListener("click", async () => { $("#stop").disabled = true; const { crawls } = await api("list_crawls"); for (const c of crawls) if (c.state === "running") await api("stop_crawl", { crawl_id: c.id }); });
$("#optbtn").addEventListener("click", () => { const o = $("#options"); o.hidden = !o.hidden; $("#optbtn").setAttribute("aria-expanded", String(!o.hidden)); });
$("#crawls").addEventListener("change", (e) => openCrawl(e.target.value));
$("#delete").addEventListener("click", () => {
  if (!S.crawl) return;
  const d = $("#confirm"), id = S.crawl;
  $("#confirmtext").textContent = T.delAsk(id); d.returnValue = "no";
  d.addEventListener("close", async () => {
    if (d.returnValue !== "yes") return;
    try { await api("delete_crawl", { crawl_id: id }); const cs = await loadCrawls(); await openCrawl(cs[0]?.id); } catch (e) { toast(e.message); }
  }, { once: true });
  d.showModal();
});
$("#filter").addEventListener("change", (e) => { S.filter = e.target.value; S.offset = 0; loadTable(); markSide(); });
let typing; $("#search").addEventListener("input", (e) => { clearTimeout(typing); typing = setTimeout(() => { S.search = e.target.value.trim(); S.offset = 0; loadTable(); }, 250); });
$("#prev").addEventListener("click", () => { S.offset = Math.max(0, S.offset - PAGE); $("#tablewrap").scrollTop = 0; loadTable(); });
$("#next").addEventListener("click", () => { S.offset += PAGE; $("#tablewrap").scrollTop = 0; loadTable(); });
$("#export").addEventListener("change", async (e) => {
  const kind = e.target.value; e.target.value = "";
  if (!S.crawl || !kind) return;
  try {
    let r;
    if (kind === "markdown") r = await api("export_markdown", { crawl_id: S.crawl });
    else if (kind === "sitemap") r = await api("generate_sitemap", { crawl_id: S.crawl, save: true });
    else if (kind === "filter" && S.filter === "internal.all") r = await api("export_csv", { crawl_id: S.crawl, kind: "internal" });
    else if (kind === "filter" && S.filter === "external.all") r = await api("export_csv", { crawl_id: S.crawl, kind: "external" });
    else r = await api("export_csv", { crawl_id: S.crawl, kind, filter: kind === "filter" ? S.filter : undefined });
    toast(`${T.savedAt}: ${r.path}${r.rows !== undefined ? ` (${r.rows} ${T.rows})` : r.pages !== undefined ? ` (${r.pages} ${T.pages})` : ""}`, shell ? [T.open, () => shell.reveal(r.path)] : null);
  } catch (err) { toast(err.message); }
});
document.querySelectorAll("#dtabs button").forEach((b) => b.addEventListener("click", () => { S.dtab = b.dataset.d; loadDetail(); }));
document.querySelectorAll("#stabs button").forEach((b) => b.addEventListener("click", () => { S.stab = b.dataset.s; renderSide(); }));
$("#lang").addEventListener("change", async (e) => { lang = e.target.value; store.set("lang", lang); applyLang(); await loadCrawls(S.crawl); if (S.crawl) { await refreshAll(); loadDetail(); $("#status").textContent = T.saved; } else welcome(); });

// ───────────────────────── connect an agent ─────────────────────────
const code = (text) => el("div", { class: "code" }, el("pre", { text }), el("button", { type: "button", text: T.copy, onclick: async (e) => { await navigator.clipboard.writeText(text); e.target.textContent = T.copied; } }));
async function openAgent() {
  const mcp = location.origin + "/mcp", stdio = shell ? await shell.stdio() : null;
  $("#agentbody").replaceChildren(el("p", { text: T.agentIntro }), el("h3", { text: T.agentHttp }), el("p", { text: T.agentHttpText }), code(`claude mcp add --transport http pengu-spider ${mcp}`), el("p", { class: "note" }, `${T.agentAny} ${mcp}`),
    ...(stdio ? [el("h3", { text: T.agentStdio }), el("p", { text: T.agentStdioText }), code(JSON.stringify({ mcpServers: { "pengu-spider": stdio } }, null, 2))] : []));
  if (!$("#agent").open) $("#agent").showModal();
}
$("#agentbtn").addEventListener("click", openAgent);
shell?.onOpenAgent(openAgent);

// ───────────────────────── start ─────────────────────────
{
  const r = $("#resize"); let y0 = 0, h0 = 0;
  const move = (e) => document.querySelector("main").style.setProperty("--detail-h", Math.min(window.innerHeight - 240, Math.max(80, h0 - (e.clientY - y0))) + "px");
  r.addEventListener("pointerdown", (e) => { y0 = e.clientY; h0 = $("#detail").getBoundingClientRect().height; r.setPointerCapture(e.pointerId); r.addEventListener("pointermove", move); });
  r.addEventListener("pointerup", () => r.removeEventListener("pointermove", move));
}
(async () => {
  applyLang();
  const crawls = await loadCrawls();
  if (!crawls.length) { welcome(); $("#url").focus(); return; }
  const live = crawls.find((c) => c.state === "running"), first = live || crawls[0];
  $("#crawls").value = first.id; $("#url").value = first.site || "";
  await openCrawl(first.id);
  if (live) poll(live.id); else $("#status").textContent = T.saved;
})();
