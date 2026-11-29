#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { privacyScope, privacyInspection, privacyErasure } from '../src/privacy.js';

const help = `Usage (run with Node.js 24):
  node scripts/privacy-delete.mjs inspect|erase --config PATH --database UUID
    --mode test|live --account acct_... --judge UUID --local|--remote
    [--confirm MODE:DATABASE_UUID:JUDGE_UUID]

inspect prints metadata and presence flags only; erase irreversibly clears content
and resume credentials. It does not refund, delete upstream data or browser history,
or remove backup versions. Verify the requester's authority and chosen scope first.
The JUDGES_DB binding must match the explicit database UUID; no default target is used.
`;

export function parseOptions(args) {
  if (args.length === 1 && args[0] === '--help') return null;
  const [action, ...rest] = args;
  if (!['inspect', 'erase'].includes(action)) throw new Error('Choose inspect or erase');
  const options = { action };
  const valued = new Set(['config', 'database', 'mode', 'account', 'judge', 'confirm']);
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i].replace(/^--/, '');
    if (rest[i] !== `--${name}` || Object.hasOwn(options, name)) throw new Error('Invalid or duplicate option');
    if (['local', 'remote'].includes(name)) options[name] = true;
    else if (valued.has(name) && rest[i + 1] && !rest[i + 1].startsWith('--')) options[name] = rest[++i];
    else throw new Error('Unknown option or missing value');
  }
  if (!options.config || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(options.database) ||
      Boolean(options.local) === Boolean(options.remote)) throw new Error('Specify config, database UUID and exactly one location');
  privacyScope({ judgeId: options.judge, mode: options.mode, account: options.account });
  const confirmation = `${options.mode}:${options.database}:${options.judge}`;
  if (action === 'erase' && options.confirm !== confirmation) throw new Error('Exact MODE:DATABASE_UUID:JUDGE_UUID confirmation is required');
  return options;
}

export function validateTarget(config, options) {
  const databases = config.d1_databases?.filter(db => db.binding === 'JUDGES_DB');
  if (databases?.length !== 1 || databases[0].database_id !== options.database ||
      (config.vars?.PAYMENT_MODE !== undefined && config.vars.PAYMENT_MODE !== options.mode) ||
      (config.vars?.STRIPE_ACCOUNT_ID !== undefined && config.vars.STRIPE_ACCOUNT_ID !== options.account)) {
    throw new Error('Config binding, database UUID, mode or Stripe account does not match the explicit target');
  }
}

function execute(options, sql) {
  let output;
  try {
    output = execFileSync(process.execPath, [
      fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url)),
      'd1', 'execute', 'JUDGES_DB', '--config', resolve(options.config),
      options.remote ? '--remote' : '--local', '--json', '--command', sql
    ], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    // Don't dump Wrangler diagnostics or environment/credential details into case logs.
    throw new Error('D1 operation failed; confirm configuration, migration 0003 and Cloudflare access. Inspect before retrying.');
  }
  const results = JSON.parse(output);
  if (!Array.isArray(results) || !results.length || results.some(result => result.success !== true)) {
    throw new Error('D1 did not confirm success; inspect before retrying');
  }
  return results.flatMap(result => result.results ?? []);
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (!options) return console.log(help);
  const { unstable_readConfig } = await import('wrangler');
  validateTarget(unstable_readConfig({ config: resolve(options.config) }), options);
  const scope = privacyScope({ judgeId: options.judge, mode: options.mode, account: options.account });
  const before = execute(options, privacyInspection(scope));
  if (before.length !== 1) throw new Error('No unique JUDGE matches the environment and account; nothing changed');
  if (options.action === 'erase') execute(options, privacyErasure(scope));
  const rows = options.action === 'erase' ? execute(options, privacyInspection(scope)) : before;
  if (rows.length !== 1) throw new Error('Post-operation inspection unavailable; verify the case manually');
  if (options.action === 'erase' && (rows[0].has_content || rows[0].has_authentication || rows[0].content_deleted_at == null)) {
    throw new Error('Content erasure was not confirmed; inspect before any completion notice');
  }
  console.log(JSON.stringify({ database: options.database, location: options.remote ? 'remote' : 'local',
    mode: options.mode, action: options.action, record: rows[0] }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
