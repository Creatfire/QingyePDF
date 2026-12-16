import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const mu = await import(
  pathToFileURL(path.join(process.env.QINGYE_TEST_RESOURCES, 'service/pdf/mupdf/dist/mupdf.js'))
);
const folder = process.argv[2];
const find = (re) =>
  path.join(
    folder,
    fs.readdirSync(folder).find((name) => re.test(name)),
  );
function pages(file) {
  const doc = new mu.PDFDocument(fs.readFileSync(file));
  return Array.from({ length: doc.countPages() }, (_, i) => doc.loadPage(i).toStructuredText().asText());
}
const original = pages('ui/sample-guide-mac.pdf');
original.splice(1, 1);
assert.deepEqual(pages(find(/^青页.*\.pdf$/)), original);
const short = pages(find(/^Markdown.*\.pdf$/));
assert.equal(short.length, 1);
for (const phrase of ['青页测试', '中文正文', '1 / 1']) assert.ok(short[0].includes(phrase), short[0]);
const long = pages(find(/^未命名.*\.pdf$/));
assert.ok(long.length > 1);
const lines = long.flatMap((text, i) => {
  assert.ok(text.includes(i + 1 + ' / ' + long.length), text.slice(-100));
  return Array.from(text.matchAll(/中文正文 Line (\d{3}) END/g), (m) => Number(m[1]));
});
assert.deepEqual(
  lines,
  Array.from({ length: 150 }, (_, i) => i),
);
const pix = new mu.Image(fs.readFileSync(find(/\.png$/))).toPixmap();
assert.equal(pix.getWidth(), 800);
const pixels = pix.getPixels(),
  n = pix.getNumberOfComponents();
const xs = new Set(),
  ys = new Set();
for (let i = 0; i < pixels.length; i += n)
  if (pixels[i] < 195 && (!pix.getAlpha() || pixels[i + n - 1] > 100)) {
    xs.add((i / n) % 800);
    ys.add(Math.floor(i / n / 800));
  }
assert.ok(xs.size > 60 && ys.size > 40);
console.log('Verified page deletion, Chinese, PNG pixels and 150 ordered lines across', long.length, 'pages');
