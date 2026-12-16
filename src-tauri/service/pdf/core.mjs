// SPDX-License-Identifier: AGPL-3.0-only
import * as mu from './mupdf/dist/mupdf.js';
import fs from 'node:fs';
export { mu };
export function check(ok, msg = '无效的文档参数') {
  if (!ok) throw Error(msg);
}
export function num(v, min, max, fallback) {
  let n = Number(v == null || v === '' ? fallback : v);
  check(Number.isFinite(n) && n >= min && n <= max, '数值超出范围 ' + min + '–' + max);
  return n;
}
export function idx(v, count) {
  let n = num(v, 0, count - 1);
  check(Number.isInteger(n), '无效页码');
  return n;
}
export function pages(spec, count) {
  if (!spec || /^(all|全部|\*)$/i.test(String(spec).trim()))
    return Array.from({ length: count }, (_, i) => i);
  const list = [];
  for (const token of String(spec).split(/[,，]/)) {
    const m = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(token);
    check(m, '页码格式为 1-3,5,8');
    const first = idx(Number(m[1]) - 1, count),
      last = idx(Number(m[2] || m[1]) - 1, count);
    check(list.length + Math.abs(last - first) + 1 <= 20000, '页码过多');
    for (let i = first; ; i += last > first ? 1 : -1) {
      list.push(i);
      if (i === last) break;
    }
  }
  return list;
}
export function progress(done, total, label) {
  if (globalThis.qyPdfProgress) return globalThis.qyPdfProgress({ done, total, label });
  console.error('QINGYE_PROGRESS ' + JSON.stringify({ done, total, label }));
}
export function open(file, password = '', action = 'inspect') {
  const doc = new mu.PDFDocument(fs.readFileSync(file));
  const encrypted = !doc.getTrailer().get('Encrypt').isNull();
  const needsPassword = doc.needsPassword();
  const auth = encrypted ? doc.authenticatePassword(password || '') : 4;
  check(!needsPassword || auth, 'PDF 密码错误或尚未输入密码。');
  check(doc.countPages() > 0, 'PDF 没有页面');
  doc.encrypted = encrypted;
  doc.owner = !!(auth & 4);
  doc.readable = doc.owner || doc.hasPermission('copy');
  if (!doc.owner) {
    if (action === 'decrypt') throw Error('移除权限限制需要该 PDF 的管理密码。');
    if (
      ['export', 'notes-export', 'compare', 'ocr', 'ocr-layer', 'scan', 'merge', 'redact-find'].includes(
        action,
      )
    )
      check(doc.readable, '该 PDF 不允许复制，请输入管理密码。');
    if (action === 'normalize-annotations') check(doc.hasPermission('annotate'), '请先输入管理密码。');
    else if (!['inspect', 'export', 'notes-export', 'compare', 'merge'].includes(action))
      check(doc.hasPermission('edit'), '编辑需要管理密码。');
  }
  return doc;
}
export function save(doc, req = {}) {
  let opts = { garbage: 3, compress: true, encrypt: doc.encrypted ? 'keep' : 'none' };
  if (req.action === 'encrypt') {
    const u = String(req.userPassword ?? ''),
      o = String(req.ownerPassword ?? '');
    check(
      o && u !== o && [u, o].every((s) => Buffer.byteLength(s) <= 127 && !s.includes('\0')),
      '请设置不同的打开密码和管理密码，最多 127 字节。',
    );
    const perms =
      512 | (req.print === false ? 0 : 2052) | (req.edit === false ? 0 : 296) | (req.copy === false ? 0 : 16);
    opts = { ...opts, encrypt: 'aes-256', 'user-password': u, 'owner-password': o, permissions: perms };
  } else if (req.action === 'decrypt') opts.encrypt = 'none';
  const buf = doc.saveToBuffer(opts);
  try {
    return Buffer.from(buf.asUint8Array());
  } finally {
    buf.destroy();
  }
}
export const box = ({ x, y, w, h }) => [x, y, x + w, y + h];
export const pdfRect = (p, r) => mu.Rect.transform(r, mu.Matrix.invert(p.getTransform()));
export function rect(p, r = [0.15, 0.15, 0.75, 0.3]) {
  const [, , w, h] = p.getBounds();
  check(r?.length === 4 && r[2] - r[0] >= 0.002 && r[3] - r[1] >= 0.002, '无效区域');
  return r.map((n, i) => num(n, 0, 1) * (i % 2 ? h : w));
}
export function frac(p, r) {
  const [, , w, h] = p.getBounds();
  return r.map((n, i) => Math.max(0, Math.min(1, n / (i % 2 ? h : w))));
}
export function structured(p) {
  const t = p.toStructuredText('preserve-images');
  try {
    return JSON.parse(t.asJSON()).blocks;
  } finally {
    t.destroy();
  }
}
export function text(p) {
  const t = p.toStructuredText('');
  try {
    return t.asText();
  } finally {
    t.destroy();
  }
}
export function images(p) {
  let arr = [];
  const t = p.toStructuredText('preserve-images');
  try {
    t.walk({
      onImageBlock(bbox, _, image) {
        if (arr.length < 2000) arr.push({ bbox, image });
      },
    });
  } finally {
    t.destroy();
  }
  return arr;
}
export function pix(p, dpi = 144, extras = true) {
  const k = num(dpi, 36, 300, 144) / 72,
    [, , w, h] = p.getBounds();
  check(w * h * k * k <= 4e7, '页面超过 4000 万像素，请降低分辨率');
  return p.toPixmap(mu.Matrix.scale(k, k), mu.ColorSpace.DeviceRGB, false, extras);
}
export function bitmap(p, dpi = 144, fmt = 'png', extras = true) {
  const img = pix(p, dpi, extras);
  try {
    return Buffer.from(fmt === 'jpg' ? img.asJPEG(85) : img.asPNG());
  } finally {
    img.destroy();
  }
}
export function outline(doc) {
  const result = [];
  function visit(items, level) {
    if (level > 32) return;
    for (const item of items || []) {
      result.push([level, item.title || '', item.page + 1]);
      visit(item.down, level + 1);
    }
  }
  visit(doc.loadOutline(), 1);
  return result;
}
export function setOutline(doc, rows) {
  check(Array.isArray(rows) && rows.length <= 10000, '大纲条目无效');
  const root = doc.getTrailer().get('Root');
  root.delete('Outlines');
  if (!rows.length) return;
  const top = doc.addObject({ Type: 'Outlines' });
  root.put('Outlines', top);
  const stack = [{ obj: top, count: 0 }];
  for (const [level, title, page] of rows) {
    check(
      Number.isInteger(level) && level > 0 && level <= 32 && level <= stack.length && String(title).trim(),
      '大纲层级或标题无效',
    );
    stack.length = level;
    const parent = stack.at(-1);
    const obj = doc.addObject({
      Title: doc.newString(String(title).slice(0, 500)),
      Parent: parent.obj,
      Dest: [doc.findPage(idx(page - 1, doc.countPages())), 'Fit'],
    });
    if (parent.last) {
      obj.put('Prev', parent.last);
      parent.last.put('Next', obj);
    } else parent.obj.put('First', obj);
    parent.last = obj;
    parent.obj.put('Last', obj);
    for (const entry of stack) entry.obj.put('Count', ++entry.count);
    stack.push({ obj, count: 0 });
  }
}
export function metadata(doc) {
  const result = {};
  for (const key of [
    'Title',
    'Author',
    'Subject',
    'Keywords',
    'Creator',
    'Producer',
    'CreationDate',
    'ModDate',
  ])
    result[key[0].toLowerCase() + key.slice(1)] = doc.getMetaData('info:' + key) || '';
  return result;
}
export function tags(a) {
  return a.getObject().get('QingyeTags').asString().split('\x1f').filter(Boolean);
}
export function inspect(doc, r) {
  const count = doc.countPages(),
    p = doc.loadPage(idx((r.page || 1) - 1, count));
  const data = {
    pages: count,
    metadata: metadata(doc),
    toc: outline(doc),
    encrypted: doc.encrypted,
    blocks: doc.readable
      ? structured(p)
          .filter((b) => b.type === 'text')
          .map((b) => ({ text: b.lines.map((l) => l.text).join('\n'), rect: frac(p, box(b.bbox)) }))
      : [],
  };
  const bounds = (p) => images(p).map((x) => pdfRect(p, x.bbox));
  if (r.imageRects) data.images = bounds(p);
  if (r.imageRects === 'all')
    data.imagePages = Array.from({ length: count }, (_, i) => bounds(doc.loadPage(i)));
  if (doc.readable && (r.headings || r.annotations)) {
    const lines = [],
      sizeMap = new Map();
    if (r.annotations) data.notes = [];
    for (let i = 0; i < count; i++) {
      const pg = doc.loadPage(i);
      if (r.annotations)
        for (const a of pg.getAnnotations()) {
          const type = a.getType(),
            stroke = a.getColor(),
            b = a.getBounds();
          if (['Popup', 'Link'].includes(type)) continue;
          const excerpt = ['Highlight', 'StrikeOut', 'Underline', 'Squiggly'].includes(type)
            ? pg.toStructuredText('').copy(b.slice(0, 2), b.slice(2)).trim()
            : '';
          data.notes.push({
            page: i + 1,
            type,
            text: a.getContents(),
            excerpt,
            color:
              stroke.length === 3
                ? '#' +
                  stroke
                    .map((n) =>
                      Math.round(n * 255)
                        .toString(16)
                        .padStart(2, '0'),
                    )
                    .join('')
                : '',
            rect: pdfRect(pg, b),
            xref: a.getObject().asIndirect(),
            tags: tags(a),
            author: a.getObject().get('T').asString(),
            modified: a.getObject().get('M').asString(),
          });
        }
      if (r.headings)
        for (const b of structured(pg))
          for (const l of b.lines || []) {
            const size = Math.round(l.font.size * 10) / 10;
            lines.push([i + 1, l.text.trim(), size]);
            sizeMap.set(size, (sizeMap.get(size) || 0) + l.text.length);
          }
    }
    if (r.headings) {
      const body = [...sizeMap].sort((a, b) => b[1] - a[1])[0]?.[0] || 12;
      const heads = lines
        .filter(
          ([, t, z]) =>
            t && t.length <= 100 && (z >= body * 1.18 || /^(第.+[章节篇部]|\d+(\.\d+)*[、.\s])/.test(t)),
        )
        .slice(0, 1000);
      const levels = [...new Set(heads.map((h) => h[2]))].sort((a, b) => b - a);
      let prev = 0;
      data.headings = heads.map(([n, t, z]) => [(prev = Math.min(5, prev + 1, levels.indexOf(z) + 1)), t, n]);
    }
  }
  return data;
}
