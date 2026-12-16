// Opens Word / Excel / PowerPoint (and other office formats) as PDF with LibreOffice (MPL-2.0), which
// the first conversion downloads (office-engine.cjs; vendor/libreoffice in a source checkout). The source file is copied into a private
// staging folder and converted headless with an isolated, macro-locked user profile; the original is
// never touched. Results are cached by content digest so reopening an unchanged file is instant.
const native = require('./rust-engine.cjs');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { installDir, executableIn } = require('./office-engine.cjs');

const OFFICE_EXTENSIONS = new Set(['.doc', '.docx', '.docm', '.dot', '.dotx', '.odt', '.ott', '.rtf', '.wps', '.wpt',
  '.xls', '.xlsx', '.xlsm', '.xlsb', '.xlt', '.xltx', '.ods', '.ots', '.csv', '.et',
  '.ppt', '.pptx', '.pptm', '.pps', '.ppsx', '.pot', '.potx', '.odp', '.otp', '.dps', '.vsd', '.vsdx', '.pub']);
// Formats that are ZIP packages (OOXML, OpenDocument). LibreOffice opens anything it cannot parse as
// plain text, so a damaged or renamed file would "convert" into a page of its bytes; refuse it instead.
const ZIP_FORMATS = new Set(['.docx', '.docm', '.dotx', '.odt', '.ott', '.xlsx', '.xlsm', '.xlsb', '.xltx', '.ods', '.ots', '.pptx', '.pptm', '.ppsx', '.potx', '.odp', '.otp', '.vsdx']);
function checkPackage(file, source) {
  if (!source.length) throw new Error('文件是空的，无法转换。');
  if (ZIP_FORMATS.has(path.extname(file).toLowerCase()) && source.subarray(0, 4).toString('binary') !== 'PK\x03\x04') throw new Error('文件已损坏，或不是有效的 Office 文档（扩展名与内容不符），无法转换。');
}
const isOffice = file => typeof file === 'string' && OFFICE_EXTENSIONS.has(path.extname(file).toLowerCase());

// QINGYE_LIBREOFFICE_DIR lets the packaged smoke suites use the engine the build machine prepared.
function engineRoots({ packaged, resources, engineDir } = {}) {
  return [process.env.QINGYE_LIBREOFFICE_DIR, packaged ? path.join(resources, 'libreoffice') : path.join(__dirname, 'vendor', 'libreoffice'), engineDir && installDir(engineDir)].filter(Boolean);
}
const engineRoot = options => !native.only && engineRoots(options).find(root => fsSync.existsSync(executableIn(root)));
function sofficePath(options) { const root = engineRoot(options); return root ? executableIn(root) : null; }
function engineInfo(options) {
  try { const m = JSON.parse(fsSync.readFileSync(path.join(engineRoot(options), 'manifest.json'), 'utf8').replace(/^\uFEFF/, '')); return { name: m.name, version: m.version }; } catch { return null; }
}

