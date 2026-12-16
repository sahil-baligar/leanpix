// Turn OCR words into text, keeping the spacing only when the spacing carries meaning.
//
//   layoutText(ocr, opts) -> { text, mode: "layout"|"plain", reason, lines }
//
// Plain prose loses nothing when its line breaks and spacing are dropped, so it goes as plain text (the cheapest form). Code, nested lists,
// forms with aligned values and menus lose meaning without their columns, so those are rebuilt on a character grid from the word boxes:
// each word goes to the column its left edge sits at (x / character width), the way pdfplumber's layout mode maps characters to a grid.
// Tesseract's own preserve_interword_spaces is not reliable for indentation, so the grid is computed here from the boxes.

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const CODE = /[{}();=<>[\]]|=>|::|\/\/|#include|\bdef\b|\bfunction\b|\breturn\b|\bconst\b|\bimport\b/;

/** Words -> lines in reading order, using the reader's line ids when present, else by vertical overlap. */
function toLines(words) {
  const ws = words.filter((w) => w.w > 0 && w.h > 0 && String(w.text).trim());
  const byKey = new Map(); let keyed = ws.every((w) => w.line);
  if (keyed) { for (const w of ws) { if (!byKey.has(w.line)) byKey.set(w.line, []); byKey.get(w.line).push(w); } }
  let lines = keyed ? [...byKey.values()] : [];
  if (!keyed) {
    const mh = median(ws.map((w) => w.h)) || 10;
    for (const w of [...ws].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2))) {
      const cy = w.y + w.h / 2; const l = lines[lines.length - 1];
      if (l && Math.abs(cy - l.cy) <= 0.5 * mh) { l.push(w); l.cy = (l.cy * (l.length - 1) + cy) / l.length; } else { const n = [w]; n.cy = cy; lines.push(n); }
    }
  }
  lines = lines.map((l) => { const s = [...l].sort((a, b) => a.x - b.x); s.y = Math.min(...s.map((w) => w.y)); s.h = median(s.map((w) => w.h)); s.x = s[0].x; return s; });
  lines.sort((a, b) => a.y - b.y);
  return lines;
}

export function layoutText(ocr, opts = {}) {
  const plain = String(ocr?.text || "").trim();
  const words = (ocr?.words || []).filter((w) => w.conf >= 0);
  if (words.length < 3 || !words.some((w) => w.w > 0)) return { text: plain, mode: "plain", reason: "no word boxes" };
  const lines = toLines(words); if (lines.length < 3) return { text: plain, mode: "plain", reason: "fewer than 3 lines" };
  const charW = median(words.filter((w) => w.text.length >= 2 && w.w > 0).map((w) => w.w / w.text.length)) || 8;
  const x0 = Math.min(...lines.map((l) => l.x));
  // signals that the spacing means something
  const indents = lines.map((l) => Math.round((l.x - x0) / charW));
  const levels = new Map(); for (const i of indents) { const k = Math.round(i / 2) * 2; levels.set(k, (levels.get(k) || 0) + 1); }
  const usedLevels = [...levels.entries()].filter(([, n]) => n >= 2).length;
  const indentedShare = indents.filter((i) => i >= 2).length / lines.length;
  const code = lines.filter((l) => CODE.test(l.map((w) => w.text).join(" "))).length / lines.length;
  const gapLines = lines.filter((l) => l.some((w, i) => i > 0 && w.x - (l[i - 1].x + l[i - 1].w) >= 4 * charW));
  const gapShare = gapLines.length / lines.length;
  // two columns of prose: the gaps line up and both sides are long runs of words -> reading order matters, spacing does not
  const avgWords = words.length / lines.length; const proseColumns = gapShare > 0.5 && avgWords >= 10;
  let why = null;
  if (code >= 0.3 && usedLevels >= 2) why = "code with indentation";
  else if (usedLevels >= 3 && indentedShare >= 0.25) why = `nested indentation (${usedLevels} levels)`;
  else if (gapShare >= 0.3 && !proseColumns && lines.length >= 3) why = "aligned values (a form or menu)";
  if (opts.mode === "plain" || (!why && opts.mode !== "layout")) return { text: plain, mode: "plain", reason: why ? "forced plain" : "spacing carries no meaning", lines: lines.length };
  // rebuild on a character grid
  // a blank line only where the gap is clearly bigger than the normal line pitch; inside a line, extra spaces only for a real gap
  const pitches = lines.slice(1).map((l, i) => l.y - lines[i].y).filter((p) => p > 0); const pitch = median(pitches) || 2 * (median(lines.map((l) => l.h)) || 12);
  const out = []; let prevY = null;
  for (const l of lines) {
    if (prevY !== null && l.y - prevY > 1.6 * pitch) out.push("");
    let row = ""; let prevEnd = null;
    for (const w of l) {
      const col = Math.max(0, Math.round((w.x - x0) / charW));
      if (row.length === 0) row = " ".repeat(col);
      else if (w.x - prevEnd >= 2.5 * charW && col > row.length + 1) row += " ".repeat(col - row.length); else row += " ";
      row += w.text; prevEnd = w.x + w.w;
    }
    out.push(row.replace(/\s+$/, "")); prevY = l.y;
  }
  const text = out.join("\n");
  // loose indentation (a UI screen with a sidebar) is kept only while it is cheap; code and forms keep their spacing at any cost
  if (opts.mode !== "layout" && /^nested/.test(why) && opts.cost && opts.cost(text) > 1.2 * opts.cost(plain)) return { text: plain, mode: "plain", reason: "indentation costs too much to keep", lines: lines.length };
  return { text, mode: "layout", reason: why || "forced layout", lines: lines.length };
}
