// Checks that the JS package and the Rust crate give the same answers: runs
// each one's dump (packages/js/scripts/dump.ts, packages/rust/examples/dump.rs)
// and compares them. Run by `pnpm test:packages`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const run = (cmd: string, args: string[], cwd: string) =>
  JSON.parse(execFileSync(cmd, args, { cwd, maxBuffer: 1 << 30, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })) as Record<string, unknown>;

const js = run(process.execPath, ['scripts/dump.ts'], path.join(HERE, 'js'));
const rust = run('cargo', ['run', '--quiet', '--example', 'dump'], path.join(HERE, 'rust'));

assert.deepEqual(Object.keys(rust).sort(), Object.keys(js).sort(), 'the same patches');
for (const id of Object.keys(js)) {
  // Per patch, so a mismatch names where it is.
  for (const key of Object.keys(js[id] as object)) {
    assert.deepEqual((rust[id] as Record<string, unknown>)[key], (js[id] as Record<string, unknown>)[key], `${id} ${key}`);
  }
}
console.log(`The JS package and the Rust crate agree on ${Object.keys(js).join(', ')}.`);
