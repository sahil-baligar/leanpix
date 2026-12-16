// Tables, box and arrow diagrams, and labelled shapes -> text, by rules only. No model, no network.
// Input everywhere: g = { w, h, gray } (Uint8Array, 0 black .. 255 white; the downscaled work copy) and words = [{ text, conf, x, y, w, h }] in the
// SAME pixel coordinates as g. Every detector says why it refused. Unsure, or any doubtful word, means the caller keeps the picture.
//   binarize(g) -> { w, h, ink }       maskWords(bin, words, pad)       detectLines(bin, { minLen })
//   detectTable(g, words)   -> { isTable, confidence, reason, rows, cols, cells, markdown, grid: "lines"|"aligned" }
//   detectDiagram(g, words) -> { isDiagram, confidence, reason, nodes: [{ id, label, kind, x, y, w, h }], edges, tree }
//   detectShape(g, words)   -> { isShape, kind, label, reason }   one closed outline (box, triangle, diamond, ellipse) holding the text
//   renderDiagram(d) -> string      renderTable(t) -> string
import { classifyInterior, fitShape, inlineShape } from "./shapes.mjs";

const EMPTY_T = (reason) => ({ isTable: false, confidence: 0, reason, rows: 0, cols: 0, cells: [], markdown: "", grid: null });
const EMPTY_D = (reason) => ({ isDiagram: false, confidence: 0, reason, nodes: [], edges: [], tree: false });
// glyph-like junk (an arrowhead read as "Ww", conf 67) must not be painted out with the real words
const maskable = (t) => t.conf >= 70 || t.text.replace(/[^A-Za-z0-9]/g, "").length >= 3;
const goodWord = (t) => t && t.conf >= 50 && /[A-Za-z0-9]/.test(t.text) && t.w > 0 && t.h > 0;

/** Otsu threshold -> ink = the minority class (dark on light; inverted when the picture is dark). */
export function binarize(g) {
  const { w, h, gray } = g; const hist = new Float64Array(256); for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length; let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sb = 0, wb = 0, best = -1, thr = 128;
  for (let t = 0; t < 256; t++) { wb += hist[t]; if (!wb) continue; const wf = total - wb; if (!wf) break; sb += t * hist[t]; const mb = sb / wb, mf = (sum - sb) / wf; const v = wb * wf * (mb - mf) * (mb - mf); if (v > best) { best = v; thr = t; } }
  const ink = new Uint8Array(w * h); let n = 0; for (let i = 0; i < ink.length; i++) if (gray[i] <= thr) { ink[i] = 1; n++; }
  if (n > ink.length * 0.5) for (let i = 0; i < ink.length; i++) ink[i] ^= 1;
  return { w, h, ink };
}
/** Clear the ink under each word box (padded), so text does not count as lines or shapes. */
export function maskWords(bin, words, pad = 2) {
  const { w, h, ink } = bin;
  for (const t of words || []) { if (!(t.w > 0 && t.h > 0)) continue; const x0 = Math.max(0, Math.floor(t.x - pad)), x1 = Math.min(w - 1, Math.ceil(t.x + t.w + pad)), y0 = Math.max(0, Math.floor(t.y - pad)), y1 = Math.min(h - 1, Math.ceil(t.y + t.h + pad)); for (let y = y0; y <= y1; y++) ink.fill(0, y * w + x0, y * w + x1 + 1); }
  return bin;
}
/** Long horizontal / vertical runs of ink (1-2 px gaps allowed), adjacent rows or columns merged into one line with its thickness. */
export function detectLines(bin, opts = {}) {
  const { w, h, ink } = bin; const minH = opts.minLenH || opts.minLen || Math.max(30, Math.round(0.12 * w)), minV = opts.minLenV || opts.minLen || Math.max(30, Math.round(0.12 * h));
  const rowsRaw = [], colsRaw = [];
  for (let y = 0; y < h; y++) { let x = 0; while (x < w) { if (!ink[y * w + x]) { x++; continue; } let s = x, last = x, gap = 0; x++; while (x < w && gap <= 2) { if (ink[y * w + x]) { last = x; gap = 0; } else gap++; x++; } if (last - s + 1 >= minH) rowsRaw.push({ y, x0: s, x1: last }); } }
  for (let x = 0; x < w; x++) { let y = 0; while (y < h) { if (!ink[y * w + x]) { y++; continue; } let s = y, last = y, gap = 0; y++; while (y < h && gap <= 2) { if (ink[y * w + x]) { last = y; gap = 0; } else gap++; y++; } if (last - s + 1 >= minV) colsRaw.push({ x, y0: s, y1: last }); } }
  const merge = (arr, key, a0, a1) => { // group neighbours (key within 1) that overlap along the run
    const out = []; for (const r of arr) { const m = out.find((o) => r[key] - o.last <= 1 && Math.min(o[a1], r[a1]) - Math.max(o[a0], r[a0]) > 0.5 * Math.min(o[a1] - o[a0], r[a1] - r[a0])); if (m) { m.last = r[key]; m.th++; m[a0] = Math.min(m[a0], r[a0]); m[a1] = Math.max(m[a1], r[a1]); } else out.push({ [key]: r[key], first: r[key], last: r[key], th: 1, [a0]: r[a0], [a1]: r[a1] }); } return out; };
  const hl = merge(rowsRaw, "y", "x0", "x1").map((o) => ({ y: (o.first + o.last) / 2, x0: o.x0, x1: o.x1, th: o.th }));
  const vl = merge(colsRaw, "x", "y0", "y1").map((o) => ({ x: (o.first + o.last) / 2, y0: o.y0, y1: o.y1, th: o.th }));
  return { hLines: hl, vLines: vl };
}

