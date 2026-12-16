import { mu, check, idx, num, rect, frac, tags, pdfRect } from './core.mjs';
import { color, union, paint } from './paint.mjs';
const marks = {
  highlight: 'Highlight',
  underline: 'Underline',
  squiggly: 'Squiggly',
  strikeout: 'StrikeOut',
};
const shapes = {
  note: 'Text',
  line: 'Line',
  arrow: 'Line',
  rect: 'Square',
  ellipse: 'Circle',
  cloud: 'Square',
};
function applyStyle(a, r) {
  const kind = a.getType();
  if (r.color) {
    const ink = color(r.color);
    if (kind === 'FreeText') {
      const { font, size } = a.getDefaultAppearance();
      a.setDefaultAppearance(font || 'Helv', size || 12, ink);
    } else a.setColor(ink);
  }
  if ('fill' in r && a.hasInteriorColor()) a.setInteriorColor(r.fill ? color(r.fill) : []);
  if (r.opacity != null) a.setOpacity(num(r.opacity, 0.1, 1));
  if (r.width != null && a.hasBorder()) a.setBorderWidth(num(r.width, 0.5, 12));
  if (r.text != null) a.setContents(String(r.text).slice(0, 10000));
  if (r.author && a.hasAuthor()) a.setAuthor(String(r.author).slice(0, 200));
  a.setModificationDate(new Date());
  a.update();
}
function endpoints(p, points) {
  check(points?.length === 2, '必须选择两个端点');
  return points.map((pair) => pair.map((v, i) => num(v, 0, 1) * p.getBounds()[i + 2]));
}
function normalize(doc, a) {
  if (a.getType() !== 'FreeText' || !a.getContents()) return false;
  const [x, y, x1, y1] = a.getBounds(),
    w = x1 - x,
    h = y1 - y;
  const style = a.getDefaultAppearance(),
    lines = a.getContents().split(/\r?\n/);
  const size = Math.min(style.size || 12, h / lines.length),
    face = new mu.Font('zh-Hans'),
    font = doc.addFont(face);
  const ink = style.color.length === 3 ? style.color : [0, 0, 0];
  const body = lines
    .map(
      (line, i) =>
        'BT /QY ' +
        size.toFixed(3) +
        ' Tf ' +
        ink.join(' ') +
        ' rg 1 0 0 1 0 ' +
        (h - (i + 1) * size).toFixed(3) +
        ' Tm <' +
        Array.from(line, (ch) => face.encodeCharacter(ch.codePointAt(0)).toString(16).padStart(4, '0')).join(
          '',
        ) +
        '> Tj ET',
    )
    .join('\n');
  face.destroy();
  a.setAppearance('N', null, mu.Matrix.identity, [0, 0, w, h], { Font: { QY: font } }, body);
  return true;
}
export function annotations(doc, r, sel) {
  const page = (i) => doc.loadPage(idx((i ?? 1) - 1, doc.countPages()));
  const { action } = r;
  if (action === 'normalize-annotations') {
    let changed = 0;
    for (let i = 0; i < doc.countPages(); i++)
      for (const a of doc.loadPage(i).getAnnotations()) if (normalize(doc, a)) changed++;
    if (!changed) return { unchanged: true };
    return;
  }
  if (action === 'draw') {
    const p = page(r.page);
    check(Object.hasOwn(shapes, r.shape), '未知图形');
    const a = p.createAnnotation(shapes[r.shape]);
    if (r.shape === 'note') {
      check(r.text?.trim(), '请输入评论');
      const [x, y] = (r.points?.[0] || [0.5, 0.5]).map((v, i) => num(v, 0, 1) * p.getBounds()[i + 2]);
      a.setRect([x, y, x + 18, y + 18]);
      a.setIcon('Comment');
    } else if (a.getType() === 'Line') {
      a.setLine(...endpoints(p, r.points));
      if (r.shape === 'arrow') a.setLineEndingStyles('None', 'OpenArrow');
    } else {
      a.setRect(rect(p, r.rect));
      if (r.shape === 'cloud') {
        a.setBorderEffect('Cloudy');
        a.setBorderEffectIntensity(2);
      }
    }
    a.setCreationDate(new Date());
    applyStyle(a, { width: 2, color: '#d9482b', ...r });
    return;
  }
  if (action === 'markup' || action === 'annotation') {
    const kind = marks[r.annotation || 'highlight'];
    check(typeof kind === 'string', '未知批注类型');
    const groups = action === 'markup' ? r.marks : sel.map((i) => ({ page: i + 1, rects: [r.rect] }));
    check(groups?.length, '未选择文字');
    for (const group of groups) {
      const p = page(group.page),
        a = p.createAnnotation(kind);
      check(group.rects?.length, '没有选中的文字');
      a.setQuadPoints(
        group.rects.map((values) => {
          const [l, t, right, b] = rect(p, values);
          return [l, t, right, t, l, b, right, b];
        }),
      );
      a.setCreationDate(new Date());
      applyStyle(a, { color: '#d9482b', ...r });
    }
    return;
  }
  const items = action === 'annot-update' ? [r] : r.items;
  check(Array.isArray(items) && items.length > 0 && items.length <= 5000, '请先选择批注');
  let changed = 0;
  for (const item of items) {
    const p = page(item.page),
      a = p.getAnnotations().find((a) => a.getObject().asIndirect() === Number(item.xref));
    if (!a) continue;
    if (action === 'annot-delete') p.deleteAnnotation(a);
    else {
      if (action === 'annot-batch') {
        const list = [
          ...new Set([...tags(a), ...(r.addTags || [])].map((t) => String(t).trim().slice(0, 40))),
        ]
          .filter((t) => t && !r.removeTags?.includes(t))
          .slice(0, 20);
        if (list.length) a.getObject().put('QingyeTags', doc.newString(list.join('\x1f')));
        else a.getObject().delete('QingyeTags');
      }
      if (r.rect) {
        check(a.hasRect(), '批注不可移动');
        a.setRect(rect(p, r.rect));
      }
      if (r.points) {
        check(a.getType() === 'Line');
        a.setLine(...endpoints(p, r.points));
      }
      applyStyle(a, r);
      normalize(doc, a);
    }
    changed++;
  }
  check(changed, '未找到批注');
  return { note: '已处理 ' + changed + ' 条批注' };
}
const presets = {
  mobile: '(?<!\\d)1[3-9]\\d{9}(?!\\d)',
  phone: '(?<!\\d)0\\d{2,3}-\\d{7,8}(?!\\d)',
  idcard:
    '(?<![\\dXx])\\d{6}(?:18|19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx](?![\\dXx])',
  bankcard: '(?<!\\d)\\d{4}(?:[ -]?\\d{4}){3}(?:[ -]?\\d{1,3})?(?!\\d)',
  email: '[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+',
  url: '(?:https?://|www\\.)[^\\s<>"\\\'，。；]+',
  money: '[¥￥$€£]\\s?\\d[\\d,]*(?:\\.\\d+)?|\\d[\\d,]*(?:\\.\\d+)?\\s?(?:元|万元|亿元|美元|USD|RMB|CNY)',
  date: '\\d{4}\\s?[-/.年]\\s?\\d{1,2}\\s?[-/.月]\\s?\\d{1,2}\\s?日?',
};
export function find(doc, r, sel) {
  const flags = r.caseSensitive ? 'gu' : 'giu',
    matchers = [
      ...(r.terms || [])
        .slice(0, 200)
        .filter(Boolean)
        .map((s) => new RegExp(s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), flags)),
      ...(r.patterns || []).slice(0, 50).map((s) => new RegExp(String(s).slice(0, 500), flags)),
      ...(r.presets || []).map((k) => {
        check(Object.hasOwn(presets, k));
        return new RegExp(presets[k], 'g');
      }),
    ];
  check(matchers.length, '请输入查找内容');
  const hits = [];
  for (const index of sel) {
    const p = doc.loadPage(index),
      st = p.toStructuredText('');
    let content = '';
    const boxes = [];
    st.walk({
      onChar(c, _o, _f, _s, q) {
        content += c;
        const xs = [q[0], q[2], q[4], q[6]],
          ys = [q[1], q[3], q[5], q[7]];
        for (let i = 0; i < c.length; i++)
          boxes.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      },
      endLine() {
        content += '\n';
        boxes.push(null);
      },
    });
    st.destroy();
    for (const re of matchers)
      for (const m of content.matchAll(re)) {
        if (!m[0].length) continue;
        const rects = [];
        let line = [];
        for (const b of [...boxes.slice(m.index, m.index + m[0].length), null]) {
          if (b) line.push(b);
          else if (line.length) {
            rects.push(frac(p, union(line)));
            line = [];
          }
        }
        if (rects.length) hits.push({ page: index + 1, text: m[0].slice(0, 200), rects });
        if (hits.length >= 2000) return { hits, truncated: true };
      }
  }
  return { hits, truncated: false };
}
export function redact(doc, r, sel) {
  const groups = new Map(),
    replace = r.action === 'text';
  const source = replace || r.marks == null ? sel.map((i) => ({ page: i + 1, rects: [r.rect] })) : r.marks;
  check(Array.isArray(source) && source.length > 0 && source.length <= 5000, '请选择脱敏区域');
  for (const mark of source) {
    const i = idx(mark.page - 1, doc.countPages());
    check(mark.rects?.length && mark.rects.length <= 2000, '无效脱敏区域');
    const list = groups.get(i) || [];
    list.push(...mark.rects);
    groups.set(i, list);
  }
  for (const [i, boxes] of groups) {
    const p = doc.loadPage(i),
      areas = boxes.map((r) => rect(p, r));
    const obj = p.getObject(),
      annots = obj.get('Annots');
    for (let j = annots.length - 1; j >= 0; j--) {
      const a = annots.get(j),
        v = a.get('Rect'),
        [l, b, x, t] = [0, 1, 2, 3].map((k) => v.get(k).asNumber());
      if (
        areas.some((r) => {
          const R = pdfRect(p, r);
          return R[0] < x && R[2] > l && R[1] < t && R[3] > b;
        })
      )
        annots.delete(j);
    }
    for (const area of areas) p.createAnnotation('Redact').setRect(area);
    p.applyRedactions(false, 2, replace ? 0 : 2, 0);
    const fill = color(replace ? '#ffffff' : r.fill || '#000000');
    paint(
      doc,
      p,
      fill.join(' ') +
        ' rg ' +
        areas.map(([x, y, x1, y1]) => [x, y, x1 - x, y1 - y].join(' ') + ' re f').join('\n'),
    );
  }
  if (!replace) {
    const trailer = doc.getTrailer(),
      root = trailer.get('Root');
    trailer.delete('Info');
    for (const name of ['Metadata', 'OpenAction', 'AA', 'AF', 'PieceInfo']) root.delete(name);
    for (const name of ['EmbeddedFiles', 'JavaScript'])
      if (root.get('Names').isDictionary()) root.get('Names').delete(name);
  }
}
