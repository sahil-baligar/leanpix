// The router: pick the cheapest form of ONE picture that still lets the model answer, by fixed rules, with a time budget.
//
//   route(buf, opts) -> decision
//     opts: { prompt, read (OCR reader, see ocr.mjs), model ("claude" | "claude-hires" | "gpt-4o" | ...), budgetMs, rules }
//     decision: { path: "image"|"text"|"mixed"|"ascii", kind, reason, ms, imageTokens, tokens (of the chosen path),
//                 est: { image, text, mixed, ascii }, text?, crops?: [{ mediaType, data, w, h, box }], stages: [...] }
//
// Order of work, cheapest first, so most pictures are decided before anything slow runs:
//   1. header only (constant time): size and image token cost. Unknown format or a tiny picture (reading it cannot save much) -> image.
//   2. the words of the question: asks about looks, colours, design, or where to click -> image.
//   3. photo check on a 96 px thumbnail (constant work after decoding): a camera photo or a picture with no flat background -> image, no OCR.
//   4. OCR (tesseract, local), bounded by the time budget. Out of time -> image.
//   5. rules on the words and on a 900 px work copy: table or diagram or labelled shape -> ascii, spaced or plain text -> text,
//      text plus up to 3 crops -> mixed. Every rule that is unsure refuses, and the picture goes as it is.
// The decision never costs more tokens than the picture: a path is taken only below maxVsImage of the picture's own cost.
import { performance } from "node:perf_hooks";
import { imageDims, imageTokens, textTokens } from "./tokens.mjs";
import { loadPixels, findPictureRegions, cropImage, stripRules, stripGraphics, scaleImage } from "./regions.mjs";
import { detectTable, detectDiagram, detectShape, renderDiagram, structureHint } from "./structure.mjs";
import { layoutText } from "./layout.mjs";

export const RULES = {
  budgetMs: 1500, minImageTokens: 150,
  // text
  minWords: 20, minConf: 70, minShare: 0.04, denseWords: 80, denseConf: 62, maxLowConfShare: 0.12, maxVsImage: 0.6, maxChars: 12000,
  // mixed (text plus crops)
  mixedMinWords: 8, mixedMinConf: 70, mixedMinShare: 0.08, mixedMaxShare: 0.6, regionMinShare: 0.02, mixedMinFill: 0.2, maxCrops: 3, cropMaxLong: 768, minWordH: 11,
  // ascii (tables, diagrams, shapes)
  doubleRead: false, // a second read at 2x for doubtful table words; off: in CI it agreed with the first read on a wrong price ($1299 for $12.99)
  asciiMinWords: 4, asciiMinConf: 70, asciiTableConf: 0.6, asciiDiagramConf: 0.6, asciiCover: 0.6, asciiMaxChars: 6000,
};

/* ---------------- what the question asks ---------------- */
const LOOK = /\b(look(?:s|ing)? (?:like|good|ok|nice|better|off)|how (?:does|do) (?:it|this|that|they) look|style|aesthetic|vibe|design|layout|spacing|align(?:ed|ment)?|colou?rs?|palette|font|typeface|logo|icon|mock-?up|wireframe|chart|graph|plot|diagram|map\b|drawing|sketch|photo(?:graph)?|picture of|who is|who's this|identify|describe (?:the |this )?(?:picture|image|photo|scene)|what(?:'s| is) in (?:the |this )?(?:picture|image|photo)|edit|crop|background|recreate|in this style|rate (?:it|this|my)|feedback on (?:the |my )?(?:design|look|slide|poster|site)|caption (?:this|it)|meme|outfit|face|room|count (?:the|how many))\b/i;
// tasks that need positions on the screen (agents, computer use) always keep the picture
const WHERE = /\b(click|tap|press|coordinates?|where (?:is|are|do i)|locate|point (?:to|at)|bounding box|pixel|position of|screen ?shot (?:the|of)?\s*(?:button|field))\b/i;
const TEXTASK = /\b(read|transcribe|what does (?:it|this|that) say|text|translate|error|exception|stack ?trace|traceback|log|code|bug|fix|terminal|question|homework|solve|summari[sz]e|explain (?:this|it)|receipt|invoice|table|spreadsheet|email|message|chat|article|document|page|notes?|slide|contract|recipe|menu|schedule|numbers|steps|instructions|list)\b/i;
const clean = (p) => String(p || "").replace(/\[Attached [^\]]*\]/g, " ").slice(0, 4000);
export const lookAsk = (p) => LOOK.test(clean(p).replace(/\b(diagrams?|charts?|flow ?charts?|tables?)\b/gi, " ")); // structure words alone may still convert
export const whereAsk = (p) => WHERE.test(clean(p));
export const textAsk = (p) => TEXTASK.test(clean(p));

