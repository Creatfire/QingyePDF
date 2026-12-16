import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mu, num, check, progress, open, save, text, pix, bitmap, images, structured } from './core.mjs';
import { zip, blank } from './pages.mjs';
import { insertImage, decodeImage } from './paint.mjs';
import { makeZip } from '../ui/markdown/zip.mjs';
const esc = (s) =>
  String(s)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
function convert(input, output, ext) {
  let executable = path.join(path.dirname(process.execPath), 'qingye-convert');
  if (!fs.existsSync(executable) && !process.env.QY_DESKTOP)
    executable = path.resolve('rust/qingye-convert/target/release/qingye-convert');
  const dest = path.join(output, 'result.' + ext);
  execFileSync(executable, [input, dest], { timeout: 120000, stdio: ['ignore', 'ignore', 'pipe'] });
  return { ext, bytes: fs.readFileSync(dest) };
}
function svg(page) {
  const buf = new mu.Buffer(),
    writer = new mu.DocumentWriter(buf, 'svg', ''),
    device = writer.beginPage(page.getBounds());
  page.run(device, mu.Matrix.identity);
  writer.endPage();
  writer.close();
  const data = Buffer.from(buf.asUint8Array());
  buf.destroy();
  return data;
}
function rows(p) {
  const lines = structured(p)
    .flatMap((b) => b.lines || [])
    .sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x);
  const rows = [];
  for (const line of lines) {
    let row = rows.at(-1);
    if (!row || Math.abs(row[0].bbox.y - line.bbox.y) > Math.max(2, line.bbox.h * 0.3)) {
      row = [];
      rows.push(row);
    }
    row.push(line);
  }
  return rows.map((row) =>
    row
      .sort((a, b) => a.bbox.x - b.bbox.x)
      .map((l) => l.text)
      .flatMap((s) => s.split(/\t| {3,}/))
      .map((s) => (/^\s*[=+@-]/.test(s) ? "'" + s : s)),
  );
}
async function spreadsheet(doc, sel, ext) {
  const sheets = sel.map((i) => rows(doc.loadPage(i)));
  if (ext === 'csv')
    return {
      ext,
      bytes:
        '\ufeff' +
        sheets
          .flat()
          .map((row) => row.map((s) => '"' + s.replaceAll('"', '""') + '"').join(','))
          .join('\r\n'),
    };
  const ns = 'http://schemas.openxmlformats.org/',
    rel = ns + 'officeDocument/2006/relationships',
    pkg = ns + 'package/2006/relationships',
    sheet = ns + 'spreadsheetml/2006/main',
    mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const entries = [];
  const put = (name, data) => entries.push({ name, data: '<?xml version="1.0" encoding="UTF-8"?>' + data });
  put(
    '[Content_Types].xml',
    '<Types xmlns="' +
      ns +
      'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="' +
      mime +
      'sheet.main+xml"/>' +
      sel
        .map(
          (_, i) =>
            '<Override PartName="/xl/worksheets/sheet' +
            (i + 1) +
            '.xml" ContentType="' +
            mime +
            'worksheet+xml"/>',
        )
        .join('') +
      '</Types>',
  );
  put(
    '_rels/.rels',
    '<Relationships xmlns="' +
      pkg +
      '"><Relationship Id="rId1" Type="' +
      rel +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  );
  put(
    'xl/workbook.xml',
    '<workbook xmlns="' +
      sheet +
      '" xmlns:r="' +
      rel +
      '"><sheets>' +
      sel
        .map(
          (_, i) =>
            '<sheet name="Page ' + (i + 1) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>',
        )
        .join('') +
      '</sheets></workbook>',
  );
  put(
    'xl/_rels/workbook.xml.rels',
    '<Relationships xmlns="' +
      pkg +
      '">' +
      sel
        .map(
          (_, i) =>
            '<Relationship Id="rId' +
            (i + 1) +
            '" Type="' +
            rel +
            '/worksheet" Target="worksheets/sheet' +
            (i + 1) +
            '.xml"/>',
        )
        .join('') +
      '</Relationships>',
  );
  for (const [i, lines] of sheets.entries())
    put(
      'xl/worksheets/sheet' + (i + 1) + '.xml',
      '<worksheet xmlns="' +
        sheet +
        '"><sheetData>' +
        lines
          .map(
            (cells, j) =>
              '<row r="' +
              (j + 1) +
              '">' +
              cells
                .map((s) => '<c t="inlineStr"><is><t xml:space="preserve">' + esc(s) + '</t></is></c>')
                .join('') +
              '</row>',
          )
          .join('') +
        '</sheetData></worksheet>',
    );
  return { ext, bytes: await makeZip(entries), note: '按文字位置划分行列，请核对表格。' };
}
const literal = (t) => String(t).replace(/[\\<>*#~[\]_|!]/g, '\\$&');
export async function exportDoc(doc, r, sel, output) {
  const ext = r.action === 'notes-export' ? 'docx' : r.format || 'png',
    dpi = num(r.dpi, 36, 300, 144);
  if (['png', 'jpg', 'svg'].includes(ext)) {
    return zip(
      sel.map((i, j) => {
        progress(j, sel.length, '导出页面');
        const p = doc.loadPage(i);
        return {
          name: 'page-' + String(i + 1).padStart(5, '0') + '.' + ext,
          data: ext === 'svg' ? svg(p) : bitmap(p, dpi, ext),
        };
      }),
    );
  }
  if (['xlsx', 'csv'].includes(ext)) return spreadsheet(doc, sel, ext);
  if (['txt', 'html'].includes(ext)) {
    const list = sel.map((i) => text(doc.loadPage(i)));
    return {
      ext,
      bytes:
        ext === 'txt'
          ? list.join('\n\f\n')
          : '<!doctype html><meta charset="utf-8"><title>PDF 导出</title>' +
            list.map((s) => '<pre>' + esc(s) + '</pre>').join('<hr>'),
    };
  }
  check(['docx', 'pptx'].includes(ext), '未知导出格式');
  const parts = [];
  if (r.action === 'notes-export') {
    parts.push('# PDF 批注摘录');
    for (const a of r.notes || [])
      parts.push(
        '## 第 ' + Number(a.page) + ' 页 · ' + literal(a.type),
        literal(a.excerpt || ''),
        literal(a.text || ''),
        literal(a.color || ''),
      );
  } else
    for (const [j, i] of sel.entries()) {
      progress(j, sel.length, '导出文档');
      const p = doc.loadPage(i);
      if (ext === 'pptx') {
        const file = 'slide' + j + '.png';
        fs.writeFileSync(path.join(output, file), bitmap(p, dpi));
        parts.push('## 第 ' + (i + 1) + ' 页\n\n![](' + file + ')');
      } else {
        parts.push(literal(text(p)));
        for (const { image } of images(p)) {
          if (image.getWidth() * image.getHeight() > 4e7) continue;
          const file = 'picture' + parts.length + '.png',
            img = image.toPixmap();
          fs.writeFileSync(path.join(output, file), img.asPNG());
          img.destroy();
          parts.push('![](' + file + ')');
        }
      }
    }
  const input = path.join(output, 'content.md');
  fs.writeFileSync(input, parts.join('\n\n'));
  return convert(input, output, ext);
}
export function importDoc(input, output) {
  const ext = path.extname(input).slice(1).toLowerCase();
  if (!['xps', 'cbz', 'svg', 'png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff', 'webp'].includes(ext))
    return convert(input, output, 'pdf');
  const doc = new mu.PDFDocument(),
    data = fs.readFileSync(input);
  const insert = (img) => {
    check(img.getWidth() * img.getHeight() <= 4e7, '图像像素过大');
    const b = [0, 0, img.getWidth() * 0.75, img.getHeight() * 0.75];
    blank(doc, -1, b);
    insertImage(doc, doc.loadPage(doc.countPages() - 1), img, b);
  };
  if (['xps', 'cbz', 'svg', 'tif', 'tiff'].includes(ext)) {
    const source = mu.Document.openDocument(data, ext);
    for (let i = 0; i < source.countPages(); i++) insert(new mu.Image(bitmap(source.loadPage(i), 96)));
    source.destroy();
  } else insert(decodeImage(data));
  const bytes = save(doc);
  doc.destroy();
  return { bytes };
}
export function compare(doc, r, sel) {
  check(r.inputs.length === 1, '请选择另一个 PDF');
  const other = open(r.inputs[0], r.password, 'compare'),
    out = [
      '<!doctype html><meta charset="utf-8"><title>文档比较</title><style>img,pre{width:32%;display:inline-block;vertical-align:top;white-space:pre-wrap}</style>',
    ];
  try {
    const offset = num(r.offset, -100000, 100000, 0);
    if (!r.pages)
      sel = Array.from({ length: Math.max(doc.countPages(), other.countPages() - offset) }, (_, i) => i);
    for (const i of sel) {
      const j = i + offset,
        a = i < doc.countPages() ? doc.loadPage(i) : null,
        b = j >= 0 && j < other.countPages() ? other.loadPage(j) : null;
      out.push('<h2>第 ' + (i + 1) + ' 页 / 第 ' + (j + 1) + ' 页</h2>');
      if (!r.visual || !a || !b) {
        for (const p of [a, b]) out.push('<pre>' + (p ? esc(text(p)) : '无对应页') + '</pre>');
        continue;
      }
      const x = pix(a, 96),
        y = pix(b, 96),
        z = pix(a, 96);
      const left = x.getPixels(),
        right = y.getPixels(),
        diff = z.getPixels();
      let count = 0;
      for (let k = 0; k < left.length; k += 3) {
        const col = (k / 3) % x.getWidth(),
          row = Math.floor(k / 3 / x.getWidth()),
          q = (row * y.getWidth() + col) * 3;
        if (
          col >= y.getWidth() ||
          row >= y.getHeight() ||
          [0, 1, 2].some((c) => Math.abs(left[k + c] - right[q + c]) > 20)
        ) {
          diff[k] = 255;
          diff[k + 1] = diff[k + 2] = 0;
          count++;
        }
      }
      out.push('<p>差异像素 ' + count + '</p>');
      for (const image of [x, y, z]) {
        out.push('<img src="data:image/png;base64,' + Buffer.from(image.asPNG()).toString('base64') + '">');
        image.destroy();
      }
    }
    return { ext: 'html', bytes: out.join('') };
  } finally {
    other.destroy();
  }
}
