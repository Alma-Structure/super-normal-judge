import { copyFile, lstat, mkdir, rm } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const output = new URL('worker/dist/assets/', root);
const files = ['index.html', 'app.js', 'judge-api.mjs', 'styles.css', 'assets/super-normal.svg'];

// Publish only this explicit allowlist, never the repository or Worker directory.
// Reject symlinks so a local link cannot accidentally publish another file.
for (const file of files) {
  if (!(await lstat(new URL(file, root))).isFile()) {
    throw new Error(`Expected a regular asset file: ${file}`);
  }
}
for (const directory of ['assets/', 'worker/dist/', 'worker/dist/assets/']) {
  const info = await lstat(new URL(directory, root)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (info && !info.isDirectory()) throw new Error(`Expected a regular directory: ${directory}`);
}

// This directory contains only generated, ignored deployment assets.
await rm(output, { recursive: true, force: true });
await mkdir(new URL('assets/', output), { recursive: true });
for (const file of files) {
  await copyFile(new URL(file, root), new URL(file, output));
}
console.log(`Prepared ${files.length} public frontend files in worker/dist/assets.`);
