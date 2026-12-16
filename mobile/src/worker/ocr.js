// ——— Tesseract ———
async function loadTesseract(id) {
  if (tesseract) return tesseract;
  post(id, 'progress', { data: { done: 0, total: 1, label: '正在加载文字识别模型' } });
  const base = new URL('../../vendor/tesseract/', here);
  const simd = WebAssembly.validate(
    new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253,
      98, 11,
    ]),
  );
  const name = simd ? 'tesseract-core-simd-lstm' : 'tesseract-core-lstm';
  importScripts(new URL(name + '.js', base).href);
  const module = await TesseractCore({
    locateFile: (file) => new URL(file.replace(/^.*\//, ''), base).href,
    print: () => {},
    printErr: () => {},
  });
  for (const language of ['chi_sim', 'eng']) {
    const response = await fetch(new URL(`../../vendor/ocr/${language}.traineddata`, here));
    if (!response.ok) throw new Error('本地 OCR 语言资源缺失。');
    module.FS.writeFile(language + '.traineddata', new Uint8Array(await response.arrayBuffer()));
  }
  const api = new module.TessBaseAPI();
  if (api.Init(null, 'chi_sim+eng') !== 0) throw new Error('本地 OCR 引擎初始化失败。');
  tesseract = { module, api };
  return tesseract;
}
// Called synchronously from Python (Pixmap.pdfocr_tobytes); returns Tesseract's TSV output.
function recognize(png, language) {
  if (!tesseract) throw new Error('本地 OCR 引擎尚未就绪。');
  const { module, api } = tesseract;
  const pointer = module._malloc(png.length);
  module.HEAPU8.set(png, pointer);
  const pix = module._pixReadMem(pointer, png.length);
  module._free(pointer);
  if (!pix) throw new Error('无法读取待识别的页面图像。');
  try {
    api.SetImage(pix);
    api.SetSourceResolution(200);
    api.Recognize(null);
    return api.GetTSVText(0) || '';
  } finally {
    api.Clear();
    if (module._pixDestroy) {
      const holder = module._malloc(4);
      module.setValue
        ? module.setValue(holder, pix, 'i32')
        : new Uint32Array(module.HEAPU8.buffer, holder, 1).set([pix]);
      module._pixDestroy(holder);
      module._free(holder);
    }
  }
}

const OCR_ACTIONS = new Set(['ocr', 'ocr-layer', 'scan']);
