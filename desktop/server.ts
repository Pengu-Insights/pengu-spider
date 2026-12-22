/** Utility process of the desktop app: the crawler, its local server and the MCP endpoint. */
import { startServer } from "../node/server.ts";
import { runningIds, stopAll } from "../node/service.ts";

interface Port { postMessage(m: unknown): void; on(event: "message", cb: (e: { data: { type?: string } }) => void): void }
const port = (process as unknown as { parentPort: Port }).parentPort;

try {
  const server = await startServer(Number(process.env.PENGU_SPIDER_PORT) || 7777, { tries: 20, quiet: true });
  port.on("message", (e) => {
    if (e.data.type === "running") port.postMessage({ type: "running", count: runningIds().length });
    if (e.data.type === "stop") void stopAll(12_000).then(() => server.close()).then(() => port.postMessage({ type: "stop" }));
  });
  port.postMessage({ type: "ready", url: server.url });
} catch (e) {
  port.postMessage({ type: "failed", error: e instanceof Error ? e.message : String(e) });
}
