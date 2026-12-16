// Pixel helpers: load a downscaled work copy, find the parts of a picture that are not text, crop them, paint out ruled lines.
// No model, no network. The work copy has a fixed maximum side (900 px by default), so every pass here costs the same no matter how big
// the upload is: this is the bounded, constant time part of the router.
//   loadPixels(buf, maxSide)             -> { w, h, scale (work px per source px), gray, rgb, sw, sh } | null
//   findPictureRegions(px, words, opts)  -> [{ box: {x,y,w,h} in SOURCE pixels, share, content }]  regions without text that have visual content
//   findPictureRegion(px, words)         -> the largest of them, or null
//   cropImage(buf, box, opts)            -> { data (base64), mediaType, w, h } | null
//   stripRules(buf, maxSide)             -> { png, scale, removed } | null   long thin rules painted out, for a cleaner second OCR read
//   stripGraphics(buf, maxSide)          -> { png, scale, removed } | null   every stroke bigger than a letter painted out (outlines, lines, arrows)
// A cell of the work copy is "text" when an OCR word box (padded) touches it. Of the other cells, one has "visual content" when its brightness
// varies or it holds many edges (a thin rule or a card border does not: those fill under about 12% of a cell). Content cells are joined
// (8 neighbours, a one cell gap bridged) into regions.
import { binarize } from "./structure.mjs";
let cv;
async function canvasLib() { if (cv === undefined) { try { cv = await import("@napi-rs/canvas"); } catch { cv = null; } } return cv; }

export async function loadPixels(buf, maxSide = 900) {
  const lib = await canvasLib(); if (!lib) return null;
  try {
    const im = await lib.loadImage(buf); const sw = im.width, sh = im.height; if (!sw || !sh) return null;
    const scale = Math.min(1, maxSide / Math.max(sw, sh)); const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
    const c = lib.createCanvas(w, h); const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.drawImage(im, 0, 0, w, h);
    const rgb = x.getImageData(0, 0, w, h).data; const gray = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (rgb[j] * 77 + rgb[j + 1] * 150 + rgb[j + 2] * 29) >> 8;
    return { w, h, scale, gray, rgb, sw, sh };
  } catch { return null; }
}

/** Paint out long THIN straight rules (table grids, card borders, dividers, axes) so they do not look like picture content. */
function withoutRules(px, opts = {}) {
  const { w, h } = px; const gray = Uint8Array.from(px.gray); const { ink } = binarize({ w, h, gray });
  const hit = new Uint8Array(w * h); const RUN = Math.max(30, Math.round(Math.max(w, h) * 0.04)), THIN = 5;
  const up = (x, y, dx, dy) => { let n = 0; while (n <= THIN && x >= 0 && y >= 0 && x < w && y < h && ink[y * w + x]) { n++; x += dx; y += dy; } return n; };
  for (let y = 0; y < h; y++) { let x = 0; while (x < w) { if (!ink[y * w + x]) { x++; continue; } const s0 = x; while (x < w && ink[y * w + x]) x++; if (x - s0 >= RUN) for (let q = s0; q < x; q++) if (up(q, y - 1, 0, -1) + up(q, y + 1, 0, 1) <= THIN) hit[y * w + q] = 1; } }
  for (let x = 0; x < w; x++) { let y = 0; while (y < h) { if (!ink[y * w + x]) { y++; continue; } const s0 = y; while (y < h && ink[y * w + x]) y++; if (y - s0 >= RUN) for (let q = s0; q < y; q++) if (up(x - 1, q, -1, 0) + up(x + 1, q, 1, 0) <= THIN) hit[q * w + x] = 1; } }
  for (let i = 0; i < hit.length; i++) if (hit[i]) gray[i] = 255; // the paper colour: the rule is gone
  return opts.hit ? { gray, hit } : gray;
}

