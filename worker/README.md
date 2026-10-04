# SUPER NORMAL JUDGE Worker

An independent Cloudflare Worker scaffold for this application. The existing
static UI continues to run without this directory or its dependencies.

## Local development

From this directory, using Node.js 22 or newer and npm:

```sh
npm ci
npm run dev
```

Use the local address printed by Wrangler (normally `http://127.0.0.1:8787`):

```sh
curl -i -X POST http://127.0.0.1:8787/api/judge
curl -i http://127.0.0.1:8787/api/judge
curl -i http://127.0.0.1:8787/missing
```

`POST /api/judge` returns `200` with `{"result":{"score":87}}`.
No request body is required or read. Other methods on this path return `405`
with `Allow: POST`; all other paths (including the former `/health`) return `404`.

## Scope

Stage 0 implements only the fixed-response judgment endpoint. There is no
Jev, OpenAI, or Stripe integration, UI connection, CORS policy, rate limiting,
authentication, storage binding, or static asset hosting. No API keys, secrets,
environment variables, CI workflows, or automatic deployment are configured.

Wrangler is a development dependency. Runtime code uses standard Web APIs
without additional packages. The lockfile pins the tooling dependency tree.

## Validation and deployment

```sh
npm run check
```

This bundles the Worker with `wrangler deploy --dry-run` without publishing it.
To deploy intentionally, authenticate with Cloudflare, review the Worker name
and configuration, then run `npm run deploy`. No deployment is performed as
part of setup or validation.

Keep future local secrets in `.dev.vars`, which is ignored by Git; configure
deployed secrets using Wrangler's secret management. Do not put secret values
in source files or `wrangler.jsonc`. If hosting the static UI later, publish
only its required files, not this Worker directory or the entire repository.

Configuration reference: [Cloudflare Wrangler documentation](https://developers.cloudflare.com/workers/wrangler/configuration/).
