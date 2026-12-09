# SUPER NORMAL JUDGE Worker

A Cloudflare Worker for the API and the existing static frontend, served from
one origin using Workers Static Assets. Frontend source files remain at the
repository root; no framework or runtime dependency is added.

The [Payment & JUDGE Lifecycle v0.1 specification](../docs/specs/payment-judge-lifecycle-v0.1.md)
defines the paid flow. The default configuration serves the existing free
JUDGE. The paid modes (`test` and `live`) use D1 for payment and the JUDGE lifecycle.

For paid deployments, set `PAYMENT_MODE` explicitly and use the Stripe keys,
webhook signing secret, expected account and dedicated D1 for that environment.
Both paid modes disable the legacy `POST /api/judge`. Use the
[production preparation checklist](../docs/verification/payment-step-5.md#本番接続と公開順)
when preparing the live deployment.

To pause new purchases, set the Worker variable `PAYMENT_PURCHASES_PAUSED` to
the string `"true"` and deploy that environment's configuration. New creation
requests receive HTTP 503 with `purchases_paused`. Previously persisted JUDGEs
can still resume checkout and continue through payment and fulfillment.
Set the variable to `"false"` or remove it and deploy to resume new purchases.
Keep Worker Secrets and the D1 binding intact across these configuration changes.

## Pausing external AI requests

Set `TYPESAFE_REQUESTS_PAUSED` or `OPENAI_REQUESTS_PAUSED` to the string `"true"`
to stop new requests to that provider without deleting API keys. Set the value
explicitly to `"false"` to resume. Deploy with the correct environment config
and `--keep-vars`; check explicit config and CLI overrides before each deploy.

Pausing TypeSafe makes paid execution retryable, preserving the input and payment.
It should normally be paired with `PAYMENT_PURCHASES_PAUSED="true"` to avoid new
purchases while judgments cannot be fulfilled. Existing checkouts can still settle.
Pausing OpenAI skips optional comments and preserves a successful Jev result.
Use RETRY JUDGE for the same paid JUDGE after resuming; no extra charge is needed.
Pausing does not extend deadlines, refund charges or regenerate completed comments.

Stripe verification, signed webhooks, status and Cron remain enabled. These flags
cannot recall already-sent requests or instantly change an in-flight old Worker's
environment. Allow execution to converge and verify the affected JUDGE records.
Do not switch to legacy mode as a stop mechanism. Production changes require the
agreed approval process.

## Local development

From this directory, use Node.js 24 from `../.nvmrc` (`nvm use`) and npm:

```sh
npm ci
npm run dev
```

Open the local address printed by Wrangler (normally `http://127.0.0.1:8787`)
for the complete UI and API. The existing two-server proxy workflow also remains
available. API checks:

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
with `Allow: POST`. Known frontend assets are served directly; unknown paths
(including the former `/health`) return `404`.

## Legacy API and shared judgment logic

The Worker calls `https://api.typesafe.ai/v1/systemone` with standard `fetch`, Bearer
authentication, model `jev-1.14.0`, a JSON object containing the five form fields
in `state`, and the four fixed questions in `src/questions.js`. See the
[v0.2 payload specification](../docs/specs/judge-payload-v0.2.md). Legacy `POST /api/judge` preserves successful Jev fields,
with an additional `explanation` object. Missing Jev key returns `500`; Jev upstream
HTTP/network/JSON failures return `502`; a 30-second timeout returns `504`.
Upstream error bodies, headers and exception details are not exposed or logged.

The two-terminal local workflow uses the root `scripts/dev-server.mjs` proxy.
See the [root README](../README.md) for startup instructions.

`src/openai.js` uses `gpt-6-luna`, reasoning effort `low`, and strict Structured
Outputs (`text.format`, `json_schema`) with `comment` and
`input_assessment: { has_caution, note }`, all required and no extra properties.
The v0.2 prompt in `src/openai-prompt.js` identifies the JSON keys in the user
message. The five original fields are under `input`, and the confirmed results
are under `jev`.
No tools are provided, and `store: false` is used.

For legacy `POST /api/judge`, OpenAI failure (including missing key, 30-second timeout, refusal or invalid output)
returns `explanation: { status: "unavailable" }` alongside unchanged Jev results
with HTTP 200. Success returns `status: "completed"` and the structured comment.
No OpenAI error details or credentials are exposed. The existing equal-weight
percentage formula is used only to inform OpenAI, never to let it assign scores.

The legacy API has no application authentication or storage binding.

## Payment test environment

Use an isolated Worker and Stripe test account configuration. Copy
`wrangler.jsonc` to `wrangler.payment-test.local.jsonc` in this directory for
local testing. Set `vars.PAYMENT_MODE` to `test`, and add a `d1_databases` entry
with binding `JUDGES_DB`, a test database name and its UUID. In an existing
copy of the test config, also add `"triggers": { "crons": ["*/15 * * * *"] }`.
Run from this directory:

```sh
npx wrangler d1 migrations apply JUDGES_DB --local --config wrangler.payment-test.local.jsonc
npx wrangler dev --local --ip 127.0.0.1 --config wrangler.payment-test.local.jsonc
```

Configure these values in the local `.dev.vars` or the isolated Worker's settings.
Use Worker Secrets for the three secret values.

| Name | Value |
| --- | --- |
| `JUDGE_REQUEST_HMAC_SECRET` | Stable dedicated 32-byte random value encoded as 64 lowercase hex characters. Use the same value for all deployments that write to the same D1. |
| `STRIPE_SECRET_KEY` | Test secret key for the account. |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the endpoint or the local forwarding session. |
| `STRIPE_ACCOUNT_ID` | Stripe test account ID, beginning with `acct_`. |
| `STRIPE_PUBLISHABLE_KEY` | Test publishable key for the same Stripe account. |
| `STRIPE_API_VERSION` | `2026-03-25.dahlia` or a verified compatible version supporting `ui_mode=elements`. |

The test mode returns 404 for the legacy `/api/judge` and requires test keys.
Configure `TYPESAFE_API_KEY` and, for optional comments, `OPENAI_API_KEY` on
the same test Worker.
After D1 reports `paid`, the browser sends `/run` with
`expected_status: "paid"` and polls the authenticated JUDGE status. Jev failures
offer an explicit retry with `expected_status: "retryable"`. The same status
endpoint redelivers the saved result once comment generation ends. The browser
calls `/complete` after saving to local HISTORY or after the user chooses to
end without saving. The paid flow runs Jev for up to 15 seconds and OpenAI
for up to 10 seconds within a background deadline of about 27 seconds. Apply
the D1 migrations before deploying the paid flow.

### Verify against Stripe Sandbox

1. Use a separate HTTPS test Worker and D1 database. Confirm the Worker name
   and `JUDGES_DB` UUID in the test configuration before applying remote
   migrations. Use `--keep-vars` when updating this Worker so Dashboard
   variables such as the Stripe publishable key remain configured.

   ```sh
   npx wrangler d1 migrations apply JUDGES_DB --remote --config wrangler.payment-test.local.jsonc
   ```

   For a service deployment, use the private deployment checkout's
   `deploy-sandbox.sh /path/to/app-checkout`. It supplies the legal pages and
   Sandbox host and stages the Sandbox Wrangler config under `worker/`.

2. In the same Stripe Sandbox as the test keys, register the exact HTTPS
   hostname under **Payment method domains**. Check Apple Pay and Google Pay
   individually. Configure a snapshot webhook for `checkout.session.completed`
   at `https://<test-host>/api/stripe/webhook`. If Cloudflare Access blocks the
   request, limit any exception to that webhook path and verify that other
   protected paths remain protected.
3. On the device, record which buttons appear before paying. Confirm that the
   available wallet buttons are disabled until the terms checkbox is checked.
   Complete the 100 JPY Sandbox payment, record the JUDGE ID, and check that its D1 row is
   `paid` with a PaymentIntent ID. In Stripe Workbench, check the matching
   event's delivery to the test endpoint for HTTP 200. To verify Webhook-only
   recovery, block the browser request to `/api/judges/:id/payment/verify`
   in a separate test while leaving status polling enabled. Check the
   signed delivery and D1 transition for the same JUDGE. In both cases,
   confirm that the browser sends `/run` for the same JUDGE ID automatically.
   Check RESULT, one HISTORY entry, and the final D1 `completed` record.
   Confirm that the same JUDGE ID can be copied from RESULT opened through HISTORY.
4. For a missing wallet button, compare with the Stripe Express Checkout demo
   in the same browser profile, and check the individual wallet status on the
   test domain. Reload the checkout to reinitialize the Element. If the wallet
   opens and closes before approval, check the browser Console and Stripe
   Workbench around the attempt. If Chrome reports that the Google Pay payment
   method is unsupported, check whether Chrome allows payment handlers.
   Record the browser, OS, JUDGE ID, and error
   code. Keep credentials, wallet details, and full payloads out of the record.
   Verify the JUDGE's status before retrying or starting another one.

[Step 2 payment verification](../docs/verification/payment-step-2.md) ·
[Steps 3–4 lifecycle and recovery verification](../docs/verification/payment-step-3-and-4.md) ·
[Step 5 release preparation and production checklist](../docs/verification/payment-step-5.md) ·
[Payment verification requirements](../docs/specs/payment-judge-lifecycle-v0.1.md#23-implementation-verification) ·
[Stripe Express Checkout demo](https://docs.stripe.com/elements/express-checkout-element#try-the-demo) ·
[Stripe webhook delivery checks](https://docs.stripe.com/webhooks)

## Payment recovery and cleanup

The Worker keeps the existing JUDGE creation HMAC key and version on ordinary
deployments. Key rotation requires a migration that preserves old-key lookup
and creation idempotency during the switchover.

After the 14-minute creation window, an explicit checkout retry can recover
an unbound Stripe Session through the paginated Sessions list and a separate
Session lookup. State polling continues to read D1 only. Cron confirms
expired pending payments against Stripe every 15 minutes, rechecking
unresolved payments on subsequent runs. A payment that wins the race against
expiration continues on the same JUDGE. [Stripe Session list](https://docs.stripe.com/api/checkout/sessions/list) · [Stripe expiration](https://docs.stripe.com/api/checkout/sessions/expire)

The same Cron run recovers stale judgment and comment attempts and removes
expired temporary JUDGE content, completion replay hashes, and terminal records
past their two-year retention period. Cleanup runs in bounded batches. Apply
`0002_payment_reconciliation.sql` to the test D1 before deploying the Worker
with the updated trigger configuration. [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)

## Rate limiting

`POST /api/judge` uses the Workers Rate Limiting binding `JUDGE_RATE_LIMITER`,
namespace `2026100501`, with `simple: { limit: 5, period: 60 }`. Keep this namespace
reserved for this application's limiter. It runs after JSON/required-field
validation and before either external API. Invalid inputs do not consume quota;
valid attempts, including upstream failures, do. GET, other methods, other paths
and Static Assets do not use the limiter.

The key is `judge:` plus Cloudflare's `CF-Connecting-IP`. `X-Forwarded-For` is
never used. Only the Cloudflare edge supplies the trusted production header;
local test headers are not a production security boundary. Missing IP/binding,
binding errors or invalid binding responses fail closed with a generic 503.

Denied requests return HTTP 429, JSON `{"error":"Too many requests"}`,
`Retry-After: 60` (a conservative retry hint, not a precise reset timestamp), and
`Cache-Control: no-store`. Neither Jev nor OpenAI is called. The frontend retains
inputs and asks the user to wait about one minute using the existing error UI.

Run `npm run test:rate-limit` for an additional ~61-second native local binding
check. It reuses Wrangler's installed Miniflare, loads no secrets, and mocks all
external API calls. It verifies five successes, a sixth rejection with unchanged
upstream call counts, separate IP quotas, and re-admission after 60 seconds.
Normal `npm test` covers fail-closed behavior, header selection, routing and
the existing Jev/OpenAI regressions. No testing bypass is present in runtime code.

Cloudflare's counters are per-location and eventually consistent: this is not
a strict global request/billing cap. Users behind the same public IP share quota.
See [Workers Rate Limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).
This binding is independent of Cloudflare Access and does not configure or
disable Access applications/policies.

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

`npm run check` runs `wrangler deploy --dry-run` without publishing anything.
Wrangler's custom build automatically runs `../scripts/build-assets.mjs` for
local development, dry runs, and deployments. It copies only these files
to the ignored `dist/assets/` directory, preserving their existing URLs:

- `index.html`
- `privacy.html`
- `commercial-disclosure.html`
- `terms.html`
- `news.html`
- `app.js`
- `judge-api.mjs`
- `styles.css`
- `assets/super-normal.svg`
- `assets/og-image.png` (1200 × 630)
- `assets/favicon.ico` (16 × 16 and 32 × 32)
- `assets/apple-touch-icon.png` (180 × 180)

The repository, local secrets, tests, documentation, and Worker source are never
included in public assets. `/api/*` always runs the Worker first; unmatched paths
are not rewritten to the homepage. The API code does not need an assets binding.

### Legal pages

Keep the approved legal HTML in a separate private deployment repository. Its
checkout supplies `privacy.html`, `commercial-disclosure.html`, and `terms.html`
via `SNJ_LEGAL_DIR` during development and
deployment. Use an absolute path so Wrangler and the local server both resolve
the same directory. The site serves the supplied HTML as a public page.

```sh
export SNJ_LEGAL_DIR="/absolute/path/to/private-deployment/legal"
```

Set the path to the directory containing all three legal pages. The same
variable works with the two-server local proxy. For local review, the app
checkout's ignored `.deployment-legal/` directory can hold a draft and be used
as the source. The asset build copies only the explicitly allowlisted HTML from
that directory. With no variable the checkout serves a development placeholder.
Set the variable to the approved source for a service deployment and verify
the public policy URL and contact information after publishing.

With `SNJ_SANDBOX_HOST` set to a hostname such as `judge-sandbox.example.com`,
the build generates a Cloudflare Static Assets `_headers` rule limited to that
host. The private deployment checkout supplies the actual Sandbox hostname.
Leave the variable unset for the production build. The rule sends
`X-Robots-Tag: noindex, nofollow` on Sandbox static pages including `/privacy`.
The rule controls search indexing and link following, while the URLs remain
accessible to visitors.

For a production build, set `SNJ_PUBLIC_HOST` to the hostname the site serves,
without a scheme, port, or path (for example, `judge.example.com`). The build
sets `og:image` to `https://judge.example.com/assets/og-image.png`. On Sandbox,
the deploy script supplies `SNJ_SANDBOX_HOST`, which takes precedence if both
variables are set. With neither variable set, the local build retains
`/assets/og-image.png`.

When only `SNJ_PUBLIC_HOST` is set, the build also generates `/sitemap.xml`
with absolute URLs for the homepage, news and the three legal pages.
It generates `/robots.txt` with the sitemap URL and a crawler exclusion for
`/api/`. Cloudflare may prepend its managed rules to the deployed file.

After deployment, check that the homepage's `og:image` points to the deployed
hostname and that all three image URLs return the expected image types. Use an
browser authenticated through Cloudflare Access for Sandbox. Enter an approved
email address on the Access sign-in page and use the One-time PIN sent to that
address. For a public production site, check the homepage and image URLs
without an authenticated session so that social preview crawlers can reach
the page and its Open Graph image.

## Deployment targets

The former free Worker was retired on 2026-11-30. The default configuration
is for local development and dry runs only: it has no Worker name or Cron,
and disables workers.dev and preview URLs. Its build requires the local-only
wrapper used by `npm run dev` and `npm run check`; a direct default Wrangler
deployment fails at build time. `npm run deploy` also deliberately fails
to prevent accidental recreation of the former deployment.

Use the private deployment checkout's `deploy-sandbox.sh` for Sandbox.
Production uses a separate private configuration, dedicated D1 and Secrets.
Follow the private production runbook to select the mode in
`deploy-production-preparation.sh` that matches the intended production state.
The preparation modes pause purchases and both AI providers. The launch mode
enables them. Cloudflare Access is managed independently.
See the [production checklist](../docs/verification/payment-step-5.md#本番接続と公開順).

The following verification notes describe the retired free deployment.

### Phase 3.5 verification (2026-10-05)

- All 22 automated tests passed (14 frontend/assets, 8 Worker), including OpenAI
  failure fallback, false caution, legacy history, verdict boundaries and input-only retry.
- Wrangler dry run passed. The five deployed assets match source byte-for-byte;
  no application or API implementation files changed.
- One local and one deployed UI judgment called the real APIs successfully.
  The deployed sample returned raw scores `2.59, 2.92, 2.66, 2.46`: the unchanged
  formula gives `89%`, labeled SUPER NORMAL. Comment and caution were displayed.
- Reloading the deployed page and opening HISTORY restored that result and its
  comment/caution. JUDGE AGAIN restored all five inputs without the previous result.
- SHARE RESULT generated the existing 1080 × 1350 PNG, without comment/caution.
  The in-app browser did not report a download completion event after DOWNLOAD PNG;
  file-save completion and the OS share sheet still need a normal-browser check.
- Public assets returned 200; invalid input 400; GET `/api/judge` 405; unknown
  paths and local-secret/source-file paths 404. These checks made no extra API calls.
- Both remote keys were confirmed as `secret_text`. Local secrets are Git-ignored;
  their values were absent from tracked files, build output and fetched public assets.

Failure/false-caution/other-verdict branches were verified with automated tests,
not additional paid production judgments or deliberate production key failures.

**API usage warning:** the per-IP limiter reduces repeated calls but does not
set a global spending cap or replace existing Cloudflare Access. Distributed
clients may still incur Jev/OpenAI charges. Further usage controls are a separate task.

History remains browser-local and origin-specific: localhost history is not
automatically copied to workers.dev, or later to a custom domain.

Keep future local secrets in `.dev.vars`, which is ignored by Git; configure
deployed secrets using Wrangler's secret management. Do not put secret values
in source files or `wrangler.jsonc`. Never change the assets directory to the
repository root or Worker source directory.

Configuration reference: [Cloudflare Wrangler documentation](https://developers.cloudflare.com/workers/wrangler/configuration/).

API references: [TypeSafe AI API](https://docs.typesafe.ai/api),
[models](https://docs.typesafe.ai/models),
[Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/).

OpenAI references: [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs),
[GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna).


## Privacy erasure for paid JUDGEs

Apply migrations through `0003_privacy_deletion.sql` before deploying this version.
The operator-only `scripts/privacy-delete.mjs` inspects minimal metadata or atomically
clears a single JUDGE's content and authentication. It requires an explicit config,
database UUID, payment mode, Stripe account, JUDGE ID and local/remote selection.
Erasure also requires the exact `MODE:DATABASE_UUID:JUDGE_UUID` confirmation string.
Run `node scripts/privacy-delete.mjs --help` with Node.js 24 for argument details.
No public administrative endpoint is added. Ordinary browser operations cannot invoke it.

Deletion flags are independent of payment/fulfillment status. In-flight AI writes are
fenced; existing Stripe payment reconciliation remains active without restoring content
or starting a judgment. Outstanding checkouts can still settle until Stripe resolves
or expires them; operators must review those cases. Erasure does not refund a charge,
delete provider-held data or browser history, or erase D1 recovery versions.

Follow the [operator runbook](../docs/operations/privacy-deletion.md) for request
verification, inspect-before-erase, post-erasure checks, retention and restoration.
Stage 0003 and this Worker in Sandbox before using the remote erasure command.
Production deployment and data changes require the agreed approval procedure.
