// Run the packaged app against a fresh profile, never the reader's documents.
'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const win = process.platform === 'win32';
const root = path.resolve(__dirname, '..'),
  app = win
    ? path.join(root, 'dist/tauri/win-x64')
    : path.join(root, 'dist/tauri/mac-' + process.arch + '/QingyePDF.app');
const run = fs.mkdtempSync(path.join(root, 'dist/tauri/check-'));
const size = fs.readdirSync(app, { recursive: true }).reduce((total, name) => {
  const stat = fs.lstatSync(path.join(app, name));
  return total + (stat.isFile() ? stat.size : 0);
}, 0);
assert.ok(size > 10000000 && size < 100000000);
if (!win) execFileSync('codesign', ['--verify', '--strict', app]);
const res = win ? app : path.join(app, 'Contents/Resources');
for (const name of ['pandoc', 'libreoffice', 'app.asar', '../Frameworks/Electron Framework.framework'])
  assert.ok(!fs.existsSync(path.join(res, name)));
const env = {
  ...process.env,
  PATH: win ? process.env.PATH : '/usr/bin:/bin',
  QY_TAURI_TEST: '1',
  QINGYE_PROFILE_DIR: path.join(run, 'profile'),
  QINGYE_AGENT_DIR: run,
};
const file = path.join(run, '打开测试.md');
fs.writeFileSync(file, '# 本地文件打开测试');
fs.writeFileSync(
  path.join(run, 'next-open.json'),
  JSON.stringify([path.join(run, 'outputs', 'Markdown 示例.docx')]),
);
const child = spawnSync(path.join(app, win ? 'QingyePDF.exe' : 'Contents/MacOS/QingyePDF'), [file], {
  cwd: run,
  env,
  encoding: 'utf8',
  timeout: 100000,
});
const output = child.stdout + child.stderr;
console.log(output);
fs.writeFileSync(path.join(run, 'smoke.log'), output);
assert.equal(child.status, 0, child.error?.message);
assert.match(output, /smoke: PASS/);
const temp = output.match(/^Runtime directory: (.+)$/m);
assert.ok(temp && !fs.existsSync(temp[1]), 'temporary runtime should be removed on exit');
assert.doesNotMatch(output, /smoke: FAIL|WebView: (?!smoke:)/);
const folder = path.join(run, 'outputs');
const files = fs.readdirSync(folder);
assert.equal(files.filter((f) => f.endsWith('.pdf')).length, 3);
const bytes = (ext) =>
  fs.readFileSync(
    path.join(
      folder,
      files.find((f) => f.endsWith('.' + ext)),
    ),
  );
assert.match(bytes('md').toString(), /青页测试/);
assert.equal(bytes('pdf').subarray(0, 5).toString(), '%PDF-');
assert.equal(bytes('png').subarray(1, 4).toString(), 'PNG');
const xml = require('../pandoc-markdown.cjs')
  .readZip(bytes('docx'))
  .find((f) => f.name === 'word/document.xml');
assert.match(xml.data.toString(), /青页测试/);
for (const entry of fs.readdirSync(app, { recursive: true }))
  assert.doesNotMatch(
    entry,
    /(?:^|\/)(?:backend|ocr|QingyeWorker|(?:lib)?python[^/]*|tesseract)(?:\/|$)|\.py[co]?$|\.traineddata$/i,
  );
if (win) {
  const helper = path.join(res, 'native.exe');
  const secret = Buffer.from('青页-加密测试');
  const encrypted = execFileSync(helper, ['encrypt'], { input: secret });
  assert.notDeepEqual(encrypted, secret);
  assert.deepEqual(execFileSync(helper, ['decrypt'], { input: encrypted }), secret);
  console.log('Verified WebView2 smoke, DPAPI, PDF/PNG/Word outputs', size, 'bytes', folder);
  return;
}
const bin = fs.mkdtempSync(path.join(run, 'bin-'));
try {
  for (const name of ['node', 'qingye-convert']) {
    fs.writeFileSync(
      path.join(bin, name),
      require('node:zlib').zstdDecompressSync(fs.readFileSync(path.join(res, name + '.zst'))),
      { mode: 0o700 },
    );
  }
  const runWithApp = (...args) =>
    execFileSync(path.join(bin, 'node'), args, {
      cwd: root,
      env: {
        ...process.env,
        PATH: win ? process.env.PATH : '/usr/bin:/bin',
        QINGYE_TEST_RESOURCES: res,
        QY_DESKTOP: path.join(app, win ? 'QingyePDF.exe' : 'Contents/MacOS/QingyePDF'),
      },
      stdio: 'inherit',
    });
  runWithApp('scripts/verify-tauri.mjs', folder);
  runWithApp('--test', 'test/offline.test.cjs', 'test/tauri-pdf.cjs');
} finally {
  fs.rmSync(bin, { recursive: true, force: true });
}
console.log('Verified', size, 'bytes', folder);
