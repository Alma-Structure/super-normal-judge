# SUPER NORMAL JUDGE

Is your modification SUPER NORMAL?

![SUPER NORMAL JUDGE home screen](docs/screenshots/screenshot-home.png)

## What is this?

This project judges whether a vehicle modification preserves the original character and balance of the car.

The idea is to consider the context: which car, which part, how the car is used, and why the owner wants to make the change. It is not an absolute rating of the part itself.

The Cloudflare Worker generates optional OpenAI comments after Jev evaluation. The screenshots below are from the earlier mock prototype, not current live assessments or recommendations about the products shown. Live result labels use the rounded percentage: 80–100 SUPER NORMAL, 60–79 BORDERLINE, and 0–59 NOT SUPER NORMAL, with the original green, orange, and red colors. The same labels appear in history without rewriting stored data.

![SUPER NORMAL mock result with a score of 84 percent](docs/screenshots/screenshot-judge-super-normal.png)

![BORDERLINE mock result with a score of 66 percent](docs/screenshots/screenshot-judge-borderline.png)

![NOT SUPER NORMAL mock result with a score of 53 percent](docs/screenshots/screenshot-judge-not-super-normal.png)

## Features

- A single-column input form with five required fields: vehicle, main usage, intended part, part description, and reason for the modification.
- A minimal JUDGING screen, with duplicate submission prevention and recoverable errors that retain form inputs.
- A prominent SUPER NORMAL percentage, its threshold-based verdict label, and four live evaluation factors: **Original character**, **Daily usability**, **Performance balance**, and **Overall integration**.
- Japanese comments from OpenAI after Jev completes, with input cautions shown only when relevant. Comment generation never changes the scores; if it fails, the scores remain available.
- Tap-to-open Japanese explanations for each evaluation factor, suitable for touch screens.
- New live results, including comments and input cautions, are saved in local history. Older mock history remains readable and explicitly marked as mock data. Both live and historical results can generate the existing share card, without comments or cautions.
- JUDGE AGAIN restores only the five inputs used by the displayed result, including a result reopened from history. A new submission uses only its new API response, never previous scores, comments or error state.
- A responsive, minimal interface with a shared SVG car symbol and Japanese explanatory text.
- Plain HTML, CSS, and JavaScript with no third-party runtime dependencies. Deployment only copies the public files; no frontend compilation is required.

Judgments are not absolute answers. The final decision is yours.

## Specifications

This README describes the current application; [the Worker README](worker/README.md)
documents the current API, local development, and deployment procedures.

Detailed specifications live in `docs/specs/`:

- [Payment & JUDGE Lifecycle — v0.1](docs/specs/payment-judge-lifecycle-v0.1.md):
  the implementation target for per-JUDGE payments, state management, recovery,
  completion, and retention. Steps 2–4 are implemented, and the Step 5 checkout
  UI, legal pages, and support links have been deployed to Sandbox. The
  verification records cover payments, recovery, two-tab creation, and both
  payment confirmation paths. Device coverage and production readiness are
  tracked in Step 5.
  The public application still uses the legacy API.
  [Step 2 payment verification](docs/verification/payment-step-2.md) ·
  [Steps 3–4 lifecycle and recovery verification](docs/verification/payment-step-3-and-4.md) ·
  [Step 5 release preparation](docs/verification/payment-step-5.md)

Keep the detailed requirements in the linked specification rather than copying
them into this README. Its version identifies the specification, not deployment
status. Update the implementation status and current-feature documentation when
the corresponding functionality is implemented and verified.

## Run locally

Use Node.js 24 from `.nvmrc` (`nvm use`). First start the Worker in one terminal (see [secret setup](worker/README.md)):

```sh
cd worker
npm ci
npm run dev
```

In another terminal, from the repository root:

```sh
node scripts/dev-server.mjs
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). This dependency-free local server serves only an explicit list of UI files and proxies allowlisted routes, including `/api/judge` and the payment test APIs, to `http://127.0.0.1:8787`. The browser uses a relative API URL; no CORS changes are required. The Worker origin is configured only in `scripts/dev-server.mjs`. Do not serve the entire repository with a generic static server: it contains local secrets in `worker/.dev.vars`. Real judgments send inputs to TypeSafe AI and may incur API usage charges.

## お知らせの掲載

- お知らせは `news.html` の1ページにまとめ、新しいものを先頭に追加する。
- フッターには、法令関連3ページのリンクの前に「お知らせ」へのリンクを常設する。
- トップページ本文で告知する場合は、ヘッダーと「Modification compatibility check / v0.2」の間に、告知の見出しを使ったお知らせページへのリンクを置く。リンクは1行で表示し、幅に収まらない場合は折り返さず末尾を「…」で省略する。

## Cloudflare Workers deployment

A Cloudflare Worker lives in [`worker/`](worker/README.md), with its own development
dependencies and Wrangler configuration. Workers Static Assets serves the frontend
from the same origin as the API. Wrangler copies allowlisted frontend files
into `worker/dist/assets/`; the repository and secrets are never public assets.

