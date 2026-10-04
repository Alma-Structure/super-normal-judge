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
curl -i http://127.0.0.1:8787/api/judge -H 'Content-Type: application/json' --data-binary @examples/judge.json
curl -i http://127.0.0.1:8787/api/judge -H 'Content-Type: application/json' --data '{}'
curl -i http://127.0.0.1:8787/api/judge
curl -i http://127.0.0.1:8787/missing
```

Before starting, create `.dev.vars` next to `wrangler.jsonc` using your editor:

```dotenv
TYPESAFE_API_KEY="your-api-key"
OPENAI_API_KEY="your-openai-api-key"
```

Replace the placeholder locally; never put the actual key in source, chat, or
Wrangler `vars`. This file is ignored by Git. Do not expose the Worker directory
through a static file server. Valid requests call the real external Jev and OpenAI APIs and
may incur usage charges, even though the Worker runs locally.

`POST /api/judge` requires non-empty strings for `vehicle`, `usage`, `part`,
`partDescription`, and `intent`. Invalid JSON, missing fields and whitespace-only
strings return `400` without calling Jev. Other methods on this path return `405`
with `Allow: POST`; all other paths (including the former `/health`) return `404`.

## Scope

The Worker calls `https://api.typesafe.ai/v1/systemone` with standard `fetch`, Bearer
authentication, model `jev-1.13.0`, the approved plaintext State, and the four
fixed Questions in `src/questions.js`. Successful Jev fields are preserved,
with an additional `explanation` object. Missing Jev key returns `500`; Jev upstream
HTTP/network/JSON failures return `502`; a 30-second timeout returns `504`.
Upstream error bodies, headers and exception details are not exposed or logged.

Stage 2 connects the UI through the root `scripts/dev-server.mjs` local proxy.
Phase 3 adds Responses API comment generation after Jev; score mapping remains in the frontend.
See the [root README](../README.md) for the two-terminal startup procedure.

`src/openai.js` uses `gpt-6-luna`, reasoning effort `low`, and strict Structured
Outputs (`text.format`, `json_schema`) with `comment` and
`input_assessment: { has_caution, note }`, all required and no extra properties.
The user-approved prompt is preserved in `src/openai-prompt.js`. Original inputs
and confirmed Jev results are sent separately from these instructions.
No tools are provided, and `store: false` is used.

OpenAI failure (including missing key, 30-second timeout, refusal or invalid output)
returns `explanation: { status: "unavailable" }` alongside unchanged Jev results
with HTTP 200. Success returns `status: "completed"` and the structured comment.
No OpenAI error details or credentials are exposed. The existing equal-weight
percentage formula is used only to inform OpenAI, never to let it assign scores.

There is no Stripe, CORS policy, rate limiting,
authentication, storage binding, static asset hosting, CI or automatic deployment.

Wrangler is a development dependency. Runtime code uses standard Web APIs
without additional packages. The lockfile pins the tooling dependency tree.

## Validation and deployment

```sh
npm test
npm run check
```

Tests use Node's built-in runner with mocked upstream responses, not real Jev.
Use the first curl command above to inspect live model, answers, scores,
confidence, probabilities, legend and usage.

This bundles the Worker with `wrangler deploy --dry-run` without publishing it.
To deploy intentionally, authenticate with Cloudflare, review the Worker name
and configuration, then run `npm run deploy`. No deployment is performed as
part of setup or validation.

Keep future local secrets in `.dev.vars`, which is ignored by Git; configure
deployed secrets using Wrangler's secret management. Do not put secret values
in source files or `wrangler.jsonc`. If hosting the static UI later, publish
only its required files, not this Worker directory or the entire repository.

Configuration reference: [Cloudflare Wrangler documentation](https://developers.cloudflare.com/workers/wrangler/configuration/).

API references: [TypeSafe AI API](https://docs.typesafe.ai/api),
[models](https://docs.typesafe.ai/models),
[Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/).

OpenAI references: [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs),
[GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna).