// User profile: never run document macros, no first-start wizard, no update checks or remote fetches.
const PROFILE_XCU = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Setup/Office"><prop oor:name="FirstStartWizardCompleted" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Jobs/Jobs/org.openoffice.Office.Jobs:Job['UpdateCheck']/Arguments"><prop oor:name="AutoCheckEnabled" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="UseOpenCL" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
</oor:items>`;
async function ensureProfile(dir) {
  const user = path.join(dir, 'user');
  await fs.mkdir(user, { recursive: true });
  const file = path.join(user, 'registrymodifications.xcu');
  if (!(await fs.stat(file).catch(() => null))) await fs.writeFile(file, PROFILE_XCU, 'utf8');
}

function abortError() { const e = new Error('已取消打开。'); e.code = 'OFFICE_CANCELED'; return e; }
function run(exe, args, { signal, timeout }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '', failure = null;
    const stop = error => {
      if (failure) return; failure = error;
      if (process.platform === 'win32' && child.pid) spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
      else child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop(new Error('转换超时：文件可能过大或过于复杂。')), timeout); timer.unref();
    const cancel = () => stop(abortError()); signal?.addEventListener('abort', cancel, { once: true });
    child.stdout.on('data', () => {}); child.stderr.on('data', d => { if (stderr.length < 20000) stderr += d; });
    child.on('error', error => { clearTimeout(timer); reject(failure || error); });
    child.on('close', code => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); if (failure) reject(failure); else resolve({ code, stderr }); });
  });
}

// One conversion at a time: a LibreOffice user profile cannot be shared by concurrent instances.
let queue = Promise.resolve(), pending = 0, warmed = false;
function serial(task) { pending++; const next = queue.then(task, task).finally(() => { pending--; }); queue = next.catch(() => {}); return next; }
// Waits for the queue but gives up as soon as the caller cancels (the task then skips itself).
function queued(task, signal) {
  const run = serial(task);
  if (!signal) return run;
  return new Promise((resolve, reject) => {
    const cancel = () => reject(abortError());
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    run.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}
const convertArgs = (profileDir, stage, input) => ['--headless', '--invisible', '--norestore', '--nologo', '--nodefault', '--nolockcheck', '--nofirststartwizard',
  `-env:UserInstallation=${pathToFileURL(profileDir).href}`, '--convert-to', 'pdf', '--outdir', stage, input];

/**
 * Converts `file` to PDF bytes. options: { packaged, resources, engineDir, ensureEngine, profileDir,
 * cacheDir, signal, timeout, onProgress }. onProgress receives { stage, text } with stage reading →
 * cached | (downloading → installing, when the engine is fetched) | queued → starting (first
 * conversion of the session) | converting. ensureEngine({ signal, onProgress }) installs a missing
 * engine. Throws a readable error if there is no engine or the file cannot be read.
 */
async function toPdf(file, { preferRust = false, packaged = false, resources = '', engineDir, ensureEngine, profileDir, cacheDir, signal, timeout = 180000, onProgress = () => {} } = {}) {
  const name = path.basename(file);
  // Canceling means the same on every path: before reading, after reading and on a cache hit.
  const stopIfCanceled = () => { if (signal?.aborted) throw abortError(); };
  stopIfCanceled();
  onProgress({ stage: 'reading', text: `正在读取 ${name}…` });
  const source = await fs.readFile(file);
  stopIfCanceled();
  if (source.length > 512 * 1024 * 1024) throw new Error('文件超过 512 MB，无法转换。');
  checkPackage(file, source);
  const digest = crypto.createHash('sha256').update(source).digest('hex');
  const caps = (native.only || preferRust) ? await native.capabilities() : null;
  const ext = native.format(file);
  const rust = caps?.inputs.includes(ext);
  if (native.only && !rust) throw new Error('青页 Rust 暂不支持此 Office 格式。请用兼容版打开。');
  const layout = rust && caps.layout.includes(ext);
  const engine = rust ? { name:'Qingye Rust', version:caps.version, layout } : null;
  const cacheKey = rust ? 'rust-' + crypto.createHash('sha256').update(caps.version + ':' + ext + ':' + digest).digest('hex') : digest;
  const cached = cacheDir && path.join(cacheDir, cacheKey + '.pdf');
  if (cached) { const hit = await fs.readFile(cached).catch(() => null); if (hit?.length) { stopIfCanceled(); onProgress({ stage: 'cached', text: `${name} 未改动，使用上次的转换结果` }); return { bytes: hit, cached: true, digest, engine }; } }
  if (rust) {
    return queued(async () => {
      stopIfCanceled();
      onProgress({ stage:'converting', text: layout ? '青页 Rust 正在排版 Office 文档…' : '青页 Rust 正在重排内容，原版式可能变化…' });
      try {
        const {bytes, warnings} = await native.convert({ source, from:ext, to:'pdf', flags:layout ? ['--layout'] : [], signal, timeout });
        stopIfCanceled();
        if (cached) {
          await fs.mkdir(cacheDir,{ recursive:true });
          await fs.writeFile(cached, bytes).catch(() => {});
          await trimCache(cacheDir);
        }
        return {bytes, digest, cached:false, engine, warnings};
      } catch (error) { stopIfCanceled(); throw error; }
    }, signal);
  }
  // After the cache: a file converted earlier opens without the engine, and a damaged one is refused
  // before anything is downloaded for it.
  if (!sofficePath({ packaged, resources, engineDir }) && ensureEngine) await ensureEngine({ signal, onProgress });
  const exe = sofficePath({ packaged, resources, engineDir });
  if (!exe) throw new Error('LibreOffice 转换引擎尚未安装，无法转换此文件。');
  if (pending) onProgress({ stage: 'queued', text: `${name} 正在排队，等待前一个文件转换完成…` });
  return queued(async () => {
    if (signal?.aborted) throw abortError();
    onProgress(warmed ? { stage: 'converting', text: `正在把 ${name} 转换为 PDF…` } : { stage: 'starting', text: `正在启动转换引擎并转换 ${name}（首次约需几秒）…` });
    await ensureProfile(profileDir);
    const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'qy-office-'));
    try {
      // ASCII name in a short folder: avoids path-length and code-page issues in the converter.
      const input = path.join(stage, 'input' + path.extname(file).toLowerCase());
      await fs.writeFile(input, source);
      const result = await run(exe, convertArgs(profileDir, stage, input), { signal, timeout });
      const out = path.join(stage, 'input.pdf');
      const bytes = await fs.readFile(out).catch(() => null);
      if (!bytes?.length || bytes.subarray(0, 4).toString() !== '%PDF') throw new Error('LibreOffice 无法转换此文件' + (result.stderr.trim() ? '：' + result.stderr.trim().split(/\r?\n/).at(-1).slice(0, 300) : '（文件可能已损坏、受密码保护或格式不受支持）。'));
      warmed = true;
      if (cached) { await fs.mkdir(cacheDir, { recursive: true }); await fs.writeFile(cached, bytes).catch(() => {}); await trimCache(cacheDir); }
      return { bytes, cached: false, digest };
    } finally {
      const actual = path.resolve(stage);
      if (path.dirname(actual) === path.resolve(os.tmpdir()) && path.basename(actual).startsWith('qy-office-')) await fs.rm(actual, { recursive: true, force: true });
    }
  }, signal);
}

// Warm-up: one tiny conversion while the app is idle creates the user profile and pulls the engine
// into the OS file cache, so the first real Office file opens in ~2 s instead of ~7 s.
async function prewarm({ packaged = false, resources = '', engineDir, profileDir } = {}) {
  const exe = sofficePath({ packaged, resources, engineDir });
  if (!exe || warmed || pending) return false;
  return serial(async () => {
    if (warmed) return false;
    await ensureProfile(profileDir);
    const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'qy-office-'));
    try {
      const input = path.join(stage, 'warmup.txt');
      await fs.writeFile(input, 'Qingye');
      await run(exe, convertArgs(profileDir, stage, input), { timeout: 120000 });
      warmed = await fs.stat(path.join(stage, 'warmup.pdf')).then(() => true, () => false);
      return warmed;
    } catch { return false; }
    finally { await fs.rm(stage, { recursive: true, force: true }); }
  });
}
const isWarm = () => warmed;

// Keeps the conversion cache under ~1 GB, oldest first.
async function trimCache(dir, limit = 1024 * 1024 * 1024) {
  const files = await Promise.all((await fs.readdir(dir).catch(() => [])).filter(n => /^(?:rust-)?[\da-f]{64}\.pdf$/.test(n)).map(async name => ({ name, stat: await fs.stat(path.join(dir, name)) })));
  let total = files.reduce((n, f) => n + f.stat.size, 0);
  for (const f of files.sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs)) { if (total <= limit) break; await fs.rm(path.join(dir, f.name), { force: true }); total -= f.stat.size; }
}

module.exports = { checkPackage, OFFICE_EXTENSIONS, isOffice, sofficePath, engineInfo, toPdf, prewarm, isWarm, trimCache, PROFILE_XCU };
