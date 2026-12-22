/**
 * JavaScript rendering with the Chrome or Edge already installed on this machine, driven over the Chrome DevTools
 * Protocol. No npm packages and nothing downloaded: the browser is started headless with a throwaway profile and talks
 * to us over a pipe (--remote-debugging-pipe), so no debugging port is opened.
 *
 * Per page: a fresh tab is served the response the crawler already fetched (the server is not asked for the page a
 * second time), scripts, styles and XHR load normally, images, media and fonts are not loaded (they do not change the
 * DOM and would multiply the requests to the site), resources blocked by robots.txt are refused like Googlebot's
 * renderer does, then we wait for the load event and for the network to stay quiet for 500 ms, at most waitMs.
 *
 * Browser lookup: PENGU_CHROME, then Chrome, Edge, and a Chromium left by Playwright in its cache.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RenderRequest, RenderResult } from "../core/render.ts";

const SKIP_TYPES = new Set(["Image", "Media", "Font"]);
const QUIET_MS = 500;
const VIEWPORT = { width: 1366, height: 768 };

export function findBrowser(): string | null {
  const env = process.env.PENGU_CHROME;
  if (env && existsSync(env)) return env;
  const local = process.env.LOCALAPPDATA ?? "";
  const pf = process.env.ProgramFiles ?? "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const candidates = process.platform === "win32"
    ? [
      join(pf, "Google", "Chrome", "Application", "chrome.exe"),
      join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      join(local, "Google", "Chrome", "Application", "chrome.exe"),
      join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
      join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    ]
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
  for (const c of candidates) if (existsSync(c)) return c;
  // Playwright's own Chromium, when some other project installed it.
  const cache = process.platform === "win32" ? join(local, "ms-playwright") : join(process.env.HOME ?? "", process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
  try {
    const dirs = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const d of dirs) {
      for (const rel of ["chrome-win64/chrome.exe", "chrome-win/chrome.exe", "chrome-linux64/chrome", "chrome-linux/chrome", "chrome-mac/Chromium.app/Contents/MacOS/Chromium"]) {
        const p = join(cache, d, rel);
        if (existsSync(p)) return p;
      }
    }
  } catch { /* no cache */ }
  return null;
}

type Handler = (params: any, sessionId?: string) => void;

/** Minimal CDP client over --remote-debugging-pipe: JSON messages separated by NUL bytes on fds 3 (in) and 4 (out). */
class Cdp {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Set<Handler>>();
  private buf = "";
  closed = false;
  private readonly proc: ChildProcess;

  constructor(proc: ChildProcess) {
    this.proc = proc;
    const out = proc.stdio[4] as NodeJS.ReadableStream;
    out.setEncoding("utf8");
    out.on("data", (chunk: string) => {
      this.buf += chunk;
      let i: number;
      while ((i = this.buf.indexOf("\0")) >= 0) {
        const msg = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        if (msg) this.dispatch(JSON.parse(msg));
      }
    });
    const fail = () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error("Browser closed"));
      this.pending.clear();
    };
    out.on("close", fail);
    proc.on("exit", fail);
  }

  private dispatch(m: any): void {
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message ?? "CDP error"));
      else p.resolve(m.result);
      return;
    }
    for (const h of this.listeners.get(m.method) ?? []) h(m.params, m.sessionId);
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    if (this.closed) return Promise.reject(new Error("Browser closed"));
    const id = this.nextId++;
    const msg: Record<string, unknown> = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      (this.proc.stdio[3] as NodeJS.WritableStream).write(JSON.stringify(msg) + "\0");
    });
  }

  on(method: string, h: Handler): () => void {
    const set = this.listeners.get(method) ?? this.listeners.set(method, new Set()).get(method)!;
    set.add(h);
    return () => set.delete(h);
  }
}

/** A page can keep the browser from ever answering (an endless loop in its script), so no command waits without a limit. */
function within<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), Math.max(0, ms)); })]).finally(() => clearTimeout(timer));
}

export interface Renderer {
  render: (req: RenderRequest) => Promise<RenderResult>;
  close: () => Promise<void>;
  /** Path of the browser in use, or null before the first render. */
  browser: () => string | null;
}