/* ------------------------------------------------------------------ tables ------------------------------------------------------------------ */
const cluster = (vals, tol) => { const s = [...vals].sort((a, b) => a - b); const out = []; for (const v of s) { const l = out[out.length - 1]; if (l && v - l.max <= tol) { l.vals.push(v); l.max = v; } else out.push({ vals: [v], max: v }); } return out.map((c) => ({ pos: c.vals.reduce((a, b) => a + b, 0) / c.vals.length, n: c.vals.length })); };
const esc = (s) => String(s || "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
export function renderTable(t) {
  const cells = t?.cells || []; if (!cells.length) return "";
  // two columns without grid lines are usually a form (label, value): one "label: value" line each, with no invented header row
  if (t.grid === "aligned" && Math.max(...cells.map((r) => r.length)) === 2) return cells.map((r) => `${esc(r[0])}: ${esc(r[1])}`).join("\n");
  const cols = Math.max(...cells.map((r) => r.length)); const row = (r) => `| ${Array.from({ length: cols }, (_, i) => esc(r[i])).join(" | ")} |`;
  return [row(cells[0]), `| ${Array.from({ length: cols }, () => "---").join(" | ")} |`, ...cells.slice(1).map(row)].join("\n");
}
/** A table is where one wrong digit hurts, so a single doubtful word keeps the picture: any word under 65 OCR confidence, or a number under 75. */
const doubtful = (used) => used.find((t) => t.conf < 65 || (/\d/.test(t.text) && t.conf < 75));
const rawAlnum = (words) => (words || []).filter((t) => t.w > 0 && t.h > 0 && /[A-Za-z0-9]/.test(t.text)); // includes the words under 50 confidence that goodWord drops
/* Letters and digits that OCR swaps with high confidence (B07 read as BO7). A cell that mixes digits with one of these letters is fixed only
 * when exactly one swap makes it match the pattern every other cell in its column shares (letters A, digits 9); otherwise it is doubtful. */
const SWAP = { O: "0", o: "0", D: "0", I: "1", l: "1", i: "1", S: "5", s: "5", B: "8", Z: "2", z: "2", G: "6", "0": "O", "1": "I", "5": "S", "8": "B", "2": "Z", "6": "G" };
const sig = (t) => t.replace(/[A-Za-z]/g, "A").replace(/\d/g, "9");
const confusable = (t) => /\d/.test(t) && /[A-Za-z]/.test(t) && /[OoDIliSsBZzG](?=\d)|(?<=\d)[OoDIliSsBZzG]/.test(t);
function fixConfusables(cells, opts = {}) {
  const fixes = [];
  for (let r = 1; r < cells.length; r++) for (let c = 0; c < cells[r].length; c++) {
    const v = cells[r][c]; if (!v || !confusable(v)) continue;
    const others = cells.slice(1).map((row, i) => (i + 1 === r ? null : row[c])).filter((x) => x && !confusable(x)).map(sig);
    const counts = new Map(); for (const g of others) counts.set(g, (counts.get(g) || 0) + 1);
    const [major, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] || [null, 0];
    if (!major || n < 2 || n < 0.6 * others.length) return { bad: v };
    const cands = new Set(); const chars = [...v];
    for (let i = 0; i < chars.length; i++) if (SWAP[chars[i]]) { const t = [...chars]; t[i] = SWAP[chars[i]]; cands.add(t.join("")); }
    const ok = [...cands].filter((t) => sig(t) === major);
    if (sig(v) === major) continue; // already fits its column
    if (ok.length !== 1) return { bad: v };
    fixes.push(`${v} -> ${ok[0]}`); cells[r][c] = ok[0];
  }
  // a number whose shape breaks its column ($1299 among $8.49 and $27.30) was likely misread: doubtful, so the picture goes
  const shape = (t) => t.replace(/\d+/g, "9").replace(/[A-Za-z]+/g, "A").replace(/\s+/g, " ");
  // in a form the values are of mixed kinds, so only amounts of money ($, EUR, GBP signs) are compared with each other
  for (let c = 0; c < Math.max(...cells.map((r) => r.length)); c++) {
    const nums = cells.slice(opts.form ? 0 : 1).map((row) => row[c]).filter((v) => v && /\d/.test(v) && (!opts.form || /^[$\u20ac\u00a3]/.test(v)));
    if (nums.length < 3) continue;
    const counts = new Map(); for (const v of nums) counts.set(shape(v), (counts.get(shape(v)) || 0) + 1);
    const [major, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (n < 2 || n < 0.75 * nums.length) continue; // no clearly shared shape to judge by
    const odd = nums.find((v) => shape(v) !== major); if (odd) return { bad: odd, shape: true };
  }
  return { fixes };
}
function finishTable(cells, grid, conf, extra = {}) {
  cells = cells.filter((r) => r.some((c) => c)); const cols = cells.length ? Math.max(...cells.map((r) => r.length)) : 0;
  // a form (two columns, no grid) has values of mixed kinds by nature
  const fx = fixConfusables(cells, { form: grid === "aligned" && cols === 2 }); if (fx.bad) return { ...EMPTY_T(fx.shape ? `the cell "${fx.bad}" does not match the shape of the other numbers in its column` : `the cell "${fx.bad}" mixes letters and digits that OCR confuses, and its column does not settle it`), doubtful: true };
  if (fx.fixes.length) extra = { ...extra, fixes: fx.fixes };
  if (cells.length < 2 || cols < 2) return EMPTY_T("fewer than 2 rows or 2 columns");
  const total = cells.length * cols; const empty = cells.reduce((a, r) => a + Array.from({ length: cols }, (_, i) => r[i]).filter((c) => !c).length, 0);
  if (empty / total > 0.3) return EMPTY_T(`${Math.round((100 * empty) / total)}% of the cells are empty`);
  const t = { isTable: true, confidence: +Math.min(1, conf).toFixed(2), reason: grid === "lines" ? "grid lines with words in the cells" : "words in aligned rows and columns", rows: cells.length, cols, cells, markdown: "", grid, ...extra };
  t.markdown = renderTable({ ...t, grid }); return t;
}
/** 1. A ruled grid: >= 3 horizontal and >= 2 vertical long lines crossing into cells.  2. Aligned columns: >= 3 text rows whose words start at the same x positions. */
export function detectTable(g, words, opts = {}) {
  const doubt = opts.doubt !== false; // false: skip the doubtful-word check (the caller reads the table a second time first)
  try {
    if (!g?.gray || !g.w || !g.h) return EMPTY_T("no pixels");
    const ws = (words || []).filter(goodWord); if (ws.length < 4) return EMPTY_T("too few words");
    const meanConf = ws.reduce((a, t) => a + t.conf, 0) / ws.length; if (meanConf < 70) return EMPTY_T(`OCR confidence ${Math.round(meanConf)} is under 70`);
    const mh = [...ws].map((t) => t.h).sort((a, b) => a - b)[Math.floor(ws.length / 2)];
    /* ruled grid */
    const bin = maskWords(binarize(g), ws.filter(maskable), 2); const { hLines, vLines } = detectLines(bin);
    const lens = (a, k0, k1) => a.map((l) => l[k1] - l[k0]);
    const hMax = Math.max(0, ...lens(hLines, "x0", "x1")), vMax = Math.max(0, ...lens(vLines, "y0", "y1"));
    const H = cluster(hLines.filter((l) => l.x1 - l.x0 >= 0.6 * hMax).map((l) => l.y), 4), V = cluster(vLines.filter((l) => l.y1 - l.y0 >= 0.6 * vMax).map((l) => l.x), 4);
    if (H.length >= 3 && V.length >= 2) {
      const ys = H.map((c) => c.pos), xs = V.map((c) => c.pos); const inside = ws.filter((t) => { const cx = t.x + t.w / 2, cy = t.y + t.h / 2; return cx > xs[0] && cx < xs[xs.length - 1] && cy > ys[0] && cy < ys[ys.length - 1]; });
      const frac = inside.length / ws.length;
      if (frac >= 0.8) {
        const cells = Array.from({ length: ys.length - 1 }, () => Array.from({ length: xs.length - 1 }, () => []));
        for (const t of inside) { const cx = t.x + t.w / 2, cy = t.y + t.h / 2; let r = ys.findIndex((y, i) => i < ys.length - 1 && cy >= y && cy < ys[i + 1]), c = xs.findIndex((x, i) => i < xs.length - 1 && cx >= x && cx < xs[i + 1]); if (r >= 0 && c >= 0) cells[r][c].push(t); }
        const out = cells.map((row) => row.map((c) => c.sort((a, b) => (Math.abs(a.y - b.y) > 0.6 * mh ? a.y - b.y : a.x - b.x)).map((t) => t.text).join(" ")));
        const regular = 1 - Math.min(1, Math.abs(H.length - 1 - (ys.length - 1)) / 4); const conf = 0.45 + 0.25 * frac + 0.15 * regular + 0.15 * Math.min(1, (meanConf - 60) / 35);
        const bad = doubt && doubtful(rawAlnum(words).filter((t) => { const cx = t.x + t.w / 2, cy = t.y + t.h / 2; return cx > xs[0] && cx < xs[xs.length - 1] && cy > ys[0] && cy < ys[ys.length - 1]; })); if (bad) return { ...EMPTY_T(`the word "${bad.text}" was read with OCR confidence ${Math.round(bad.conf)}`), doubtful: true };
        const th = Math.max(1, ...hLines.map((l) => l.th), ...vLines.map((l) => l.th));
        const t = finishTable(out, "lines", conf, { wordsIn: inside.length, gridLines: { xs, ys, th } }); if (t.isTable) return t;
      }
    }
    /* aligned columns without lines */
    const sorted = [...ws].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2)); const rowsW = [];
    for (const t of sorted) { const cy = t.y + t.h / 2; const last = rowsW[rowsW.length - 1]; if (last && Math.abs(cy - last.cy) <= 0.6 * mh) { last.ws.push(t); last.cy = (last.cy * (last.ws.length - 1) + cy) / last.ws.length; } else rowsW.push({ cy, ws: [t] }); }
    for (const r of rowsW) { r.ws.sort((a, b) => a.x - b.x); r.segs = []; for (const t of r.ws) { const s = r.segs[r.segs.length - 1]; if (s && t.x - (s.x1) <= 1.4 * mh) { s.ws.push(t); s.x1 = t.x + t.w; } else r.segs.push({ x0: t.x, x1: t.x + t.w, ws: [t] }); } }
    const multi = rowsW.filter((r) => r.segs.length >= 2); if (multi.length < 3 || multi.length < 0.6 * rowsW.length) return EMPTY_T(`only ${multi.length} of ${rowsW.length} text rows have 2+ separate columns`);
    const starts = cluster(multi.flatMap((r) => r.segs.map((s) => s.x0)), 1.5 * mh).filter((c) => c.n >= Math.max(3, 0.6 * multi.length));
    if (starts.length < 2) return EMPTY_T("no 2 columns shared by most rows");
    const cols = starts.map((c) => c.pos); const colOf = (x) => { let k = 0; for (let i = 0; i < cols.length; i++) if (x >= cols[i] - 1.5 * mh) k = i; return k; };
    const body = rowsW.filter((r) => r.segs.length >= 2); const placed = body.reduce((a, r) => a + r.ws.length, 0); if (placed / ws.length < 0.8) return EMPTY_T("many words sit outside the aligned rows");
    const cells = body.map((r) => { const row = cols.map(() => []); for (const s of r.segs) row[colOf(s.x0)].push(...s.ws.map((t) => t.text)); return row.map((c) => c.join(" ")); });
    const y0 = Math.min(...body.map((r) => r.cy)) - mh, y1 = Math.max(...body.map((r) => r.cy)) + mh;
    const bad = doubt && doubtful(rawAlnum(words).filter((t) => t.y + t.h / 2 >= y0 && t.y + t.h / 2 <= y1)); if (bad) return { ...EMPTY_T(`the word "${bad.text}" was read with OCR confidence ${Math.round(bad.conf)}`), doubtful: true };
    const conf = 0.4 + 0.3 * (placed / ws.length) + 0.15 * Math.min(1, (meanConf - 60) / 35) + 0.15 * Math.min(1, multi.length / 6);
    return finishTable(cells, "aligned", conf);
  } catch (e) { if (process.env.LEANPIX_DEBUG) console.error(e); return EMPTY_T(`error: ${String(e.message || e).slice(0, 60)}`); }
}

