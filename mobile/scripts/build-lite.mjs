// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

export async function buildLite({ mobile, root, www }) {
  const dest = path.join(www, 'ui/mobile');
  const worker = (name) => path.join(mobile, 'src/worker', name);
  const pdf = path.join(root, 'src-tauri/service/pdf');
  await fs.copyFile(worker('lite-worker.js'), path.join(dest, 'pdf-worker.js'));
  await fs.cp(path.join(mobile, 'node_modules/mupdf/dist'), path.join(dest, 'mupdf'), {
    recursive: true,
    filter: (file) => !file.endsWith('.br') && !file.endsWith('.ts') && !file.endsWith('.map'),
  });
  await fs.copyFile(path.join(mobile, 'node_modules/mupdf/LICENSE'), path.join(dest, 'mupdf/LICENSE'));
  await build({
    entryPoints: [worker('lite-engine.js')],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'chrome100',
    outfile: path.join(dest, 'lite-engine.js'),
    inject: [worker('lite-buffer.js')],
    plugins: [
      {
        name: 'pdf-platform',
        setup(b) {
          b.onResolve(
            { filter: /^node:|^\.\/mupdf\/|^\.\.\/ui\/markdown\/zip|^\.\/convert\.mjs$/ },
            (args) => {
              if (args.resolveDir !== pdf) return;
              if (args.path.startsWith('./mupdf/')) return { path: './mupdf/mupdf.js', external: true };
              if (args.path === 'node:path')
                return { path: path.join(mobile, 'node_modules/path-browserify/index.js') };
              if (args.path.includes('zip.mjs')) return { path: path.join(root, 'ui/markdown/zip.mjs') };
              return { path: worker('lite-platform.js') };
            },
          );
        },
      },
    ],
  });
}
