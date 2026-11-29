import { spawnSync } from 'node:child_process';
const mode = process.argv[2];
const args = mode === 'dev' ? ['dev', '--local', '--ip', '127.0.0.1']
  : mode === 'check' ? ['deploy', '--dry-run'] : null;
if (!args) throw new Error('Only local dev and dry-run check are supported');
const cli = new URL('../worker/node_modules/wrangler/bin/wrangler.js', import.meta.url);
const result = spawnSync(process.execPath, [cli.pathname, ...args], {
  cwd: new URL('../worker/', import.meta.url),
  env: { ...process.env, SNJ_LOCAL_WORKER_BUILD: 'true' },
  stdio: 'inherit'
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