/* ---------------------------------------------------------------- diagrams ---------------------------------------------------------------- */
function labelBackground(bin) { // 4-connected components of the NON-ink; the ones that do not touch the border and are rectangular = the insides of boxes
  const { w, h, ink } = bin; const lab = new Int32Array(w * h).fill(-1); const comps = []; const st = new Int32Array(w * h);
  for (let s0 = 0; s0 < w * h; s0++) {
    if (ink[s0] || lab[s0] >= 0) continue; const id = comps.length; let sp = 0, n = 0, x0 = w, y0 = h, x1 = -1, y1 = -1, border = false; st[sp++] = s0; lab[s0] = id;
    while (sp) { const k = st[--sp]; n++; const x = k % w, y = (k / w) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      if (x > 0 && !ink[k - 1] && lab[k - 1] < 0) { lab[k - 1] = id; st[sp++] = k - 1; } if (x < w - 1 && !ink[k + 1] && lab[k + 1] < 0) { lab[k + 1] = id; st[sp++] = k + 1; }
      if (y > 0 && !ink[k - w] && lab[k - w] < 0) { lab[k - w] = id; st[sp++] = k - w; } if (y < h - 1 && !ink[k + w] && lab[k + w] < 0) { lab[k + w] = id; st[sp++] = k + w; } }
    comps.push({ id, n, x0, y0, x1, y1, border });
  }
  return { lab, comps };
}
/** Closed outlines: background components that do not touch the border and have ink all around. Each row of the inside is measured by its
 *  span (first to last inside pixel), so letters inside a shape do not count against it. A rectangle (span fill >= minFill, ink on all four
 *  sides) is a "box"; anything else is kept only when its row profile is clearly a triangle, diamond or ellipse (shapes.mjs classifyInterior).
 *  Pass the binarized picture WITHOUT words masked: masks of loose OCR boxes can cut a shape's border open.
 *  -> [{ kind, x, y, w, h (with the border), ix, iy, iw, ih (inside), th }] */
