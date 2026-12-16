// SPDX-License-Identifier: AGPL-3.0-only
import { run } from '../../../src-tauri/service/pdf/job.mjs';
import fs, { files } from './lite-platform.js';

async function image(bytes) {
  if (Buffer.from(bytes.subarray(0, 4)).toString() !== 'RIFF') return bytes;
  const bitmap = await createImageBitmap(new Blob([bytes]));
  try {
    if (bitmap.width * bitmap.height > 4e7) throw Error('图像像素过大');
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    return new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
  } finally {
    bitmap.close();
  }
}

export async function processJob({ input, inputName, request, inputs = [], assets = [] }) {
  const name = '/input' + (/\.[a-z0-9]+$/i.exec(inputName)?.[0] || '.pdf');
  const safe = { ...request, inputs: [] };
  delete safe.asset;
  try {
    fs.writeFileSync(name, request.action === 'import' ? await image(input) : input);
    if (assets[0]) {
      safe.asset = '/asset';
      fs.writeFileSync(safe.asset, await image(assets[0].bytes));
    }
    for (const [i, bytes] of inputs.entries()) {
      safe.inputs.push('/merge-' + i);
      fs.writeFileSync(safe.inputs[i], bytes);
    }
    const result = await run({ input: name, output: '/out', request: safe });
    return {
      ...result,
      files: result.files.map((name) => ({ name, bytes: fs.readFileSync('/out/' + name) })),
    };
  } finally {
    files.clear();
  }
}
