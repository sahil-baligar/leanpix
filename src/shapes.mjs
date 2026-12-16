// Closed shapes with text inside: tell what the outline is, then draw it in ASCII at the smallest size where the text fits
// without touching a wall.
//
//   classifyInterior(rows)        -> { kind: "box"|"triangle"|"triangle-down"|"diamond"|"ellipse", err, fill } | null
//                                    rows = the width of the shape's inside on each pixel row, top to bottom
//   shapeGeometry(kind, size, w)  -> { rows: [{ L, R, fill }], width }   wall columns for every text row of the drawing
//   fitShape(kind, label, opts)   -> string[]   the drawing; the label is wrapped and the shape grown until every line fits
//
// Why grow the shape: a fixed triangle with a long word inside pushes its own right wall (the backslash) out of line, so the drawing
// stops looking like a triangle and a model may read the wall as part of the text. Here every text line must sit strictly inside the
// walls of its row with one space on each side; if it does not, the shape gets one size bigger and is checked again.
// test/shapes.test.mjs checks that property on random labels for every kind.

/* ---------------- telling the outline apart ---------------- */
const MODELS = {
  box: () => 1,
  triangle: (u) => u, // apex at the top
  "triangle-down": (u) => 1 - u,
  diamond: (u) => 1 - Math.abs(2 * u - 1),
  ellipse: (u) => Math.sqrt(Math.max(0, 1 - (2 * u - 1) ** 2)),
};
export function classifyInterior(rows) {
  const n = rows.length; if (n < 8) return null;
  const max = Math.max(...rows); if (max < 8) return null;
  const v = rows.map((r) => r / max); const fill = v.reduce((a, b) => a + b, 0) / n;
  const scored = Object.entries(MODELS).map(([kind, f]) => {
    let e = 0; for (let i = 0; i < n; i++) e += Math.abs(v[i] - f(n === 1 ? 0.5 : i / (n - 1))); return { kind, err: e / n };
  }).sort((a, b) => a.err - b.err);
  const best = scored[0]; const next = scored[1];
  if (best.err > 0.09 || next.err - best.err < 0.03) return null; // not clearly one of the known outlines
  return { kind: best.kind, err: +best.err.toFixed(3), fill: +fill.toFixed(2) };
}

