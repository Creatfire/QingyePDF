// SPDX-License-Identifier: AGPL-3.0-only
import { mu, save } from '../../../src-tauri/service/pdf/core.mjs';
import { blank } from '../../../src-tauri/service/pdf/pages.mjs';
import { textLayer } from '../../../src-tauri/service/pdf/paint.mjs';
export const files = new Map();
export default {
  mkdirSync() {},
  writeFileSync(name, bytes) {
    files.set(name, Buffer.from(bytes));
  },
  readFileSync(name) {
    if (!files.has(name)) throw Error('找不到任务文件');
    return files.get(name);
  },
  statSync(name) {
    return { size: this.readFileSync(name).length };
  },
};

// The shared raster module passes a PNG and normalized region to the host.
export const fileURLToPath = (url) => url.href;
export function execFileSync(_path, [op], { input }) {
  if (op !== 'ocr') throw Error('该图片格式暂不支持');
  const { bytes, region } = JSON.parse(input);
  const png = Buffer.from(bytes, 'base64');
  const width = png.readUInt32BE(16),
    height = png.readUInt32BE(20);
  const lines = [];
  for (const row of self.readScan(png, 'chi_sim+eng').split('\n')) {
    const cols = row.split('\t');
    if (cols[0] !== '5' || !cols[11]?.trim()) continue;
    const [x, y, w, h] = cols.slice(6, 10).map(Number);
    const rect = [x / width, y / height, (x + w) / width, (y + h) / height];
    if (region && (rect[2] < region[0] || rect[3] < region[1] || rect[0] > region[2] || rect[1] > region[3]))
      continue;
    lines.push({ text: cols[11], rect });
  }
  return JSON.stringify({ lines });
}

function plainPdf(text) {
  const doc = new mu.PDFDocument();
  try {
    const lines = text.split(/\r?\n/).flatMap((line) => line.match(/.{1,42}/gu) || ['']);
    for (let i = 0; i < lines.length; i += 40) {
      blank(doc, -1);
      textLayer(
        doc,
        doc.loadPage(doc.countPages() - 1),
        lines.slice(i, i + 40).map((text, j) => ({ text, rect: [40, 40 + j * 19, 555, 58 + j * 19] })),
        { size: 12 },
      );
    }
    return { ext: 'pdf', bytes: save(doc) };
  } finally {
    doc.destroy();
  }
}

export async function convert(input, output, ext) {
  const from = input.split('.').pop().toLowerCase();
  if (ext === 'pdf' && from === 'txt') return plainPdf(files.get(input).toString());
  const reader = {
    md: 'markdown',
    markdown: 'markdown',
    docx: 'docx',
    html: 'html',
    odt: 'odt',
    rtf: 'rtf',
    epub: 'epub',
  }[from];
  if (!reader) throw Error('轻量版暂不支持该格式，请使用完整版。');
  const worker = new Worker('./pandoc-worker.js');
  try {
    const dest = ext === 'pdf' ? 'result.txt' : 'result.' + ext;
    const result = await new Promise((resolve, reject) => {
      worker.onerror = () => reject(Error('转换引擎启动失败'));
      worker.onmessage = ({ data }) => (data.ok ? resolve(data.result) : reject(Error(data.error)));
      worker.postMessage({
        id: 1,
        options: {
          from: reader,
          to: ext === 'pdf' ? 'plain' : ext,
          'input-files': [input.split('/').pop()],
          'output-file': dest,
          standalone: true,
        },
        files: [...files]
          .filter(([name]) => name === input || name.startsWith(output + '/'))
          .map(([name, bytes]) => ({ path: name.split('/').pop(), bytes })),
      });
    });
    const bytes = result.created.find((f) => f.path === dest)?.bytes;
    if (!bytes?.length) throw Error(result.stderr || '文档转换失败');
    return ext === 'pdf' ? plainPdf(new TextDecoder().decode(bytes)) : { ext, bytes };
  } finally {
    worker.terminate();
  }
}
