// SPDX-License-Identifier: AGPL-3.0-only
// Standalone PDF daemon. Only the main process supplies job paths.
import fs from 'node:fs';
import { run } from './job.mjs';
import { createInterface } from 'node:readline';
const reply = (value) => process.stdout.write(JSON.stringify(value) + '\n');
console.log = console.info = console.warn = console.error;
reply({ ready: true });
for await (const line of createInterface({ input: process.stdin })) {
  let id;
  try {
    const message = JSON.parse(line);
    id = message.id;
    const job = JSON.parse(fs.readFileSync(message.job, 'utf8'));
    reply({ id, ok: true, ...(await run(job)) });
  } catch (e) {
    reply({ id, ok: false, error: String(e.message || e).slice(0, 1000) });
  }
}
