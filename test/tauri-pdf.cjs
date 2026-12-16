'use strict';
const { test, after } = require('node:test');
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const root = process.cwd();
const { runOffline, shutdownOffline } = require(process.env.QINGYE_TEST_RESOURCES + '/service/offline.cjs');
const { samplePdf } = require(root + '/core.cjs');
const { readZip } = require(root + '/pandoc-markdown.cjs');
const resources = process.env.QINGYE_TEST_RESOURCES;
assert.ok(
  resources && fs.existsSync(path.join(resources, 'service/pdf/worker.mjs')),
  'Build the Tauri app first',
);
const source = samplePdf('Qingye SECRET');
const asset = { name: 'icon.png', bytes: fs.readFileSync(root + '/ui/icon.png') };
const run = (request, bytes = source, extra = {}) =>
  runOffline({ packaged: true, resources, bytes, request, ...extra });
const pdf = async (...args) => {
  const out = await run(...args);
  assert.equal(out.files?.[0]?.bytes?.slice(0, 5).toString(), '%PDF-', JSON.stringify(out.note));
  return out.files[0].bytes;
};
const inspect = async (bytes, page = 1) =>
  (await run({ action: 'inspect', page, annotations: true, imageRects: 'all' }, bytes)).data;
const extract = async (bytes) =>
  (await run({ action: 'export', format: 'txt' }, bytes)).files[0].bytes.toString();
