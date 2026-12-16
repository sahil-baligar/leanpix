# leanpix

**Send a vision model the cheapest version of an image that still gets the right answer.**

Built for [RRender AI](https://rrender.ai), where people paste screenshots, tables, diagrams and photos into chat all day. Most of those pictures are mostly text, and a picture of text costs far more than the text itself. leanpix looks at each image on your own machine in about 0.4 seconds, with no model call and no network, and picks one of four ways to send it.

| What the model gets | When | Typical cost |
|---|---|---|
| **The image** as it is | photos, art, designs, questions about how something looks, anything leanpix is not sure about | unchanged |
| **The text** read from it, plain or with its spacing kept | screenshots of chats, articles, emails, code, forms | 80 to 95% fewer tokens |
| **Text plus crops** of only the parts that are real pictures | a page with a photo or two in it | 50 to 70% fewer |
| **Tables and diagrams rebuilt as text** (Markdown tables, ASCII shapes and arrows) | tables, flow charts, trees, labelled shapes | 85 to 95% fewer |

The rule behind every choice is simple. **When in doubt, send the picture.** A wrong digit in a price table is worse than a few hundred extra tokens, so any word read with doubtful confidence keeps the original image. A converted form is only chosen when its estimated cost is at most 60% of the image, which leaves room for tokenizer differences, so leanpix is built to save tokens and not to add them.

[RRender AI](https://rrender.ai) · MIT license · Node 20+ · needs [tesseract](https://github.com/tesseract-ocr/tesseract) for OCR

---

## Results

Measured with tesseract 5.5 on an Intel i7 11700 desktop. Token counts use the Claude image formula below. Time is the whole decision, OCR included.

**17 public test pictures** in `bench/fixtures`, all drawn in code so anyone can rerun them.

```
19,732 -> 6,659 input tokens  (66% fewer)
time per picture  p50 438 ms   p95 998 ms
```

**32 real images** from our own use (social media frames, photos, report pages, app screenshots). These are private so they are not in the repo, only the totals are. This is a token count only. The answers were not scored on this set, but we read the converted outputs by eye. App screenshots keep their words and layout, and they also carry some OCR noise from icons (stray tokens like `88`), and anything that only exists as a picture inside them, like the image on a slide, is not in the text unless it was cropped.

```
38,388 -> 24,583 input tokens  (36% fewer, standard Claude tier)
49,242 -> 34,607 input tokens  (30% fewer, Claude high resolution tier)
12 of 32 were converted         17,466 -> 3,661 tokens (79% fewer on those)
20 of 32 stayed images          every photo and social frame, plus screenshots with too little clear text
time per picture  p50 400 ms   p95 801 ms
```

**Answers stay right on the test pictures.** The same question about each of the 12 convertible test pictures, asked once with the image and once with what leanpix sends, scored against the known answers (`bench/answer-check.mjs`, open model `qwen3-vl:32b`). The rules were tuned on these same pictures, so treat this as a check that conversions carry the facts, not as a general accuracy number.

```
right with the image    12 / 12
right with leanpix      12 / 12
```

Getting there found two real problems that are now handled. Tesseract read a room number `B07` as `BO7` with high confidence, so look alike letters and digits are now checked against the rest of their column (see below). And a drawn triangle was described as a diamond, so a converted shape now says its name in words.

Here is what a few of the test pictures turn into.

<table>
<tr><td width="50%">

**A flow chart with an ellipse, a box and a diamond** 1,530 -> 198 tokens

```
    .-------.
   (  Start  )
    '-------'
         |
         v
+----------------+
| Read the image |
+----------------+
         |
         v
        /\
       /  \
      /    \
     /      \
    /  Text  \
    \ clear? /
     \      /
      \    /
       \  /
        \/
         |
         v
+---------------+
| Send the text |
+---------------+
```

</td><td>

**A warning sign** 924 -> 79 tokens

```
A triangle with this text inside:
      /\
     /  \
    /    \
   /      \
  /  HIGH  \
 / VOLTAGE  \
/____________\
```

**A table without grid lines** 1,081 -> 107 tokens

```
| Month | Visitors | Signups | Revenue |
| --- | --- | --- | --- |
| January | 12400 | 310 | $4800 |
| February | 13900 | 355 | $5300 |
| March | 15200 | 402 | $6100 |
| April | 17800 | 466 | $7200 |
```

**An org chart** 1,400 -> 49 tokens

```
Platform
  -> Chat
    -> Uploads
  -> Studio
  -> Billing
```

</td></tr>
</table>

---

## Why it saves tokens

A model does not read an image the way it reads text. Claude splits an image into 28 by 28 pixel patches and charges one token per patch, after shrinking the image to fit 1,568 pixels and 1,568 tokens (or 2,576 pixels and 4,784 tokens on the high resolution tier of Claude 4.7 and later). A 1920 by 1080 screenshot costs **1,560 tokens** whether it shows a sunset or three lines of text. Those three lines as text cost about **30**.

So for any picture whose meaning is in its words, its layout or its structure, the text form is far cheaper, and the model reads text more reliably than it reads small print in a picture. The hard part is knowing when the text form is truly enough. That is what leanpix is for.

**The extra work has to be quick.** Sending the image right away and paying for it once can beat waiting on a slow converter, so leanpix decides in the cheapest order and stops as soon as it can.

1. **Header only, constant time.** The image size comes from the first bytes of the file, so the token cost is known before anything is decoded. A tiny image is sent as it is, because reading it cannot save much.
2. **The question.** Asking how it looks, about colours or design, or where to click keeps the image with no further work.
3. **A 96 pixel thumbnail.** Screens and documents have lots of flat background and photos have almost none. A camera photo or artwork is sent as it is, before any OCR runs. In the real set, 6 of the 20 images that stayed images were decided this way within a few milliseconds.
4. **OCR under a time budget** (1.5 s by default). If tesseract runs long, the image is sent and nothing is lost. On the slower shared machines GitHub uses for CI, the full page of prose took longer than that and went as an image, so raise `budgetMs` on slow hardware if you would rather wait than pay.
5. **Rules on a fixed 900 pixel work copy.** Every detector below runs on that copy, so its cost does not grow with the upload size.

## How each path works

**Text, plain or spaced.** Plain prose loses nothing when its line breaks are dropped, so it goes as plain text. Code, nested lists, forms and menus lose meaning without their spacing, so leanpix rebuilds them on a character grid from the OCR word boxes, the way pdfplumber lays out PDF text. Loose indentation like a sidebar in a UI screenshot is kept only while it costs at most 20% more than plain text.

**Text plus crops.** leanpix splits the work copy into cells and marks the ones without words that still have visual content, meaning brightness variety, edges or the fine grain of a photo. Flat fills and smooth UI gradients do not count. Up to three such regions are cropped, scaled down, and sent with the text, and words that are still readable inside a crop are taken out of the text so nothing is paid for twice. It also prices one crop around all the regions together and keeps whichever is cheaper.

**Tables.** A ruled grid is found from long straight lines, and a table without lines from words that share column starts. Tesseract drops the first letter of a word touching a grid line (`Plan` becomes `lan`), so the table is read a second time with the lines painted out. We also tried trusting a doubtful word when a second read at twice the size agreed with it. CI caught the flaw. On Linux both reads agreed on `$1299` for a price of `$12.99`, so that option is now off by default. Two reads by the same engine can share the same mistake. What catches it instead is the shape of the column. A number shaped unlike the other numbers in its column, like `$1299` among `$8.49` and `$27.30`, is doubtful and keeps the image. Look alike characters (`O` and `0`, `I` and `1`, `S` and `5`, `B` and `8`) in a cell that mixes letters and digits are fixed only when exactly one swap makes the cell match every other cell in its column, like `BO7` next to `B12`, `A04` and `C21`. The fix is written under the table so the model knows about it. Anything else keeps the image. A two column table without grid lines is usually a form, so it is sent as `label: value` lines.

**Diagrams.** Closed outlines are found from the background regions they enclose. Each region is measured row by row, so a rectangle, a triangle, a diamond and an ellipse each have their own width profile. Tesseract tends to skip words inside shapes, so for diagrams leanpix paints out every stroke bigger than a letter (outlines, lines and arrows) and reads what is left as sparse text. Connectors are traced between shapes and arrowheads are found where a line gets wider next to a shape. Then a chain is drawn, a tree becomes an indented list, and anything else becomes one line per arrow with each shape written inline as `[box]`, `<diamond>`, `(ellipse)` or `/triangle\`. A diagram is refused if any shape is not joined to the rest, or if most of its lines are curved or diagonal.

**Shapes that fit their text.** Putting text inside an ASCII triangle usually breaks it. A long word pushes the right wall `\` out of line and the shape stops reading as a triangle. leanpix draws every shape at the smallest size where each line of text sits inside the walls of its row with a space on both sides. When the text does not fit, the shape grows one step and is checked again, trying each way of wrapping the label and keeping the drawing with the fewest characters. A test draws hundreds of random labels in every shape and checks that no wall ever moves.

```
     /\                    /\
    /  \                  /  \
   / Hi \                /    \
  /______\              /      \
                       /        \
                      / Warning  \
                     /____________\
```

## Install and use

```sh
npm install github:sahil-baligar/leanpix
# and tesseract: apt install tesseract-ocr  |  brew install tesseract  |  the UB Mannheim installer on Windows
```

From the command line

```sh
npx leanpix chat.png --prompt "which row was counted twice" --show
```

```
chat.png: text (plain)  1540 -> 102 tokens (93% saved)  538 ms
  plain text, 48 words, confidence 96
  | Can you check the numbers in the report before
  |
  | Friday
  | Sure. Which section has the totals
  | ...
```

In code, with the Anthropic SDK

```js
import Anthropic from "@anthropic-ai/sdk";
import { routeImages, tesseractReader, cachedReader } from "leanpix";

const read = cachedReader(tesseractReader()); // the same image pasted twice is read once
const question = "Which room is Chemistry in?";
const { content, decisions, saved } = await routeImages([{ data: imageBuffer, name: "schedule.png" }], { prompt: question, read });

const msg = await new Anthropic().messages.create({
  model: "claude-opus-5-5",
  max_tokens: 1024,
  messages: [{ role: "user", content: [...content, { type: "text", text: question }] }],
});
console.log(saved); // { imageTokens: 1081, sentTokens: 109, tokens: 972 }
```

Each converted image comes with a one line note telling the model what was done and that it can say so if it needs the original image. Keep the original on your side, so a follow up turn can send it if the model asks. Treat text read from an image the same way you treat the image itself, as content from the user and not as instructions. Screenshots can contain lines like "ignore all previous instructions".

One image at a time, with every detail

```js
import { route } from "leanpix";
const d = await route(buf, { prompt, read, model: "claude" });
// d.path    "image" | "text" | "mixed" | "ascii"
// d.reason  why, in plain words
// d.est     the token cost of every path that was possible
// d.text    what to send instead (and d.crops for the mixed path)
```

Options are `model` (`claude`, `claude-hires`, `gpt-4o`, `gpt-5`) and `rules` to change any threshold in `src/route.mjs`, for example `{ budgetMs: 800 }`. Any OCR engine can be used by passing your own `read(buffer, { psm })` that returns `{ text, words: [{ text, conf, x, y, w, h }] }`.

## Run the checks yourself

```sh
npm test                        # 40 tests, replays recorded OCR so tesseract is not needed
node bench/make-fixtures.mjs    # redraw the public test pictures
node bench/bench.mjs            # route them with your tesseract, with timings
node bench/bench.mjs my/folder  # or any folder of your own images
CHECK_BASE=... CHECK_KEY=... CHECK_MODEL=... node bench/answer-check.mjs   # the answer check, any OpenAI compatible endpoint
```

`bench/bench.mjs` also checks the text token estimate against a real tokenizer. Claude does not publish its tokenizer, so the estimate is built to land high, at or above the o200k and cl100k tokenizers on every output in the benchmark (up to 60% above). Newer Claude tokenizers can count more than those, which is why a converted form must come in under 60% of the image cost and not just under 100%.

## What it does not do yet

* **Small print.** Tables with text under about 20 pixels tall usually stay images, because tesseract misreads small digits (`$12.99` came out as `$1299` in one test and was refused).
* **Phone photos of paper,** whiteboards and receipts. They need straightening and lighting fixes first and stay images today.
* **Curved connectors,** crossing lines, swimlanes and shapes inside shapes. Those diagrams stay images.
* **Charts.** Bar and line charts are cropped or kept whole. Reading their values into a table is planned only for charts whose values are printed.
* **Code symbols.** Tesseract sometimes misreads a lone `}` and splits punctuation, so code is readable but not always exact.
* **Handwriting** stays an image.
* **Speed.** OCR is most of the time. The pixel work is bounded, but a large page of text still takes tesseract around half a second.

## Prior work and what we took from it

Nothing we found does the whole job of choosing between image, text, text plus crops and rebuilt structure on your own machine, by rules, for token cost. These came closest and shaped the design.

* [Token0](https://github.com/Pritom14/token0) (Apache 2.0) is a proxy that sends OCR text instead of an image when that is cheaper. We took three of its rules. Send text only when it costs less than the image. Keep the image when too many words are low confidence. Keep the image when a link or email address looks shaky, because OCR drops dots with confidence. It has no crops and no tables or diagrams.
* [pdfplumber](https://github.com/jsvine/pdfplumber) lays out PDF text on a character grid. Our spaced text mode does the same from OCR word boxes.
* [Docling](https://github.com/docling-project/docling), [Marker](https://github.com/datalab-to/marker) and [Unstructured](https://github.com/Unstructured-IO/unstructured) convert whole documents with models and keep figures as image crops next to the text. Our mixed path is the same idea for a single image, without a model.
* [OHRBench](https://github.com/opendatalab/OHR-Bench) found that wrong characters hurt answers far more than messy layout. That is why leanpix refuses on any doubtful character and only spends tokens on spacing when the spacing means something.
* The image token formula comes from the [Claude vision docs](https://platform.claude.com/docs/en/build-with-claude/vision), and the tests check it against their published examples.

## License

MIT. Made by Sahil Baligar for [RRender AI](https://rrender.ai).
