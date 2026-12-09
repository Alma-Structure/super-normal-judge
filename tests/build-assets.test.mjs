import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

test('deployment assets contain only the allowlisted files and accept separate legal pages', async t => {
  const root = new URL('../', import.meta.url);
  const build = fileURLToPath(new URL('scripts/build-assets.mjs', root));
  const env = { ...process.env };
  delete env.SNJ_LEGAL_DIR;
  delete env.SNJ_SANDBOX_HOST;
  delete env.SNJ_PUBLIC_HOST;
  execFileSync(process.execPath, [build], { env });
  const output = new URL('worker/dist/assets/', root);
  const expected = [
    'app.js', 'assets/apple-touch-icon.png', 'assets/favicon.ico', 'assets/og-image.png',
    'assets/super-normal.svg', 'commercial-disclosure.html', 'index.html', 'judge-api.mjs',
    'news.html', 'privacy.html', 'styles.css', 'terms.html'
  ];
  const entries = await readdir(output, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile()).map(entry =>
    relative(fileURLToPath(output), join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
  assert.deepEqual(files.sort(), expected);
  for (const file of expected) {
    assert.deepEqual(await readFile(new URL(file, output)), await readFile(new URL(file, root)));
  }
  const legalDirectory = await mkdtemp(join(tmpdir(), 'snj-legal-test-'));
  t.after(() => rm(legalDirectory, { recursive: true, force: true }));
  const policy = '<!doctype html><title>Deployment privacy page</title>';
  await writeFile(join(legalDirectory, 'privacy.html'), policy);
  const disclosure = '<!doctype html><title>Deployment commercial disclosure</title>';
  await writeFile(join(legalDirectory, 'commercial-disclosure.html'), disclosure);
  const terms = '<!doctype html><title>Deployment terms</title>';
  await writeFile(join(legalDirectory, 'terms.html'), terms);
  await writeFile(join(legalDirectory, 'operator-notes.txt'), 'Private operator notes');
  execFileSync(process.execPath, [build], {
    env: {
      ...env, SNJ_LEGAL_DIR: legalDirectory, SNJ_SANDBOX_HOST: 'judge-sandbox.example.com',
      SNJ_PUBLIC_HOST: 'judge.example.com'
    }
  });
  assert.equal(await readFile(new URL('_headers', output), 'utf8'),
    'https://judge-sandbox.example.com/*\n  X-Robots-Tag: noindex, nofollow\n');
  assert.match(await readFile(new URL('index.html', output), 'utf8'),
    /property="og:image" content="https:\/\/judge-sandbox\.example\.com\/assets\/og-image\.png"/);
  assert.equal(await readFile(new URL('privacy.html', output), 'utf8'), policy);
  assert.equal(await readFile(new URL('commercial-disclosure.html', output), 'utf8'), disclosure);
  assert.equal(await readFile(new URL('terms.html', output), 'utf8'), terms);
  await assert.rejects(readFile(new URL('operator-notes.txt', output)), { code: 'ENOENT' });
  await assert.rejects(readFile(new URL('sitemap.xml', output)), { code: 'ENOENT' });
  await assert.rejects(readFile(new URL('robots.txt', output)), { code: 'ENOENT' });
  execFileSync(process.execPath, [build], { env: { ...env, SNJ_PUBLIC_HOST: 'judge.example.com' } });
  assert.match(await readFile(new URL('index.html', output), 'utf8'),
    /property="og:image" content="https:\/\/judge\.example\.com\/assets\/og-image\.png"/);
  await assert.rejects(readFile(new URL('_headers', output)), { code: 'ENOENT' });
  const sitemap = await readFile(new URL('sitemap.xml', output), 'utf8');
  assert.match(sitemap, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  assert.deepEqual(Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), match => match[1]), [
    'https://judge.example.com/',
    'https://judge.example.com/news',
    'https://judge.example.com/privacy',
    'https://judge.example.com/commercial-disclosure',
    'https://judge.example.com/terms'
  ]);
  assert.equal(await readFile(new URL('robots.txt', output), 'utf8'),
    'User-agent: *\nDisallow: /api/\n\nSitemap: https://judge.example.com/sitemap.xml\n');
  const config = JSON.parse(await readFile(new URL('worker/wrangler.jsonc', root), 'utf8'));
  assert.equal(config.assets.directory, './dist/assets');
  assert.deepEqual(config.assets.run_worker_first, ['/api/*']);
  assert.equal(config.assets.not_found_handling, 'none');
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.vars, { PAYMENT_MODE: 'legacy' });
  assert.equal(config.routes, undefined);
});
