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
curl http://127.0.0.1:8787/health
```

`GET /health` returns `200` with `{"status":"ok"}`. Other methods on this
path return `405`; other paths return `404`.

## Scope

Only the health endpoint is implemented. There is no judgment endpoint,
Jev integration, UI connection, CORS policy, storage binding, or static asset
hosting. Configure these when their requirements are established.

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
