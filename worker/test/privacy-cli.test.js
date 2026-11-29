import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseOptions, validateTarget } from '../scripts/privacy-delete.mjs';
import { privacyScope, privacyInspection } from '../src/privacy.js';
const id = '00000000-0000-4000-8000-000000000001';
const database = '00000000-0000-4000-8000-000000000002';
const args = ['--config', 'private.jsonc', '--database', database, '--mode', 'test', '--account', 'acct_test', '--judge', id, '--local'];
test('operator CLI fails closed without exact target, location and erase confirmation', () => {
  assert.equal(parseOptions(['inspect', ...args]).database, database);
  assert.throws(() => parseOptions(['erase', ...args]));
  assert.equal(parseOptions(['erase', ...args, '--confirm', `test:${database}:${id}`]).action, 'erase');
  assert.throws(() => parseOptions(['erase', ...args, '--confirm', `live:${database}:${id}`]));
  assert.throws(() => parseOptions(['inspect', ...args, '--remote']));
  assert.throws(() => parseOptions(['inspect', ...args, '--database', database]));
  assert.throws(() => privacyScope({ judgeId: "' OR 1=1", mode: 'test', account: 'acct_test' }));
  const projection = privacyInspection(privacyScope({ judgeId: id, mode: 'test', account: 'acct_test' }));
  assert.ok(!projection.includes('SELECT *'));
  assert.ok(!projection.includes('AS input'));
});


test('operator CLI requires config binding to match explicit database and mode', () => {
  const options = parseOptions(['inspect', ...args]);
  const config = { d1_databases: [{ binding: 'JUDGES_DB', database_id: database }], vars: { PAYMENT_MODE: 'test' } };
  assert.doesNotThrow(() => validateTarget(config, options));
  assert.throws(() => validateTarget({ ...config, vars: { PAYMENT_MODE: 'live' } }, options));
  assert.throws(() => validateTarget({ ...config, vars: { STRIPE_ACCOUNT_ID: 'acct_other' } }, options));
  assert.throws(() => validateTarget({ ...config, d1_databases: [{ binding: 'JUDGES_DB', database_id: id }] }, options));
});
