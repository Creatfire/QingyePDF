const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { pdfBytes } = require('./core.cjs');

const actions = new Set(['inspect','normalize-annotations','notes-export','scan','sharpen','ocr-layer','export','encrypt','decrypt','organize','outline','compress','flatten','ocr','redact','text','stamp','image','page-stamp','number','watermark','shape','annotation','markup','form','crop','import','compare','redact-find','draw','annot-delete','annot-update','annot-batch','pages-plan','pages-split','pages-images']);
const IDLE_TTL_MS = 120_000;
const MAX_IDLE_WORKERS = 2;
const MAX_STDOUT_LINE = 8_000_000;
const workers = [];
let nextRequestId = 1;

function waitForAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    const finish = (callback, value) => { signal?.removeEventListener('abort', abort); callback(value); };
    const abort = () => finish(reject, new Error('任务已取消。'));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    Promise.resolve(promise).then(value => finish(resolve, value), error => finish(reject, error));
  });
}

async function resolveProgram(packaged, resources) {
  const engine = process.platform === 'win32' ? 'QingyeWorker.exe' : 'QingyeWorker';
  const executable = packaged ? path.join(resources, 'backend', engine) : path.join(__dirname, 'backend', 'bin', 'QingyeWorker', engine);
  try {
    await fs.access(executable);
    // In a source checkout a frozen worker older than backend/worker.py would hide new actions.
    if (!packaged) {
      const [exe, src] = await Promise.all([fs.stat(executable), fs.stat(path.join(__dirname, 'backend', 'worker.py'))]);
      if (src.mtimeMs > exe.mtimeMs) throw new Error('stale frozen worker');
    }
    return { program: executable, baseArgs: [] };
  } catch {
    if (packaged) throw new Error('本地处理引擎缺失，请重新解压完整发布包。');
    const python = process.platform === 'win32'
      ? path.join(__dirname, '.backend-build', 'Scripts', 'python.exe')
      : path.join(__dirname, '.backend-build', 'bin', 'python');
    return { program: python, baseArgs: [path.join(__dirname, 'backend', 'worker.py')] };
  }
}

function setIdleHandles(worker, idle) {
  const fn = idle ? 'unref' : 'ref';
  worker.child[fn]?.();
  worker.child.stdin?.[fn]?.();
  worker.child.stdout?.[fn]?.();
  worker.child.stderr?.[fn]?.();
}

function removeWorker(worker) {
  clearTimeout(worker.idleTimer);
  const idx = workers.indexOf(worker);
  if (idx >= 0) workers.splice(idx, 1);
}

function retireWorker(worker) {
  removeWorker(worker);
  try { worker.child.stdin?.end(); } catch {}
  try { worker.child.kill(); } catch {}
}

