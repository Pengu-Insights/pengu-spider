/**
 * Crawls on disk. Each is a JSON file with one record or link per line, written and read piece by piece: a single
 * JSON string cannot pass about 500 MB in V8, and a large crawl would be lost when saving. A small .meta file next to
 * it holds what the crawl list shows, so listing does not open the crawls.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { CrawlResult } from "../core/crawler.ts";

export interface CrawlMeta { site: string; urls: number; startedAt: string; finishedAt: string | null; stoppedReason: string | null }

const LISTS = ["records", "edges"] as const;

export class CrawlStore {
  private readonly dir: string;
  constructor(dir: string) { this.dir = dir; mkdirSync(dir, { recursive: true }); }

  private path(id: string, ext = "json"): string {
    if (!/^[\w.-]+$/.test(id)) throw new Error(`Invalid crawl id: ${id}`);
    return join(this.dir, `${id}.${ext}`);
  }

  has(id: string): boolean { return existsSync(this.path(id)); }

  save(id: string, result: CrawlResult): void {
    const tmp = this.path(id, "tmp");
    const fd = openSync(tmp, "w");
    try {
      let buf = "";
      const put = (s: string) => { buf += s; if (buf.length > 4_000_000) { writeSync(fd, buf); buf = ""; } };
      const { records: _r, edges: _e, ...rest } = result;
      put(`${JSON.stringify(rest).slice(0, -1)}`);
      for (const key of LISTS) {
        const list: unknown[] = result[key];
        put(`,\n"${key}":[\n`);
        list.forEach((x, i) => put(JSON.stringify(x) + (i + 1 < list.length ? ",\n" : "\n")));
        put("]");
      }
      put("}\n");
      writeSync(fd, buf);
    } finally { closeSync(fd); }
    const meta: CrawlMeta = {
      site: result.config.startUrl || result.config.urls[0] || "", urls: result.records.filter((r) => !r.custom.notCrawled).length,
      startedAt: result.startedAt, finishedAt: result.finishedAt, stoppedReason: result.stoppedReason,
    };
    writeFileSync(this.path(id, "meta"), JSON.stringify(meta));
    // Last, so that a crawl on the list is always a complete file.
    renameSync(tmp, this.path(id));
  }

  load(id: string): CrawlResult {
    const buf = readFileSync(this.path(id));
    const out: Record<string, unknown[]> = { records: [], edges: [] };
    let rest: object | null = null;
    let list: unknown[] | null = null;
    for (let start = 0; start < buf.length;) {
      let end = buf.indexOf(10, start);
      if (end < 0) end = buf.length;
      const comma = end > start && buf[end - 1] === 44;
      const line = buf.toString("utf8", start, comma ? end - 1 : end);
      start = end + 1;
      if (rest === null) rest = JSON.parse(`${line}}`) as object;
      else if (line.startsWith('"')) list = out[line.slice(1, line.indexOf('"', 1))];
      else if (line.startsWith("]")) list = null;
      else if (list && line) list.push(JSON.parse(line));
    }
    return { ...rest, ...out } as unknown as CrawlResult;
  }

  list(): (CrawlMeta & { id: string; sizeKb: number })[] {
    const out: (CrawlMeta & { id: string; sizeKb: number })[] = [];
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith(".json")) continue;
      const id = f.slice(0, -5);
      try {
        out.push({ id, ...(JSON.parse(readFileSync(this.path(id, "meta"), "utf8")) as CrawlMeta), sizeKb: Math.round(statSync(this.path(id)).size / 1024) });
      } catch { /* no .meta, or being deleted by another process */ }
    }
    return out;
  }

  delete(id: string): boolean {
    const found = this.has(id);
    for (const ext of ["json", "meta", "tmp"]) if (existsSync(this.path(id, ext))) unlinkSync(this.path(id, ext));
    return found;
  }
}
