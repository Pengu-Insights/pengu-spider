/**
 * Where crawls and exports live: PENGU_SPIDER_HOME when set, else the folder the system keeps for this app. The desktop
 * app, the command line and the MCP server use the same one, so an agent sees the crawls you ran by hand and you see
 * the agent's.
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const APP_NAME = "Pengu Spider";

export function dataDir(): string {
  if (process.env.PENGU_SPIDER_HOME) return resolve(process.env.PENGU_SPIDER_HOME);
  const home = homedir();
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), APP_NAME);
  if (process.platform === "darwin") return join(home, "Library", "Application Support", APP_NAME);
  return join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), APP_NAME);
}
