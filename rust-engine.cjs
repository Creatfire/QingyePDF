// SPDX-License-Identifier: AGPL-3.0-only
// Shared by the conversion center, Markdown IPC and the Office open/reload path.
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const only = process.env.QINGYE_RUST_ONLY === '1' || require('./package.json').qingyeRustOnly === true;
const bin = process.platform === 'win32' ? 'qingye-convert.exe' : 'qingye-convert';
const executable = process.env.QY_DESKTOP && process.resourcesPath ? path.join(path.dirname(process.execPath), bin) : process.resourcesPath && __dirname.includes('app.asar')
  ? path.join(process.resourcesPath, 'rust', bin)
  : path.join(__dirname, 'rust', 'qingye-convert', 'target', 'release', bin);
const run = (args, options) => require('./pandoc-engine.cjs').run(executable, args, options);
let probe;
function capabilities() {
  probe ??= Promise.all(['--version', '--formats'].map(flag => run([flag], { timeout: 10000 })))
    .then(([version, formats]) => ({ version: version.stdout.toString().trim(), ...JSON.parse(formats.stdout) }))
    .catch(error => { probe = null; if (only) throw error; return null; });
  return probe;
}
const format = file => path.extname(file).slice(1).toLowerCase();
async function convert({ file, source, from, to, files = [], flags = [], signal, timeout, base }) {
  const caps = await capabilities();
  if (!caps || !caps.inputs.includes(file ? format(file) : from) || !caps.outputs.includes(to))
    throw new Error('青页 Rust 暂不支持该格式。');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qy-rust-'));
  try {
    const input = file || path.join(dir, 'input.' + from);
    if (!file) await fs.writeFile(input, source, { flag: 'wx' });
    for (const {name, data} of files) {
      if (!/^[\w.-]+\.(?:png|jpeg|jpg|bib)$/i.test(name)) throw new Error('附加资源名无效。');
      await fs.writeFile(path.join(dir, name), Buffer.from(data), {flag:'wx'});
    }
    const output = path.join(dir, 'output.' + to);
    const args = [input, output, ...flags];
    if (base) args.push('--assets', base);
    const result = await run(args, { cwd:dir, signal, timeout });
    const bytes = await fs.readFile(output);
    if (to === 'pdf' && bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('未生成有效 PDF。');
    return { bytes, warnings: result.stderr, version: caps.version, engine: 'rust' };
  } finally { await fs.rm(dir, { recursive:true, force:true }); }
}
async function combine(inputs, to, flags, signal, progress) {
  if (flags.includes('--layout')) throw new Error('多份 Office 文件保留版式时，请选分别转换。');
  let total = 0;
  const parts = [];
  for (const [index,file] of inputs.entries()) {
    progress?.('正在合并文档 ' + (index + 1) + ' / ' + inputs.length);
    const {bytes} = await convert({file, to:'md', flags:['--portable'], signal});
    total += bytes.length;
    if (total > 128 * 1024 * 1024) throw new Error('合并内容超过 128 MiB。');
    parts.push(bytes, Buffer.from('\n\n'));
  }
  return convert({source:Buffer.concat(parts),from:'md',to,flags,signal});
}
async function paste(html) {
  const source = require('./pandoc-markdown.cjs').cleanClipboardHtml(html)
    .replace(/<\/?span\b[^>]*>/gi,'');
  const {bytes} = await convert({source, from:'html', to:'md', timeout:20000});
  return bytes.toString('utf8').replace(/^\|.*\|$/gm, row => row.replace(/ +\|/g,' |')).replace(/^(\s*)([-*+]|\d+[.)]) +(?=\S)/gm,'$1$2 ').trim();
}
module.exports = { only, capabilities, executable, format, convert, combine, paste };
