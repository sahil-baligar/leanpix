// Benchmark: every picture in a folder through the router with the real tesseract. Reports the path, tokens before and after, and the time.
// Also checks the text token estimate against a real BPE tokenizer (o200k, from js-tiktoken) on every text that would be sent.
//   node bench/bench.mjs [dir] [--model claude] [--prompt "question"] [--json out.json] [--quiet]
// Claude's own tokenizer is not public; o200k stands in to show the estimate is on the safe (high) side.
import fs from "node:fs";
import path from "node:path";
import { route, tesseractReader, hasTesseract, textTokens } from "../src/index.mjs";

const a = process.argv.slice(2); const opt = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; };
const dir = a[0] && !a[0].startsWith("--") ? a[0] : "bench/fixtures"; const model = opt("--model", "claude"); const prompt = opt("--prompt", ""); const out = opt("--json", null); const quiet = a.includes("--quiet");
if (!hasTesseract()) { console.error("tesseract not found (set LEANPIX_TESSERACT)"); process.exit(1); }
let enc = null; try { const { getEncoding } = await import("js-tiktoken"); enc = getEncoding("o200k_base"); } catch { /* optional */ }
const read = tesseractReader(); const rows = [];
const files = fs.readdirSync(dir).filter((x) => /\.(png|jpe?g|webp|gif)$/i.test(x)).sort();
await route(fs.readFileSync(path.join(dir, files[0])), { read, prompt, model }); // warm up (first spawn and canvas load)
for (const f of files) {
  const d = await route(fs.readFileSync(path.join(dir, f)), { read, prompt, model });
  const bpe = enc && d.text ? enc.encode(d.text).length : null; const est = d.text ? textTokens(d.text) : null;
  rows.push({ file: f, path: d.path, kind: d.kind, text: d.text, imageTokens: d.imageTokens, tokens: d.tokens, ms: d.ms, reason: d.reason, textEst: est, textBpe: bpe, stages: d.stages });
  if (!quiet) console.log(`${f.padEnd(24)} ${d.path.padEnd(6)} ${String(d.kind || "").padEnd(8)} ${String(d.imageTokens).padStart(5)} -> ${String(d.tokens).padStart(5)}  ${String(Math.round(d.ms)).padStart(5)} ms  ${d.reason}`);
}
const sum = (k, f = () => true) => rows.filter(f).reduce((s, r) => s + r[k], 0); const pct = (q, xs) => { const s = [...xs].sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]) : 0; };
const byPath = {}; for (const r of rows) (byPath[r.path] ||= []).push(r);
console.log(`\n${rows.length} pictures, model ${model}: ${sum("imageTokens")} -> ${sum("tokens")} input tokens (${Math.round(100 * (1 - sum("tokens") / sum("imageTokens")))}% fewer)`);
for (const [p, rs] of Object.entries(byPath)) console.log(`  ${p.padEnd(6)} ${String(rs.length).padStart(3)} pictures  time p50 ${pct(0.5, rs.map((r) => r.ms))} ms, p95 ${pct(0.95, rs.map((r) => r.ms))} ms`);
console.log(`  all    ${String(rows.length).padStart(3)} pictures  time p50 ${pct(0.5, rows.map((r) => r.ms))} ms, p95 ${pct(0.95, rows.map((r) => r.ms))} ms`);
const tk = rows.filter((r) => r.textBpe); if (tk.length) console.log(`  text token estimate vs o200k: estimate ${sum("textEst", (r) => r.textBpe)} vs real ${sum("textBpe", (r) => r.textBpe)} (lowest ratio ${Math.min(...tk.map((r) => r.textEst / r.textBpe)).toFixed(2)})`);
if (out) fs.writeFileSync(out, JSON.stringify({ model, prompt, rows }, null, 1));
