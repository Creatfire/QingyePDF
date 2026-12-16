// SPDX-License-Identifier: AGPL-3.0-only
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync: run } = require('node:child_process');
const { createHash } = require('node:crypto');
process.chdir(path.resolve(__dirname, '..'));
const version = require('../package.json').version;
const mobile = process.argv.includes('--android');
const win = process.platform === 'win32';
const suffix = mobile ? 'android-debug.apk' : win ? 'win-x64.zip' : 'mac-' + process.arch + '.dmg';
const dir = 'dist/lite';
fs.mkdirSync(dir, { recursive: true });
const name = 'QingyePDF-' + version + '-Lite-' + suffix;
const file = path.resolve(dir, name);
if (mobile) {
  const apk = 'mobile/android/app/build/outputs/apk/debug/app-debug.apk';
  const assets = run('unzip', ['-Z1', apk], { encoding: 'utf8' });
  if (/pyodide|\.whl$|worker\.py$/m.test(assets) || !assets.includes('mupdf-wasm.wasm'))
    throw Error('Expected a MuPDF-only APK');
  fs.copyFileSync(apk, file);
} else if (win) {
  run('tar.exe', ['-a', '-cf', file, '-C', 'dist/tauri/win-x64', '.']);
} else {
  const stage = fs.mkdtempSync('dist/tauri/image-');
  try {
    run('ditto', ['dist/tauri/mac-' + process.arch + '/QingyePDF.app', stage + '/QingyePDF Lite.app']);
    fs.symlinkSync('/Applications', stage + '/Applications');
    run('hdiutil', [
      'create',
      '-ov',
      '-volname',
      'QingyePDF Lite',
      '-srcfolder',
      stage,
      '-format',
      'UDZO',
      file,
    ]);
    run('hdiutil', ['verify', file]);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
function checksum(file) {
  const name = path.basename(file);
  const size = fs.statSync(file).size;
  console.log(name, size, 'bytes');
  if (size >= (mobile ? 60000000 : 100000000)) throw Error('Lite package exceeds size budget');
  fs.writeFileSync(
    file + '.sha256',
    createHash('sha256').update(fs.readFileSync(file)).digest('hex') + '  ' + name + '\n',
  );
}
checksum(file);
if (win && !mobile) {
  const compiler = path.join(process.env['ProgramFiles(x86)'], 'Inno Setup 6', 'ISCC.exe');
  run(
    fs.existsSync(compiler) ? compiler : 'ISCC.exe',
    ['/Qp', '/DAppVersion=' + version, 'src-tauri/windows/lite.iss'],
    { stdio: 'inherit' },
  );
  checksum(path.resolve(dir, 'QingyePDF-' + version + '-Lite-Setup-x64.exe'));
}
