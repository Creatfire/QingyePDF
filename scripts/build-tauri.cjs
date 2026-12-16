// macOS and Windows standalone Tauri preview. No Electron installation or global Node needed at runtime.
'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { execFileSync: exec } = require('node:child_process');
const root = path.resolve(__dirname, '..');
process.chdir(root);
const win = process.platform === 'win32';
const platform = (win ? 'win' : process.platform) + '-' + process.arch;
const checksums = {
  'darwin-arm64': 'f9ae3f7a1f6b2824904a30a5c9bb0b9cd9ef0d8fbc1f1c9545adaa5bc8f071b8',
  'darwin-x64': '69056ebc84cffca68420333923a49f5add99040b42d3245d72d55f21b0f09322',
  'win-x64': '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366',
};
if (!checksums[platform]) throw Error('Unsupported Tauri target ' + platform);
const pkg = require('../package.json'),
  target = 'src-tauri/target',
  web = 'src-tauri/web';
const app = win ? 'dist/tauri/win-x64' : 'dist/tauri/mac-' + process.arch + '/QingyePDF.app',
  res = win ? app : app + '/Contents/Resources',
  svc = res + '/service';
const copy = (src, dest, filter) => fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: true, filter });
const run = (exe, ...args) => exec(exe, args, { stdio: 'inherit' });
const hash = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const put = (file, text) => fs.writeFileSync(file, text);
// Pin the standalone AGPL MuPDF build, including the upstream license.
const pdfArchive = target + '/mupdf/mupdf-1.28.6.tgz';
const integrity = 'LsNqk3a9TNJGjJKWVOUK1YMlWJNxFh8bIf+SSxGI+A+WXDlkwc4R2PW/n1qINb4YpqZfOazjPdRqw95WpmCrfw==';
fs.mkdirSync(path.dirname(pdfArchive), { recursive: true });
const valid = () =>
  fs.existsSync(pdfArchive) &&
  crypto.createHash('sha512').update(fs.readFileSync(pdfArchive)).digest('base64') === integrity;
if (!valid())
  run(
    'curl',
    '-fLsS',
    '--retry',
    '2',
    'https://registry.npmjs.org/mupdf/-/mupdf-1.28.6.tgz',
    '-o',
    pdfArchive,
  );
if (!valid()) throw Error('MuPDF archive verification failed');
const installPdf = () => {
  const dest = svc + '/pdf/mupdf';
  copy('src-tauri/service/pdf', svc + '/pdf');
  fs.mkdirSync(dest, { recursive: true });
  run(
    'tar',
    '-xf',
    pdfArchive,
    '--strip-components',
    '1',
    '-C',
    dest,
    ...['LICENSE', 'package.json', 'dist/mupdf.js', 'dist/mupdf-wasm.js', 'dist/mupdf-wasm.wasm'].map(
      (f) => 'package/' + f,
    ),
  );
};

const version = 'node-v22.24.0-' + platform,
  suffix = win ? '.zip' : '.tar.xz',
  archive = target + '/node' + suffix;
const expected = checksums[platform];
fs.mkdirSync(target + '/runtime', { recursive: true });
if (!fs.existsSync(archive) || hash(archive) !== expected)
  run('curl', '-fLsS', '--retry', '2', 'https://nodejs.org/dist/v22.24.0/' + version + suffix, '-o', archive);
if (hash(archive) !== expected) throw Error('Node archive verification failed');
const nativeDir = target + '/windows-helper';
if (win) {
  fs.rmSync(nativeDir, { recursive: true, force: true });
  run('dotnet', 'build', 'src-tauri/windows/native.csproj', '-c', 'Release', '-o', path.resolve(nativeDir));
}
run('cargo', 'build', '--release', '--locked', '--manifest-path', 'rust/qingye-convert/Cargo.toml');
const engine = 'rust/qingye-convert/target/release/qingye-convert' + (win ? '.exe' : '');
run(
  'tar',
  '-xf',
  archive,
  '--strip-components',
  win ? '1' : '2',
  '-C',
  target + '/runtime',
  version + (win ? '/node.exe' : '/bin/node'),
);
const zlib = require('node:zlib');
const packed = { node: target + (win ? '/runtime/node.exe' : '/runtime/node'), 'qingye-convert': engine };
for (const [name, file] of Object.entries(packed)) {
  const cache = target + '/' + name + '.zst',
    id = hash(file);
  if (
    !fs.existsSync(cache + '.id') ||
    !fs.existsSync(cache) ||
    fs.readFileSync(cache + '.id', 'utf8') !== id
  ) {
    put(
      cache,
      zlib.zstdCompressSync(fs.readFileSync(file), {
        params: { [zlib.constants.ZSTD_c_compressionLevel]: 12 },
      }),
    );
    put(cache + '.id', id);
  }
}
fs.rmSync(web, { recursive: true, force: true });
for (const folder of [
  'ui',
  'vendor/pdfjs',
  'vendor/markdown',
  'vendor/codemirror',
  'vendor/mermaid',
  'vendor/diagrams',
])
  copy(
    folder,
    web + '/' + folder,
    (p) => !p.endsWith('.map') && !p.includes('compressed.tracemonkey') && !p.includes('sample-guide-touch'),
  );
