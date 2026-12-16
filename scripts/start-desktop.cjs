// Route the supported desktop to Tauri, leaving other platforms on their existing shell.
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const root = path.resolve(__dirname, '..');
const tauri = (process.platform === 'darwin' && process.arch === 'arm64') || args[0] === '--lite';
if (args[0] === '--lite') args.shift();
let exe;
if (tauri) {
  exe = path.join(
    root,
    process.platform === 'win32'
      ? 'dist/tauri/win-x64/QingyePDF.exe'
      : 'dist/tauri/mac-' + process.arch + '/QingyePDF.app/Contents/MacOS/QingyePDF',
  );
  if (!fs.existsSync(exe)) require('./build-tauri.cjs');
} else {
  exe = require('electron');
  args.unshift(root);
}
const child = spawnSync(exe, args, { stdio: 'inherit' });
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