export function shapeInteriors(bin, minFill = 0.9, opts = {}) {
  const { w, h, ink } = bin; const { lab, comps } = labelBackground(bin); const out = [];
  for (const c of comps) {
    if (c.border) continue; const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1; if (bw < 20 || bh < 12 || bw * bh > 0.6 * w * h) continue;
    const rows = []; let closed = 0;
    for (let y = c.y0; y <= c.y1; y++) {
      let l = -1, r = -1; for (let x = c.x0; x <= c.x1; x++) if (lab[y * w + x] === c.id) { if (l < 0) l = x; r = x; }
      rows.push(l < 0 ? 0 : r - l + 1);
      if (l > 1 && r < w - 2 && (ink[y * w + l - 1] || ink[y * w + l - 2]) && (ink[y * w + r + 1] || ink[y * w + r + 2])) closed++;
    }
    if (closed / bh < 0.85) continue; // a gap between lines, not a closed outline
    const spanFill = rows.reduce((a, v) => a + v, 0) / (bw * bh);
    let kind = null;
    if (spanFill >= minFill) {
      let hit = 0, tot = 0; for (let x = c.x0; x <= c.x1; x++) { tot += 2; if (c.y0 > 0 && ink[(c.y0 - 1) * w + x]) hit++; if (c.y1 < h - 1 && ink[(c.y1 + 1) * w + x]) hit++; }
      if (hit / tot >= 0.8) kind = "box";
    } else if (opts.shapes !== false && bh >= 16) { const k = classifyInterior(rows); if (k && k.kind !== "box") kind = k.kind; }
    if (!kind) continue;
    let th = 0; const my = (c.y0 + c.y1) >> 1; let lx = c.x0; while (lx <= c.x1 && lab[my * w + lx] !== c.id) lx++;
    for (let k = 1; k < 12 && lx - k >= 0 && ink[my * w + lx - k]; k++) th++; // border thickness
    out.push({ kind, x: c.x0 - th, y: c.y0 - th, w: bw + 2 * th, h: bh + 2 * th, th: Math.max(1, th), ix: c.x0, iy: c.y0, iw: bw, ih: bh });
  }
  return out;
}
const rectInteriors = (bin, minFill = 0.9) => shapeInteriors(bin, minFill, { shapes: false });

