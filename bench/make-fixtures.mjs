// Draws the public test pictures into bench/fixtures/. Everything is drawn here in code (no downloaded or personal images), so the set can
// ship with the repo. "Photos" are procedural (gradients, noise, shapes) and stand in for real photos only for the photo and crop rules;
// the README reports real world numbers separately.
//   node bench/make-fixtures.mjs
import fs from "node:fs";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "fixtures");
fs.mkdirSync(OUT, { recursive: true });
const SANS = "Arial, Helvetica, DejaVu Sans, sans-serif", MONO = "Consolas, DejaVu Sans Mono, monospace";

function page(w, h, bg = "#ffffff") { const c = createCanvas(w, h); const x = c.getContext("2d"); x.fillStyle = bg; x.fillRect(0, 0, w, h); x.fillStyle = "#111"; x.strokeStyle = "#111"; x.textBaseline = "top"; return { c, x }; }
function save(name, c) { fs.writeFileSync(path.join(OUT, name + ".png"), c.toBuffer("image/png")); console.log("wrote", name); }
let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
function photo(x, X, Y, W, H, hue = 200) { // a procedural "photo": sky gradient, hills, noise
  const g = x.createLinearGradient(X, Y, X, Y + H); g.addColorStop(0, `hsl(${hue},60%,70%)`); g.addColorStop(1, `hsl(${hue + 30},50%,40%)`); x.fillStyle = g; x.fillRect(X, Y, W, H);
  for (let k = 0; k < 3; k++) { x.fillStyle = `hsl(${hue - 80 + k * 20},45%,${30 + k * 8}%)`; x.beginPath(); x.moveTo(X, Y + H); for (let i = 0; i <= 20; i++) x.lineTo(X + (W * i) / 20, Y + H * (0.45 + 0.1 * k) + Math.sin(i * 0.7 + k) * H * 0.08); x.lineTo(X + W, Y + H); x.fill(); }
  const id = x.getImageData(X, Y, W, H); for (let i = 0; i < id.data.length; i += 4) { const n = (rnd() - 0.5) * 40; id.data[i] += n; id.data[i + 1] += n; id.data[i + 2] += n; } x.putImageData(id, X, Y);
  x.fillStyle = "#111";
}
function para(x, s, X, Y, W, size, lh = 1.45, font = SANS) {
  x.font = `${size}px ${font}`; let line = "", y = Y;
  for (const w of s.split(" ")) { const t = line ? line + " " + w : w; if (x.measureText(t).width > W) { x.fillText(line, X, y); y += size * lh; line = w; } else line = t; }
  if (line) { x.fillText(line, X, y); y += size * lh; } return y;
}
function arrow(x, x0, y0, x1, y1) { x.lineWidth = 3; x.beginPath(); x.moveTo(x0, y0); x.lineTo(x1, y1); x.stroke(); const a = Math.atan2(y1 - y0, x1 - x0); x.beginPath(); x.moveTo(x1, y1); x.lineTo(x1 - 16 * Math.cos(a - 0.45), y1 - 16 * Math.sin(a - 0.45)); x.lineTo(x1 - 16 * Math.cos(a + 0.45), y1 - 16 * Math.sin(a + 0.45)); x.closePath(); x.fill(); }
function boxAt(x, cx, cy, label, size = 30) { x.font = `${size}px ${SANS}`; const w = x.measureText(label).width + 48, h = size + 36; x.lineWidth = 3; x.strokeRect(cx - w / 2, cy - h / 2, w, h); x.fillText(label, cx - w / 2 + 24, cy - size / 2); return { x: cx - w / 2, y: cy - h / 2, w, h }; }

const PROSE = "Token costs add up quickly when every screenshot is sent as a picture. A full page of text costs the same as a photo, even though the words alone would be a fraction of the price. Reading the text locally first, and sending only what the model needs, keeps answers the same while the bill goes down. The rule is simple. When the reader is not sure, the picture goes as it is, so nothing is ever lost to save a few tokens.";

