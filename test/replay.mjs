// A reader that replays recorded tesseract output (test/tsv/<name>.psm<n>.tsv), so tests run anywhere without tesseract.
import fs from "node:fs";
import path from "node:path";
import { parseTsv } from "../src/ocr.mjs";
const DIR = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "tsv");
export const FIX = path.join(DIR, "..", "..", "bench", "fixtures");
export function replayReader(name) {
  return async (buf, o = {}) => { const f = path.join(DIR, `${name}.${o.tag || "psm" + (o.psm || 0)}.tsv`); return fs.existsSync(f) ? parseTsv(fs.readFileSync(f, "utf8")) : null; };
}
