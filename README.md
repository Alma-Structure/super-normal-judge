# SUPER NORMAL JUDGE

Is your modification SUPER NORMAL?

![SUPER NORMAL JUDGE home screen](docs/screenshots/screenshot-home.png)

## What is this?

This project judges whether a vehicle modification preserves the original character and balance of the car.

The idea is to consider the context: which car, which part, how the car is used, and why the owner wants to make the change. It is not an absolute rating of the part itself.

**v0.1 is an interactive UI prototype with predictable mock results.** It does not use Jev or any other AI API. The screenshots below show demo results, not actual assessments or recommendations about the products shown.

![SUPER NORMAL mock result with a score of 87 percent](docs/screenshots/screenshot-judge-super-normal.png)

![NOT SUPER NORMAL mock result with a score of 29 percent](docs/screenshots/screenshot-judge-not-super-normal.png)

## Features

- A single-column input form with five required fields: vehicle, main usage, intended part, part description, and reason for the modification.
- A minimal JUDGING screen followed by one of three verdicts: **SUPER NORMAL**, **BORDERLINE**, or **NOT SUPER NORMAL**.
- A prominent score and short explanation, with four evaluation factors: **Original character**, **Daily usability**, **Performance balance**, and **Overall integration**. Higher scores indicate closer alignment with SUPER NORMAL.
- Tap-to-open Japanese explanations for each evaluation factor, suitable for touch screens.
- Local history of the latest 50 judgments, including inputs, timestamps, verdicts, scores, summaries, and factors. Saved results can be reopened, and all history can be deleted.
- A 4:5 PNG share card with the vehicle, part, verdict, score, signature car symbol, and Alma Structure credit. File sharing uses the Web Share API where supported, with a PNG download fallback.
- A responsive, minimal interface with a shared SVG car symbol and Japanese explanatory text.
- Plain HTML, CSS, and JavaScript, with no build step or third-party runtime dependencies.

Judgments are not absolute answers. The final decision is yours.

## Run locally

Serve the project directory using a local HTTP server. For example, with Python 3 installed:

```sh
python3 -m http.server 4173 --bind 127.0.0.1
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173) in a modern browser. Use HTTP rather than opening `index.html` directly, since the application uses a JavaScript module. No API keys or dependency installation are required.

## Worker scaffold

An independent Cloudflare Worker lives in [`worker/`](worker/README.md), with
its own npm dependencies and Wrangler configuration. It currently exposes
a Jev-backed `POST /api/judge` endpoint and is not connected to the UI. The static prototype
still requires no dependency installation. See the Worker README for setup
and validation commands.

## Mock judgments

`judgeModification(input)` in `app.js` is the asynchronous judgment interface. It returns an internal result object containing `verdict`, `score`, `summary`, and a `factors` array. The UI renders factors from that array, so their names and number can change later.

The current mock selects a fixed result by matching keywords in the vehicle, part, and intent fields. For example, an intent containing `応答` produces SUPER NORMAL (87%), while `直管` produces NOT SUPER NORMAL (29%). If neither keyword group matches, the result is BORDERLINE (64%). The NOT SUPER NORMAL keyword group takes precedence when both groups match. The usage and part description fields are saved but do not influence the current mock.

This UI interface remains independent of the Worker; mapping Jev results to the UI is not implemented yet.

## Storage and privacy

Judgment history is stored in this browser's `localStorage`. There are no accounts, logins, server-side history databases, or cloud synchronization. History is specific to the browser and site origin; clearing browser storage removes it.

The static UI does not fetch product pages or send inputs to an AI service. Direct requests to the separate Worker send the five input fields to TypeSafe AI for evaluation. Sharing a card is an explicit user action and includes the vehicle and part names shown on the card.

## License

Source code is licensed under the [MIT License](LICENSE).

The SUPER NORMAL JUDGE name, logo, visual identity, and other brand assets are not covered by the MIT License. This exclusion includes the car symbol in `assets/super-normal.svg` and the branded screenshots in `docs/screenshots/`. Their inclusion in this repository does not grant permission to reuse the brand assets.

by Alma Structure
