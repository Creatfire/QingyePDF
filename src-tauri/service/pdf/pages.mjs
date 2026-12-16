import { mu, check, num, idx, open, save, outline, setOutline, metadata, images, progress } from './core.mjs';
import { makeZip } from '../ui/markdown/zip.mjs';
export async function zip(entries, note = '') {
  return { ext: 'zip', bytes: await makeZip(entries), note };
}
function rotate(doc, index, degrees) {
  const a = num(degrees, -270, 270, 90);
  check(a % 90 === 0, '旋转角度必须为 90 的倍数');
  const page = doc.findPage(index);
  page.put('Rotate', (page.getInheritable('Rotate').asNumber() + a + 360) % 360);
}
export function blank(doc, at, bounds = [0, 0, 595, 842]) {
  doc.insertPage(at, doc.addPage(bounds, 0, {}, ''));
}
export function copyPage(dest, src, i) {
  dest.graftPage(-1, src, i);
  // Grafting copies the display list. Copy standard annotations without following page back-links.
  const srcPage = src.findPage(i),
    page = dest.findPage(dest.countPages() - 1),
    annots = dest.newArray();
  srcPage.get('Annots').forEach((a) => {
    const kind = a.get('Subtype').asName();
    if (kind === 'Popup') return;
    const clone = src.newDictionary();
    a.forEach((v, k) => {
      if (!['P', 'Popup', 'IRT', 'Parent', 'Dest'].includes(k)) clone.put(k, v);
    });
    // A page widget may inherit its field value and appearance from a parent.
    if (kind === 'Widget') {
      for (const k of ['FT', 'Ff', 'V', 'DV', 'DA', 'Q', 'Opt', 'MaxLen', 'T']) {
        const value = a.getInheritable(k);
        if (!value.isNull()) clone.put(k, value);
      }
    }
    const ref = dest.addObject(dest.graftObject(clone));
    ref.put('P', page);
    if (kind === 'Widget') {
      const root = dest.getTrailer().get('Root');
      const original = src.getTrailer().get('Root', 'AcroForm');
      if (root.get('AcroForm').isNull()) root.put('AcroForm', { Fields: [] });
      const acro = root.get('AcroForm');
      for (const k of ['DR', 'DA', 'NeedAppearances']) {
        if (acro.get(k).isNull() && !original.get(k).isNull()) acro.put(k, dest.graftObject(original.get(k)));
      }
      if (acro.get('Fields').isNull()) acro.put('Fields', []);
      const fields = acro.get('Fields');
      const name = ref.get('T').asString() || 'field';
      let duplicate = false;
      fields.forEach((f) => {
        if (f.get('T').asString() === name) duplicate = true;
      });
      if (duplicate) ref.put('T', dest.newString(name + '_' + ref.asIndirect()));
      fields.push(ref);
    }
    annots.push(ref);
  });
  if (annots.length) page.put('Annots', annots);
}
export function copyMeta(doc, dest, order) {
  const toc = [];
  let prev = 0;
  for (const [level, title, page] of outline(doc)) {
    const index = order.indexOf(page - 1);
    if (index < 0 || !title) continue;
    toc.push([(prev = Math.min(prev + 1, level)), title, index + 1]);
  }
  if (toc.length) setOutline(dest, toc);
  for (const [k, v] of Object.entries(metadata(doc)))
    if (v) dest.setMetaData('info:' + k[0].toUpperCase() + k.slice(1), v);
}
export async function arrange(doc, r, sel) {
  const n = doc.countPages(),
    action = r.action;
  if (action === 'outline') {
    setOutline(doc, r.toc);
    return;
  }
  if (action === 'pages-images') {
    const entries = [],
      seen = new Set();
    for (const i of sel)
      for (const { image } of images(doc.loadPage(i))) {
        if (seen.has(image.pointer) || image.getWidth() < 8) continue;
        seen.add(image.pointer);
        check(image.getWidth() * image.getHeight() <= 4e7, '图片过大');
        const pix = image.toPixmap();
        entries.push({
          name: 'page-' + (i + 1) + '-image-' + (entries.length + 1) + '.png',
          data: Buffer.from(pix.asPNG()),
        });
        pix.destroy();
      }
    return entries.length ? zip(entries) : { unchanged: true, note: '没有可提取的图片。' };
  }
  const mode = r.mode || 'extract';
  if (action === 'pages-split' || (action === 'organize' && mode === 'split')) {
    const groups = action === 'pages-split' ? r.groups : sel.map((i) => [i]);
    check(Array.isArray(groups) && groups.length && groups.length <= 2000, '拆分分组无效');
    const entries = [],
      seen = new Set();
    for (const [j, group] of groups.entries()) {
      check(Array.isArray(group) && group.length && group.length <= 20000);
      const piece = new mu.PDFDocument();
      for (const i of group) copyPage(piece, doc, idx(i, n));
      const base = String(r.names?.[j] || 'part-' + (j + 1))
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
        .slice(0, 80);
      let name = base,
        k = 1;
      while (seen.has(name)) name = base + '-' + ++k;
      seen.add(name);
      entries.push({ name: name + '.pdf', data: save(piece) });
      piece.destroy();
    }
    return zip(entries);
  }
  const sources = [doc, ...r.inputs.map((file) => open(file, r.mergePassword, 'merge'))];
  try {
    if (
      action === 'pages-plan' ||
      (['extract', 'reorder'].includes(mode) && new Set(sel).size !== sel.length)
    ) {
      const plan = action === 'pages-plan' ? r.plan : sel.map((page) => ({ page }));
      check(Array.isArray(plan) && plan.length > 0 && plan.length <= 20000, '页面计划为空或过长');
      const result = new mu.PDFDocument(),
        order = [];
      for (const [step, item] of plan.entries()) {
        if (step % 20 === 0) progress(step, plan.length, '整理页面');
        if (item.blank) {
          blank(result, -1, doc.loadPage(idx(item.like ?? 0, n)).getBounds());
          order.push(-1);
          continue;
        }
        const src = sources[idx(item.src ?? 0, sources.length)],
          i = idx(item.page, src.countPages());
        copyPage(result, src, i);
        if (item.rotate) rotate(result, step, item.rotate);
        order.push(src === doc ? i : -1);
      }
      copyMeta(doc, result, order);
      const bytes = save(result);
      result.destroy();
      return { bytes };
    }
    if (mode === 'rotate') for (const i of sel) rotate(doc, i, r.angle);
    else if (mode === 'delete') {
      const remove = new Set(sel);
      check(remove.size < n, '至少保留一页');
      for (const i of [...remove].sort((a, b) => b - a)) doc.deletePage(i);
    } else if (mode === 'blank') blank(doc, idx(r.position ?? n, n + 1));
    else if (mode === 'merge') {
      check(sources.length > 1, '请选择要合并的 PDF');
      for (const src of sources.slice(1)) for (let i = 0; i < src.countPages(); i++) copyPage(doc, src, i);
    } else if (['extract', 'reorder'].includes(mode)) doc.rearrangePages(sel);
    else throw Error('不支持的页面操作');
  } finally {
    for (const src of sources.slice(1)) src.destroy();
  }
}
