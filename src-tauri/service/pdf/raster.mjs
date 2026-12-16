import { mu, num, check, rect, bitmap, images, progress, text, pix, save } from './core.mjs';
import { blank, copyPage, copyMeta } from './pages.mjs';
import { insertImage, textLayer } from './paint.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
function recognize(page, region) {
  if (region) rect(page, region);
  const input = JSON.stringify({
    bytes: bitmap(page, region ? 300 : 200, 'png', false).toString('base64'),
    region,
  });
  const data = execFileSync(fileURLToPath(new URL('../../native', import.meta.url)), ['ocr'], {
    input,
    timeout: 120000,
    maxBuffer: 16 << 20,
  });
  return JSON.parse(data).lines.map((line) => ({
    ...line,
    rect: rect(
      page,
      line.rect.map((x) => Math.min(1, Math.max(0, x))),
    ),
  }));
}
export function ocr(doc, r, sel) {
  if (r.region) check(sel.length === 1, '区域识别一次只处理一页');
  const data = { recognized: [], skipped: [], empty: [] };
  for (const [j, i] of sel.entries()) {
    progress(j, sel.length, '识别扫描文字');
    const p = doc.loadPage(i),
      [, , w, h] = p.getBounds(),
      chars = text(p).replace(/\s/g, '').length;
    if (
      !r.region &&
      !r.force &&
      chars &&
      (chars >= 40 || images(p).reduce((n, { bbox: [x, y, a, b] }) => n + (a - x) * (b - y), 0) < (w * h) / 2)
    ) {
      data.skipped.push(i + 1);
      continue;
    }
    const lines = recognize(p, r.region);
    if (!lines.length) {
      data.empty.push(i + 1);
      continue;
    }
    textLayer(doc, p, lines, {}, true);
    data.recognized.push(i + 1);
  }
  progress(sel.length, sel.length, '文字识别完成');
  return {
    data,
    unchanged: !data.recognized.length,
    note:
      '已识别 ' +
      data.recognized.length +
      ' 页，跳过 ' +
      data.skipped.length +
      ' 页，未识别 ' +
      data.empty.length +
      ' 页。请复核结果。',
  };
}
function skew(p) {
  const w = p.getWidth(),
    h = p.getHeight(),
    channels = p.getNumberOfComponents(),
    bytes = p.getPixels(),
    step = Math.max(1, Math.round(Math.max(w, h) / 700));
  const points = [];
  for (let y = 0; y < h; y += step)
    for (let x = 0; x < w; x += step) if (bytes[(y * w + x) * channels] < 140) points.push([x, y]);
  const score = (a) => {
    const offset = Math.tan((a * Math.PI) / 180),
      hist = new Uint32Array(Math.ceil((h + w) / step) + 2);
    for (const [x, y] of points) hist[Math.round((y + x * offset + w / 2) / step)]++;
    return hist.reduce((t, n) => t + n * n, 0);
  };
  let angle = 0,
    max = score(0) * 1.03;
  for (let i = -10; i <= 10; i++) {
    const v = score(i / 2);
    if (v > max) {
      angle = i / 2;
      max = v;
    }
  }
  return angle;
}
export function scan(doc, r, sel) {
  const out = new mu.PDFDocument(),
    order = [],
    angle = num(r.angle, 0, 270, 0);
  check(angle % 90 === 0, '旋转角度必须为 90 的倍数');
  for (let i = 0; i < doc.countPages(); i++) {
    order.push(i);
    if (!sel.includes(i)) {
      copyPage(out, doc, i);
      continue;
    }
    progress(i, doc.countPages(), '优化扫描页');
    const p = doc.loadPage(i);
    let img = pix(p, 200);
    const degrees = angle + (r.deskew ? skew(img) : 0);
    if (degrees || r.gray) {
      img.destroy();
      img = p.toPixmap(
        mu.Matrix.concat(mu.Matrix.scale(200 / 72, 200 / 72), mu.Matrix.rotate(degrees)),
        r.gray ? mu.ColorSpace.DeviceGray : mu.ColorSpace.DeviceRGB,
        false,
      );
    }
    if (r.clean) {
      const b = img.getPixels(),
        threshold = num(r.threshold, 0, 255, 210);
      for (let n = 0; n < b.length; n++) if (b[n] > threshold) b[n] = 255;
    }
    const bounds = [0, 0, img.getWidth() * 0.36, img.getHeight() * 0.36];
    blank(out, -1, bounds);
    insertImage(out, out.loadPage(i), new mu.Image(img), bounds);
    img.destroy();
  }
  copyMeta(doc, out, order);
  if (r.recognize) ocr(out, { force: true }, sel);
  const bytes = save(out);
  out.destroy();
  return { bytes, note: '扫描修复已按 200 DPI 重新生成所选页面。' };
}
function sharpen(img, strength) {
  const w = img.getWidth(),
    h = img.getHeight(),
    n = img.getNumberOfComponents(),
    channels = n - img.getAlpha(),
    b = img.getPixels(),
    src = b.slice(),
    k = { light: 0.25, mild: 0.25, strong: 0.9 }[strength] || 0.5;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++)
      for (let c = 0; c < channels; c++) {
        const i = (y * w + x) * n + c;
        b[i] = src[i] + k * (4 * src[i] - src[i - n] - src[i + n] - src[i - w * n] - src[i + w * n]);
      }
}
export function rewrite(doc, r) {
  let changed = 0;
  const seen = new Set(),
    replaced = new Map();
  const [dpi, quality] = { small: [96, 45], balanced: [150, 65], quality: [220, 82] }[r.profile] || [
    num(r.dpi, 50, 300, 144),
    num(r.quality, 10, 100, 65),
  ];
  for (let i = 0; i < doc.countPages(); i++) {
    const p = doc.loadPage(i),
      xs = p.getObject().getInheritable('Resources').get('XObject');
    function visit(xs, depth) {
      if (!xs.isDictionary() || depth > 32) return;
      xs.forEach((obj, k) => {
        const id = obj.asIndirect();
        if (replaced.has(id)) {
          xs.put(k, replaced.get(id));
          return;
        }
        if (obj.get('Subtype').asName() === 'Form') {
          if (!seen.has(id)) {
            seen.add(id);
            visit(obj.get('Resources', 'XObject'), depth + 1);
          }
          return;
        }
        if (
          obj.get('Subtype').asName() !== 'Image' ||
          seen.has(obj.asIndirect()) ||
          !obj.get('SMask').isNull() ||
          obj.get('ImageMask').asBoolean()
        )
          return;
        seen.add(obj.asIndirect());
        const image = doc.loadImage(obj),
          w = image.getWidth(),
          h = image.getHeight();
        check(w * h <= 4e7, '图像过大');
        let img = image.toPixmap();
        if (r.action === 'sharpen') sharpen(img, r.strength);
        else {
          const [, , pw, ph] = p.getBounds(),
            ratio = Math.min(1, Math.max((pw * dpi) / 72 / w, (ph * dpi) / 72 / h));
          if (ratio < 0.95) {
            const resized = img.warp(
              [
                [0, 0],
                [w, 0],
                [w, h],
                [0, h],
              ],
              Math.max(1, Math.round(w * ratio)),
              Math.max(1, Math.round(h * ratio)),
            );
            img.destroy();
            img = resized;
          }
        }
        const bytes = r.action === 'sharpen' ? img.asPNG() : img.asJPEG(quality);
        const replacement = doc.addImage(new mu.Image(bytes));
        xs.put(k, replacement);
        replaced.set(id, replacement);
        seen.add(replacement.asIndirect());
        changed++;
        img.destroy();
      });
    }
    visit(xs, 0);
  }
  if (r.action === 'compress') doc.subsetFonts();
  if (!changed && r.action === 'sharpen') return { unchanged: true, note: '没有可锐化的嵌入图像。' };
  return { note: '已处理 ' + changed + ' 张图像。' };
}