const read = (p) => fs.readFileSync(p, 'utf8');
// PDF.js runs in two additional JS realms. Older system WebViews need
// Map.getOrInsertComputed and other recent standard APIs in all three.
const compat = read('mobile/src/ui/polyfills.js');
put(web + '/ui/compat.js', compat);
const viewer = web + '/vendor/pdfjs/web/viewer.html';
const worker = web + '/vendor/pdfjs/build/pdf.worker.mjs';
const html = read(viewer).replace('<script src="../build/pdf.mjs"', '<script src="../../../ui/compat.js"></script><script src="../build/pdf.mjs"');
if (!html.includes('ui/compat.js')) throw Error('Unexpected PDF.js viewer template');
put(viewer, html);
put(worker, compat + '\n' + read(worker));
put(
  web + '/ui/index.html',
  read('ui/index.html').replace(
    '<script type="module"',
    '<script src="compat.js"></script><script src="bridge.js"></script><script type="module"',
  ),
);
put(
  web + '/ui/bridge.js',
  read('src-tauri/bridge.js')
    .replace("platform: 'darwin'", "platform: '" + process.platform + "'")
    .replace(
      '/* PRELOAD */',
      () =>
        '(contextBridge,ipcRenderer,webUtils,process)=>{' +
        read('preload.cjs').split('\n').slice(1).join('\n') +
        '}',
    ),
);
run('cargo', 'build', '--release', '--locked', '--manifest-path', 'src-tauri/Cargo.toml');
fs.rmSync(app, { recursive: true, force: true });
fs.mkdirSync(svc, { recursive: true });
if (win) copy(target + '/release/qingye-desktop.exe', app + '/QingyePDF.exe');
else copy(target + '/release/qingye-desktop', app + '/Contents/MacOS/QingyePDF');
for (const name of Object.keys(packed)) copy(target + '/' + name + '.zst', res + '/' + name + '.zst');
run('tar', '-xf', archive, '--strip-components', '1', '-C', res, version + '/LICENSE');
installPdf();
for (const file of pkg.build.files.filter((f) => /^[\w-]+\.cjs$/.test(f) && f !== 'preload.cjs')) {
  put(
    svc + '/' + file,
    read(file === 'offline-program.cjs' ? 'src-tauri/service/' + file : file).replaceAll(
      "require('electron')",
      "require('./host.cjs')",
    ),
  );
}

copy('src-tauri/service/host.cjs', svc + '/host.cjs');
put(svc + '/package.json', JSON.stringify({ version: pkg.version, qingyeRustOnly: true }));
for (const f of [
  'ui/i18n',
  'ui/ai/tools.json',
  win ? 'ui/sample-guide.pdf' : 'ui/sample-guide-mac.pdf',
  'ui/markdown/sample.md',
  'ui/markdown/zip.mjs',
  'vendor/markdown/katex',
])
  copy(f, svc + '/' + f);
copy('LICENSE', res + '/LICENSE-QingyePDF');
if (win) {
  copy(nativeDir, res, (file) => !/\.(xml|pdb)$/i.test(file));
} else {
  run('swiftc', '-O', 'src-tauri/native.swift', '-o', res + '/native');
  run('sips', '-s', 'format', 'icns', 'build/icons/icon-256.png', '--out', res + '/icon.icns');
  put(
    app + '/Contents/Info.plist',
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>QingyePDF</string>
<key>CFBundleExecutable</key><string>QingyePDF</string>
<key>CFBundleIdentifier</key><string>com.qingye.pdf.tauri</string>
<key>CFBundleIconFile</key><string>icon.icns</string>
<key>CFBundleShortVersionString</key><string>${pkg.version}</string>
<key>CFBundleVersion</key><string>${pkg.version}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
<key>CFBundleDocumentTypes</key><array><dict><key>CFBundleTypeRole</key><string>Editor</string><key>LSHandlerRank</key><string>Alternate</string><key>CFBundleTypeExtensions</key><array>${['pdf', 'md', 'markdown', 'docx', 'xlsx', 'pptx', 'doc', 'ppt', 'xls', 'odt', 'ods', 'odp', 'rtf'].map((e) => '<string>' + e + '</string>').join('')}</array></dict></array>
</dict></plist>`,
  );
  run('codesign', '--force', '--sign', '-', app);
}
const bytes = fs.readdirSync(app, { recursive: true }).reduce((total, f) => {
  const stat = fs.lstatSync(path.join(app, f));
  return total + (stat.isFile() ? stat.size : 0);
}, 0);
console.log(app, (bytes / 1e6).toFixed(1), 'MB');
if (bytes >= 100000000) throw Error('Application exceeds 100 MB');
