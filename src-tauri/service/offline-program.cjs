'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

exports.resolveProgram = async function resolveProgram(_packaged, resources) {
  const worker = path.join(resources, 'service', 'pdf', 'worker.mjs');
  await fs.access(worker);
  return { program: process.execPath, baseArgs: [worker] };
};