export function findPictureRegions(px, words = [], opts = {}) {
  if (!px) return null;
  const { w, h, scale } = px; const gray = opts.keepRules ? px.gray : withoutRules(px); const cs = opts.cell || Math.max(8, Math.round(Math.max(w, h) / 70)); const gw = Math.ceil(w / cs), gh = Math.ceil(h / cs);
  const text = new Uint8Array(gw * gh); const pad = Math.max(3, Math.round(cs * 0.5));
  for (const t of words) {
    if (!(t.w > 0 && t.h > 0) || t.conf < 30) continue;
    const x0 = Math.max(0, Math.floor(((t.x * scale) - pad) / cs)), x1 = Math.min(gw - 1, Math.floor(((t.x + t.w) * scale + pad) / cs));
    const y0 = Math.max(0, Math.floor(((t.y * scale) - pad) / cs)), y1 = Math.min(gh - 1, Math.floor(((t.y + t.h) * scale + pad) / cs));
    for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) text[gy * gw + gx] = 1;
  }
  const content = new Uint8Array(gw * gh); let nContent = 0;
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const k = gy * gw + gx; if (text[k]) continue;
    let n = 0, s = 0, s2 = 0, edges = 0, grain = 0;
    const ye = Math.min(h, (gy + 1) * cs), xe = Math.min(w, (gx + 1) * cs);
    for (let y = gy * cs; y < ye; y++) for (let x = gx * cs; x < xe; x++) {
      const v = gray[y * w + x]; n++; s += v; s2 += v * v;
      if (x + 1 < w && y + 1 < h) { const dx = Math.abs(v - gray[y * w + x + 1]), dy = Math.abs(v - gray[(y + 1) * w + x]); if (dx > 28 || dy > 28) edges++; grain += dx + dy; }
    }
    if (n < cs * cs * 0.4) continue;
    const mean = s / n, sd = Math.sqrt(Math.max(0, s2 / n - mean * mean));
    // grain: the pixel to pixel texture of a photo (sensor noise, foliage, skin) that flat UI fills and smooth gradients do not have
    if (sd >= 22 || edges / n >= 0.14 || grain / n >= 8) { content[k] = 1; nContent++; }
  }
  if (nContent < 6) return [];
  // join content cells: 8 neighbours, bridging one empty cell (a smooth patch inside a picture)
  const lab = new Int32Array(gw * gh).fill(-1); const comps = [];
  for (let s0 = 0; s0 < gw * gh; s0++) {
    if (!content[s0] || lab[s0] >= 0) continue;
    const id = comps.length; const st = [s0]; lab[s0] = id; let n = 0, x0 = gw, y0 = gh, x1 = -1, y1 = -1;
    while (st.length) {
      const k = st.pop(); n++; const gx = k % gw, gy = (k / gw) | 0; if (gx < x0) x0 = gx; if (gx > x1) x1 = gx; if (gy < y0) y0 = gy; if (gy > y1) y1 = gy;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const nx = gx + dx, ny = gy + dy; if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const q = ny * gw + nx; if (content[q] && lab[q] < 0) { lab[q] = id; st.push(q); }
      }
    }
    comps.push({ n, x0, y0, x1, y1 });
  }
  comps.sort((a, b) => b.n - a.n);
  const m = Math.round(cs * 0.6); // a little padding
  return comps.filter((c) => c.n >= 6).slice(0, opts.max || 3).map((c) => {
    const bw = (c.x1 - c.x0 + 1), bh = (c.y1 - c.y0 + 1); const fill = c.n / (bw * bh);
    const X0 = Math.max(0, c.x0 * cs - m), Y0 = Math.max(0, c.y0 * cs - m), X1 = Math.min(w, (c.x1 + 1) * cs + m), Y1 = Math.min(h, (c.y1 + 1) * cs + m);
    const box = { x: Math.floor(X0 / scale), y: Math.floor(Y0 / scale), w: Math.ceil((X1 - X0) / scale), h: Math.ceil((Y1 - Y0) / scale) };
    return { box, share: +Math.min(1, (box.w * box.h) / (px.sw * px.sh)).toFixed(3), content: +fill.toFixed(2), cells: c.n, boxCells: bw * bh };
  });
}
export function findPictureRegion(px, words = [], opts = {}) { return findPictureRegions(px, words, { ...opts, max: 1 })[0] || null; }

/** Cut the box out of the picture and scale it down (never up). Words inside the crop keep >= minWordH px of height where that allows (<= maxLong 1280). */
export async function cropImage(buf, box, opts = {}) {
  const lib = await canvasLib(); if (!lib || !box) return null;
  try {
    const im = await lib.loadImage(buf); const bx = Math.max(0, box.x), by = Math.max(0, box.y); const bw = Math.min(im.width - bx, box.w), bh = Math.min(im.height - by, box.h); if (bw < 8 || bh < 8) return null;
    let s = Math.min(1, (opts.maxLong || 768) / Math.max(bw, bh));
    if (opts.wordH) s = Math.min(1, Math.max(s, (opts.minWordH || 11) / opts.wordH, 0), 1280 / Math.max(bw, bh));
    const w = Math.max(8, Math.round(bw * s)), h = Math.max(8, Math.round(bh * s));
    const c = lib.createCanvas(w, h); const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.drawImage(im, bx, by, bw, bh, 0, 0, w, h);
    const png = opts.png; const out = png ? c.toBuffer("image/png") : c.toBuffer("image/jpeg", 85);
    return { data: out.toString("base64"), mediaType: png ? "image/png" : "image/jpeg", w, h };
  } catch { return null; }
}

/** The picture with a table's grid lines painted out (white), so a second OCR pass reads the cells without the rules touching the letters.
 *  grid = { xs, ys, th } in the work copy's pixels; scale = work px per source px. Returns a PNG buffer. */