/** Does the picture LOOK like a table (a ruled grid) or a diagram (2+ hollow boxes, 2..40, with lines between them)? Pixels only, no words: decides whether a second
 *  OCR read of the rule-stripped picture is worth it. -> "table" | "diagram" | null */
export function structureHint(g) {
  try {
    const bin = binarize(g); const { hLines, vLines } = detectLines(bin);
    const hMax = Math.max(0, ...hLines.map((l) => l.x1 - l.x0)), vMax = Math.max(0, ...vLines.map((l) => l.y1 - l.y0));
    const H = cluster(hLines.filter((l) => l.x1 - l.x0 >= 0.6 * hMax).map((l) => l.y), 4), V = cluster(vLines.filter((l) => l.y1 - l.y0 >= 0.6 * vMax).map((l) => l.x), 4);
    const boxes = shapeInteriors(bin, 0.7);
    const touching = (a, b) => a.x - 2 <= b.x + b.w && b.x - 2 <= a.x + a.w && a.y - 2 <= b.y + b.h && b.y - 2 <= a.y + a.h;
    const tiled = boxes.length >= 4 && boxes.filter((a) => boxes.some((b) => b !== a && touching(a, b))).length >= 0.7 * boxes.length; // table cells share their rules; diagram boxes sit apart
    if (tiled || (H.length >= 3 && V.length >= 2 && boxes.length < 2)) return "table";
    if (boxes.length >= 2 && boxes.length <= 40 && (hLines.length + vLines.length) >= boxes.length) return "diagram";
  } catch { /* unsure */ }
  return null;
}
/** Boxes (hollow rectangles) + connectors (the remaining straight ink) -> nodes and edges. Unsure (curves, photos, ambiguous joins) -> isDiagram false. */
export function detectDiagram(g, words) {
  try {
    if (!g?.gray || !g.w || !g.h) return EMPTY_D("no pixels");
    const ws = (words || []).filter(goodWord); if (ws.length < 2) return EMPTY_D("too few words");
    const meanConf = ws.reduce((a, t) => a + t.conf, 0) / ws.length; if (meanConf < 70) return EMPTY_D(`OCR confidence ${Math.round(meanConf)} is under 70`);
    const { w, h } = g; const raw = binarize(g); const bin = maskWords({ ...raw, ink: Uint8Array.from(raw.ink) }, ws.filter(maskable), 2); const { ink } = bin;
    const alnum = (words || []).filter((t) => t.w > 0 && t.h > 0 && /[A-Za-z0-9]/.test(t.text)); // low-confidence words count too: a half-read label must not pass as a whole one
    const nodesRaw = shapeInteriors(raw).map((r) => ({ ...r, words: alnum.filter((t) => { const cx = t.x + t.w / 2, cy = t.y + t.h / 2; return cx >= r.ix && cx <= r.ix + r.iw + 1 && cy >= r.iy && cy <= r.iy + r.ih + 1; }) }));
    const nodes = nodesRaw.filter((n) => n.words.length).sort((a, b) => (Math.abs(a.y - b.y) > 0.5 * Math.min(a.h, b.h) ? a.y - b.y : a.x - b.x));
    if (nodes.length < 2) return EMPTY_D(nodes.length ? "only one labelled box" : "no labelled boxes");
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) { const a = nodes[i], b = nodes[j]; const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y); if (ox > 3 && oy > 3) return EMPTY_D("boxes overlap each other"); }
    nodes.forEach((n, i) => { n.id = i; n.label = n.words.sort((a, b) => (Math.abs(a.y - b.y) > 0.6 * Math.max(a.h, b.h) ? a.y - b.y : a.x - b.x)).map((t) => t.text).join(" "); });
    const weak = nodes.find((n) => n.words.some((t) => t.conf < 60)); if (weak) return EMPTY_D(`the label "${weak.words.map((t) => t.text).join(" ")}" was read with low confidence`);
    const labelled = nodes.filter((n) => n.words.some((t) => t.conf >= 70)).length; if (labelled < nodes.length) return EMPTY_D("a box without clear text");
    // erase the boxes (their border band) from the ink; what is left is connectors, arrowheads and anything else
    const rest = Uint8Array.from(ink); const E = 1;
    for (const n of nodes) for (let y = Math.max(0, n.y - E); y < Math.min(h, n.y + n.h + E); y++) for (let x = Math.max(0, n.x - E); x < Math.min(w, n.x + n.w + E); x++) { const inside = n.kind === "box" && x >= n.ix && x < n.ix + n.iw && y >= n.iy && y < n.iy + n.ih; if (!inside) rest[y * w + x] = 0; }
    // ink that is not a straight (horizontal / vertical) line = curves, photos, diagonals
    const straight = new Uint8Array(w * h); let inkN = 0, straightN = 0; const RUN = 8;
    for (let y = 0; y < h; y++) { let x = 0; while (x < w) { if (!rest[y * w + x]) { x++; continue; } let s = x; while (x < w && rest[y * w + x]) x++; if (x - s >= RUN) for (let q = s; q < x; q++) straight[y * w + q] = 1; } }
    for (let x = 0; x < w; x++) { let y = 0; while (y < h) { if (!rest[y * w + x]) { y++; continue; } let s = y; while (y < h && rest[y * w + x]) y++; if (y - s >= RUN) for (let q = s; q < y; q++) straight[q * w + x] = 1; } }
    for (let i = 0; i < rest.length; i++) if (rest[i]) { inkN++; if (straight[i]) straightN++; }
    if (inkN < 20) return EMPTY_D("no connectors between the boxes");
    // arrowheads add a few diagonal pixels; allow them, but curves and photos fail this
    const straightFrac = straightN / inkN; if (straightFrac < 0.7) return EMPTY_D(`${Math.round((1 - straightFrac) * 100)}% of the lines are curved or diagonal`);
    // components of the remaining ink
    const clab = new Int32Array(w * h).fill(-1); const cc = []; const st = new Int32Array(w * h);
    for (let s0 = 0; s0 < w * h; s0++) {
      if (!rest[s0] || clab[s0] >= 0) continue; const id = cc.length; let sp = 0; const px = []; st[sp++] = s0; clab[s0] = id;
      while (sp) { const k = st[--sp]; px.push(k); const x = k % w, y = (k / w) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue; const q = ny * w + nx; if (rest[q] && clab[q] < 0) { clab[q] = id; st[sp++] = q; } } }
      cc.push(px);
    }
    const M = 3; // a connector touches a box when it comes within M px of the box outline
    const edges = []; let ambiguous = null; const edgeKey = new Set();
    for (const px of cc) {
      if (px.length < 8) continue; const touch = new Map(); // node id -> { pts: [{x,y}] , side }
      for (const k of px) { const x = k % w, y = (k / w) | 0; for (const n of nodes) { if (x >= n.x - E - M && x < n.x + n.w + E + M && y >= n.y - E - M && y < n.y + n.h + E + M) { if (!touch.has(n.id)) touch.set(n.id, []); touch.get(n.id).push({ x, y }); } } }
      if (touch.size < 2) { if (px.length > 150 && touch.size === 0) return EMPTY_D("a drawn shape that is not a box or a line"); continue; }
      // an arrowhead is where the line gets wider just outside the box: compare the cross-section there with the line's own width further out
      const att = []; for (const [nid, pts] of touch) {
        const n = nodes[nid]; const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length, cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
        const nx = n.x + n.w / 2, ny = n.y + n.h / 2; const horizSide = Math.abs(cx - nx) / (n.w / 2) > Math.abs(cy - ny) / (n.h / 2); // the connector meets a left/right side (runs horizontally)
        const dir = horizSide ? (cx > nx ? 1 : -1) : (cy > ny ? 1 : -1); const edge = horizSide ? (dir > 0 ? n.x + n.w : n.x - 1) : (dir > 0 ? n.y + n.h : n.y - 1);
        const cross = (d) => { // width of this connector's ink across the line at distance d from the box edge, around the contact point
          const pos = edge + dir * d; let wdt = 0; const c0 = Math.round(horizSide ? cy : cx);
          for (let o = -30; o <= 30; o++) { const x = horizSide ? pos : c0 + o, y = horizSide ? c0 + o : pos; if (x < 0 || y < 0 || x >= w || y >= h) continue; if (clab[y * w + x] === clab[px[0]]) wdt++; } return wdt; };
        let base = Infinity; for (let d = 18; d <= 24; d++) base = Math.min(base, cross(d)); if (!isFinite(base) || base === 0) base = 2;
        let mx = 0; for (let d = 2; d <= 16; d++) mx = Math.max(mx, cross(d));
        att.push({ nid, head: mx >= Math.max(5, 2.4 * base), mx, base });
      }
      const heads = att.filter((a) => a.head), plain = att.filter((a) => !a.head);
      if (att.length === 2) {
        const [a, b] = att; if (a.head && !b.head) edges.push({ from: b.nid, to: a.nid, directed: true }); else if (b.head && !a.head) edges.push({ from: a.nid, to: b.nid, directed: true });
        else if (a.head && b.head) { edges.push({ from: a.nid, to: b.nid, directed: true }); edges.push({ from: b.nid, to: a.nid, directed: true }); } else edges.push({ from: Math.min(a.nid, b.nid), to: Math.max(a.nid, b.nid), directed: false });
      } else if (heads.length && plain.length) { for (const s of plain) for (const t of heads) if (s.nid !== t.nid) edges.push({ from: s.nid, to: t.nid, directed: true }); }
      else ambiguous = ambiguous || `a connector joins ${att.length} boxes and the direction is unclear`;
      const bx0 = Math.min(...px.map((k) => k % w)), bx1 = Math.max(...px.map((k) => k % w)), by0 = Math.min(...px.map((k) => (k / w) | 0)), by1 = Math.max(...px.map((k) => (k / w) | 0));
      const lw = ws.filter((t) => t.conf >= 75 && t.text.replace(/[^A-Za-z0-9]/g, "").length >= 2 && !nodes.some((n) => t.x + t.w / 2 >= n.x && t.x + t.w / 2 <= n.x + n.w && t.y + t.h / 2 >= n.y && t.y + t.h / 2 <= n.y + n.h) && t.x + t.w >= bx0 - 25 && t.x <= bx1 + 25 && t.y + t.h >= by0 - 25 && t.y <= by1 + 25);
      if (lw.length && edges.length) { const lbl = lw.sort((a, b) => a.y - b.y || a.x - b.x).map((t) => t.text).join(" "); const lastE = edges[edges.length - 1]; if (att.length === 2) lastE.label = lbl; }
    }
    if (ambiguous) return EMPTY_D(ambiguous);
    const uniq = []; for (const e of edges) { const k = `${e.from}>${e.to}${e.directed}`; if (!edgeKey.has(k)) { edgeKey.add(k); uniq.push(e); } }
    if (!uniq.length) return EMPTY_D("no connector joins two boxes");
    // tree: every node has at most one incoming arrow, no cycles
    const inc = new Map(); for (const e of uniq) if (e.directed) inc.set(e.to, (inc.get(e.to) || 0) + 1);
    const allDirected = uniq.every((e) => e.directed); let tree = allDirected && [...inc.values()].every((v) => v === 1) && uniq.length <= nodes.length - 1 + 0;
    if (tree) { const seen = new Set(); const kids = new Map(); uniq.forEach((e) => { if (!kids.has(e.from)) kids.set(e.from, []); kids.get(e.from).push(e.to); }); const roots = nodes.filter((n) => !inc.has(n.id)); const dfs = (id) => { if (seen.has(id)) return false; seen.add(id); return (kids.get(id) || []).every(dfs); }; tree = roots.length >= 1 && roots.every((r) => dfs(r.id)); }
    const connected = new Set(); uniq.forEach((e) => { connected.add(e.from); connected.add(e.to); });
    if (connected.size < nodes.length) return EMPTY_D(`${nodes.length - connected.size} of ${nodes.length} shapes are not joined to anything, so the structure may be incomplete`);
    const conf = 0.35 + 0.25 * straightFrac + 0.2 * (connected.size / nodes.length) + 0.1 * Math.min(1, (meanConf - 60) / 35) + 0.1 * (uniq.some((e) => e.directed) ? 1 : 0.4);
    return { isDiagram: true, confidence: +Math.min(1, conf).toFixed(2), reason: nodes.some((n) => n.kind !== "box") ? "shapes joined by straight arrows" : "boxes joined by straight arrows", nodes: nodes.map((n) => ({ id: n.id, label: n.label, kind: n.kind, x: n.x, y: n.y, w: n.w, h: n.h })), edges: uniq, tree };
  } catch (e) { return EMPTY_D(`error: ${String(e.message || e).slice(0, 60)}`); }
}

