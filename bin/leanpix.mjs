#!/usr/bin/env node
// leanpix <image> [more images] [--prompt "question"] [--model claude|claude-hires|gpt-4o|gpt-5] [--budget ms] [--json] [--show]
import fs from "node:fs";
import path from "node:path";
import { route, tesseractReader, hasTesseract } from "../src/index.mjs";

const args = process.argv.slice(2); const files = []; const o = { prompt: "", model: "claude", json: false, show: false, budget: 0 };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--prompt") o.prompt = args[++i]; else if (a === "--model") o.model = args[++i]; else if (a === "--budget") o.budget = +args[++i];
  else if (a === "--json") o.json = true; else if (a === "--show") o.show = true; else if (a === "-h" || a === "--help") { files.length = 0; break; } else files.push(a);
}
if (!files.length) { console.log("usage: leanpix <image...> [--prompt \"question\"] [--model claude|claude-hires|gpt-4o|gpt-5] [--budget ms] [--json] [--show]"); process.exit(1); }
if (!hasTesseract()) console.error("note: tesseract was not found on PATH (or LEANPIX_TESSERACT), so every picture stays a picture");
const read = tesseractReader();
for (const f of files) {
  const d = await route(fs.readFileSync(f), { prompt: o.prompt, read, model: o.model, rules: o.budget ? { budgetMs: o.budget } : undefined });
  if (o.json) { const { crops, ...rest } = d; console.log(JSON.stringify({ file: f, ...rest, crops: crops?.map((c) => ({ w: c.w, h: c.h, box: c.box })) })); continue; }
  const save = d.imageTokens ? Math.round(100 * (1 - d.tokens / d.imageTokens)) : 0;
  console.log(`${path.basename(f)}: ${d.path}${d.kind ? ` (${d.kind})` : ""}  ${d.imageTokens} -> ${d.tokens} tokens (${save}% saved)  ${d.ms} ms\n  ${d.reason}`);
  if (o.show && d.text) console.log(d.text.split("\n").map((l) => "  | " + l).join("\n"));
  if (o.show && d.crops) for (const c of d.crops) console.log(`  + crop ${c.w}x${c.h} at ${JSON.stringify(c.box)}`);
}
