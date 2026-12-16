// SPDX-License-Identifier: AGPL-3.0-only
// Standalone PDF daemon. Only the main process supplies job paths.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { check, open, save, inspect, pages, rect } from './core.mjs';
import { arrange } from './pages.mjs';
import { annotations, find, redact } from './annotations.mjs';
import { template, textLayer, place } from './paint.mjs';
import { compare, importDoc, exportDoc } from './formats.mjs';
import { ocr, rewrite, scan } from './raster.mjs';

async function processPdf(doc, r, output) {
  const sel = pages(r.pages, doc.countPages()).filter((i) =>
    r.subset === 'odd' ? i % 2 === 0 : r.subset === 'even' ? i % 2 !== 0 : true,
  );
  check(sel.length, '没有符合条件的页面');
  switch (r.action) {
    case 'inspect':
      return { data: inspect(doc, r), readonly: true };
    case 'compare':
      return compare(doc, r, sel);
    case 'export':
    case 'notes-export':
      return exportDoc(doc, r, sel, output);
    case 'organize':
    case 'pages-plan':
    case 'pages-split':
    case 'pages-images':
    case 'outline':
      return arrange(doc, r, sel);
    case 'encrypt':
    case 'decrypt':
      return;
    case 'flatten':
      doc.bake(true, true);
      return;
    case 'scan':
      return scan(doc, r, sel);
    case 'ocr':
    case 'ocr-layer':
      return ocr(doc, r, sel);
    case 'compress':
    case 'sharpen':
      return rewrite(doc, r);
    case 'redact-find':
      return { data: find(doc, r, sel), readonly: true };
    case 'redact':
      redact(doc, r, sel);
      return { note: '已应用区域脱敏。请核对导出的文档及附加信息。' };
    case 'normalize-annotations':
    case 'draw':
    case 'markup':
    case 'annotation':
    case 'annot-delete':
    case 'annot-update':
    case 'annot-batch':
      return annotations(doc, r, sel);
    case 'stamp':
    case 'text':
    case 'watermark':
    case 'number':
      if (r.action === 'text') redact(doc, r, sel);
      for (const [j, i] of sel.entries()) {
        const p = doc.loadPage(i);
        textLayer(
          doc,
          p,
          [{ rect: rect(p, r.rect), text: r.action === 'text' ? r.text : template(doc, r, i, j) }],
          r,
        );
      }
      return;
    case 'image':
    case 'page-stamp':
    case 'shape':
    case 'form':
    case 'crop':
      for (const i of sel) {
        const p = doc.loadPage(i);
        place(doc, p, r, rect(p, r.rect));
      }
      return;
    default:
      throw Error('未知的 PDF 操作');
  }
}
async function run({ input, output, request: r }) {
  fs.mkdirSync(output, { recursive: true });
  const doc = r.action === 'import' ? null : open(input, r.password, r.action);
  try {
    const result = (doc ? await processPdf(doc, r, output) : importDoc(input, output)) || {};
    const { data, note, unchanged, readonly, ext = 'pdf' } = result;
    if (unchanged || readonly) return { data, note, unchanged, files: [] };
    const bytes = result.bytes ?? save(doc, r);
    if (r.action === 'compress' && bytes.length >= fs.statSync(input).size)
      return { unchanged: true, note: '原文件已较小，保留原文件。', files: [] };
    const name = 'result.' + ext;
    fs.writeFileSync(path.join(output, name), bytes);
    return { files: [name], data, note };
  } finally {
    doc?.destroy();
  }
}
const reply = (value) => process.stdout.write(JSON.stringify(value) + '\n');
console.log = console.info = console.warn = console.error;
reply({ ready: true });
for await (const line of createInterface({ input: process.stdin })) {
  let id;
  try {
    const message = JSON.parse(line);
    id = message.id;
    const job = JSON.parse(fs.readFileSync(message.job, 'utf8'));
    reply({ id, ok: true, ...(await run(job)) });
  } catch (e) {
    reply({ id, ok: false, error: String(e.message || e).slice(0, 1000) });
  }
}
