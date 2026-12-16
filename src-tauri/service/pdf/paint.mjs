import { mu, check, metadata, num, pdfRect, open, idx, bitmap, structured, box } from './core.mjs';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
export function decodeImage(input) {
  if (input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP') {
    input = execFileSync(fileURLToPath(new URL('../../native', import.meta.url)), ['decode-image'], {
      input,
      timeout: 30000,
      maxBuffer: 180 << 20,
    });
  }
  return new mu.Image(input);
}
export function color(v = '#b91c1c') {
  check(/^#[\da-f]{6}$/i.test(v), '无效颜色');
  return v
    .slice(1)
    .match(/../g)
    .map((b) => parseInt(b, 16) / 255);
}
export function union(rects) {
  return rects.reduce((a, b) => [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ]);
}
function dictionary(doc, obj) {
  const copy = doc.newDictionary();
  if (obj.isDictionary()) obj.forEach((v, k) => copy.put(k, v));
  return copy;
}
function floats(values) {
  return values.map((x) => num(x, -1e8, 1e8).toFixed(5)).join(' ');
}
// Use an isolated form XObject so existing resources and drawing state are unaffected.
export function paint(doc, p, commands, resources = {}) {
  const obj = p.getObject(),
    res = dictionary(doc, obj.getInheritable('Resources')),
    xs = dictionary(doc, res.get('XObject'));
  const form = doc.addStream(commands, {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: p.getBounds(),
    Resources: resources,
  });
  const name = 'QY' + form.asIndirect();
  xs.put(name, form);
  res.put('XObject', xs);
  obj.put('Resources', res);
  const items = doc.newArray(),
    contents = obj.get('Contents');
  items.push(doc.addStream('q\n', {}));
  if (contents.isArray()) contents.forEach((v) => items.push(v));
  else if (contents.isStream()) items.push(contents);
  items.push(
    doc.addStream('\nQ q ' + floats(mu.Matrix.invert(p.getTransform())) + ' cm /' + name + ' Do Q\n', {}),
  );
  obj.put('Contents', items);
}
export function insertImage(doc, p, image, b, keep = true) {
  let [x, y, x1, y1] = b,
    w = x1 - x,
    h = y1 - y;
  if (keep) {
    const scale = Math.min(w / image.getWidth(), h / image.getHeight()),
      nw = image.getWidth() * scale,
      nh = image.getHeight() * scale;
    x += (w - nw) / 2;
    y += (h - nh) / 2;
    w = nw;
    h = nh;
  }
  paint(doc, p, floats([w, 0, 0, -h, x, y + h]) + ' cm /Art Do', { XObject: { Art: doc.addImage(image) } });
}
export function textLayer(doc, p, lines, r = {}, invisible = false) {
  const opacity = num(r.opacity, 0.05, 1, 1),
    ink = color(r.color),
    font = doc.addCJKFont(new mu.Font('zh-Hans'), 'zh-Hans');
  let body = '/Opacity gs ' + floats(ink) + ' rg ' + floats(ink) + ' RG\n';
  for (const {
    text,
    rect: [x, y, x1, y1],
  } of lines) {
    const parts = String(text).split(/\r?\n/);
    const w = x1 - x,
      h = y1 - y;
    if (!text || w <= 0 || h <= 0) continue;
    if (r.action === 'stamp') body += floats([x, y, w, h]) + ' re S\n';
    const inset = r.action === 'stamp' ? Math.min(5, h / 6, w / 6) : 0;
    const size = Math.min(invisible ? h : num(r.size, 6, 100, 18), (h - 2 * inset) / parts.length);
    for (const [i, line] of parts.entries()) {
      if (!line) continue;
      const hex = Buffer.from(line, 'utf16le').swap16().toString('hex');
      const sx = Math.min(invisible ? 2 : 1, (w - 2 * inset) / (line.length * size));
      body +=
        'BT /CJK ' +
        size.toFixed(4) +
        ' Tf ' +
        (invisible ? '3' : '0') +
        ' Tr ' +
        floats([sx, 0, 0, -1, x + inset, y + inset + size * (i + 0.86)]) +
        ' Tm <' +
        hex +
        '> Tj ET\n';
    }
  }
  paint(doc, p, body, { Font: { CJK: font }, ExtGState: { Opacity: { ca: opacity, CA: opacity } } });
}
export function template(doc, r, i, ordinal) {
  const now = new Date(),
    values = {
      ...metadata(doc),
      page: i + 1,
      total: doc.countPages(),
      file: r.fileName || '',
      date: now.toLocaleDateString('sv-SE'),
      time: now.toTimeString().slice(0, 5),
      bates:
        (r.batesPrefix || '') +
        String(num(r.batesStart, 0, 1e12, 1) + ordinal).padStart(num(r.batesDigits, 1, 12, 6), '0') +
        (r.batesSuffix || ''),
    };
  return String(r.text ?? '')
    .slice(0, 10000)
    .replace(/\{(page|total|file|date|time|title|author|subject|bates)\}/g, (_, k) =>
      String(values[k] || ''),
    );
}
export function place(doc, p, r, b) {
  if (r.action === 'crop') {
    const obj = p.getObject();
    if (r.cropMode === 'reset') {
      obj.put('CropBox', obj.getInheritable('MediaBox'));
      return;
    }
    if (r.cropMode === 'auto') {
      const blocks = structured(p).map((o) => box(o.bbox));
      if (!blocks.length) return;
      const m = num(r.margin, 0, 144, 12),
        bounds = p.getBounds();
      b = union(blocks).map((x, i) => (i < 2 ? Math.max(0, x - m) : Math.min(x + m, bounds[i])));
    }
    obj.put('CropBox', pdfRect(p, b));
    return;
  }
  if (r.action === 'image') {
    check(r.asset, '请选择图片');
    return insertImage(doc, p, decodeImage(fs.readFileSync(r.asset)), b, r.keepRatio !== false);
  }
  if (r.action === 'page-stamp') {
    check(r.inputs.length === 1);
    const src = open(r.inputs[0], r.password, 'merge');
    try {
      insertImage(
        doc,
        p,
        new mu.Image(bitmap(src.loadPage(idx((r.stampPage || 1) - 1, src.countPages())), 180)),
        b,
      );
    } finally {
      src.destroy();
    }
    return;
  }
  if (r.action === 'form') {
    const root = doc.getTrailer().get('Root');
    if (root.get('AcroForm').isNull())
      root.put('AcroForm', {
        Fields: [],
        DA: doc.newString('/Helv 12 Tf 0 g'),
        DR: { Font: { Helv: doc.addSimpleFont(new mu.Font('Helvetica')) } },
      });
    const acro = root.get('AcroForm'),
      page = p.getObject(),
      toggle = r.fieldType === 'checkbox';
    const ref = doc.addObject({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: toggle ? 'Btn' : 'Tx',
      T: doc.newString(String(r.text || 'field') + '_' + doc.countObjects()),
      Rect: pdfRect(p, b),
      P: page,
      F: 4,
      MK: { BC: [0, 0, 0] },
      BS: { W: 1 },
      V: toggle ? 'Off' : doc.newString(''),
    });
    if (toggle) {
      ref.put('AS', 'Off');
      const ap = (s) =>
        doc.addStream('0 0 10 10 re S ' + s, {
          Type: 'XObject',
          Subtype: 'Form',
          BBox: [0, 0, 10, 10],
          Resources: {},
        });
      ref.put('AP', { N: { Off: ap(''), Yes: ap('1 5 m 4 1 l 9 9 l S') } });
    }
    if (page.get('Annots').isNull()) page.put('Annots', []);
    page.get('Annots').push(ref);
    acro.get('Fields').push(ref);
    acro.put('NeedAppearances', true);
    return;
  }
  const [x, y, x1, y1] = b,
    w = x1 - x,
    h = y1 - y,
    ink = floats(color(r.color));
  let path = floats([x, y, w, h]) + ' re';
  if (r.shape === 'line') path = floats([x, y]) + ' m ' + floats([x1, y1]) + ' l';
  if (r.shape === 'ellipse')
    path =
      floats([w / 2, 0, 0, h / 2, x + w / 2, y + h / 2]) +
      ' cm 1 0 m 1 .5523 .5523 1 0 1 c -.5523 1 -1 .5523 -1 0 c -1 -.5523 -.5523 -1 0 -1 c .5523 -1 1 -.5523 1 0 c ' +
      (4 / w).toFixed(5) +
      ' w';
  paint(doc, p, ink + ' RG ' + ink + ' rg /A gs 2 w ' + path + (r.fill ? ' B' : ' S'), {
    ExtGState: { A: { ca: 0.2 } },
  });
}
