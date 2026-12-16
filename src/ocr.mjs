// Local OCR with the tesseract binary. The picture goes in on stdin, so it never touches the disk.
//
//   hasTesseract()                         -> boolean (cached)
//   parseTsv(tsv)                          -> { text, words: [{ text, conf, x, y, w, h, line }] }   word rows only (TSV level 5; levels 1-4 carry conf -1)
//   tesseractReader({ timeoutMs, bin })    -> async (buf, { psm }) => { text, words } | null
//   cachedReader(read, max)                -> the same reader with a hash keyed cache (a picture pasted twice is read once)
//
// Any reader with the same shape can be passed instead (tests use recorded TSV files, a server can use its own OCR service).
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";

let tess = new Map();
export function hasTesseract(bin = process.env.LEANPIX_TESSERACT || "tesseract") {
  if (!tess.has(bin)) { let ok = false; try { ok = spawnSync(bin, ["--version"], { windowsHide: true, timeout: 8000 }).status === 0; } catch { ok = false; } tess.set(bin, ok); }
  return tess.get(bin);
}

export function parseTsv(tsv) {
  const words = []; const lines = new Map();
  for (const row of String(tsv || "").split(/\r?\n/).slice(1)) {
    const c = row.split("\t"); if (c.length < 12 || c[0] !== "5") continue;
    const text = c.slice(11).join("\t").trim(); const conf = Number(c[10]); if (!text || !(conf >= 0)) continue;
    const key = `${c[1]}.${c[2]}.${c[3]}.${c[4]}`;
    const w = { text, conf, x: +c[6], y: +c[7], w: +c[8], h: +c[9], line: key }; words.push(w);
    if (!lines.has(key)) lines.set(key, []); lines.get(key).push(w);
  }
  let text = ""; let lastBlock = null;
  for (const [key, ws] of lines) { const block = key.split(".").slice(0, 3).join("."); if (lastBlock && block !== lastBlock) text += "\n"; text += ws.map((w) => w.text).join(" ") + "\n"; lastBlock = block; }
  return { text: text.trim(), words };
}

export function tesseractReader(opts = {}) {
  const bin = opts.bin || process.env.LEANPIX_TESSERACT || "tesseract"; const timeoutMs = opts.timeoutMs || 20000; const lang = opts.lang || "eng";
  return (buf, o = {}) => new Promise((ok) => {
    if (!hasTesseract(bin)) return ok(null);
    let out = ""; let c;
    try { c = spawn(bin, ["stdin", "stdout", "-l", lang, ...(o.psm ? ["--psm", String(o.psm)] : []), "tsv"], { windowsHide: true }); } catch { return ok(null); }
    const t = setTimeout(() => { try { c.kill(); } catch { /* gone */ } ok(null); }, o.timeoutMs || timeoutMs);
    c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", () => {});
    c.on("error", () => { clearTimeout(t); ok(null); });
    c.on("close", (code) => { clearTimeout(t); ok(code === 0 ? parseTsv(out) : null); });
    c.stdin.on("error", () => {}); c.stdin.end(buf);
  });
}

export function cachedReader(read, max = 200) {
  const cache = new Map();
  return async (buf, o = {}) => {
    const key = crypto.createHash("sha1").update(buf).digest("hex") + ":" + (o.psm || 0);
    if (cache.has(key)) return cache.get(key);
    const r = await read(buf, o);
    if (r) { cache.set(key, r); if (cache.size > max) cache.delete(cache.keys().next().value); }
    return r;
  };
}
