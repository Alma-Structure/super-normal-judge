# ステップ2 決済・状態管理の検証記録

対象は `sandbox-worker.example.com`、専用D1、Stripe Sandbox。実機検証は2026年11月16日〜18日（日本時間）。ステップ2の決済画面はD1の `paid` を確認した時点で止まる。判定の自動開始はステップ3で接続する。

[確定仕様](../specs/payment-judge-lifecycle-v0.1.md) · [テスト環境の接続・検証手順](../../worker/README.md#payment-test-environment)

## OS・ブラウザ別の結果

「成功」は、ウォレットでの操作完了と、対応するJUDGEにSandboxのPaymentIntent IDと決済確定時刻（`paid_at`）がD1に記録されたことを確認した結果。

| 環境 | Apple Pay | Google Pay |
| --- | --- | --- |
| iPhone / Safari | 表示・決済成功 | 表示・決済成功（追加検証） |
| iPhone / Chrome | 表示・決済成功（追加検証） | 表示・決済成功（追加検証） |
| macOS / Safari | 表示・決済成功（追加検証） | 表示・決済成功。ブラウザでGoogleに未ログインの状態から、ウォレット内でログインして完了 |
| macOS / Chrome | `always` で表示・決済成功 | 支払いハンドラの許可後、`always` で表示・決済成功 |
| Windows / Chrome | `always` で表示・決済成功 | `always` で表示・決済成功。`auto` へ変更すると表示されなかった |
| Windows / Edge | 表示・決済成功（追加検証） | 表示・決済成功（追加検証） |
| Android / Chrome | 対象外 | 未検証 |

iPhoneでの追加検証3件は11月17日（日本時間）にD1でSandboxのPaymentIntent ID付きの `paid` を確認した。内訳はiPhone / ChromeのGoogle PayとApple Pay、iPhone / SafariのGoogle Pay。

macOS / SafariのApple Payは11月18日（時刻省略）（日本時間）に決済が確定し、照合時点のD1の状態は `completed` だった。

Windows / Edgeでは11月18日（日本時間）にApple PayとGoogle Payの決済が確定した。両件ともD1にSandboxのPaymentIntent IDが記録され、照合時点の状態は `completed` だった。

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
- 別のSandbox決済で、Chrome DevToolsが対象JUDGEの `/payment/verify` を実際にブロックしたことを確認した。同じ決済の `checkout.session.completed` がテストWorkerに配信されHTTP 200となり、D1は11月17日（時刻省略）（日本時間）にPaymentIntent ID付きの `paid` になった。これによりWebhook単独での `pending_payment → paid` を確認した。
- Node.js 24で33件の自動テストが通過した。Stripeが両ウォレットを利用不可として通知した場合の購入不可案内は自動テストに含む。

## 残っている検証と後続ステップへの引き継ぎ

### ステップ2の追加検証

- Android版ChromeのGoogle Payは、Google Payを設定したAndroid実機で確認する。Google Payの決済からD1の `paid` までの経路は、Mac版・Windows版Chrome、Mac版Safari、iPhone版Chrome・Safariで確認済み。
- 支払いハンドラを許可したMac版Chromeで、Google Payの `auto` 表示は未検証。本番の表示設定を比較する場合の追加ケースとして扱う。

### ステップ3 JUDGEライフサイクル

- JUDGEの自動開始、RESULT、HISTORYへの保存、再読み込み後の再表示を実機で確認済み。[ステップ3の検証結果](payment-step-3-and-4.md#ステップ3-judgeライフサイクル)

### ステップ4 障害復旧・Cron・テスト

- 未決済の期限切れ、Session ID欠落からの復旧、決済と失効の競合をテストWorkerとStripe Sandboxで確認済み。[ステップ4の検証結果](payment-step-3-and-4.md#ステップ4-障害復旧とcron)

### ステップ5 公開準備

- 対象OS・ブラウザで表示と決済の結果を比べ、本番のウォレット表示設定を決める。採用候補で、両方表示・片方のみ表示・両方利用不可時の案内をまずSandboxで実機確認する。
- 採用設定を使い、本番Stripe設定と公開HTTPSドメインでウォレットの表示・決済、署名付きWebhookの到達、旧 `POST /api/judge` の無効化を公開前に確認する。
- 終了未確認・決済照合保留・支払い状況未確定の問い合わせ導線はステップ5で追加済み。実機確認と本番公開前の残件は[ステップ5の公開準備記録](payment-step-5.md)を参照。