/* ---------------- photo check (before any OCR) ---------------- */
/** A camera JPEG (EXIF block, or a big 4:3 / 3:2 frame). */
export function cameraJpeg(buf, dims) {
  if (!buf || buf[0] !== 0xff || buf[1] !== 0xd8 || !dims) return false;
  const i = buf.indexOf("Exif\0\0", 0, "latin1"); if (i > 0 && i < 64) return true;
  const long = Math.max(dims.w, dims.h), r = long / Math.min(dims.w, dims.h);
  return long >= 1600 && ((r > 1.28 && r < 1.38) || (r > 1.45 && r < 1.55));
}
/** On a 96 px thumbnail: the share of 4x4 blocks that are flat (screens and documents have lots of flat background, photos almost none). */
export function flatShare(px) {
  const { w, h, gray } = px; let flat = 0, n = 0;
  for (let y = 0; y + 4 <= h; y += 4) for (let x = 0; x + 4 <= w; x += 4) {
    let mn = 255, mx = 0; for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 4; dx++) { const v = gray[(y + dy) * w + x + dx]; if (v < mn) mn = v; if (v > mx) mx = v; }
    n++; if (mx - mn <= 6) flat++;
  }
  return n ? flat / n : 0;
}

/* ---------------- helpers ---------------- */
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const centreIn = (w, b) => { const cx = w.x + w.w / 2, cy = w.y + w.h / 2; return cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h; };
const good = (w) => w.conf >= 50 && /[A-Za-z0-9]/.test(w.text);
const LINKY = /(https?:\/\/|www\.|@[a-z0-9-]+\.|\.[a-z]{2,4}(\/|$)|[a-z0-9._%+-]+@[a-z0-9.-]+)/i;
const withTimeout = (p, ms) => new Promise((ok) => { const t = setTimeout(() => ok({ timeout: true }), Math.max(0, ms)); Promise.resolve(p).then((v) => { clearTimeout(t); ok(v); }, () => { clearTimeout(t); ok(null); }); });

/**
 * Route one picture. buf: the image bytes. Returns the decision (see the top of this file). Nothing here calls a model or the network.
 */
