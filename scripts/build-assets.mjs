import { copyFile, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = new URL('../', import.meta.url);
const output = new URL('worker/dist/assets/', root);
const legalPages = ['privacy.html', 'commercial-disclosure.html', 'terms.html'];
const files = [
  'index.html', 'news.html', ...legalPages, 'app.js', 'judge-api.mjs', 'styles.css',
  'assets/super-normal.svg', 'assets/og-image.png', 'assets/favicon.ico', 'assets/apple-touch-icon.png'
];
const legalDirectory = process.env.SNJ_LEGAL_DIR;
const sandboxHost = process.env.SNJ_SANDBOX_HOST;
const publicHost = process.env.SNJ_PUBLIC_HOST;
for (const [name, host] of [['SNJ_SANDBOX_HOST', sandboxHost], ['SNJ_PUBLIC_HOST', publicHost]]) {
  if (host && !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(host)) {
    throw new Error(`${name} must be a hostname without a scheme, port, or path`);
  }
}
const assetHost = sandboxHost || publicHost;
const sources = files.map(file => [
  file,
  legalDirectory && legalPages.includes(file) ? join(legalDirectory, file) : new URL(file, root)
]);

// Publish only this explicit allowlist, never the repository or Worker directory.
// Reject symlinks so a local link cannot accidentally publish another file.
for (const [file, source] of sources) {
  if (!(await lstat(source)).isFile()) {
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
for (const [file, source] of sources) {
  const destination = new URL(file, output);
  if (file === 'index.html' && assetHost) {
    const html = await readFile(source, 'utf8');
    await writeFile(destination, html.replace(
      'property="og:image" content="/assets/og-image.png"',
      `property="og:image" content="https://${assetHost}/assets/og-image.png"`
    ));
  } else {
    await copyFile(source, destination);
  }
}
if (sandboxHost) {
  await writeFile(new URL('_headers', output), `https://${sandboxHost}/*\n  X-Robots-Tag: noindex, nofollow\n`);
} else if (publicHost) {
  const origin = `https://${publicHost}`;
  const paths = ['/', '/news', ...legalPages.map(file => '/' + file.replace(/\.html$/, ''))];
  const entries = paths.map(path => `  <url><loc>${origin}${path}</loc></url>`);
  await writeFile(new URL('sitemap.xml', output), [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    '</urlset>',
    ''
  ].join('\n'));
  await writeFile(new URL('robots.txt', output),
    `User-agent: *\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`);
}
console.log(`Prepared ${files.length} public frontend files in worker/dist/assets.`);
