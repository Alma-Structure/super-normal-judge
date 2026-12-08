import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);
// Local-only proxy configuration. Never expose the Worker directory or secrets.
const workerOrigin = 'http://127.0.0.1:8787';
const legalDirectory = process.env.SNJ_LEGAL_DIR;
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/news.html', ['news.html', 'text/html']],
  ...['privacy.html', 'commercial-disclosure.html', 'terms.html'].map(file => [
    '/' + file, [legalDirectory ? pathToFileURL(join(legalDirectory, file)) : file, 'text/html']
  ]),
  ['/app.js', ['app.js', 'text/javascript']],
  ['/judge-api.mjs', ['judge-api.mjs', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/assets/super-normal.svg', ['assets/super-normal.svg', 'image/svg+xml']],
  ['/assets/og-image.png', ['assets/og-image.png', 'image/png']],
  ['/assets/favicon.ico', ['assets/favicon.ico', 'image/vnd.microsoft.icon']],
  ['/assets/apple-touch-icon.png', ['assets/apple-touch-icon.png', 'image/png']]
]);

createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  response.setHeader('Cache-Control', 'no-store');
  if (/^\/api\/(?:judge|judges(?:\/[a-f0-9-]+(?:\/(?:cancel|payment\/verify|run|complete))?)?|payment\/config|stripe\/webhook)$/.test(pathname)) {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const upstream = await fetch(`${workerOrigin}${pathname}`, {
        method: request.method,
        headers: {
          'Content-Type': 'application/json',
          ...Object.fromEntries(['authorization', 'stripe-signature']
            .filter(name => request.headers[name])
            .map(name => [name, request.headers[name]]))
        },
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : Buffer.concat(chunks),
        redirect: 'manual',
        signal: AbortSignal.timeout(65000)
      });
      const retryAfter = upstream.headers.get('Retry-After');
      response.writeHead(upstream.status, {
        'Content-Type': 'application/json', ...(retryAfter ? { 'Retry-After': retryAfter } : {})
      });
      response.end(await upstream.text());
    } catch {
      response.writeHead(502, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'Local Worker unavailable' }));
    }
    return;
  }
  const file = files.get(pathname);
  if (!file || !['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(404); response.end('Not found'); return;
  }
  try {
    const content = await readFile(new URL(file[0], root));
    response.writeHead(200, { 'Content-Type': file[1].startsWith('image/') ? file[1] : `${file[1]}; charset=utf-8` });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch {
    response.writeHead(500); response.end('Local file unavailable');
  }
}).listen(4173, '127.0.0.1', () => {
  console.log('UI: http://127.0.0.1:4173 (API proxy → local Worker :8787)');
});