function spawnDaemon(key, program, baseArgs) {
  const child = spawn(program, [...baseArgs, '--daemon'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const worker = { key, child, busy: true, ready: false, idleTimer: null, buffer: '', stderrTail: '', stderrLines: '', current: null, waitReady: null };
  workers.push(worker);

  const readyPromise = new Promise((resolve, reject) => { worker.waitReady = { resolve, reject }; });

  const failPending = message => {
    const err = message instanceof Error ? message : new Error(message);
    if (worker.waitReady) { const w = worker.waitReady; worker.waitReady = null; w.reject(err); }
    if (worker.current) { const c = worker.current; worker.current = null; c.reject(err); }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    worker.buffer += chunk;
    if (worker.buffer.length > MAX_STDOUT_LINE) {
      failPending('处理结果过大。');
      retireWorker(worker);
      return;
    }
    let nl;
    while ((nl = worker.buffer.indexOf('\n')) >= 0) {
      const line = worker.buffer.slice(0, nl).trim();
      worker.buffer = worker.buffer.slice(nl + 1);
      if (!line) continue;
      let data;
      try { data = JSON.parse(line); } catch (error) { failPending(worker.stderrTail || error.message || '处理失败。'); retireWorker(worker); return; }
      if (!worker.ready && data.ready) {
        worker.ready = true;
        if (worker.waitReady) { const w = worker.waitReady; worker.waitReady = null; w.resolve(); }
        continue;
      }
      if (worker.current && (data.id == null || data.id === worker.current.id)) {
        const cur = worker.current;
        worker.current = null;
        if (!data.ok) cur.reject(new Error(data.error || '处理失败。'));
        else cur.resolve(data);
      }
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {
    worker.stderrTail = (worker.stderrTail + chunk).slice(-4000);
    worker.stderrLines += chunk;
    let at;
    while ((at = worker.stderrLines.indexOf('\n')) >= 0) {
      const line = worker.stderrLines.slice(0, at);
      worker.stderrLines = worker.stderrLines.slice(at + 1);
      if (line.startsWith('QINGYE_PROGRESS ') && worker.current?.onProgress) {
        try { worker.current.onProgress(JSON.parse(line.slice(16))); } catch {}
      }
    }
  });

  child.on('error', error => { removeWorker(worker); failPending(error); });
  child.on('close', code => {
    removeWorker(worker);
    failPending(worker.stderrTail || (code ? '处理引擎异常退出。' : '处理引擎已关闭。'));
  });

  return { worker, readyPromise };
}

function releaseWorker(worker) {
  if (!workers.includes(worker) || worker.child.killed || worker.child.exitCode !== null) { removeWorker(worker); return; }
  worker.busy = false;
  worker.stderrTail = '';
  worker.stderrLines = '';
  const idleCount = workers.filter(w => !w.busy).length;
  if (idleCount > MAX_IDLE_WORKERS) { retireWorker(worker); return; }
  setIdleHandles(worker, true);
  worker.idleTimer = setTimeout(() => { if (!worker.busy) retireWorker(worker); }, IDLE_TTL_MS);
  worker.idleTimer.unref?.();
}

async function acquireWorker(program, baseArgs) {
  const key = `${program}\0${baseArgs.join('\0')}`;
  const idle = workers.find(w => w.key === key && !w.busy && !w.child.killed && w.child.exitCode === null);
  if (idle) {
    clearTimeout(idle.idleTimer);
    idle.idleTimer = null;
    idle.busy = true;
    setIdleHandles(idle, false);
    return idle;
  }
  const { worker, readyPromise } = spawnDaemon(key, program, baseArgs);
  await readyPromise;
  return worker;
}

function shutdownOffline() {
  for (const worker of [...workers]) retireWorker(worker);
}

process.once('exit', shutdownOffline);

async function runOffline({ bytes, request, packaged = false, resources = '', assets = [], inputs = [], inputName = 'input.pdf', signal, onProgress }) {
  if (!request || !actions.has(request.action)) throw new Error('不支持的本地操作。');
  if (JSON.stringify(request).length > 2_000_000) throw new Error('操作参数过大。');
  if (signal?.aborted) throw new Error('任务已取消。');
  const job = await fs.mkdtemp(path.join(os.tmpdir(), 'qingye-job-'));
  try {
    const input = path.join(job, 'input' + path.extname(inputName).toLowerCase());
    await fs.writeFile(input, request.action === 'import' ? bytes : pdfBytes(bytes));
    const safe = { ...request };
    // Filesystem paths are supplied exclusively by the main process.
    delete safe.asset; delete safe.inputs; delete safe.tessdata;
    if (assets.length) { safe.asset = path.join(job, 'asset' + path.extname(assets[0].name)); await fs.writeFile(safe.asset, assets[0].bytes); }
    safe.inputs = [];
    for (let i = 0; i < inputs.length; i++) { const file = path.join(job, `merge-${i}.pdf`); await fs.writeFile(file, pdfBytes(inputs[i])); safe.inputs.push(file); }
    safe.tessdata = packaged ? path.join(resources, 'ocr') : path.join(__dirname, 'vendor', 'ocr');
    const output = path.join(job, 'output');
    const config = path.join(job, 'job.json');
    await fs.writeFile(config, JSON.stringify({ request: safe, input, output }));
    const { program, baseArgs } = await resolveProgram(packaged, resources);
    const worker = await acquireWorker(program, baseArgs);
    let terminated = false;
    const result = await new Promise((resolve, reject) => {
      const id = nextRequestId++;
      let done = false;
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
      const killAndReject = message => {
        if (done) return;
        done = true;
        terminated = true;
        cleanup();
        worker.current = null;
        retireWorker(worker);
        reject(new Error(message));
      };
      const onAbort = () => killAndReject('任务已取消。');
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) { onAbort(); return; }
      const timer = setTimeout(() => killAndReject('本地处理超过 15 分钟，已终止。'), 15 * 60 * 1000);
      worker.current = {
        id,
        onProgress,
        resolve: val => { if (done) return; done = true; cleanup(); resolve(val); },
        reject: err => { if (done) return; done = true; cleanup(); reject(err); },
      };
      try {
        worker.child.stdin.write(JSON.stringify({ id, job: config }) + '\n');
      } catch (error) {
        killAndReject(error.message || '发送任务失败。');
      }
    }).finally(() => {
      if (!terminated) releaseWorker(worker);
    });
    const files = [];
    for (const name of result.files || []) {
      if (!/^result\.(pdf|zip|txt|html|docx|xlsx|csv|pptx)$/.test(name)) throw new Error('处理引擎返回了非法文件名。');
      files.push({ name, bytes: await fs.readFile(path.join(output, name)) });
    }
    return { data: result.data, note: result.note || '', unchanged: !!result.unchanged, files };
  } finally { await fs.rm(job, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
}

module.exports = { runOffline, waitForAbort, shutdownOffline };
