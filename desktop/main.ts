/**
 * Desktop window. The crawler and its local server run in a separate utility process (server.ts), so a heavy crawl
 * does not freeze the window; this process only owns the window, the menu and the shutdown.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, shell, utilityProcess, type MenuItemConstructorOptions, type UtilityProcess } from "electron";
import { existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_NAME, dataDir } from "../node/paths.ts";

const REPO = "https://github.com/Pengu-Insights/pengu-spider";
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");

app.setName(APP_NAME);
app.setPath("userData", process.env.PENGU_SPIDER_HOME ? join(dataDir(), "window") : dataDir());

const es = () => app.getLocale().toLowerCase().startsWith("es");
const t = (en: string, spanish: string) => (es() ? spanish : en);

let win: BrowserWindow | null = null;
let server: UtilityProcess | null = null;
let origin = "";
let quitting = false;

/** One question to the server process; null when it does not answer in time. */
function ask(type: string, timeoutMs: number): Promise<Record<string, unknown> | null> {
  return new Promise((done) => {
    const s = server;
    if (!s) { done(null); return; }
    const timer = setTimeout(() => { s.off("message", on); done(null); }, timeoutMs);
    const on = (m: Record<string, unknown>) => { if (m.type === type) { clearTimeout(timer); s.off("message", on); done(m); } };
    s.on("message", on);
    s.postMessage({ type });
  });
}

function startServerProcess(): Promise<string> {
  return new Promise((done, fail) => {
    const child = utilityProcess.fork(join(HERE, "server.js"), [], { serviceName: "Pengu Spider crawler", stdio: "inherit" });
    server = child;
    child.on("message", (m: { type?: string; url?: string; error?: string }) => {
      if (m.type === "ready" && m.url) done(m.url);
      if (m.type === "failed") fail(new Error(m.error));
    });
    child.on("exit", (code) => {
      server = null;
      if (quitting) return;
      fail(new Error(`exit ${code}`));
      if (win) {
        dialog.showErrorBox(APP_NAME, t(`The crawler process ended unexpectedly (code ${code}). Finished crawls are safe. Open the app again.`, `El proceso del rastreador se cerró de forma inesperada (código ${code}). Los rastreos terminados están a salvo. Abre la aplicación de nuevo.`));
        app.quit();
      }
    });
  });
}

/** How an MCP client can start the crawler by itself: this same executable, running as plain Node. */
function stdioCommand() {
  if (process.env.APPIMAGE) return null; // the mounted path changes on every start
  return { command: process.execPath, args: [join(ROOT, "dist", "cli.js"), "mcp"], env: { ELECTRON_RUN_AS_NODE: "1" } };
}

function menu(): Menu {
  const mac = process.platform === "darwin";
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{ role: "appMenu" as const }] : []),
    { label: t("File", "Archivo"), submenu: [
      { label: t("Open the data folder", "Abrir la carpeta de datos"), click: () => { void shell.openPath(dataDir()); } },
      { type: "separator" }, mac ? { role: "close" } : { role: "quit", label: t("Quit", "Salir") },
    ] },
    { role: "editMenu", label: t("Edit", "Editar") },
    { label: t("View", "Ver"), submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }, { role: "reload" }, { role: "toggleDevTools" }] },
    { label: t("Help", "Ayuda"), submenu: [
      { label: t("Connect an AI agent", "Conectar un agente de IA"), click: () => win?.webContents.send("open-agent") },
      { label: t("Guide and source code", "Guía y código fuente"), click: () => { void shell.openExternal(REPO); } },
      { label: t("New versions", "Versiones nuevas"), click: () => { void shell.openExternal(`${REPO}/releases`); } },
      { type: "separator" },
      { label: t(`About ${APP_NAME}`, `Acerca de ${APP_NAME}`), click: () => { void dialog.showMessageBox({ type: "info", title: APP_NAME, message: `${APP_NAME} ${app.getVersion()}`, detail: `${t("Data folder", "Carpeta de datos")}: ${dataDir()}\nMCP: ${origin}mcp\n\n${REPO}` }); } },
    ] },
  ];
  return Menu.buildFromTemplate(template);
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 560, title: APP_NAME, backgroundColor: "#f3f5f9", show: false,
    icon: process.platform === "linux" ? join(ROOT, "assets", "icon-64.png") : undefined,
    webPreferences: { preload: join(ROOT, "desktop", "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const w = win;
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(origin)) e.preventDefault(); });
  w.webContents.session.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === "clipboard-sanitized-write"));
  w.once("ready-to-show", () => w.show());
  w.on("close", (e) => { if (!quitting) { e.preventDefault(); void quit(); } });
  w.on("closed", () => { win = null; });
  void w.loadURL(origin);
}

/** Asks first when a crawl is running, then lets the server save what it has. */
async function quit(): Promise<void> {
  if (quitting) return;
  const running = Number((await ask("running", 2000))?.count ?? 0);
  if (running > 0 && win) {
    const { response } = await dialog.showMessageBox(win, {
      type: "question", title: APP_NAME, defaultId: 1, cancelId: 1, message: t("A crawl is running.", "Hay un rastreo en curso."),
      detail: t("If you quit now it stops, and the pages crawled so far are saved.", "Si sales ahora se detiene, y se guardan las páginas rastreadas hasta el momento."),
      buttons: [t("Stop and quit", "Parar y salir"), t("Keep crawling", "Seguir rastreando")],
    });
    if (response !== 0) return;
  }
  quitting = true;
  win?.hide();
  await ask("stop", 15_000);
  server?.kill();
  // Windows can take seconds to end the process after this; a new launch in the meantime must not find the lock taken.
  app.releaseSingleInstanceLock();
  win?.destroy();
  app.quit();
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on("second-instance", () => { if (!win) return; if (win.isMinimized()) win.restore(); win.focus(); });
  app.on("before-quit", (e) => { if (!quitting && server) { e.preventDefault(); void quit(); } });
  ipcMain.handle("stdio", (e) => (e.senderFrame?.url.startsWith(origin) ? stdioCommand() : null));
  ipcMain.handle("reveal", (e, path: unknown) => {
    if (!e.senderFrame?.url.startsWith(origin) || typeof path !== "string") return;
    const target = resolve(path);
    if (target.startsWith(resolve(dataDir()) + sep) && existsSync(target)) shell.showItemInFolder(target);
  });
  void app.whenReady().then(async () => {
    try { origin = await startServerProcess(); } catch (e) {
      dialog.showErrorBox(APP_NAME, `${t("The crawler could not start", "El rastreador no pudo arrancar")}: ${e instanceof Error ? e.message : String(e)}`);
      app.exit(1);
      return;
    }
    Menu.setApplicationMenu(menu());
    createWindow();
  });
}
