# SUPER NORMAL JUDGE

Is your modification SUPER NORMAL?

![SUPER NORMAL JUDGE home screen](docs/screenshots/screenshot-home.png)

## What is this?

This project judges whether a vehicle modification preserves the original character and balance of the car.

The idea is to consider the context: which car, which part, how the car is used, and why the owner wants to make the change. It is not an absolute rating of the part itself.

**Phase 3 adds OpenAI-generated comments after Jev evaluation through a local Cloudflare Worker.** The screenshots below are from the earlier mock prototype, not current live assessments or recommendations about the products shown. Live results use a neutral RESULT heading; verdict thresholds are not implemented.

![SUPER NORMAL mock result with a score of 87 percent](docs/screenshots/screenshot-judge-super-normal.png)

![NOT SUPER NORMAL mock result with a score of 29 percent](docs/screenshots/screenshot-judge-not-super-normal.png)

## Features

- A single-column input form with five required fields: vehicle, main usage, intended part, part description, and reason for the modification.
- A minimal JUDGING screen, with duplicate submission prevention and recoverable errors that retain form inputs.
- A prominent SUPER NORMAL percentage and four live evaluation factors: **Original character**, **Daily usability**, **Performance balance**, and **Overall integration**. No verdict label is assigned.
- Japanese comments from OpenAI after Jev completes, with input cautions shown only when relevant. Comment generation never changes the scores; if it fails, the scores remain available.
- Tap-to-open Japanese explanations for each evaluation factor, suitable for touch screens.
- Existing local mock history can still be viewed and deleted, explicitly marked as mock data. Live results are not saved to history or connected to share cards in this stage.
- A responsive, minimal interface with a shared SVG car symbol and Japanese explanatory text.
- Plain HTML, CSS, and JavaScript, with no build step or third-party runtime dependencies.

Judgments are not absolute answers. The final decision is yours.

## Run locally

Use Node.js 22 or newer. First start the Worker in one terminal (see [secret setup](worker/README.md)):

```sh
cd worker
npm ci
npm run dev
```

In another terminal, from the repository root:

```sh
node scripts/dev-server.mjs
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). This dependency-free local server serves only an explicit list of UI files and proxies `/api/judge` to `http://127.0.0.1:8787`. The browser uses a relative API URL; no CORS changes are required. The Worker origin is configured only in `scripts/dev-server.mjs`. Do not serve the entire repository with a generic static server: it contains local secrets in `worker/.dev.vars`. Real judgments send inputs to TypeSafe AI and may incur API usage charges.

## Worker scaffold

An independent Cloudflare Worker lives in [`worker/`](worker/README.md), with
its own npm dependencies and Wrangler configuration. It currently exposes
a Jev-backed `POST /api/judge` endpoint connected through the local development proxy. The frontend
still requires no dependency installation. See the Worker README for setup
and validation commands.

## Live score mapping

`judgeModification(input)` in `judge-api.mjs` sends the five required fields to `/api/judge`. `mapJevResult` reads `answers[id].score` for the four fixed question IDs and validates finite numbers in the range 0–3. The Worker preserves Jev's fields and adds a separate `explanation` object.

Each factor retains `rawScore` (0–3) separately from its rounded display `score` (0–100). The overall percentage is `Math.round(sum(rawScore) / 12 * 100)`, computed before rounding the factors. All four axes have equal weight; confidence does not affect the calculation. No mock fallback or verdict threshold is used. The same formula provides the confirmed percentage to OpenAI; OpenAI does not supply or modify any score.

## Judgment comments

The Worker uses the Responses API with `gpt-6-luna`, `reasoning.effort: "low"`,
and strict JSON Schema via `text.format`. The approved prompt in
`worker/src/openai-prompt.js` is sent unchanged as `instructions`; the five
original input fields, four Jev answers and percentage are separate user-message
data. No hosted tools or external searches are enabled. `store: false` is set.

Successful `explanation` data contains `status: "completed"`, `comment`, and
`input_assessment: { has_caution, note }`. Only a true `has_caution` displays the
caution section. Missing credentials, upstream failures, timeout, refusal,
incomplete output or malformed structured data produce only
`explanation: { status: "unavailable" }`; successful Jev data still returns HTTP
200 and renders normally. Raw OpenAI errors are never forwarded.

Local `.dev.vars` must contain both `TYPESAFE_API_KEY` and `OPENAI_API_KEY`.
The two sequential calls each have a 30-second timeout; the local proxy and
browser allow 65 and 70 seconds respectively so an OpenAI timeout can return
the Jev result instead of causing an early browser timeout.

Run automated checks from the repository root:

```sh
node --test tests/*.test.mjs
npm --prefix worker test
```

Tests cover mapping (including the 84% example), score validation, request shape, and error handling without calling Jev. End-to-end verification uses the form and running local Worker. No deployment or production configuration is included.

## Storage and privacy

Only earlier mock judgment history remains in this browser's `localStorage`. New live results are held in memory and are not saved. There are no accounts, logins, server-side history databases, or cloud synchronization. Mock history is specific to the browser and site origin; clearing browser storage removes it.

The UI sends the five input fields through the Worker to TypeSafe AI for evaluation. The Worker then sends those original inputs and Jev results to OpenAI for comments. Both services may incur API usage charges. Product pages are not fetched. API keys stay in the Worker environment and are never sent to the browser. Live share cards are not connected; the older mock share implementation is retained only for mock history.

## License

Source code is licensed under the [MIT License](LICENSE).

The SUPER NORMAL JUDGE name, logo, visual identity, and other brand assets are not covered by the MIT License. This exclusion includes the car symbol in `assets/super-normal.svg` and the branded screenshots in `docs/screenshots/`. Their inclusion in this repository does not grant permission to reuse the brand assets.

by Alma Structure