/** Text form of a diagram. A short single chain is drawn (boxes side by side, or shapes stacked with arrows when it has diamonds, triangles or
 *  ellipses). A tree is an indented list. Anything else is one line per arrow, with each node's shape shown inline ([box] <diamond> (ellipse)). */
export function renderDiagram(d) {
  if (!d?.isDiagram) return "";
  const kindOf = (i) => d.nodes[i]?.kind || "box"; const plain = (i) => d.nodes[i]?.label || `#${i}`;
  const shaped = d.nodes.some((n) => (n.kind || "box") !== "box");
  const nm = (i) => (shaped ? inlineShape(kindOf(i), plain(i)) : plain(i)); const out = []; const MAX = 2500;
  const arrow = (e) => (e.directed ? (e.label ? `--(${e.label})-->` : "-->") : (e.label ? `--(${e.label})--` : "---"));
  const nextOf = new Map(), prevOf = new Map(); let chain = d.edges.length === d.nodes.length - 1 && d.edges.every((e) => e.directed);
  if (chain) { for (const e of d.edges) { if (nextOf.has(e.from) || prevOf.has(e.to)) chain = false; nextOf.set(e.from, e.to); prevOf.set(e.to, e.from); } }
  let order = null; if (chain && d.nodes.length <= 8) { const start = d.nodes.find((n) => !prevOf.has(n.id)); if (start) { order = [start.id]; while (nextOf.has(order[order.length - 1]) && order.length <= d.nodes.length) order.push(nextOf.get(order[order.length - 1])); if (order.length !== d.nodes.length) order = null; } }
  if (order) {
    const first = d.nodes[order[0]], last = d.nodes[order[order.length - 1]]; const horizontal = !shaped && Math.abs(last.x - first.x) >= Math.abs(last.y - first.y);
    const box = (s) => { const t = ` ${s} `; return [`+${"-".repeat(t.length)}+`, `|${t}|`, `+${"-".repeat(t.length)}+`]; };
    if (horizontal) { const bs = order.map((i) => box(plain(i))); const lines = [0, 1, 2].map((r) => bs.map((b) => b[r]).join(r === 1 ? "--->" : "    ")); out.push(...lines); if (lines.some((l) => l.length > 110)) out.length = 0; }
    else {
      const draws = order.map((i) => (kindOf(i) === "box" ? box(plain(i)) : fitShape(kindOf(i), plain(i), { maxWidth: 24 })));
      const W = Math.max(...draws.map((b) => Math.max(...b.map((l) => l.length))));
      draws.forEach((b, k) => {
        const bw = Math.max(...b.map((l) => l.length)); const pad = " ".repeat(Math.floor((W - bw) / 2)); out.push(...b.map((l) => pad + l));
        if (k < draws.length - 1) { const mid = Math.floor(W / 2); out.push(`${" ".repeat(mid)}|`, `${" ".repeat(mid)}v`); }
      });
    }
    if (out.length) out.push("");
  }
  if (order && !d.edges.some((e) => e.label)) { /* the drawing says it all */ }
  else if (d.tree) {
    const kids = new Map(); d.edges.forEach((e) => { if (!kids.has(e.from)) kids.set(e.from, []); kids.get(e.from).push(e); });
    const has = new Set(d.edges.map((e) => e.to)); const roots = d.nodes.filter((n) => !has.has(n.id)).sort((a, b) => a.x - b.x);
    const walk = (id, depth, e) => { out.push(`${"  ".repeat(depth)}${depth ? "-> " : ""}${nm(id)}${e?.label ? ` (${e.label})` : ""}`); (kids.get(id) || []).slice().sort((a, b) => d.nodes[a.to].x - d.nodes[b.to].x || d.nodes[a.to].y - d.nodes[b.to].y).forEach((k) => walk(k.to, depth + 1, k)); };
    roots.forEach((r) => walk(r.id, 0));
  } else {
    out.push(`Nodes: ${d.nodes.map((n) => nm(n.id)).join(", ")}`);
    d.edges.forEach((e) => out.push(`${nm(e.from)} ${arrow(e)} ${nm(e.to)}`));
  }
  if (shaped) out.push("Shapes: [box] <diamond> (ellipse) /triangle\\");
  let s = out.join("\n"); if (s.length > MAX) s = s.slice(0, MAX - 4) + "\n...";
  return s;
}

