// What a picture and a piece of text cost a model, in input tokens.
//
//   imageDims(buf)                 -> { w, h } | null    reads only the PNG / JPEG / GIF / WebP header, O(1) for PNG, GIF and WebP
//   imageTokens(w, h, model)       -> tokens the picture costs after the provider downsizes it
//   textTokens(s)                  -> a conservative estimate for text (see the note below)
//
// Claude (platform.claude.com/docs/en/build-with-claude/vision, checked 2026-12-16): an image costs ceil(w/28) * ceil(h/28) visual tokens
// after it is scaled down (aspect kept) to fit the tier: standard 1568 px long edge and 1568 tokens, high resolution (Claude 4.7 and later)
// 2576 px and 4784 tokens. The published examples (1920x1080 -> 1456x819 = 1560, 2000x1500 -> 1269x952 = 1564, 3840x2160 high res -> 4784)
// are unit tests in test/tokens.test.mjs.
// OpenAI tile models (gpt-4o, gpt-4.1): fit in 2048x2048, short side to 768, then base + per 512 px tile.

export function imageDims(b) {
  if (!b || b.length < 24) return null;
  try {
    if (b[0] === 0x89 && b[1] === 0x50) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (b[0] === 0x47 && b[1] === 0x49) return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
    if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
      const k = b.toString("ascii", 12, 16);
      if (k === "VP8X") return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
      if (k === "VP8L") { const n = b.readUInt32LE(21); return { w: 1 + (n & 0x3fff), h: 1 + ((n >> 14) & 0x3fff) }; }
      if (k === "VP8 ") return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    }
    if (b[0] === 0xff && b[1] === 0xd8) { // JPEG: walk the markers to the first frame header
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1]; const len = b.readUInt16BE(i + 2);
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
        i += 2 + len;
      }
    }
  } catch { /* a broken header */ }
  return null;
}

export const MODELS = {
  claude: { kind: "patch", patch: 28, maxEdge: 1568, maxTokens: 1568 },
  "claude-hires": { kind: "patch", patch: 28, maxEdge: 2576, maxTokens: 4784 },
  "gpt-4o": { kind: "tile", base: 85, tile: 170 },
  "gpt-5": { kind: "tile", base: 70, tile: 140 },
};

/** The size a patch model actually sees: scaled down (never up) to fit the long edge and the token cap. */
export function patchFit(w, h, m = MODELS.claude) {
  const p = m.patch; const cost = (a, b) => Math.ceil(a / p) * Math.ceil(b / p);
  let s = Math.min(1, m.maxEdge / Math.max(w, h));
  let W = Math.round(w * s), H = Math.round(h * s);
  if (cost(W, H) > m.maxTokens) {
    s = Math.min(s, Math.sqrt((m.maxTokens * p * p) / (w * h)));
    W = Math.floor(w * s); H = Math.floor(h * s);
    // step down one pixel on the long side until the patch count fits (a few dozen steps at most)
    const long = Math.max(W, H); const ar = Math.min(w, h) / Math.max(w, h);
    for (let L = long; L > 0; L--) {
      const S = Math.floor(L * ar); const [a, b] = w >= h ? [L, S] : [S, L];
      if (cost(a, b) <= m.maxTokens) { W = a; H = b; break; }
    }
  }
  return { w: Math.max(1, W), h: Math.max(1, H), tokens: cost(Math.max(1, W), Math.max(1, H)) };
}

export function imageTokens(w, h, model = "claude") {
  const m = typeof model === "string" ? MODELS[model] : model;
  if (!m) throw new Error(`unknown model "${model}"`);
  if (!w || !h) return m.kind === "patch" ? m.maxTokens : m.base + 6 * m.tile;
  if (m.kind === "patch") return patchFit(w, h, m).tokens;
  let s = Math.min(1, 2048 / Math.max(w, h)); let W = w * s, H = h * s;
  const s2 = Math.min(1, 768 / Math.min(W, H)); W *= s2; H *= s2;
  return m.base + m.tile * Math.ceil(W / 512) * Math.ceil(H / 512);
}

/**
 * Text cost estimate. Claude's tokenizer is not public, so this is built to land on the high side of real BPE tokenizers: a word is one token
 * plus one per 9 letters, a number one per 3 digits, punctuation one per 2 characters (a run of one repeated character, like ----, one per 8),
 * a run of 2+ spaces or a line break one each, then 8% on top. On every text in the benchmark it is at or above both o200k and cl100k
 * (bench/bench.mjs prints the check). Claude's tokenizers can count more, so the router also keeps a 40% margin (maxVsImage 0.6).
 */
export function textTokens(s) {
  let n = 0;
  for (const m of String(s || "").matchAll(/[A-Za-z]+|\d+| {2,}|\n|[^\sA-Za-z\d]+| /g)) {
    const t = m[0];
    if (/^[A-Za-z]/.test(t)) n += 1 + Math.floor(t.length / 9);
    else if (/^\d/.test(t)) n += Math.ceil(t.length / 3);
    else if (t === " ") continue;
    else if (/^ +$/.test(t) || t === "\n") n += 1;
    else n += /^(.)\1+$/.test(t) ? Math.ceil(t.length / 8) : Math.ceil(t.length / 2);
  }
  return Math.ceil(n * 1.08);
}