/* 1. a page of prose -> plain text */
{ const { c, x } = page(1400, 900); x.font = `bold 44px ${SANS}`; x.fillText("Why we read screenshots first", 80, 70); let y = 150; for (let i = 0; i < 3; i++) y = para(x, PROSE, 80, y, 1240, 28) + 24; save("01-article", c); }
/* 2. code with indentation -> text with layout */
{ const { c, x } = page(1300, 820, "#fafafa"); x.font = `26px ${MONO}`; const code = ["function route(image, question) {", "  if (asksAboutLooks(question)) {", "    return sendPicture(image);", "  }", "  const words = readLocally(image);", "  for (const rule of rules) {", "    if (!rule.passes(words)) {", "      return sendPicture(image);", "    }", "  }", "  return sendText(words);", "}"]; code.forEach((l, i) => x.fillText(l, 60, 60 + i * 52)); save("02-code", c); }
/* 3. a form with aligned values -> text with layout */
{ const { c, x } = page(1200, 760); x.font = `bold 38px ${SANS}`; x.fillText("Order summary", 70, 60); x.font = `28px ${SANS}`; const rows = [["Order number", "48213"], ["Placed on", "December 3 2026"], ["Shipping method", "Ground"], ["Items", "3"], ["Subtotal", "$84.00"], ["Tax", "$6.30"], ["Total", "$90.30"]]; rows.forEach(([k, v], i) => { x.fillText(k, 70, 150 + i * 70); x.fillText(v, 640, 150 + i * 70); }); save("03-form", c); }
/* 4. a ruled table -> Markdown table */
{ const { c, x } = page(1300, 640); const cols = [80, 420, 700, 980, 1220]; const data = [["Plan", "Price", "Seats", "Storage"], ["Basic", "$9", "1", "10 GB"], ["Team", "$29", "5", "100 GB"], ["Business", "$79", "20", "1 TB"], ["Enterprise", "$199", "100", "5 TB"]]; x.lineWidth = 2; for (let r = 0; r <= data.length; r++) { x.beginPath(); x.moveTo(cols[0], 60 + r * 100); x.lineTo(cols[4], 60 + r * 100); x.stroke(); } for (const cx of cols) { x.beginPath(); x.moveTo(cx, 60); x.lineTo(cx, 60 + data.length * 100); x.stroke(); } data.forEach((row, r) => row.forEach((v, k) => { x.font = `${r === 0 ? "bold " : ""}34px ${SANS}`; x.fillText(v, cols[k] + 24, 60 + r * 100 + 32); })); save("04-table-grid", c); }
/* 5. a table without lines -> Markdown table */
{ const { c, x } = page(1300, 620); const data = [["Month", "Visitors", "Signups", "Revenue"], ["January", "12400", "310", "$4800"], ["February", "13900", "355", "$5300"], ["March", "15200", "402", "$6100"], ["April", "17800", "466", "$7200"]]; data.forEach((row, r) => row.forEach((v, k) => { x.font = `${r === 0 ? "bold " : ""}34px ${SANS}`; x.fillText(v, 80 + k * 300, 70 + r * 100); })); save("05-table-plain", c); }
/* 6. a flow chart, one chain -> ASCII boxes and arrows */
{ const { c, x } = page(1500, 420); const labels = ["Upload", "Read", "Decide", "Send"]; const bs = labels.map((l, i) => boxAt(x, 180 + i * 380, 210, l)); for (let i = 0; i < bs.length - 1; i++) arrow(x, bs[i].x + bs[i].w, 210, bs[i + 1].x - 4, 210); save("06-flow-chain", c); }
/* 7. a tree -> indented list */
{ const { c, x } = page(1400, 760); const root = boxAt(x, 700, 120, "Platform"); const kids = [["Chat", 300], ["Studio", 700], ["Billing", 1100]].map(([l, cx]) => [boxAt(x, cx, 400, l), cx]); for (const [b, cx] of kids) { x.lineWidth = 3; x.beginPath(); x.moveTo(700, root.y + root.h); x.lineTo(700, 260); x.lineTo(cx, 260); x.stroke(); arrow(x, cx, 260, cx, b.y - 4); } const g = boxAt(x, 300, 640, "Uploads"); arrow(x, 300, kids[0][0].y + kids[0][0].h, 300, g.y - 4); save("07-tree", c); }
/* 8. a decision flow with an ellipse and a diamond -> shapes stacked with arrows */
{ const { c, x } = page(1000, 1300); x.lineWidth = 3; x.font = `30px ${SANS}`;
  x.beginPath(); x.ellipse(500, 110, 150, 60, 0, 0, Math.PI * 2); x.stroke(); x.fillText("Start", 465, 95);
  arrow(x, 500, 170, 500, 293); const b = boxAt(x, 500, 330, "Read the image");
  arrow(x, 500, b.y + b.h, 500, 496); x.beginPath(); x.moveTo(500, 500); x.lineTo(740, 650); x.lineTo(500, 800); x.lineTo(260, 650); x.closePath(); x.stroke(); x.fillText("Text clear?", 425, 635);
  arrow(x, 500, 800, 500, 953); boxAt(x, 500, 990, "Send the text"); save("08-decision", c); }