export async function route(buf, opts = {}) {
  const t0 = performance.now(); const R = { ...RULES, ...(opts.rules || {}) }; const model = opts.model || "claude"; const prompt = opts.prompt || "";
  const stages = []; const mark = (s) => stages.push({ s, ms: +(performance.now() - t0).toFixed(1) });
  const dims = imageDims(buf); const imgTok = imageTokens(dims?.w, dims?.h, model);
  const est = { image: imgTok, text: null, mixed: null, ascii: null };
  const done = (path, reason, extra = {}) => ({ path, kind: extra.kind || null, reason, ms: +(performance.now() - t0).toFixed(1), imageTokens: imgTok, tokens: path === "image" ? imgTok : (extra.tokens ?? imgTok), est, w: dims?.w, h: dims?.h, stages, ...extra });
  mark("header");
  if (!dims) return done("image", "unknown image format");
  if (lookAsk(prompt)) return done("image", "the question is about how it looks");
  if (whereAsk(prompt)) return done("image", "the question needs positions on the screen");
  if (imgTok < R.minImageTokens) return done("image", `a small picture (${imgTok} tokens), reading it cannot save much`);
  if (!textAsk(prompt) && cameraJpeg(buf, dims)) return done("image", "a camera photo");
  const thumb = await loadPixels(buf, 96); mark("thumbnail");
  if (thumb && !textAsk(prompt)) { const f = flatShare(thumb); if (f < 0.08) return done("image", `a photo or artwork (${Math.round(f * 100)}% flat background)`, { flat: +f.toFixed(2) }); }
  if (!opts.read) return done("image", "no OCR reader");
  const left = () => R.budgetMs - (performance.now() - t0);

  /* OCR, bounded by the budget */
  const ocr = await withTimeout(opts.read(buf, { timeoutMs: Math.max(50, left()) }), left()); mark("ocr");
  if (!ocr || ocr.timeout) return done("image", ocr?.timeout ? `out of time (${R.budgetMs} ms budget) while reading` : "the reader returned nothing");
  const words = ocr.words || []; const gd = words.filter(good); const n = gd.length;
  const conf = n ? gd.reduce((a, w) => a + w.conf, 0) / n : 0;
  const alnum = words.filter((w) => /[A-Za-z0-9]/.test(w.text)); const lowShare = alnum.length ? alnum.filter((w) => w.conf < 50).length / alnum.length : 0;
  const boxed = gd.filter((w) => w.w > 0 && w.h > 0);
  const area = dims.w * dims.h; const textShare = boxed.length ? Math.min(1, boxed.reduce((a, w) => a + w.w * w.h, 0) / area) : null;
  const shaky = gd.find((w) => LINKY.test(w.text) && w.conf < 85); // OCR drops the dots of links and addresses with high confidence elsewhere; doubt -> no text path
  const info = { words: n, conf: Math.round(conf), lowConf: +lowShare.toFixed(2), textShare: textShare == null ? null : +textShare.toFixed(3) };
  const px = await loadPixels(buf, 900); mark("pixels");
  const notes = [];

  /* 1. ascii: a table, a diagram, or one labelled shape */
  if (px) {
    const g = { w: px.w, h: px.h, gray: px.gray };
    const scaleW = (ws) => (ws || []).filter((w) => w.w > 0 && w.h > 0).map((w) => ({ ...w, x: w.x * px.scale, y: w.y * px.scale, w: w.w * px.scale, h: w.h * px.scale }));
    const enough = (ws) => { const q = (ws || []).filter((w) => good(w) && w.w > 0); return q.length >= R.asciiMinWords && q.reduce((a, w) => a + w.conf, 0) / q.length >= R.asciiMinConf; };
    const hint = structureHint(g); mark("structure");
    let w2 = null;
    // Tesseract reads boxed labels as graphics and drops the first letter of a word that touches a rule. When the pixels look like a grid,
    // read once more with the long rules painted out, as one block (psm 6). When they look like a diagram, or the first read found almost
    // nothing, paint out every stroke bigger than a letter (outlines, connectors, arrows) and read the remaining labels as sparse text (psm 11).
    const second = hint === "table" ? "table" : ((hint === "diagram" && n < 60) || n < 3) ? "labels" : null;
    if (second && left() > 150) {
      const strip = second === "table" ? await stripRules(buf, 100000) : await stripGraphics(buf, 1600);
      const o2 = strip ? await withTimeout(opts.read(strip.png, { psm: second === "table" ? 6 : 11, timeoutMs: Math.max(50, left()) }), left()) : null; mark("second read");
      if (o2?.words?.length) w2 = o2.words.map((w) => (strip.scale && strip.scale !== 1 && second === "labels" ? { ...w, x: w.x / strip.scale, y: w.y / strip.scale, w: w.w / strip.scale, h: w.h / strip.scale } : w));
      else if (o2?.timeout) notes.push("no time for a second read");
    }
    let t = null;
    if (hint === "table" && w2) t = detectTable(g, scaleW(w2));
    else if (enough(words)) t = detectTable(g, scaleW(words), { doubt: true });
    if (t?.doubtful && R.doubleRead && left() > 300) {
      // small print: read the table again at twice the size; a doubtful word is trusted only when both reads give exactly the same text
      const base = hint === "table" && w2 ? w2 : words; const src = hint === "table" && w2 ? (await stripRules(buf, 100000))?.png : buf;
      const big = src ? await scaleImage(src, 2) : null; const o3 = big ? await withTimeout(opts.read(big.png, { psm: 6, tag: "x2", timeoutMs: Math.max(50, left()) }), left()) : null; mark("double read");
      if (o3?.words?.length) {
        const again = o3.words.map((w) => ({ ...w, x: w.x / big.scale, y: w.y / big.scale, w: w.w / big.scale, h: w.h / big.scale }));
        let agreed = 0;
        const merged = base.map((w) => {
          if (w.conf >= 75 && !(/\d/.test(w.text) && w.conf < 75)) return w;
          // the words of the 2x read that sit on this word; spacing may differ ("1TB" vs "1 TB"), characters may not
          const ms = again.filter((a) => centreIn(a, { x: w.x - 2, y: w.y - 2, w: w.w + 4, h: w.h + 4 })).sort((a, b) => a.x - b.x);
          const squash = (t) => t.replace(/\s+/g, "");
          if (ms.length && squash(ms.map((a) => a.text).join("")) === squash(w.text) && ms.every((a) => a.conf >= 60)) { agreed++; return { ...w, text: ms.map((a) => a.text).join(" "), conf: Math.max(w.conf, 90), agreed: true }; }
          return w;
        });
        if (agreed) { const t2 = detectTable(g, scaleW(merged)); if (t2?.isTable) { t = t2; info.agreed = agreed; } else if (t2?.doubtful) t = t2; }
      }
    }
    if (t?.doubtful) return done("image", `a table, but a word in it is doubtful (${t.reason})`, { ...info });
    if (t?.isTable && t.confidence >= R.asciiTableConf && t.markdown) {
      const text = (t.markdown + (t.fixes ? `\n(OCR read ${t.fixes.map((f) => f.replace(" -> ", ", corrected to ")).join("; ")} from the pattern of its column)` : "")).slice(0, R.asciiMaxChars); const tok = textTokens(text) + 30; est.ascii = tok;
      if (tok <= imgTok * R.maxVsImage) return done("ascii", `a table, ${t.rows} rows by ${t.cols} columns${info.agreed ? ` (${info.agreed} small words confirmed by a second read at 2x)` : ""}${t.fixes ? ` (fixed by its column: ${t.fixes.join(", ")})` : ""}`, { kind: "table", text, tokens: tok, ...info });
      notes.push("table too big as text");
    }
    const dw = w2 && enough(w2) ? w2 : (enough(words) ? words : null);
    const sw0 = (w2 || words).filter((w) => good(w) && w.conf >= R.asciiMinConf);
    if (!dw && sw0.length) { // one or two labels (a warning sign, a badge): only the single shape rule may apply
      const sh = detectShape(g, scaleW(sw0));
      if (sh.isShape) { const text = sh.drawing + (sh.outside ? `\nOther text in the picture: ${sh.outside}` : ""); const tok = textTokens(text) + 30; est.ascii = tok; if (tok <= imgTok * R.maxVsImage) return done("ascii", sh.reason, { kind: "shape", shape: sh.kind, text, tokens: tok, ...info }); }
    }
    if (dw) {
      const sw = scaleW(dw); const dg = detectDiagram(g, sw);
      if (dg?.isDiagram && dg.confidence >= R.asciiDiagramConf && dg.nodes.length >= 2) {
        const labelTxt = dg.edges.map((e) => e.label || "").join(" ");
        const inNode = (x) => dg.nodes.some((nd) => centreIn(x, nd)) || (labelTxt && labelTxt.includes(x.text));
        const placed = sw.filter((x) => good(x) && (x.conf >= 75 || x.text.replace(/[^A-Za-z0-9]/g, "").length >= 3)); const inside = placed.filter(inNode);
        const coverage = placed.length ? inside.length / placed.length : 0;
        if (coverage >= R.asciiCover) {
          const rest = placed.filter((x) => !inNode(x)).map((x) => x.text).join(" ");
          const text = (renderDiagram(dg) + (rest ? `\nOther text in the picture: ${rest}` : "")).slice(0, R.asciiMaxChars); const tok = textTokens(text) + 30; est.ascii = tok;
          if (text.trim() && tok <= imgTok * R.maxVsImage) return done("ascii", `a ${dg.tree ? (dg.edges.length === dg.nodes.length - 1 && dg.nodes.every((nd) => dg.edges.filter((e) => e.from === nd.id).length <= 1) ? "chain" : "tree") : "flow"} diagram, ${dg.nodes.length} nodes and ${dg.edges.length} arrows`, { kind: "diagram", text, tokens: tok, ...info });
        } else notes.push(`diagram, but only ${Math.round(coverage * 100)}% of the words sit in its shapes`);
      } else if (dg && !dg.isDiagram) {
        const sh = detectShape(g, sw);
        if (sh.isShape) {
          const text = sh.drawing + (sh.outside ? `\nOther text in the picture: ${sh.outside}` : ""); const tok = textTokens(text) + 30; est.ascii = tok;
          if (tok <= imgTok * R.maxVsImage) return done("ascii", sh.reason, { kind: "shape", shape: sh.kind, text, tokens: tok, ...info });
        }
      }
    }
  }
  if (n < 3) return done("image", "no readable text", { ...info });

  /* 2. text, spaced or plain */
  const lay = layoutText(ocr, { cost: textTokens }); const ttext = lay.text.slice(0, R.maxChars); const tTok = textTokens(ttext) + 30; est.text = tTok;
  const enoughText = (n >= R.minWords && conf >= R.minConf && (textShare == null || textShare >= R.minShare)) || (n >= R.denseWords && conf >= R.denseConf);

  /* 3. mixed: clear text plus up to 3 picture regions, each cropped and scaled down; their words leave the text block */
  let mixed = null;
  if (px && n >= R.mixedMinWords && conf >= R.mixedMinConf && !shaky) {
    const regs = findPictureRegions(px, words, { max: R.maxCrops }).filter((r) => r.share >= R.regionMinShare && r.content >= R.mixedMinFill);
    // doubtful words inside the picture parts (icons, signs in a photo) do not matter: the crops carry those. Only the text outside is judged.
    const outside = alnum.filter((w) => !regs.some((r) => centreIn(w, r.box))); const lowOut = outside.length ? outside.filter((w) => w.conf < 50).length / outside.length : 0;
    if (lowOut > R.maxLowConfShare) regs.length = 0;
    const total = regs.reduce((a, r) => a + r.share, 0);
    if (regs.length && total > R.mixedMaxShare) return done("image", `the picture parts would be ${Math.round(total * 100)}% of the image, so the whole image goes`, { ...info });
    if (regs.length && total >= R.mixedMinShare) {
      // two ways to send the picture parts: one crop each, or one crop around all of them (cheaper when they sit close together)
      const ub = regs.reduce((u, r) => ({ x0: Math.min(u.x0, r.box.x), y0: Math.min(u.y0, r.box.y), x1: Math.max(u.x1, r.box.x + r.box.w), y1: Math.max(u.y1, r.box.y + r.box.h) }), { x0: Infinity, y0: Infinity, x1: 0, y1: 0 });
      const union = { box: { x: ub.x0, y: ub.y0, w: ub.x1 - ub.x0, h: ub.y1 - ub.y0 } }; union.share = (union.box.w * union.box.h) / area;
      const options = [regs]; if (regs.length > 1 && union.share <= R.mixedMaxShare) options.push([union]);
      for (const set of options) {
        const crops = []; let cropTok = 0; const dropped = new Set();
        for (const r of set) {
          const inBox = boxed.filter((w) => centreIn(w, r.box)); const wordH = inBox.length >= 3 ? median(inBox.map((w) => w.h)) : 0;
          const c = await cropImage(buf, r.box, { maxLong: R.cropMaxLong, wordH, minWordH: R.minWordH }); if (!c) continue;
          crops.push({ ...c, box: r.box, share: +r.share.toFixed(3) }); cropTok += imageTokens(c.w, c.h, model);
          if (!wordH || (wordH * (c.w / r.box.w)) >= R.minWordH) for (const w of inBox) dropped.add(w); // words still readable in the crop
        }
        if (!crops.length) continue;
        const keep = words.filter((w) => !dropped.has(w) && good(w));
        const mt = (dropped.size ? layoutText({ text: keep.map((w) => w.text).join(" "), words: keep }, { cost: textTokens }).text : ttext).slice(0, R.maxChars);
        const tok = cropTok + textTokens(mt) + 30 + 10 * crops.length;
        if (!mixed || tok < mixed.tok) mixed = { text: mt, tok, crops };
      }
      mark("crops"); if (mixed) est.mixed = mixed.tok;
    }
  }
  // a real picture region carries information the text cannot, so mixed wins over text only whenever it is within budget
  if (mixed && mixed.tok <= imgTok * R.maxVsImage) {
    return done("mixed", `text (${n} words, confidence ${Math.round(conf)}) plus ${mixed.crops.length} crop${mixed.crops.length > 1 ? "s" : ""} (${Math.round(mixed.crops.reduce((a, c) => a + c.share, 0) * 100)}% of the image)`,
      { kind: "crops", text: mixed.text, crops: mixed.crops, tokens: mixed.tok, layout: lay.mode, ...info });
  }
  if (!enoughText) return done("image", `too little clear text (${n} words, confidence ${Math.round(conf)}${textShare != null ? `, ${Math.round(textShare * 100)}% of the area` : ""})`, { ...info, note: notes.join("; ") || undefined });
  if (lowShare > R.maxLowConfShare) return done("image", `${Math.round(lowShare * 100)}% of the words were read with low confidence`, { ...info });
  if (shaky) return done("image", `a link or address ("${shaky.text}") was read with doubtful confidence`, { ...info });
  if (tTok > imgTok * R.maxVsImage) return done("image", "the text would cost about as much as the picture", { ...info });
  return done("text", `${lay.mode === "layout" ? `text with its layout kept (${lay.reason})` : "plain text"}, ${n} words, confidence ${Math.round(conf)}`, { kind: lay.mode, text: ttext, tokens: tTok, ...info, note: notes.join("; ") || undefined });
}
