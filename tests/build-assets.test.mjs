import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

test('deployment assets contain only the unchanged public frontend files', async () => {
  const root = new URL('../', import.meta.url);
  execFileSync(process.execPath, [fileURLToPath(new URL('scripts/build-assets.mjs', root))]);
  const output = new URL('worker/dist/assets/', root);
  const expected = ['app.js', 'assets/super-normal.svg', 'index.html', 'judge-api.mjs', 'styles.css'];
  const entries = await readdir(output, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile()).map(entry =>
    relative(fileURLToPath(output), join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  assert.deepEqual(files.sort(), expected);
  for (const file of expected) {
    assert.deepEqual(await readFile(new URL(file, output)), await readFile(new URL(file, root)));
  }
  const config = JSON.parse(await readFile(new URL('worker/wrangler.jsonc', root), 'utf8'));
  assert.equal(config.assets.directory, './dist/assets');
  assert.deepEqual(config.assets.run_worker_first, ['/api/*']);
  assert.equal(config.assets.not_found_handling, 'none');
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.vars, { PAYMENT_MODE: 'legacy' });
  assert.equal(config.routes, undefined);
});
