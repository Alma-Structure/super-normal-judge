# ステップ2 決済・状態管理の検証記録

対象は `sandbox-worker.example.com`、専用D1、Stripe Sandbox。実機検証は2026年11月16日〜17日（日本時間）。ステップ2の決済画面はD1の `paid` を確認した時点で止まる。判定の自動開始はステップ3で接続する。

[確定仕様](../specs/payment-judge-lifecycle-v0.1.md) · [テスト環境の接続・検証手順](../../worker/README.md#step-2-payment-test-connection)

## OS・ブラウザ別の結果

「成功」は、ウォレットでの操作完了と、対応するJUDGEがSandboxのPaymentIntent付きでD1の `paid` になったことを確認した結果。

| 環境 | Apple Pay | Google Pay |
| --- | --- | --- |
| iPhone / Safari | 表示・決済成功 | 未検証 |
| macOS / Safari | 未検証 | 表示・決済成功。ブラウザでGoogleに未ログインの状態から、ウォレット内でログインして完了 |
| macOS / Chrome | `always` で表示・決済成功 | 支払いハンドラの許可後、`always` で表示・決済成功 |
| Windows / Chrome | `always` で表示・決済成功 | `always` で表示・決済成功。`auto` へ変更すると表示されなかった |
| Android / Chrome | 対象外 | 未検証 |

MacとWindowsのChromeは利用者申告で同じChromeプロファイルを使用した。Mac版Chromeでは支払いハンドラが許可されていなかった。利用者が許可に変更した後、Sandbox決済が成功し、11月17日 （時刻省略）（日本時間）にD1の `paid` を確認した。各ウォレットの成功記録から、同一画面での両ボタン表示までは確認できない。

## `auto` と `always`

- Apple Payは `auto` ではMac版Chromeに表示されなかった。`always` にしてMac版・Windows版のChromeで決済できた。StripeはデスクトップのSafari以外でApple Payを表示する条件として `always` を案内している。
- Google Payの `auto` は、MacのChromeで表示されなかったほか、`always` で決済できたWindowsのChromeでも表示されなかった。`always` ではWindowsのChromeとMacのSafariで成功した。MacのChromeも支払いハンドラの許可後に成功した。許可後の `auto` は未検証。
- Sandboxの検証後の設定は両方 `always`、`layout: { maxColumns: 2, maxRows: 0, overflow: 'never' }`。本番の表示設定は、採用候補での公開前検証を経て決める。

[Stripeの対応ブラウザと表示条件](https://docs.stripe.com/elements/express-checkout-element#supported-browsers)

## 遭遇したエラーと対応

| 症状 | 確認結果と対応 |
| --- | --- |
| 作成APIが `503 payment_unavailable`、Stripeに該当ログがない | Cloudflare Workersでは `redirect: 'error'` がリクエスト構築時に例外になる。Stripe通信は `redirect: 'manual'` とし、非2xxを失敗として扱うよう修正。SandboxのSession作成とキャンセルを再確認した |
| iPhoneのApple Payが認証後に閉じ、`confirmation_interrupted` が出る | Stripe SDKで決済確定例外が発生。確定呼び出しにHTTPSの `returnUrl` を明示し、例外の区分を表示。その後、同じJUDGEで決済に成功した。元の例外の詳細が得られていないため、戻り先の未指定が原因だったかは未確定 |
| Safariに支払い期限超過の案内が出て、Stripeに `checkout.session.expired` が記録される | アプリは作成30分後に支払い操作を止め、Stripe Sessionは作成45分後に自然失効した。観測時のD1は `pending_payment`。期限切れの確定・クリーンアップはステップ4の範囲 |
| 公式デモではGoogle Payが出るが、テストサイトでは出ない | Stripe Sandboxの対象ドメインでGoogle Payが無効だった。有効化後もデスクトップChromeでは `auto` で表示されない事例があり、`always` に変更して表示を確認した |
| MacのChromeでGoogle Payが一瞬開いて閉じる | Consoleに決済マニフェスト取得エラーと `NotSupportedError`。D1は `pending_payment` のまま。別経路から公開マニフェストをGETするとHTTP 200。Mac版Chromeで支払いハンドラを許可した後に決済が成功した |
| 「決済方法を確認しています…」で止まり、`IntegrationError` が出る | Stripe SDKは `overflow: 'never'` と `maxRows: 2` の組み合わせを拒否。 `maxRows: 0` に修正後、ChromeでのApple Pay決済を確認した |

[Cloudflare WorkersのFetch設定](https://developers.cloudflare.com/workers/runtime-apis/request/) · [Google Payのトラブルシューティング](https://developers.google.com/pay/api/web/support/troubleshooting)

## API・D1・Webhookの検証

- WranglerでローカルD1とテスト用リモートD1にマイグレーションを適用し、保留中のマイグレーションがないことを確認した。テストWorkerに `JUDGES_DB` をバインドし、旧 `POST /api/judge` が404を返すことを確認した。
- Sandboxで同じ作成要求を再送すると、同じJUDGEとCheckout Sessionが返った。同じ要求IDで入力を変えると409になった。未決済の直接確認、キャンセル後のD1の `canceled`、入力・認証データの削除、終端済み作成再送の拒否を確認した。
- iPhone / Safariで決済したApple Payの `checkout.session.completed` が、テストWorkerに配信されHTTP 200だったことをWorkbenchで確認した。署名なしのPOSTはHTTP 400で拒否された。D1の `paid` と正規Webhookの到達は確認済み。直接確認とWebhookのどちらが先に書き込んだかは未判定。
- Node.js 24で33件の自動テストが通過した。Stripeが両ウォレットを利用不可として通知した場合の購入不可案内は自動テストに含む。

## 未検証・未確定

- Android版ChromeでのGoogle Pay決済と、支払いハンドラを許可したMac版ChromeでのGoogle Payの `auto` 表示
- 両ウォレットの同時表示、片方だけの表示、両方利用不可時の購入不可案内を、公開時に採用する設定で実機確認
- ブラウザの `payment/verify` を遮断した状態での、Webhook単独による `pending_payment → paid`
- 本番用Stripe設定・公開ドメインでの動作、ステップ3の判定自動開始、ステップ4の期限切れ確定と復旧
