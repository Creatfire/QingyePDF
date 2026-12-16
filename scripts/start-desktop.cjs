// Route the supported desktop to Tauri, leaving other platforms on their existing shell.
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const root = path.resolve(__dirname, '..');
const tauri = process.platform === 'darwin' && process.arch === 'arm64';
let exe;
if (tauri) {
  exe = path.join(root, 'dist/tauri/mac-arm64/QingyePDF.app/Contents/MacOS/QingyePDF');
  if (!fs.existsSync(exe)) require('./build-tauri.cjs');
} else {
  exe = require('electron');
  args.unshift(root);
}
const child = spawnSync(exe, args, { stdio: 'inherit' });
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