/** Browsers still closing. Answers do not wait for them (it can take ten seconds); a process about to end does. */
const closing = new Set<Promise<void>>();
export async function browsersClosed(): Promise<void> { await Promise.all(closing); }

/** One headless browser shared by a crawl; at most `concurrency` tabs at once. */
export function createRenderer(opts: { concurrency?: number; executable?: string } = {}): Renderer {
  const limit = Math.max(1, Math.min(opts.concurrency ?? 3, 6));
  let starting: Promise<{ cdp: Cdp; proc: ChildProcess; dir: string; context: string; exe: string }> | null = null;
  let active = 0;
  const waiting: (() => void)[] = [];

  const start = () => {
    if (starting) return starting;
    starting = (async () => {
      const exe = opts.executable ?? findBrowser();
      if (!exe) throw new Error("No Chrome, Edge or Chromium found. Install one, or set PENGU_CHROME to its path.");
      const dir = mkdtempSync(join(tmpdir(), "pengu-render-"));
      const proc = spawn(exe, [
        "--headless=new", "--remote-debugging-pipe", `--user-data-dir=${dir}`,
        "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking",
        "--disable-component-update", "--disable-sync", "--disable-default-apps", "--disable-client-side-phishing-detection",
        "--disable-features=Translate,OptimizationHints,MediaRouter,AutofillServerCommunication",
        "--mute-audio", "--hide-scrollbars", `--window-size=${VIEWPORT.width},${VIEWPORT.height}`, "about:blank",
      ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
      proc.on("error", () => { /* reported by the first send */ });
      const cdp = new Cdp(proc);
      await cdp.send("Browser.getVersion");
      const { browserContextId } = await cdp.send("Target.createBrowserContext", { disposeOnDetach: true });
      await cdp.send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId }).catch(() => undefined);
      return { cdp, proc, dir, context: browserContextId as string, exe };
    })();
    starting.catch(() => { starting = null; });
    return starting;
  };

  const acquire = async () => {
    if (active >= limit) await new Promise<void>((r) => waiting.push(r));
    active++;
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };

  let exePath: string | null = null;

  const render = async (req: RenderRequest): Promise<RenderResult> => {
    let t0 = Date.now();
    const result: RenderResult = { html: "", error: null, navigatedTo: null, timeMs: 0, errors: [], warnings: [], blocked: [], failed: [], requests: 0, issues: [] };
    await acquire();
    let b: Awaited<ReturnType<typeof start>>;
    try { b = await start(); } catch (e) { release(); result.error = (e as Error).message; result.timeMs = Date.now() - t0; return result; }
    exePath = b.exe;
    // The page's time starts here: waiting for a free tab is not the page being slow.
    t0 = Date.now();
    const hardLimit = req.timeoutMs + req.waitMs + 5000;
    const stuck = `The page did not answer within ${Math.round(hardLimit / 1000)} s`;
    const { cdp } = b;
    let targetId = "";
    const off: (() => void)[] = [];
    try {
      ({ targetId } = await within(cdp.send("Target.createTarget", { url: "about:blank", browserContextId: b.context }), hardLimit, stuck));
      const { sessionId } = await within(cdp.send("Target.attachToTarget", { targetId, flatten: true }), hardLimit, stuck);
      const s = (method: string, params: Record<string, unknown> = {}) => within(cdp.send(method, params, sessionId), t0 + hardLimit - Date.now(), stuck);
      const mine = (h: Handler): Handler => (p, sid) => { if (sid === sessionId) h(p); };

      let servedMain = false;
      let mainFrame = "";
      let firstDocUrl = "";
      const skipped = new Set<string>();
      const inflight = new Set<string>();
      let lastActivity = Date.now();
      let loaded = false;

      off.push(cdp.on("Fetch.requestPaused", mine(async (p) => {
        const url: string = p.request.url;
        try {
          if (!servedMain && p.resourceType === "Document" && sameDoc(url, req.url)) {
            servedMain = true;
            const headers = req.headers.filter(([n]) => !/^(content-encoding|content-length|transfer-encoding|connection|keep-alive)$/i.test(n)).map(([name, value]) => ({ name, value }));
            const serve = (responseHeaders: typeof headers) => s("Fetch.fulfillRequest", { requestId: p.requestId, responseCode: req.status || 200, responseHeaders, body: Buffer.from(req.body).toString("base64") });
            // A header the browser does not accept must not lose the page.
            await serve(headers).catch(() => serve(headers.filter((h) => /^content-(type|security-policy)$/i.test(h.name))));
            return;
          }
          // The page navigating away by itself: note the target and stop there (the crawler requests it as a link).
          if (servedMain && p.resourceType === "Document" && mainFrame && p.frameId === mainFrame) {
            if (!result.navigatedTo && !sameDoc(url, req.url)) result.navigatedTo = stripHash(url);
            skipped.add(p.networkId ?? p.requestId);
            await s("Fetch.failRequest", { requestId: p.requestId, errorReason: "Aborted" });
            return;
          }
          // Chrome asks for /favicon.ico on its own; the page did not.
          if (SKIP_TYPES.has(p.resourceType) || (p.resourceType === "Other" && /\/favicon\.ico($|\?)/i.test(url))) {
            skipped.add(p.networkId ?? p.requestId);
            await s("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" });
            return;
          }
          const rule = /^https?:/i.test(url) ? await req.blocked(url) : null;
          if (rule) {
            result.blocked.push({ url, rule });
            skipped.add(p.networkId ?? p.requestId);
            await s("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" });
            return;
          }
          await s("Fetch.continueRequest", { requestId: p.requestId });
        } catch {
          // Refused by the browser (a header it does not accept, for example) or the tab is closing. A request left paused would hold the page.
          s("Fetch.failRequest", { requestId: p.requestId, errorReason: "Failed" }).catch(() => undefined);
        }
      })));
      off.push(cdp.on("Network.requestWillBeSent", mine((p) => {
        if (p.request?.url?.startsWith("data:")) return;
        result.requests++;
        inflight.add(p.requestId);
        lastActivity = Date.now();
      })));
      const done = (id: string) => { inflight.delete(id); lastActivity = Date.now(); };
      off.push(cdp.on("Network.loadingFinished", mine((p) => done(p.requestId))));
      off.push(cdp.on("Network.loadingFailed", mine((p) => {
        done(p.requestId);
        if (skipped.has(p.requestId) || p.canceled) return;
        result.failed.push({ url: urlOf(p.requestId), status: 0, error: p.blockedReason ?? p.errorText ?? "failed", type: p.type ?? "" });
      })));
      const urls = new Map<string, string>();
      const urlOf = (id: string) => urls.get(id) ?? "";
      off.push(cdp.on("Network.requestWillBeSent", mine((p) => urls.set(p.requestId, p.request?.url ?? ""))));
      off.push(cdp.on("Network.responseReceived", mine((p) => {
        if (p.type === "Document" && p.frameId === mainFrame) return;
        if (p.response?.status >= 400) result.failed.push({ url: p.response.url, status: p.response.status, error: p.response.statusText ?? "", type: p.type ?? "" });
      })));
      off.push(cdp.on("Runtime.exceptionThrown", mine((p) => {
        const d = p.exceptionDetails ?? {};
        result.errors.push(String(d.exception?.description ?? d.text ?? "Uncaught exception").split("\n")[0]);
      })));
      off.push(cdp.on("Runtime.consoleAPICalled", mine((p) => {
        const text = (p.args ?? []).map((a: any) => a.value ?? a.description ?? "").join(" ").trim();
        if (p.type === "error" || p.type === "assert") result.errors.push(text || "console.error");
        else if (p.type === "warning") result.warnings.push(text || "console.warn");
      })));
      off.push(cdp.on("Log.entryAdded", mine((p) => {
        const e = p.entry ?? {};
        if (e.source === "network") return; // failed requests are reported in `failed`
        if (e.level === "error") result.errors.push(String(e.text ?? ""));
        else if (e.level === "warning") result.warnings.push(String(e.text ?? ""));
      })));
      off.push(cdp.on("Audits.issueAdded", mine((p) => {
        const code: string = p.issue?.code ?? "Issue";
        const details = p.issue?.details ?? {};
        const inner = Object.values(details)[0] as Record<string, unknown> | undefined;
        // The kind sits in a field named ...Type or ...Reason(s), which differs per issue code (errorType, mixedContentType, cookieWarningReasons...).
        let kind: unknown;
        for (const [k, v] of Object.entries(inner && typeof inner === "object" ? inner : {})) {
          if (/type$/i.test(k) && typeof v === "string") { kind = v; break; }
          if (/reasons?$/i.test(k)) { kind = Array.isArray(v) ? v[0] : v; if (typeof kind === "string") break; kind = undefined; }
        }
        result.issues.push(kind ? `${code}: ${String(kind)}` : code);
      })));
      off.push(cdp.on("Page.javascriptDialogOpening", mine(() => { s("Page.handleJavaScriptDialog", { accept: true }).catch(() => undefined); })));
      off.push(cdp.on("Page.frameNavigated", mine((p) => {
        if (p.frame.parentId) return;
        if (!firstDocUrl) firstDocUrl = p.frame.url;
        else if (!sameDoc(p.frame.url, firstDocUrl) && !result.navigatedTo) result.navigatedTo = stripHash(p.frame.url);
      })));
      off.push(cdp.on("Page.lifecycleEvent", mine((p) => { if (p.name === "load" && p.frameId === mainFrame) loaded = true; })));
      off.push(cdp.on("Page.loadEventFired", mine(() => { loaded = true; })));

      await Promise.all([
        s("Page.enable"), s("Page.setLifecycleEventsEnabled", { enabled: true }), s("Network.enable"), s("Runtime.enable"), s("Log.enable"), s("Audits.enable"),
        s("Network.setUserAgentOverride", { userAgent: req.userAgent }),
        s("Emulation.setDeviceMetricsOverride", { ...VIEWPORT, deviceScaleFactor: 1, mobile: false }),
        s("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }),
      ]);
      const nav = await s("Page.navigate", { url: req.url });
      mainFrame = nav.frameId;
      if (nav.errorText) throw new Error(nav.errorText);

      const deadline = t0 + req.timeoutMs + req.waitMs;
      while (!loaded && !result.navigatedTo && Date.now() < t0 + req.timeoutMs) await sleep(50);
      const quietBy = Date.now() + req.waitMs;
      while (!result.navigatedTo && Date.now() < Math.min(quietBy, deadline) && !(inflight.size === 0 && Date.now() - lastActivity >= QUIET_MS)) await sleep(50);
      if (!loaded && !result.navigatedTo) result.warnings.push(`Load event not fired within ${req.timeoutMs} ms`);

      const r = await s("Runtime.evaluate", { expression: "document.documentElement ? '<!DOCTYPE html>' + document.documentElement.outerHTML : ''", returnByValue: true });
      result.html = String(r.result?.value ?? "");
    } catch (e) {
      result.error = (e as Error).message;
    } finally {
      for (const f of off) f();
      if (targetId) await within(cdp.send("Target.closeTarget", { targetId }), 3000, stuck).catch(() => undefined);
      release();
      result.timeMs = Date.now() - t0;
    }
    return result;
  };

  const shut = async () => {
    if (!starting) return;
    const b = await starting.catch(() => null);
    starting = null;
    if (!b) return;
    const exited = new Promise<void>((r) => { if (b.proc.exitCode !== null || b.proc.signalCode !== null) r(); else b.proc.once("exit", () => r()); });
    await within(b.cdp.send("Browser.close"), 2000, "").catch(() => undefined);
    await within(exited, 3000, "").catch(() => { b.proc.kill(); return within(exited, 5000, "").catch(() => undefined); });
    // The browser's other processes can hold the profile folder for a moment after it exits.
    await rm(b.dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 }).catch(() => undefined);
  };

  const close = () => {
    const p: Promise<void> = shut().finally(() => { closing.delete(p); });
    closing.add(p);
    return p;
  };

  return { render, close, browser: () => exePath };
}

function stripHash(u: string): string {
  const i = u.indexOf("#");
  return i < 0 ? u : u.slice(0, i);
}

function sameDoc(a: string, b: string): boolean {
  return stripHash(a) === stripHash(b);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