For a production-like local check, `npm --prefix worker run dev` alone now serves
both the UI and API at `http://127.0.0.1:8787`. The existing two-terminal workflow
above is still supported. The default Wrangler configuration runs the legacy
free flow. For the paid flow, use the [Stripe Sandbox instructions](worker/README.md#verify-against-stripe-sandbox)
and see the [production preparation checklist](docs/verification/payment-step-5.md#本番接続と公開順).
For deployment, use the [Sandbox and production procedures](worker/README.md#deployment-targets)
and the corresponding private runbook.

Valid `POST /api/judge` requests are limited by Cloudflare's Workers Rate Limiting
binding to five attempts per 60 seconds per client IP (`CF-Connecting-IP`). A 429
response skips both external APIs and asks the user to wait. Static Assets and
other methods/routes are unaffected. This does not change Cloudflare Access;
per-location, eventually consistent counters are not a global billing cap.
See the [Worker rate-limiting notes](worker/README.md#rate-limiting) for tests and limitations.

## Score mapping

In the legacy flow, `judgeModification(input)` in `judge-api.mjs` sends the five required fields to `/api/judge`. `mapJevResult` reads `answers[id].score` for the four fixed question IDs and validates finite numbers in the range 0–3. The Worker preserves Jev's fields and adds a separate `explanation` object.

Each factor retains `rawScore` (0–3) separately from its rounded display `score` (0–100). The overall percentage is `Math.round(sum(rawScore) / 12 * 100)`, computed before rounding the factors. All four axes have equal weight; confidence does not affect the calculation. No mock fallback is used. Verdict labels are assigned from the rounded percentage in the UI, without changing scores. The same formula provides the confirmed percentage to OpenAI; OpenAI does not supply or modify any score.

## v0.2 judgment payloads and comments

The paid and legacy flows send the same five form fields to Jev as a JSON
object in `state`: `vehicle`, `usage`, `part`, `partDescription`, and `intent`.
See the [v0.2 payload specification](docs/specs/judge-payload-v0.2.md).

The Worker uses the Responses API with `gpt-6-luna`, `reasoning.effort: "low"`,
and strict JSON Schema via `text.format`. The prompt in
`worker/src/openai-prompt.js` is sent as `instructions` and identifies the JSON
keys to read. The user message contains JSON text with the five original fields
under `input` and the Jev model, four answers, and percentage under `jev`. No hosted tools or external searches are enabled. `store: false` is set.

Successful `explanation` data contains `status: "completed"`, `comment`, and
`input_assessment: { has_caution, note }`. Only a true `has_caution` displays the
caution section. Missing credentials, upstream failures, timeout, refusal,
incomplete output or malformed structured data produce only
`explanation: { status: "unavailable" }`; successful Jev data still returns HTTP
200 and renders normally. Raw OpenAI errors are never forwarded.

Set `TYPESAFE_API_KEY` in local `.dev.vars` for judgment and `OPENAI_API_KEY` for optional comments.
For legacy `POST /api/judge`, each of the two sequential calls has a 30-second
timeout. The local proxy and browser allow 65 and 70 seconds respectively so an OpenAI timeout can return
the Jev result instead of causing an early browser timeout.

Run automated checks from the repository root:

```sh
node --test tests/*.test.mjs
npm --prefix worker test
```

Tests cover mapping (including the 84% example), score validation, request shape, error handling, history, sharing, JUDGE AGAIN and the public asset allowlist without calling external APIs. End-to-end verification uses the form and running Worker.

## Storage and privacy

Judgment history is stored in this browser's `localStorage` under the existing
`super-normal-judge-history-v01` key, retaining the latest 50 entries. New records
contain `id`, `judgedAt`, the five-field `input`, `source`, `score`, `factors`
(including raw scores), and the unchanged `explanation` object with `status`,
`comment`, and `input_assessment: { has_caution, note }` when available.
OpenAI failures are saved with `explanation.status: "unavailable"`; numerical
results remain usable. Storage failures show a notice without losing the result.

Opening history never calls either API. Older records without `explanation`
remain readable with the comment section omitted; no migration or forced
rewriting is performed. A false `has_caution` hides the caution section in both
fresh and restored results. The share-card design remains unchanged and never includes
comments or input assessments.

There are no accounts, logins, server-side history databases, or cloud
synchronization. History is specific to the browser and site origin; clearing
browser storage removes it. The paid Sandbox flow separately stores JUDGE
inputs, results and optional comments temporarily in D1 for processing,
retry and recovery. It removes that content when completion, cancellation
or expiration is confirmed and retains minimal transaction and processing
records for two years. See the [lifecycle specification](docs/specs/payment-judge-lifecycle-v0.1.md)
for retention and cleanup rules.

The UI sends the five input fields through the Worker to TypeSafe AI for evaluation. The Worker then sends those original inputs and Jev results to OpenAI for comments. Both services may incur API usage charges. Product pages are not fetched. API keys stay in the Worker environment and are never sent to the browser. Sharing is an explicit action; the card includes vehicle, part, verdict and percentage, but no OpenAI comment or input assessment.

## License

Source code is licensed under the [MIT License](LICENSE).

The SUPER NORMAL JUDGE name, logo, visual identity, and other brand assets are not covered by the MIT License. This exclusion includes the car symbol in `assets/super-normal.svg` and the branded screenshots in `docs/screenshots/`. Their inclusion in this repository does not grant permission to reuse the brand assets.

by Alma Structure