/* ---------------- drawing ---------------- */
function wrap(label, width) {
  const words = String(label || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean); const out = []; let cur = "";
  for (const w of words) {
    if (!cur) cur = w; else if ((cur + " " + w).length <= width) cur += " " + w; else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  return out.length ? out : [""];
}

/**
 * Wall columns of a shape at a given size. Each row: L = column of the left wall, R = column of the right wall, inner = R - L - 1 free
 * columns, text = whether a label may sit on this row (not on a top or bottom edge row).
 */
export function shapeGeometry(kind, size, width) {
  const rows = [];
  if (kind === "box") {
    const W = width; rows.push({ L: 0, R: W - 1, edge: "top" });
    for (let i = 0; i < size; i++) rows.push({ L: 0, R: W - 1 });
    rows.push({ L: 0, R: W - 1, edge: "bottom" });
    return { rows, width: W };
  }
  if (kind === "triangle" || kind === "triangle-down") {
    const n = size; // rows including the base
    for (let r = 0; r < n; r++) rows.push({ L: n - 1 - r, R: n + r, edge: r === n - 1 ? "base" : (r === 0 ? "apex" : undefined) });
    if (kind === "triangle-down") { rows.reverse(); rows.forEach((x) => { if (x.edge === "base") x.edge = "top-base"; }); }
    return { rows, width: 2 * n };
  }
  if (kind === "diamond") {
    const m = size; // rows in each half
    for (let r = 0; r < m; r++) rows.push({ L: m - 1 - r, R: m + r, half: "up", edge: r === 0 ? "apex" : undefined });
    for (let r = 0; r < m; r++) rows.push({ L: r, R: 2 * m - 1 - r, half: "down", edge: r === m - 1 ? "apex" : undefined });
    return { rows, width: 2 * m };
  }
  if (kind === "ellipse") {
    // n rows: a flat top, n - 2 side rows whose half width follows an ellipse, a flat bottom one column inside the rows next to it
    const n = Math.max(3, size), W = width; const mid = [];
    const k = n - 2; const m0 = Math.floor((k - 1) / 2), m1 = Math.ceil((k - 1) / 2); // the one or two widest rows in the middle
    for (let r = 0; r < k; r++) {
      const d = r < m0 ? m0 - r : (r > m1 ? r - m1 : 0); // each row away from the middle steps in by 2 columns, so the curve stays smooth
      mid.push({ L: 2 * d, R: W - 1 - 2 * d });
    }
    rows.push({ L: mid[0].L + 1, R: mid[0].R - 1, edge: "top" }, ...mid, { L: mid[mid.length - 1].L + 1, R: mid[mid.length - 1].R - 1, edge: "bottom" });
    return { rows, width: W };
  }
  throw new Error(`unknown shape "${kind}"`);
}

function wallChars(kind, rows, i) {
  const r = rows[i], p = rows[i - 1], q = rows[i + 1];
  if (kind === "box") return r.edge ? ["+", "+", "-"] : ["|", "|", " "];
  if (kind === "triangle") return r.edge === "base" ? ["/", "\\", "_"] : ["/", "\\", " "];
  if (kind === "triangle-down") return r.edge === "top-base" ? ["\\", "/", "-"] : ["\\", "/", " "];
  if (kind === "diamond") return r.half === "up" ? ["/", "\\", " "] : ["\\", "/", " "];
  // ellipse: the top and bottom rows are flat; a wall leaning out is / or \, a straight one is ( or |
  if (r.edge === "top") return [".", ".", "-"];
  if (r.edge === "bottom") return ["'", "'", "-"];
  const side = (o) => o && !o.edge; // neighbours that are side rows
  if (side(q) && q.L < r.L) return ["/", "\\", " "]; // the shape still widens below this row
  if (side(p) && p.L < r.L) return ["\\", "/", " "]; // it narrows again
  return ["(", ")", " "];
}

/** Put k text lines on the rows that allow text, as a centred block of consecutive rows. Returns the row index of each line or null. */
function place(rows, lines) {
  const k = lines.length; const ok = (r, s) => !r.edge && r.R - r.L - 1 >= s.length + 2;
  const cand = []; for (let i = 0; i < rows.length; i++) if (!rows[i].edge) cand.push(i);
  const mid = (rows.length - 1) / 2; let best = null;
  for (let s = 0; s + k <= rows.length; s++) {
    let fits = true; for (let j = 0; j < k; j++) if (!ok(rows[s + j], lines[j])) { fits = false; break; }
    if (!fits) continue; const d = Math.abs(s + (k - 1) / 2 - mid); if (!best || d < best.d) best = { s, d };
  }
  return best ? lines.map((_, j) => best.s + j) : null;
}

function draw(kind, geo, lines, at) {
  const out = [];
  for (let i = 0; i < geo.rows.length; i++) {
    const r = geo.rows[i]; const [lc, rc, fill] = wallChars(kind, geo.rows, i);
    const row = Array(geo.width).fill(" ");
    for (let x = r.L + 1; x < r.R; x++) row[x] = fill;
    row[r.L] = lc; row[r.R] = rc;
    const j = at ? at.indexOf(i) : -1;
    if (j >= 0) { const s = lines[j]; const inner = r.R - r.L - 1; const x0 = r.L + 1 + Math.floor((inner - s.length) / 2); for (let k = 0; k < s.length; k++) row[x0 + k] = s[k]; }
    out.push(row.join("").replace(/\s+$/, ""));
  }
  return out;
}

/**
 * The smallest drawing of `kind` with `label` inside. Wrap widths from one line down to the longest word are tried, and for each the shape
 * is grown one step at a time until every line fits; the drawing with the fewest characters wins (fewest tokens).
 */
export function fitShape(kind, label, opts = {}) {
  const maxWidth = opts.maxWidth || 48; const text = String(label || "").replace(/\s+/g, " ").trim();
  const longest = Math.max(1, ...text.split(" ").map((w) => w.length));
  let best = null;
  for (let ww = Math.min(Math.max(longest, text.length), maxWidth); ww >= longest; ww--) {
    const lines = wrap(text, ww); const k = lines.length; const L = Math.max(...lines.map((s) => s.length));
    for (let step = 0; step < 80; step++) {
      let geo;
      if (kind === "box") geo = shapeGeometry("box", k, L + 4 + step * 2);
      else if (kind === "triangle" || kind === "triangle-down") geo = shapeGeometry(kind, k + 2 + step);
      else if (kind === "diamond") geo = shapeGeometry("diamond", Math.ceil((k + 1) / 2) + 1 + step);
      else geo = shapeGeometry("ellipse", k + 2 + Math.floor(step / 2), L + 6 + step * 2);
      const at = place(geo.rows, lines);
      if (at) { const d = draw(kind, geo, lines, at); const size = d.join("\n").length; if (!best || size < best.size) best = { d, size }; break; }
    }
    if (ww === longest) break;
  }
  return best ? best.d : [text];
}

/** One-line form of a shape, for lists of nodes and arrows. */
export const inlineShape = (kind, label) => ({ diamond: `<${label}>`, ellipse: `(${label})`, triangle: `/${label}\\`, "triangle-down": `\\${label}/` }[kind] || `[${label}]`);
