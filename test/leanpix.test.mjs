// Tests. OCR comes from recorded tesseract 5.5 output (test/tsv), so no tesseract is needed to run them.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { route, routeImages, imageTokens, patchFit, MODELS, textTokens, parseTsv, layoutText, fitShape, classifyInterior } from "../src/index.mjs";
import { replayReader, FIX } from "./replay.mjs";

const pic = (n) => fs.readFileSync(path.join(FIX, n + ".png"));
const run = (n, prompt = "") => route(pic(n), { read: replayReader(n), prompt, rules: { budgetMs: 60000 } });

/* ---------------- token cost ---------------- */
test("image tokens match the examples in Claude's vision docs", () => {
  assert.equal(imageTokens(1920, 1080, "claude"), 1560);
  assert.equal(imageTokens(2000, 1500, "claude"), 1564);
  assert.equal(imageTokens(1920, 1080, "claude-hires"), 2691);
  assert.equal(imageTokens(2000, 1500, "claude-hires"), 3888);
  assert.equal(imageTokens(3840, 2160, "claude-hires"), 4784);
  assert.equal(imageTokens(200, 200, "claude"), 64);
  for (const [w, h] of [[5000, 300], [300, 5000], [1568, 1568], [4000, 3000]]) {
    const f = patchFit(w, h, MODELS.claude); assert.ok(f.tokens <= 1568 && Math.max(f.w, f.h) <= 1568, `${w}x${h}`);
  }
});
test("OpenAI tile formula", () => {
  assert.equal(imageTokens(512, 512, "gpt-4o"), 85 + 170);
  assert.equal(imageTokens(1024, 1024, "gpt-4o"), 85 + 170 * 4);
});
test("text estimate is on the high side for tables and drawings", () => {
  assert.ok(textTokens("| Plan | Price |\n| --- | --- |\n| Basic | $9 |") >= 18);
  assert.equal(textTokens(""), 0);
});

/* ---------------- OCR parsing ---------------- */
test("TSV parsing keeps only word rows", () => {
  const tsv = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n1\t1\t0\t0\t0\t0\t0\t0\t100\t50\t-1\t\n5\t1\t1\t1\t1\t1\t10\t10\t40\t12\t95.5\tHello\n5\t1\t1\t1\t1\t2\t55\t10\t40\t12\t91\tworld";
  const r = parseTsv(tsv); assert.equal(r.words.length, 2); assert.equal(r.text, "Hello world"); assert.equal(r.words[0].conf, 95.5);
});

/* ---------------- shapes ---------------- */
function walls(kind, lines) { // every row must start and end with a wall character, and no label character may sit on a wall
  const W = { box: "+|", triangle: "/\\_", "triangle-down": "\\/-", diamond: "/\\", ellipse: ".'()/\\-" }[kind];
  for (const l of lines) { const t = l.trim(); if (!t) continue; assert.ok(W.includes(t[0]) && W.includes(t[t.length - 1]), `${kind}: "${l}"`); }
}
test("every shape grows until its text fits inside the walls (random labels)", () => {
  let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const vocab = ["a", "go", "Yes", "Start", "Payment", "approved?", "HIGH", "VOLTAGE", "Is", "the", "image", "clear", "internationalization", "x"];
  for (const kind of ["box", "triangle", "triangle-down", "diamond", "ellipse"]) {
    for (let i = 0; i < 60; i++) {
      const label = Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => vocab[Math.floor(rnd() * vocab.length)]).join(" ");
      const d = fitShape(kind, label); walls(kind, d);
      const inner = d.map((l) => l.trim().slice(1, -1).trim()).filter((s) => /[A-Za-z]/.test(s)).join(" ").replace(/[_-]+/g, "").trim();
      assert.equal(inner.replace(/\s+/g, " "), label, `${kind}: label kept whole and in order`);
      for (const l of d) { const t = l.trim(); const body = t.slice(1, -1); if (/[A-Za-z]/.test(body)) assert.ok(/^\s/.test(body) && /\s$/.test(body), `${kind}: one space between text and wall in "${l}"`); }
    }
  }
});
test("the triangle gets bigger for a longer label instead of breaking its right wall", () => {
  const small = fitShape("triangle", "Hi"), big = fitShape("triangle", "Warning high voltage");
  assert.ok(big.length > small.length); walls("triangle", big);
});
test("outline profiles are told apart", () => {
  const n = 40; const mk = (f) => Array.from({ length: n }, (_, i) => Math.round(100 * f(i / (n - 1))));
  assert.equal(classifyInterior(mk((u) => u))?.kind, "triangle");
  assert.equal(classifyInterior(mk((u) => 1 - Math.abs(2 * u - 1)))?.kind, "diamond");
  assert.equal(classifyInterior(mk((u) => Math.sqrt(1 - (2 * u - 1) ** 2)))?.kind, "ellipse");
  assert.equal(classifyInterior(mk(() => 1))?.kind, "box");
  assert.equal(classifyInterior(mk((u) => (u < 0.5 ? 0.3 : 1))), null);
});

