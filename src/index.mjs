// leanpix: send a vision model the cheapest faithful version of an image.
//
//   import { routeImages, tesseractReader, cachedReader } from "leanpix";
//   const read = cachedReader(tesseractReader());
//   const { content, decisions, saved } = await routeImages([{ data: pngBuffer, name: "screenshot.png" }], { prompt, read });
//   // content: Anthropic message content blocks (text and image) to put in the user turn, before the question
export { route, RULES, lookAsk, textAsk, whereAsk } from "./route.mjs";
export { imageDims, imageTokens, textTokens, patchFit, MODELS } from "./tokens.mjs";
export { tesseractReader, cachedReader, parseTsv, hasTesseract } from "./ocr.mjs";
export { layoutText } from "./layout.mjs";
export { fitShape, classifyInterior, inlineShape } from "./shapes.mjs";
export { detectTable, detectDiagram, detectShape, renderDiagram, renderTable } from "./structure.mjs";
import { route } from "./route.mjs";

const mediaOf = (b) => (b[0] === 0x89 ? "image/png" : b[0] === 0xff ? "image/jpeg" : b[0] === 0x47 ? "image/gif" : "image/webp");

/** The framing line the model sees for each converted picture. It says what was done, so the model can ask for the picture if it must. */
function frame(d, name) {
  const n = name ? ` "${name}"` : "";
  if (d.path === "text") return `[Text read from the attached image${n} by OCR${d.kind === "layout" ? ", spacing kept" : ""}. The picture itself is not included. If the answer needs something only the picture shows, say so.]`;
  if (d.path === "ascii") return `[${d.kind === "table" ? "A table" : d.kind === "shape" ? "A labelled shape" : "A diagram"} from the attached image${n}, rebuilt as text (an arrow is -->, a line without a head is ---). The picture itself is not included. If the answer needs something only the picture shows, say so.]`;
  if (d.path === "mixed") return `[Text read from the attached image${n} by OCR. Its picture parts follow as ${d.crops.length} cropped image${d.crops.length > 1 ? "s" : ""}; the rest of the picture is this text.]`;
  return "";
}

/**
 * Route several pictures (in parallel) and build the message content.
 * images: [{ data: Buffer | base64 string, name? }]. Returns { content (Anthropic blocks), decisions, saved: { imageTokens, sentTokens, tokens } }.
 */
export async function routeImages(images, opts = {}) {
  const list = await Promise.all((images || []).map(async (im) => {
    const buf = Buffer.isBuffer(im.data) ? im.data : Buffer.from(String(im.data || ""), "base64");
    let d; try { d = await route(buf, opts); } catch (e) { d = { path: "image", reason: `error: ${String(e.message || e).slice(0, 80)}`, imageTokens: 0, tokens: 0 }; }
    return { im, buf, d };
  }));
  const content = []; let imageTokens = 0, sentTokens = 0;
  const img = (mediaType, data) => ({ type: "image", source: { type: "base64", media_type: mediaType, data } });
  for (const { im, buf, d } of list) {
    imageTokens += d.imageTokens || 0; sentTokens += d.tokens || 0;
    if (d.path === "image") content.push(img(mediaOf(buf), buf.toString("base64")));
    else {
      content.push({ type: "text", text: `${frame(d, im.name)}\n${d.text}` });
      for (const c of d.crops || []) content.push(img(c.mediaType, c.data));
    }
  }
  const decisions = list.map(({ im, d }) => { const { crops, text, stages, ...rest } = d; return { name: im.name, ...rest, crops: crops ? crops.map((c) => ({ w: c.w, h: c.h, box: c.box })) : undefined }; });
  return { content, decisions, saved: { imageTokens, sentTokens, tokens: Math.max(0, imageTokens - sentTokens) } };
}
