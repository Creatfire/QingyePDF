// Word / Excel / PowerPoint and other office files open as an unsaved PDF converted by LibreOffice
// (downloaded on first use, office-engine.cjs); the original file is never modified and Save asks where to write the PDF.
// Each conversion is a job the renderer shows as a progress card (stage, elapsed time, cancel).
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const native = require('./rust-engine.cjs');
const officeEngine = require('./office-engine.cjs');
const { randomUUID, createHash } = require('node:crypto');

/**
 * @param ctx app, T, command, documents, metadata, documentById, preferences, persist, key,
 *   watchFile(id, file, onChange), officeConvert, fetch (for the engine download), confirmEngine(pkg),
 *   quiet (automated runs skip warm-up and never download).
 */
function createOfficeTasks(ctx) {
  const { app, T, TF, command, documents, metadata, documentById, preferences, persist, key, watchFile, officeConvert, fetch, confirmEngine, quiet } = ctx;
  const jobs = new Map();
  const engineDir = () => path.join(app.getPath('userData'), 'engines', 'libreoffice');
  let installer = null;
  const canInstall = () => !native.only && !quiet && !!officeEngine.packageFor();
  // Same question and same download for every entry: opening a file, the tools, the conversion center.
  const ensureEngine = ({ signal, onProgress } = {}) => {
    installer ??= officeEngine.createInstaller({ engineDir: engineDir(), fetch, confirm: confirmEngine });
    return installer({ signal, onProgress: p => onProgress?.(engineProgress(p)) });
  };
  const engineProgress = p => p.stage === 'installing'
    ? { stage: 'installing', text: T('正在安装转换引擎，请稍候…'), done: 0, total: 1 }
    : { stage: 'downloading', text: TF('正在下载转换引擎：{received} / {total} MB（{percent}%）', { received: officeEngine.MB(p.received), total: officeEngine.MB(p.total), percent: Math.floor(p.received / p.total * 100) }), done: officeEngine.MB(p.received), total: officeEngine.MB(p.total) };
  const options = () => ({ preferRust: true, packaged: app.isPackaged, resources: process.resourcesPath, engineDir: engineDir(), ensureEngine: canInstall() ? ensureEngine : undefined, profileDir: path.join(app.getPath('userData'), 'libreoffice-profile'), cacheDir: path.join(app.getPath('userData'), 'office-cache') });
  const progress = data => command('office-progress', data);

  function newJob(file) {
    const job = { id: randomUUID(), file, name: path.basename(file), controller: new AbortController(), started: Date.now() };
    jobs.set(job.id, job); progress({ id: job.id, name: job.name, stage: 'waiting', text: T('等待打开') });
    return job;
  }
  function remember(file) {
    preferences.recent = [{ path: file, name: path.basename(file), kind: 'office', state: {}, opened: Date.now() }, ...preferences.recent.filter(r => key(r.path) !== key(file))].slice(0, 30);
  }
  async function open(file, job = newJob(file)) {
    try {
      const existing = [...documents.values()].find(r => r.source && key(r.source) === key(file));
      if (existing) { if (existing.forgotten) { existing.forgotten = null; remember(file); } progress({ id: job.id, stage: 'done', text: T('已打开') }); return metadata(existing); }
      const result = await officeConvert.toPdf(file, { ...options(), signal: job.controller.signal, onProgress: p => progress({ id: job.id, name: job.name, ...p }) });
      const record = { id: randomUUID(), name: path.parse(file).name + '.pdf', path: null, hash: null, source: file, sourceDigest: result.digest, state: {} };
      documents.set(record.id, record); remember(file); watchSource(record);
      if (!preferences.officeUsed) { preferences.officeUsed = true; persist().catch(() => {}); }
      const seconds = result.cached ? 0 : Math.max(1, Math.round((Date.now() - job.started) / 1000));
      progress({ id: job.id, stage: 'loading', text: T('正在载入 PDF…') });
      if (result.engine) command('status', result.engine.layout ? '已用青页 Rust 排版，请核对字体、分页和图表。原文件未改动。' : '已用青页 Rust 重排内容，复杂版式可能变化。原文件未改动。');
      else command('status', T('已将 {name} 以 PDF 形式打开（{seconds} 秒）；原文件未改动，保存时另存为 PDF。').replace('{name}', job.name).replace('{seconds}', String(seconds)));
      return { ...metadata(record), bytes: result.bytes, officeJob: job.id, converted: { from: job.name, engine: result.engine || officeConvert.engineInfo(options()) } };
    } catch (error) {
      progress({ id: job.id, stage: error.code === 'OFFICE_CANCELED' ? 'canceled' : 'error', text: error.code === 'OFFICE_CANCELED' ? T('已取消') : error.message });
      throw error;
    } finally { jobs.delete(job.id); }
  }
  // The Word / Excel / PowerPoint original changed after it was opened: offer to convert it again.
  function watchSource(record) {
    watchFile(record.id, record.source, async () => {
      if (!documents.has(record.id)) return;
      const raw = await fs.readFile(record.source).catch(() => null);
      const now = raw ? createHash('sha256').update(raw).digest('hex') : 'deleted';
      if (now !== record.sourceDigest && record.notified !== now) { record.notified = now; command('office-source-changed', { id: record.id, name: path.basename(record.source), deleted: !raw }); }
    });
  }
  // Idle warm-up once the user has opened an Office file before (first real conversion ~2 s, not ~7 s).
  function scheduleWarmup() {
    if (native.only || !preferences.officeUsed || quiet) return;
    setTimeout(() => { officeConvert.prewarm(options()).catch(() => {}); }, 15000).unref?.();
  }
  function register(handle) {
    handle('office-cancel', id => { const job = jobs.get(id); if (job) job.controller.abort(); return !!job; });
    // Convert the original again after it changed; the renderer replaces the tab's document.
    handle('office-reconvert', async id => {
      const record = documentById(id); if (!record.source) throw new Error('这个标签不是由 Office 文件转换而来。');
      const job = newJob(record.source);
      try {
        const result = await officeConvert.toPdf(record.source, { ...options(), signal: job.controller.signal, onProgress: p => progress({ id: job.id, name: job.name, ...p }) });
        record.sourceDigest = result.digest; record.notified = null;
        progress({ id: job.id, stage: 'done', text: T('已重新转换') });
        return { bytes: result.bytes };
      } catch (error) { progress({ id: job.id, stage: error.code === 'OFFICE_CANCELED' ? 'canceled' : 'error', text: error.message }); if (error.code === 'OFFICE_CANCELED') return null; throw error; }
      finally { jobs.delete(job.id); }
    });
  }
  return { options, canInstall, newJob, open, scheduleWarmup, register, jobs };
}

module.exports = { createOfficeTasks };