/** A picture that is one closed outline with text inside (a warning triangle, a badge, a single decision diamond). Most of the clear words
 *  must sit inside the outline; any label word under 60 confidence refuses. -> { isShape, kind, label, inside, outside, drawing, reason } */
export function detectShape(g, words) {
  const no = (reason) => ({ isShape: false, reason });
  try {
    if (!g?.gray) return no("no pixels");
    const ws = (words || []).filter(goodWord); if (!ws.length) return no("no words");
    const shapes = shapeInteriors(binarize(g)).map((r) => ({ ...r, words: ws.filter((t) => { const cx = t.x + t.w / 2, cy = t.y + t.h / 2; return cx >= r.ix && cx <= r.ix + r.iw && cy >= r.iy && cy <= r.iy + r.ih; }) })).filter((r) => r.words.length);
    if (shapes.length !== 1) return no(shapes.length ? "more than one outline holds text" : "no closed outline holds the text");
    const s = shapes[0]; const inside = s.words.length / ws.length; if (inside < 0.7) return no(`only ${Math.round(inside * 100)}% of the words are inside the outline`);
    if (s.words.some((t) => t.conf < 60)) return no("a word inside the outline was read with low confidence");
    const label = s.words.sort((a, b) => (Math.abs(a.y - b.y) > 0.6 * Math.max(a.h, b.h) ? a.y - b.y : a.x - b.x)).map((t) => t.text).join(" ");
    const outside = ws.filter((t) => !s.words.includes(t)).map((t) => t.text).join(" ");
    return { isShape: true, kind: s.kind, label, outside, drawing: `A ${s.kind.replace("-down", " pointing down")} with this text inside:\n` + fitShape(s.kind, label).join("\n"), reason: `one ${s.kind} with ${s.words.length} words inside` };
  } catch (e) { return no(`error: ${String(e.message || e).slice(0, 60)}`); }
}
