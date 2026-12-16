// Answer check: the same question about each public test picture, asked twice of a vision model, once with the picture and once with what
// leanpix would send instead. The pictures were drawn by bench/make-fixtures.mjs, so the right answers are known and both runs are scored.
// Any OpenAI compatible endpoint works:
//   CHECK_BASE=https://host/api CHECK_KEY=... CHECK_MODEL=some-vision-model node bench/answer-check.mjs [--json out.json]
// OCR comes from the recorded tesseract output in test/tsv, so this needs no tesseract.
import fs from "node:fs";
import path from "node:path";
import { route } from "../src/index.mjs";
import { replayReader, FIX } from "../test/replay.mjs";

const BASE = process.env.CHECK_BASE, KEY = process.env.CHECK_KEY, MODEL = process.env.CHECK_MODEL;
if (!BASE || !KEY || !MODEL) { console.error("set CHECK_BASE, CHECK_KEY and CHECK_MODEL"); process.exit(1); }
const Q = [
  ["01-article", "What is the title of this page?", /why we read screenshots first/i],
  ["02-code", "In this code, which function is returned when a rule does not pass?", /sendPicture/],
  ["03-form", "What is the order total?", /\$?90\.30/],
  ["05-table-plain", "How many signups were there in March?", /\b402\b/],
  ["06-flow-chain", "In this flow, which step comes right after Read?", /decide/i],
  ["07-tree", "Which box sits directly under Chat?", /uploads/i],
  ["08-decision", "What shape is 'Text clear?' drawn in, and which step follows it?", /diamond[\s\S]*send the text|send the text[\s\S]*diamond/i],
  ["09-triangle", "What does this sign say, and what shape is it?", /high voltage[\s\S]*triang|triang[\s\S]*high voltage/i],
  ["10-mixed-one", "At what time did they start the climb?", /\bfive\b|\b5(:00)?\b/i],
  ["11-mixed-two", "Which listing has a wood stove?", /lake cabin/i],
  ["16-chat", "Which month's row was counted twice?", /march/i],
  ["17-table-schedule", "Which room is Chemistry in?", /\bB07\b/i],
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ask(content) {
  for (let a = 0; a < 3; a++) {
    const r = await fetch(`${BASE.replace(/\/$/, "")}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ model: MODEL, max_tokens: 6000, temperature: 0, messages: [{ role: "user", content }] }) });
    if (r.ok) { const j = await r.json(); if (!j.choices?.[0]?.message?.content) { console.error(`  (empty reply, finish ${j.choices?.[0]?.finish_reason}, ${j.usage?.completion_tokens} tokens; retrying)`); await sleep(5000); continue; } return { text: String(j.choices?.[0]?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim(), usage: j.usage || {} }; }
    await sleep(5000 * (a + 1));
  }
  return { text: "", usage: {} };
}
const img = (mt, b64) => ({ type: "image_url", image_url: { url: `data:${mt};base64,${b64}` } });
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(","); const rows = [];
for (const [n, q, re] of Q) {
  if (only && !only.includes(n)) continue;
  const buf = fs.readFileSync(path.join(FIX, n + ".png")); const ask1 = `${q} Answer in one short sentence.`;
  const d = await route(buf, { read: replayReader(n), rules: { budgetMs: 60000 } });
  const routed = d.path === "image" ? [img("image/png", buf.toString("base64")), { type: "text", text: ask1 }]
    : [{ type: "text", text: `[${d.path === "ascii" ? "Rebuilt as text from an image" : "Text read from an image"}]\n${d.text}` }, ...(d.crops || []).map((c) => img(c.mediaType, c.data)), { type: "text", text: ask1 }];
  const a = await ask([img("image/png", buf.toString("base64")), { type: "text", text: ask1 }]); await sleep(3300);
  const b = await ask(routed); await sleep(3300);
  const row = { name: n, path: d.path, imageTokens: d.imageTokens, tokens: d.tokens, withImage: re.test(a.text), withLeanpix: re.test(b.text), answerImage: a.text.slice(0, 200), answerLeanpix: b.text.slice(0, 200), promptTokensImage: a.usage.prompt_tokens, promptTokensLeanpix: b.usage.prompt_tokens };
  rows.push(row); console.log(`${n.padEnd(18)} ${d.path.padEnd(6)} image ${row.withImage ? "right" : "WRONG"}  leanpix ${row.withLeanpix ? "right" : "WRONG"}  | ${b.text.slice(0, 90).replace(/\n/g, " ")}`);
}
console.log(`\n${MODEL}: right with the picture ${rows.filter((r) => r.withImage).length}/${rows.length}, right with leanpix ${rows.filter((r) => r.withLeanpix).length}/${rows.length}`);
const i = process.argv.indexOf("--json"); if (i > 0) fs.writeFileSync(process.argv[i + 1], JSON.stringify({ model: MODEL, rows }, null, 1));