/* ---------------- layout ---------------- */
test("code keeps its indentation, prose goes plain", async () => {
  const code = layoutText(await replayReader("02-code")(pic("02-code"), {}));
  assert.equal(code.mode, "layout"); assert.match(code.text, /\n {2}if \(/); assert.match(code.text, /\n {4}return sendPicture/);
  const prose = layoutText(await replayReader("01-article")(pic("01-article"), {}));
  assert.equal(prose.mode, "plain");
});

/* ---------------- the router, on the public pictures ---------------- */
const EXPECT = {
  "01-article": ["text", "plain"], "02-code": ["text", "layout"], "03-form": ["ascii", "table"], "04-table-grid": ["image"], "05-table-plain": ["ascii", "table"],
  "06-flow-chain": ["ascii", "diagram"], "07-tree": ["ascii", "diagram"], "08-decision": ["ascii", "diagram"], "09-triangle": ["ascii", "shape"],
  "10-mixed-one": ["mixed", "crops"], "11-mixed-two": ["mixed", "crops"], "12-photo": ["image"], "13-table-small": ["image"], "14-curvy": ["image"],
  "15-icon": ["image"], "16-chat": ["text", "plain"], "17-table-schedule": ["ascii", "table"],
};
for (const [n, [p, k]] of Object.entries(EXPECT)) {
  test(`route ${n} -> ${p}${k ? ` (${k})` : ""}`, async () => {
    const d = await run(n); assert.equal(d.path, p, d.reason); if (k) assert.equal(d.kind, k, d.reason);
    assert.ok(d.tokens <= d.imageTokens, "never costs more than the picture");
  });
}
test("a table comes out as a Markdown table with the right cells", async () => {
  const d = await run("17-table-schedule");
  assert.match(d.text, /\| Day \| Class \| Time \| Room \|/); assert.match(d.text, /\| Wednesday \| Writing \| 13:15 \| C21 \|/);
  // tesseract reads this room as "BO7"; the column (B12, A04, C21) shows the middle character is a digit
  assert.match(d.text, /\| Thursday \| Chemistry \| 15:45 \| B07 \|/); assert.match(d.reason, /BO7 -> B07/);
});
test("a number shaped unlike the rest of its column keeps the picture ($1299 among prices with cents)", async () => {
  const { detectTable } = await import("../src/structure.mjs");
  const g = { w: 400, h: 200, gray: new Uint8Array(400 * 200).fill(255) };
  const W = (text, x, y) => ({ text, conf: 95, x, y, w: 10 * text.length, h: 14 });
  const words = [W("Item", 10, 10), W("Price", 200, 10), W("Cable", 10, 50), W("$1299", 200, 50), W("Adapter", 10, 90), W("$8.49", 200, 90), W("Case", 10, 130), W("$27.30", 200, 130), W("Plug", 10, 170), W("$3.10", 200, 170)];
  const t = detectTable(g, words); assert.equal(t.isTable, false); assert.ok(t.doubtful); assert.match(t.reason, /\$1299/);
});
test("a look-alike character that its column cannot settle keeps the picture", async () => {
  const { detectTable } = await import("../src/structure.mjs");
  const g = { w: 400, h: 200, gray: new Uint8Array(400 * 200).fill(255) };
  const W = (text, x, y) => ({ text, conf: 95, x, y, w: 10 * text.length, h: 14 });
  const words = [W("Code", 10, 10), W("Name", 200, 10), W("X1", 10, 50), W("Alpha", 200, 50), W("12", 10, 90), W("Beta", 200, 90), W("ZO", 10, 130), W("Gamma", 200, 130), W("A7O", 10, 170), W("Delta", 200, 170)];
  const t = detectTable(g, words); assert.equal(t.isTable, false); assert.ok(t.doubtful, t.reason);
});
test("a two column form becomes label: value lines, not a table with a made up header", async () => {
  const d = await run("03-form"); assert.match(d.text, /^Order number: 48213$/m); assert.match(d.text, /^Total: \$90\.30$/m); assert.doesNotMatch(d.text, /---/);
});
test("a doubtful number keeps the picture (a wrong digit is never sent)", async () => {
  const d = await run("13-table-small"); assert.equal(d.path, "image"); assert.match(d.reason, /doubtful/);
});
test("a chain diagram keeps its order", async () => {
  const d = await run("06-flow-chain"); const t = d.text;
  assert.ok(t.indexOf("Upload") < t.indexOf("Read") && t.indexOf("Read") < t.indexOf("Decide") && t.indexOf("Decide") < t.indexOf("Send"));
});
test("a tree becomes an indented list", async () => {
  const d = await run("07-tree"); assert.match(d.text, /^Platform\n {2}-> Chat\n {4}-> Uploads/m);
});
test("a decision flow keeps the diamond and the ellipse", async () => {
  const d = await run("08-decision"); assert.match(d.text, /\(\s+Start\s+\)/); assert.match(d.text, /\/ +Text +\\/); assert.match(d.text, /\\ clear\? \//);
});
test("the triangle sign is redrawn with its words inside", async () => {
  const d = await run("09-triangle"); assert.match(d.text, /\/ +HIGH +\\/); assert.match(d.text, /\/ VOLTAGE +\\/); assert.match(d.text, /\/_+\\/);
});
test("two photos in a page are cropped (separately or together, whichever is cheaper) and their text stays text", async () => {
  const d = await run("11-mixed-two"); assert.ok(d.crops.length >= 1 && d.crops.length <= 2); assert.match(d.text, /Lake cabin/); assert.match(d.text, /Forest studio/);
});
test("the question decides: looks keep the picture, positions keep the picture", async () => {
  assert.equal((await run("01-article", "does this page look good")).path, "image");
  assert.equal((await run("01-article", "where do I click to sign up")).path, "image");
  assert.equal((await run("06-flow-chain", "explain this diagram")).path, "ascii");
});

/* ---------------- speed rules ---------------- */
test("photos and tiny pictures are decided before any OCR runs", async () => {
  let calls = 0; const read = async () => { calls++; return null; };
  assert.equal((await route(pic("12-photo"), { read })).path, "image");
  assert.equal((await route(pic("15-icon"), { read })).path, "image");
  assert.equal(calls, 0);
});
test("a slow reader runs out of the time budget and the picture goes as it is", async () => {
  const slow = () => new Promise((ok) => setTimeout(() => ok({ text: "x", words: [] }), 2000));
  const t0 = Date.now(); const d = await route(pic("01-article"), { read: slow, rules: { budgetMs: 200 } });
  assert.equal(d.path, "image"); assert.match(d.reason, /out of time/); assert.ok(Date.now() - t0 < 1000);
});
test("no reader means every picture stays a picture", async () => {
  assert.equal((await route(pic("01-article"), {})).path, "image");
});

/* ---------------- message content ---------------- */
test("routeImages builds Anthropic content blocks and counts the saving", async () => {
  const r = await routeImages([{ data: pic("17-table-schedule"), name: "schedule.png" }, { data: pic("12-photo"), name: "photo.png" }], { read: async (buf, o) => replayReader("17-table-schedule")(buf, o) });
  assert.equal(r.content[0].type, "text"); assert.match(r.content[0].text, /^\[A table from the attached image "schedule.png"/);
  assert.equal(r.content[1].type, "image"); assert.equal(r.content[1].source.media_type, "image/png");
  assert.ok(r.saved.tokens > 900);
});
