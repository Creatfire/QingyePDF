// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
export function convert(input, output, ext) {
  let executable = path.join(
    path.dirname(process.execPath),
    process.platform === 'win32' ? 'qingye-convert.exe' : 'qingye-convert',
  );
  if (!fs.existsSync(executable) && !process.env.QY_DESKTOP)
    executable = path.resolve('rust/qingye-convert/target/release/qingye-convert');
  const dest = path.join(output, 'result.' + ext);
  execFileSync(executable, [input, dest], { timeout: 120000, stdio: ['ignore', 'ignore', 'pipe'] });
  return { ext, bytes: fs.readFileSync(dest) };
}