export async function eraseGrid(buf, grid, scale) {
  const lib = await canvasLib(); if (!lib || !grid) return null;
  try {
    const im = await lib.loadImage(buf); const c = lib.createCanvas(im.width, im.height); const x = c.getContext("2d"); x.drawImage(im, 0, 0);
    const half = Math.ceil((grid.th / scale) / 2) + 2; const X0 = grid.xs[0] / scale, X1 = grid.xs[grid.xs.length - 1] / scale, Y0 = grid.ys[0] / scale, Y1 = grid.ys[grid.ys.length - 1] / scale;
    x.fillStyle = "#fff";
    for (const y of grid.ys) x.fillRect(X0 - half, y / scale - half, X1 - X0 + 2 * half, 2 * half + 1);
    for (const xx of grid.xs) x.fillRect(xx / scale - half, Y0 - half, 2 * half + 1, Y1 - Y0 + 2 * half);
    return c.toBuffer("image/png");
  } catch { return null; }
}

/** The picture with every long thin straight rule painted out (table grids, box borders, connectors), as a PNG at up to maxSide px. Tesseract reads the labels of
 *  a table or a flow chart far better this way (boxed text is otherwise taken for a graphic). null when nothing was removed. */
export async function stripRules(buf, maxSide = 1600) {
  const lib = await canvasLib(); const px = await loadPixels(buf, maxSide); if (!lib || !px) return null;
  try {
    const { hit } = withoutRules(px, { hit: true }); const { w, h } = px; let n = 0; for (let i = 0; i < hit.length; i++) n += hit[i];
    if (n < 40) return null;
    const out = new Uint8ClampedArray(px.rgb); const grow = (x, y) => { if (x >= 0 && y >= 0 && x < w && y < h) { const k = (y * w + x) * 4; out[k] = out[k + 1] = out[k + 2] = 255; } };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (hit[y * w + x]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) grow(x + dx, y + dy);
    const c = lib.createCanvas(w, h); const x = c.getContext("2d"); x.putImageData(new lib.ImageData(out, w, h), 0, 0); return { png: c.toBuffer("image/png"), scale: px.scale, removed: n };
  } catch { return null; }
}

/** The picture with every connected stroke that is bigger than a letter painted out: shape outlines, connectors, arrowheads joined to lines,
 *  rules. What is left is text, so tesseract reads labels inside triangles, ellipses and diamonds that it skips as graphics otherwise.
 *  A stroke is "bigger than a letter" when its box is over 4x (wide) or 2.5x (tall) the median height of all strokes, which is a letter's. */
export async function stripGraphics(buf, maxSide = 1600) {
  const lib = await canvasLib(); const px = await loadPixels(buf, maxSide); if (!lib || !px) return null;
  try {
    const { w, h } = px; const { ink } = binarize({ w, h, gray: px.gray }); const lab = new Int32Array(w * h).fill(-1); const st = new Int32Array(w * h); const comps = [];
    for (let s0 = 0; s0 < w * h; s0++) {
      if (!ink[s0] || lab[s0] >= 0) continue; const id = comps.length; let sp = 0, x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0; st[sp++] = s0; lab[s0] = id;
      while (sp) { const k = st[--sp]; n++; const x = k % w, y = (k / w) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy; if ((dx || dy) && nx >= 0 && ny >= 0 && nx < w && ny < h) { const q = ny * w + nx; if (ink[q] && lab[q] < 0) { lab[q] = id; st[sp++] = q; } } } }
      comps.push({ x0, y0, x1, y1, n });
    }
    const hs = comps.filter((c) => c.n >= 4).map((c) => c.y1 - c.y0 + 1).sort((a, b) => a - b); if (!hs.length) return null;
    const lh = hs[Math.floor(hs.length * 0.5)]; const big = comps.map((c) => (c.x1 - c.x0 + 1) > 4 * lh || (c.y1 - c.y0 + 1) > 2.5 * lh);
    let removed = 0; const out = new Uint8ClampedArray(px.rgb);
    for (let i = 0; i < w * h; i++) if (lab[i] >= 0 && big[lab[i]]) { const k = i * 4; out[k] = out[k + 1] = out[k + 2] = 255; removed++; }
    if (removed < 40) return null;
    const c = lib.createCanvas(w, h); const x = c.getContext("2d"); x.putImageData(new lib.ImageData(out, w, h), 0, 0); return { png: c.toBuffer("image/png"), scale: px.scale, removed };
  } catch { return null; }
}

/** The picture scaled by f (PNG). Used for a second read of small print: a word is trusted only when the reads at both scales agree. */
export async function scaleImage(buf, f = 2, maxSide = 4000) {
  const lib = await canvasLib(); if (!lib) return null;
  try {
    const im = await lib.loadImage(buf); const s = Math.min(f, maxSide / Math.max(im.width, im.height)); const w = Math.round(im.width * s), h = Math.round(im.height * s);
    const c = lib.createCanvas(w, h); const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(im, 0, 0, w, h); return { png: c.toBuffer("image/png"), scale: s };
  } catch { return null; }
}