after(shutdownOffline);
test('page plan, join, copy, split, bookmarks, deletion', async () => {
  const other = samplePdf('OTHER SOURCE');
  const mixed = await pdf(
    {
      action: 'pages-plan',
      plan: [{ src: 1, page: 0 }, { blank: true, like: 0 }, { page: 0, rotate: 90 }, { page: 0 }],
    },
    source,
    { inputs: [other] },
  );
  const summary = await inspect(mixed);
  assert.equal(summary.pages, 4);
  assert.match(await extract(mixed), /OTHER SOURCE/);
  assert.ok(summary.notes.length);
  const changed = await pdf(
    {
      action: 'outline',
      toc: [
        [1, '章节', 1],
        [2, '小节', 2],
      ],
    },
    mixed,
  );
  assert.deepEqual((await inspect(changed)).toc, [
    [1, '章节', 1],
    [2, '小节', 2],
  ]);
  const parts = readZip(
    (await run({ action: 'pages-split', groups: [[0], [1, 2]], names: ['same', 'same'] }, changed)).files[0]
      .bytes,
  );
  assert.equal(parts.length, 2);
  assert.notEqual(parts[0].name, parts[1].name);
  assert.equal((await inspect(parts[1].data)).pages, 2);
  for (const [mode, count] of [
    ['extract', 1],
    ['blank', 3],
    ['rotate', 2],
    ['reorder', 3],
    ['merge', 4],
    ['delete', 1],
  ]) {
    const out = await pdf({ action: 'organize', mode, pages: mode === 'reorder' ? '2,1,2' : '1' }, source, {
      inputs: mode === 'merge' ? [other] : [],
    });
    assert.equal((await inspect(out)).pages, count, mode);
  }
});
test('annotations and tags', async () => {
  let data = source;
  for (const shape of ['rect', 'line', 'arrow', 'ellipse', 'cloud', 'note'])
    data = await pdf(
      {
        action: 'draw',
        shape,
        text: '批注',
        points: [
          [0.2, 0.3],
          [0.5, 0.6],
        ],
        author: 'Test',
      },
      data,
    );
  data = await pdf({ action: 'annotation', annotation: 'highlight', pages: '2' }, data);
  data = await pdf(
    { action: 'markup', annotation: 'underline', marks: [{ page: 2, rects: [[0.2, 0.2, 0.6, 0.3]] }] },
    data,
  );
  const item = async () => (await inspect(data)).notes.find((x) => x.type === 'Square');
  assert.ok(await item());
  data = await pdf(
    {
      action: 'annot-update',
      ...(await item()),
      rect: [0.15, 0.22, 0.3, 0.4],
      text: '修改',
      color: '#123456',
    },
    data,
  );
  assert.equal((await item()).text, '修改');
  data = await pdf({ action: 'annot-batch', items: [await item()], addTags: ['测试'] }, data);
  assert.deepEqual((await item()).tags, ['测试']);
  data = await pdf({ action: 'annot-delete', items: [await item()] }, data);
  assert.ok(!(await inspect(data)).notes.some((n) => n.text === '修改'));
  const flat = await pdf({ action: 'flatten' }, data);
  assert.equal((await inspect(flat)).notes.length, 0);
  assert.equal((await run({ action: 'normalize-annotations' })).unchanged, true);
  const notes = (await run({ action: 'notes-export', notes: (await inspect(data)).notes })).files[0];
  assert.ok(readZip(notes.bytes).some((x) => x.name === 'word/document.xml'));
});
test('watermark, text, stamp, numbering, forms, shapes, crop and redaction', async () => {
  for (const action of ['watermark', 'stamp', 'number']) {
    const bytes = await pdf({ action, text: '中文{page}/{total}', subset: 'odd' });
    assert.match(await extract(bytes), /中文1\/2/);
  }
  for (const action of ['form', 'shape', 'crop'])
    assert.equal((await inspect(await pdf({ action }))).pages, 2);
  const hit = (await run({ action: 'redact-find', terms: ['SECRET'] })).data.hits;
  assert.equal(hit.length, 1);
  const black = await pdf({ action: 'redact', marks: hit });
  assert.doesNotMatch(await extract(black), /SECRET/);
  const changed = await pdf({ action: 'text', pages: '1', rect: [0.05, 0.05, 0.95, 0.15], text: 'REPLACED' });
  assert.match(await extract(changed), /REPLACED/);
  assert.doesNotMatch(await extract(changed), /SECRET/);
  await assert.rejects(run({ action: 'redact', marks: [] }));
  const pageStamp = await pdf({ action: 'page-stamp', pages: '1' }, source, { inputs: [source] });
  assert.ok((await inspect(pageStamp)).images.length);
});
test('copy editable form fields and normalize a Chinese FreeText appearance', async () => {
  const mu = await import(
    require('node:url').pathToFileURL(path.join(resources, 'service/pdf/mupdf/dist/mupdf.js'))
  );
  const filled = await pdf({ action: 'form', pages: '1', fieldType: 'checkbox' });
  const copied = new mu.PDFDocument(
    await pdf({ action: 'pages-plan', plan: [{ page: 0 }, { page: 0 }] }, filled),
  );
  assert.equal(copied.getTrailer().get('Root', 'AcroForm', 'Fields').length, 2);
  for (let i = 0; i < 2; i++) assert.equal(copied.loadPage(i).getWidgets().length, 1);
  const d = new mu.PDFDocument(source),
    p = d.loadPage(0);
  const a = p.createAnnotation('FreeText');
  a.setRect([100, 100, 250, 150]);
  a.setDefaultAppearance('Helv', 12, [0, 0, 0]);
  a.setContents('中文批注');
  a.update();
  const normalized = await pdf(
    { action: 'normalize-annotations' },
    Buffer.from(d.saveToBuffer().asUint8Array()),
  );
  assert.ok((await inspect(normalized)).notes.some((n) => n.text === '中文批注'));
});
test('image processing and non-searchable OCR input', async () => {
  const stamped = await pdf({ action: 'image', pages: '1' }, source, { assets: [asset] });
  const images = await run({ action: 'pages-images' }, stamped);
  assert.ok(readZip(images.files[0].bytes).length);
  const scan = await pdf({ action: 'scan', gray: true, clean: true, deskew: true, pages: '1' });
  assert.doesNotMatch(await extract(scan), /SECRET/);
  const ocr = await pdf({ action: 'ocr-layer', pages: '1' }, scan);
  assert.match((await extract(ocr)).toUpperCase(), /SECRET/);
  const sharp = await pdf({ action: 'sharpen' }, scan);
  assert.ok((await inspect(sharp)).images.length);
  const compact = await run({ action: 'compress', profile: 'small' }, sharp);
  assert.ok(compact.unchanged || compact.files[0].bytes.length < sharp.length);
});
test('export SVG and CSV, DOCX and PPTX media', async () => {
  for (const format of ['svg', 'csv', 'pptx', 'docx']) {
    const bytes = (await run({ action: 'export', format })).files[0].bytes;
    if (format === 'svg') assert.match(readZip(bytes)[0].data.toString(), /<svg/);
    if (format === 'csv') assert.match(bytes.toString(), /SECRET/);
    if (format === 'pptx')
      assert.ok(readZip(bytes).some((e) => e.name.startsWith('ppt/media/') && e.data.length > 500));
    if (format === 'pptx')
      assert.equal(readZip(bytes).filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name)).length, 2);
    if (format === 'docx')
      assert.match(
        readZip(bytes)
          .find((e) => e.name === 'word/document.xml')
          .data.toString(),
        /SECRET/,
      );
  }
});