/* 9. one triangle with text inside -> fitted ASCII triangle */
{ const { c, x } = page(900, 760); x.lineWidth = 5; x.beginPath(); x.moveTo(450, 80); x.lineTo(800, 680); x.lineTo(100, 680); x.closePath(); x.stroke(); x.font = `bold 44px ${SANS}`; x.fillText("HIGH", 395, 460); x.fillText("VOLTAGE", 345, 530); save("09-triangle", c); }
/* 10. text with one picture region -> text + 1 crop */
{ const { c, x } = page(1300, 1000); x.font = `bold 42px ${SANS}`; x.fillText("Trip notes", 70, 60); photo(x, 70, 140, 520, 360); para(x, "The view from the ridge at sunrise. We started the climb at five and reached the top just after six thirty, before the clouds came in.", 640, 150, 590, 28); let y = 560; y = para(x, PROSE, 70, y, 1160, 28); save("10-mixed-one", c); }
/* 11. text with two picture regions -> text + 2 crops */
{ const { c, x } = page(1300, 1300); x.font = `bold 42px ${SANS}`; x.fillText("Two listings", 70, 60); photo(x, 70, 140, 460, 300, 30); para(x, "Lake cabin. Two bedrooms, a wood stove and a dock. Available from March.", 580, 150, 650, 28); photo(x, 70, 520, 460, 300, 120); para(x, "Forest studio. One room with a loft, ten minutes from the trail head.", 580, 530, 650, 28); para(x, PROSE, 70, 900, 1160, 28); save("11-mixed-two", c); }
/* 12. a full "photo" -> image */
{ const { c, x } = page(1600, 1000); photo(x, 0, 0, 1600, 1000, 210); save("12-photo", c); }
/* 13. a table in small print -> stays an image (small digits are not read safely) */
{ const { c, x } = page(900, 300); const data = [["Item", "Qty", "Price"], ["Cable", "2", "$12.99"], ["Adapter", "1", "$8.49"], ["Case", "3", "$27.30"]]; data.forEach((row, r) => row.forEach((v, k) => { x.font = `12px ${SANS}`; x.fillText(v, 30 + k * 150, 30 + r * 22); })); save("13-table-small", c); }
/* 14. circles joined by curves -> stays an image */
{ const { c, x } = page(1200, 700); x.lineWidth = 3; const pts = [[250, 350, "Idea"], [600, 180, "Draft"], [950, 350, "Review"], [600, 560, "Ship"]]; for (const [cx, cy, l] of pts) { x.beginPath(); x.arc(cx, cy, 90, 0, Math.PI * 2); x.stroke(); x.font = `30px ${SANS}`; x.fillText(l, cx - x.measureText(l).width / 2, cy - 15); } for (let i = 0; i < 4; i++) { const [a, b] = [pts[i], pts[(i + 1) % 4]]; x.beginPath(); x.moveTo(a[0], a[1] - 90); x.quadraticCurveTo((a[0] + b[0]) / 2, Math.min(a[1], b[1]) - 150, b[0], b[1] - 90); x.stroke(); } save("14-curvy", c); }
/* 15. a small icon -> image (reading it cannot save much) */
{ const { c, x } = page(200, 200, "#2a6df4"); x.fillStyle = "#fff"; x.font = `bold 80px ${SANS}`; x.fillText("OK", 40, 55); save("15-icon", c); }
/* 16. a chat screenshot -> plain text */
{ const { c, x } = page(1170, 1500, "#f2f2f7"); const msgs = [["Can you check the numbers in the report before Friday", 0], ["Sure. Which section has the totals", 1], ["The summary on page two. The quarterly total looks off by a little", 0], ["Found it. The March row was counted twice. Fixed version is in the shared folder now", 1], ["Perfect, thank you", 0]]; let y = 60; x.font = `32px ${SANS}`; for (const [m, me] of msgs) { const lines = []; let line = ""; for (const w of m.split(" ")) { const t = line ? line + " " + w : w; if (x.measureText(t).width > 700) { lines.push(line); line = w; } else line = t; } lines.push(line); const h = lines.length * 44 + 36; const bw = Math.max(...lines.map((l) => x.measureText(l).width)) + 48; const bx = me ? 1170 - 50 - bw : 50; x.fillStyle = me ? "#0a84ff" : "#e5e5ea"; x.beginPath(); x.roundRect(bx, y, bw, h, 28); x.fill(); x.fillStyle = me ? "#fff" : "#111"; lines.forEach((l, i) => x.fillText(l, bx + 24, y + 18 + i * 44)); y += h + 30; } save("16-chat", c); }
/* 17. a ruled table of words and times -> Markdown table */
{ const { c, x } = page(1300, 640); const cols = [80, 380, 700, 1000, 1220]; const data = [["Day", "Class", "Time", "Room"], ["Monday", "Physics", "9:30", "B12"], ["Tuesday", "Calculus", "11:00", "A04"], ["Wednesday", "Writing", "13:15", "C21"], ["Thursday", "Chemistry", "15:45", "B07"]]; x.lineWidth = 3; for (let r = 0; r <= data.length; r++) { x.beginPath(); x.moveTo(cols[0], 60 + r * 100); x.lineTo(cols[4], 60 + r * 100); x.stroke(); } for (const cx of cols) { x.beginPath(); x.moveTo(cx, 60); x.lineTo(cx, 60 + data.length * 100); x.stroke(); } data.forEach((row, r) => row.forEach((v, k) => { x.font = `${r === 0 ? "bold " : ""}36px ${SANS}`; x.fillText(v, cols[k] + 26, 60 + r * 100 + 32); })); save("17-table-schedule", c); }
