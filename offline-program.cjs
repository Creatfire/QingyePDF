'use strict';
const fs = require('node:fs/promises'),
  path = require('node:path');
async function resolveProgram(packaged, resources) {
  const engine = process.platform === 'win32' ? 'QingyeWorker.exe' : 'QingyeWorker';
  const executable = packaged
    ? path.join(resources, 'backend', engine)
    : path.join(__dirname, 'backend', 'bin', 'QingyeWorker', engine);
  try {
    await fs.access(executable);
    // In a source checkout a frozen worker older than backend/worker.py would hide new actions.
    if (!packaged) {
      const [exe, src] = await Promise.all([
        fs.stat(executable),
        fs.stat(path.join(__dirname, 'backend', 'worker.py')),
      ]);
      if (src.mtimeMs > exe.mtimeMs) throw new Error('stale frozen worker');
    }
    return { program: executable, baseArgs: [] };
  } catch {
    if (packaged) throw new Error('本地处理引擎缺失，请重新解压完整发布包。');
    const python =
      process.platform === 'win32'
        ? path.join(__dirname, '.backend-build', 'Scripts', 'python.exe')
        : path.join(__dirname, '.backend-build', 'bin', 'python');
    return { program: python, baseArgs: [path.join(__dirname, 'backend', 'worker.py')] };
  }
}

module.exports = { resolveProgram };
