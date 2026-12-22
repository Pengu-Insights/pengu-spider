// Runs every test-*.ts at the same time, each in its own process. Prints failures and one line per file.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";

const files = readdirSync("test").filter((f) => /^test-.*\.ts$/.test(f));
const results = await Promise.all(files.map((f) => new Promise<boolean>((resolve) => {
  const p = spawn(process.execPath, [`test/${f}`], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { out += d; });
  p.on("close", (code) => {
    const lines = out.split("\n"), n = (w: string) => lines.filter((l) => l.startsWith(w)).length;
    console.log(`${code === 0 ? "ok  " : "FAIL"} ${f}: ${n("PASS")} passed, ${n("FAIL")} failed${n("SKIP") ? ", skipped" : ""}`);
    if (code !== 0) console.log(lines.filter((l) => !l.startsWith("PASS")).slice(0, 30).join("\n"));
    resolve(code === 0);
  });
})));
process.exit(results.every(Boolean) ? 0 : 1);
