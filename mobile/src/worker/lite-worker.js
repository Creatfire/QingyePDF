// SPDX-License-Identifier: AGPL-3.0-only
// Keep the classic worker for Tesseract's importScripts. Load MuPDF once per worker.
const here = new URL('./', self.location.href);
let tesseract,
  engine,
  queue = Promise.resolve();
const post = (id, type, payload) => self.postMessage({ id, type, ...payload });
importScripts('./ocr.js');
self.readScan = recognize;
self.onmessage = ({ data }) => {
  queue = queue
    .then(async () => {
      const pdf = await (engine ||= import('./lite-engine.js'));
      if (data.type === 'warm') return;
      if (OCR_ACTIONS.has(data.request.action) && (data.request.action !== 'scan' || data.request.recognize))
        await loadTesseract(data.id);
      self.qyPdfProgress = (value) => post(data.id, 'progress', { data: value });
      post(data.id, 'result', { data: await pdf.processJob(data) });
    })
    .catch((error) => {
      engine = null;
      post(data.id, 'error', { error: String(error.message || error) });
    });
};
