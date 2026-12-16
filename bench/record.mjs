// Runs every picture in a folder through the router with the real tesseract, and saves each raw OCR result (TSV) so the tests can replay
// them on any machine without tesseract: test/tsv/<name>.psm<n>.tsv
//   node bench/record.mjs [fixtures dir] [out dir]
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { route, parseTsv } from "../src/index.mjs";

const dir = process.argv[2] || "bench/fixtures", out = process.argv[3] || "test/tsv"; fs.mkdirSync(out, { recursive: true });
const bin = process.env.LEANPIX_TESSERACT || "tesseract";
const run = (buf, psm) => new Promise((ok) => { let o = ""; const c = spawn(bin, ["stdin", "stdout", "-l", "eng", ...(psm ? ["--psm", String(psm)] : []), "tsv"], { windowsHide: true }); c.stdout.on("data", (d) => (o += d)); c.on("close", () => ok(o)); c.stdin.end(buf); });
for (const f of fs.readdirSync(dir).filter((x) => /\.(png|jpe?g|webp|gif)$/i.test(x)).sort()) {
  const name = f.replace(/\.[^.]+$/, "");
  const read = async (buf, o = {}) => { const tsv = await run(buf, o.psm || 0); fs.writeFileSync(path.join(out, `${name}.${o.tag || "psm" + (o.psm || 0)}.tsv`), tsv); return parseTsv(tsv); };
  const d = await route(fs.readFileSync(path.join(dir, f)), { read, prompt: "", rules: { budgetMs: 60000 } });
  console.log(name.padEnd(16), d.path.padEnd(6), String(d.kind || "").padEnd(8), `${d.imageTokens} -> ${d.tokens}`.padEnd(14), d.reason);
}
