# ステップ5 公開準備

2026年11月18日（日本時間）。確認起点は `main` の `111ba01`、Node.js は `.nvmrc` の 24。公開作業の対象と承認範囲は末尾に記載する。

[確定仕様 §23・§24](../specs/payment-judge-lifecycle-v0.1.md#23-implementation-verification) · [ステップ2](payment-step-2.md) · [ステップ3・4](payment-step-3-and-4.md)

## ウォレットの表示設定

公開候補は Apple Pay、Google Pay ともに現行の `always`。デスクトップChromeでは `auto` でApple Payが表示されなかったケースがあり、Windows版ChromeではGoogle Payも `auto` で非表示だった。Stripeの適格性判定、OS・ブラウザ、対象ドメインの登録・ウォレットの状態は引き続き表示に影響する。2列、`maxRows: 0`、`overflow: 'never'` を維持する候補とする。[現行の表示設定](../../app.js) · [Stripeの表示条件](https://docs.stripe.com/elements/express-checkout-element#supported-browsers)

| OS / ブラウザ | Apple Pay Sandbox | Google Pay Sandbox | 残る確認 |
| --- | --- | --- | --- |
| iPhone / Safari | 表示・決済成功 | 表示・決済成功 | 採用候補での同時表示と各表示パターン |
| iPhone / Chrome | 表示・決済成功 | 表示・決済成功 | 同上 |
| macOS / Safari | 表示・決済成功 | 表示・決済成功。ウォレット内でGoogleにログイン | 同上 |
| macOS / Chrome | `always` で成功、`auto` で非表示の記録あり | 支払いハンドラ許可後に `always` で成功 | 許可後の `auto` は比較が必要な場合に実施 |
| Windows / Chrome | `always` で成功 | `always` で成功、`auto` では非表示 | 採用候補での同時表示と各表示パターン |
| Windows / Edge | 表示・決済成功 | 表示・決済成功 | 同一画面での同時表示は個別決済の記録からは判定できない |
| Android / Chrome | 利用不可・対象外 | 表示・決済成功 | Google Payのみ利用可能な実機で確認済み |
| 上記以外 | 未確認 | 未確認 | 公開時の対応対象に含める環境を決める |

Windows / Edgeの追加検証では、Apple PayとGoogle Payそれぞれで決済に成功し、両件ともSandboxのPaymentIntent ID付きでD1が `completed` になった。[ステップ2のOS・ブラウザ別の結果](payment-step-2.md#osブラウザ別の結果)

Android / Chromeは2026年11月19日（日本時間）に利用者が実機で検証した。
Apple Payは利用不可で対象外、Google Payのみ利用可能で表示・決済に成功した。
（時刻省略）に決済が確定し、D1にSandboxのPaymentIntent ID付きの `completed` を確認した。
一覧の対象OS・ブラウザについて、利用可能なウォレットごとのSandbox決済成功記録が揃った。
各環境の同時表示や両方利用不可時の実機確認は、個別の決済成功とは分けて扱う。

表の「成功」はウォレット個別の記録。両ボタンが同一画面に出たか、どちらかだけが出たかは別に記録する。採用候補で両方、片方、両方利用不可の表示と、購入不可案内を確認する。利用条件の違いで表示パターンを作る場合はテスト用プロファイルまたは端末を使う。同じJUDGEでウォレットを承認前に閉じ、キャンセル案内と未決済の維持を確認できる。購入不可の場合はアプリのキャンセルで終了する。

- Android版ChromeのGoogle Payのみ利用可能な環境は確認済み。追加の表示パターン確認が必要な場合は、両ボタンが出るデスクトップ環境やテスト用プロファイルを使い、Chromeでは支払いハンドラ設定も記録する。
- [テストサイト](https://sandbox-worker.example.com/)で、端末・OSとブラウザの版、表示されたボタン、ウォレットの起動・承認結果、JUDGE IDを記録する。承認するのはStripe Sandboxの100円表示。運営側で同じJUDGEのStripe決済とD1の `paid_at`・PaymentIntent IDを照合する。既存JUDGEが未確定なら同じJUDGEを照合してから次へ進む。
- 対象ブラウザでWeb Locksによる排他も確認する。同じオリジンの同じブラウザで2タブから同時に作成を操作し、同一JUDGE・Sessionに合流することを確認する。ロックが使えない場合は作成POSTが送られず案内が出ることを確認する。作成情報の共有とロックがない場合の停止は自動テスト済み。[Web Locksのテスト](../../tests/judge-api.test.mjs)

## 通常の有料フローの計測

1. macOSまたはWindowsのChrome実機でテストサイトを開く。DevToolsのNetworkで **Preserve log** を有効にし、`/api/judges` で絞り込む。リロードや通信制限、`payment/verify` の遮断をせず、同じタブを前面に保つ。
2. 1件作成し、チェックアウトを約10秒表示してからSandbox決済を承認する。追加操作なしで `/run`、RESULT、HISTORY保存と `/complete` に進むことを確認する。完了応答後は15秒間そのまま観察する。
3. 対象JUDGEの状態GETの開始間隔を決済待ちと判定中に分けて記録する。コード上は応答を受けてから1,050 ms後に次回を予約するため、開始間隔には通信時間も含まれる。`/complete` の成功後にGETが発生せず、通常操作の全リクエストにHTTP 429がないことを確認する。判定が速く判定中のGETが2件未満の場合、その区間の間隔は算出できないと記録する。
4. 記録するのはリクエストの時刻、経路、HTTPステータス、画面の結果、端末とブラウザ情報。共有にはNetwork一覧やWaterfallを使い、認証ヘッダー、本文、Stripeのクライアントシークレットを含むHARは共有しない。

| 制限 | 設定値 |
| --- | --- |
| 作成POST | 5回 / 60秒 / IP |
| 状態GET | 60回 / 60秒 / JUDGE |
| verify、run、complete、cancel | 操作ごとに3回 / 60秒 / JUDGE |

[フロントエンドのポーリング](../../app.js) · [Workerの制限キー](../../worker/src/payments.js) · [Wrangler設定](../../worker/wrangler.jsonc)

### 計測結果

- テストWorkerの未決済JUDGE `00000000-0000-4000-8000-000000000005` で、Node.js 24.22.3から状態を12回取得した。各応答後に1,050 ms待ち、開始間隔は1,099〜1,140 ms（中央値1,101 ms）。12件すべてHTTP 200で `checkout_available`、キャンセルはHTTP 200で `canceled`。同じ確認で決済設定はHTTP 200・有効、旧POSTは404、署名なしWebhookは400だった。
- 実機の通常有料フローは、macOS 26.7.3 / Chrome 158.0.8127.37 / Google Pay、DevToolsの通信制限なしで確認した。対象JUDGEは `00000000-0000-4000-8000-000000000006`。2枚のNetwork記録で、作成POST 200 → 決済確認前の状態GET 25件 → `payment/verify` 200 → `run` 202 → 判定開始後の状態GET 4件 → `complete` 200 を確認した。
- 状態GETの開始間隔は決済確認前・判定開始後ともに約1.2秒（Waterfallの目盛りからの概算）。状態GET 29件はすべてHTTP 200で、対象のJUDGE API 33件にHTTP 429はなかった。`complete` は記録開始から約39秒の位置にあり、約70秒までの記録にその後の状態GETはなかった。
- Node.js 24.22.3でフロントエンドとWorkerの自動テスト50件が通過。既定設定のWrangler dry-runと、旧APIのネイティブレート制限のローカルテストも通過した。有料ルートの実測は上記のSandbox記録を参照。
- 通常のSandbox決済で、署名付きWebhookがブラウザの直接確認より先に到着し、D1の状態を `paid` に更新した。その後、D1でSandboxのPaymentIntent IDと最終状態 `completed` を確認した。
- Chromeの2タブ作成確認で、両タブに同じ確認内容が表示された（利用者確認）。共有されたJUDGE IDは `00000000-0000-4000-8000-000000000009`。テスト用D1では対応する行が1件あり、SandboxのCheckout Session IDが紐付き、PaymentIntent IDなしの `canceled` だった。作成からキャンセル確定まで14秒。Stripe SandboxでJUDGE作成の5分前から追加照合時点までのCheckout Sessionsを全ページ確認した。対応するSessionは1件で、D1のSession IDと一致した。
- 署名付きWebhookが先に到着するケースで、Webhookによる反映を一時的に保留した。直接確認がD1を `paid` に更新し、判定は1回だけ開始した。再配信はHTTP 200で受理され、`paid_at` は変わらなかった。最終状態は `completed` だった。
- 直接確認がWebhookの到着より先になるケースでも、直接確認がD1を `paid` に更新した。その後の署名付きWebhookの配信を確認し、D1のPaymentIntent ID、最終状態 `completed`、`paid_at` が変わらないことを確認した。

### 決済後のスクロール

- Chrome実機で、決済完了後に `body` のインラインスタイルに `overflow: hidden` が残っていた。その指定を解除するとStripeのiframeが残ったままRESULTの最下部までスクロールできた。初回修正版の配信コードを読み込んだ状態でも再現した。
- Stripeの確定処理中は決済画面の破棄を待ち、決済確定処理の終了時と画面の破棄後に、Stripe初期化前のスクロール設定を復元するよう修正した。Node.js 24で回帰テストを含む50件が通過した。
- テストWorkerの修正版 `00000000-0000-4000-8000-000000000007` でGoogle PayのSandbox決済後、Chrome実機でRESULTの最下部までスクロールできた（利用者確認）。

## 公開文書と決済直前UI

初回レビュー時点では、公開アセットに特商法表記、利用規約、プライバシーポリシーの文書・リンクがなかった。ABOUTには外部送信とブラウザ内履歴の説明がある。

| 対象 | 実装で確認した事実と公開前の対応 |
| --- | --- |
| 特商法表記 | 1 JUDGE 100円（税込）の一回払い。承認したウォレットで支払い、決済確認後に自動で判定を開始する。販売事業者名、責任者、住所、電話番号、問い合わせ方法、追加費用の有無、提供時期、キャンセル・返金の条件を確定して掲載する。 |
| 利用規約 | 判定の成立点はJev成功結果のD1保存。失敗時の `retryable` は同じJUDGEを追加料金なしで利用者が再試行する。OpenAIコメントは判定後の付随機能。 `paid` / `retryable` は支払い確認から24時間、結果再表示は `result_ready` から24時間。HISTORYに保存せず完了した結果は再表示できない。障害や期限切れでサービスを提供できない場合の返金・代替対応を決める。 |
| プライバシーポリシー | 5入力をTypeSafe AI / Jevへ送り、OpenAIには5入力と確定したJev結果を送る。OpenAIリクエストは `store: false`。各委託先の実際の保持・アクセス・国外移転条件は契約とアカウント設定で確認する。Stripe Checkout Sessions + Express Checkout ElementでApple Pay / Google Payを使用し、アプリはカード番号を取得・保存しない。入力、結果、コメントはD1に一時保存し、終端で本文と通常認証用データを消去する。完了再送専用ハッシュは24時間有効で、経過後にCronで削除する。最小取引・処理記録と再作成防止用HMACは終端から2年間保持し、経過後にCronで削除する。Cronは15分間隔で、処理待ちや照合状況により物理削除は遅れ得る。ブラウザのlocalStorageにHISTORYと再開情報があり、データを削除すると再開や結果閲覧ができなくなる場合がある。個人情報を自由入力欄に入れない案内と、誤入力時の受付・照会・削除手順を追加する。 |
| 決済直前UI | 現行画面には価格・数量の見出し、ウォレット、キャンセル、JUDGE IDがある。ウォレット承認前に、5入力の確認と修正手段、単発の総額と支払方法・時期、判定の提供時期、未決済キャンセルと決済後の問い合わせ条件、法定表記等への導線を確認できるようにする。入力を直す場合は既存の未決済キャンセルを確定して入力画面へ戻る。作成から約30分でアプリは支払い操作を停止し、Stripe上の決済・失効を確定するまで保留になる。Stripe Sessionの自然失効は作成基準時刻から45分。承認直後に状態が不明な間はキャンセルも再決済も保留する。 |
| 終了未確認・決済照合保留 | 終了未確認、決済照合保留、支払い状況未確定の画面に、JUDGE IDを添えて連絡する案内と特定商取引法に基づく表記の問い合わせ欄へのリンクを設けている。 |

Sandbox版 `00000000-0000-4000-8000-000000000008` で、未決済のキャンセル時に通信エラーを起こし、問い合わせ導線を確認した（利用者確認）。

決済前画面に「利用規約に同意する」のチェックボックスを追加した。ウォレットは初期表示から表示し、同意前とチェックを外した状態ではグレーアウトして操作できない。決済確定処理中はチェックを変更できない。同意の有無は画面内で管理する。

[消費者庁・通信販売の表記](https://www.no-trouble.caa.go.jp/what/mailorder/index.html) · [消費者庁・最終確認画面のガイドライン](https://www.no-trouble.caa.go.jp/what/mailorder/guidelines.html) · [個人情報保護委員会・ガイドライン](https://www.ppc.go.jp/personalinfo/)

決済直前UIに、価格と数量、支払い確認後の自動開始、再試行・再表示の期限、補足コメントの位置づけ、5入力の確認、未決済キャンセルと入力修正の案内を追加した。支払い確定後は、判定結果の保存前も含め、利用者都合のキャンセル・返金を受け付けない方針を特商法表記、利用規約、決済直前UIに反映した。法令関連3ページはフッターと決済直前UIから開ける。RESULTおよびHISTORYから再表示した有料RESULTには、問い合わせ用のJUDGE IDとコピー操作を設けた。

法令関連ページの本文は[公開コードと分けてビルド時に取り込む](../../worker/README.md#legal-pages)。Sandboxでは、アプリ側のGit管理対象外にある別のローカルリポジトリから原稿3件、Sandboxホスト名、実環境のWrangler設定を取り込む。非公開リモートへの移管と公開版の効力発生日の確定は公開前の作業とする。

OpenAI Platformの組織設定で `Share inputs and outputs with OpenAI` が `Disabled` であることを運営者が確認した。Sandbox配信のプライバシーポリシーには、モデルの学習・改善のためのAPI入出力の共有を無効にしている旨を記載した。本番用APIキーの所属組織・プロジェクトに同じ共有設定が適用されることを、本番設定時に確認する。不正利用監視用ログの保持条件は別途確認する。

### 運営者の判断が必要な項目

- 所在地・電話番号の開示請求を受け付けて遅滞なく回答する手順。公開用メールアドレスは現在のものを継続することを確定済み。実アドレスは非公開の法令原稿で管理する。法令ページでは、個人情報の取扱いに関する問い合わせはプライバシーポリシー、決済・判定などサービスに関する問い合わせは特定商取引法に基づく表記で案内する。
- 決済済みで判定を提供できない場合や重複請求を確認した場合の返金・代替対応条件、担当者と処理手順。
- TypeSafe AIのZDR設定、OpenAIの組織・プロジェクト単位の保持設定、各外部サービスの契約と国外移転の手続、誤入力された個人情報の受付から削除可否の回答までの手順。
- 対象OS・ブラウザ、ウォレットの採用設定、既存URLを切り替える日程と旧HISTORYの閲覧方法。公開先は独自ドメインのサブドメインへ移行する方針とし、実ホスト名は非公開のデプロイ用リポジトリで管理する。公開用コードと文書では相対URLまたは仮ホスト名を用いる。

窓口にはJUDGE IDと発生時刻、画面の案内を送ってもらう。運営者は対象のD1とStripeで確定状態を確認し、決済済みなら同じJUDGEの継続または返金等を案内する。経過時間だけで未決済・終了済みと回答しない。終了を確認できた場合に限り、「確認済みのJUDGEを閉じる」を案内する。カード番号、ウォレット画面の機微情報、再開用トークンは問い合わせで求めない。

## 本番接続と公開順

ローカル実装では `PAYMENT_MODE=live` を明示すると有料APIとCronを本番モードで動かせる。Stripeキー、署名済みWebhookイベント、Checkout Session、D1の記録のモードを照合し、指定したStripeアカウントに限定する。Sandboxと本番では専用D1と署名鍵を使用する。新規購入停止は `PAYMENT_PURCHASES_PAUSED="true"` で設定し、作成済みJUDGEの再開・処理は継続する。モード混在の拒否、Cronの照合、新規作成の停止と作成済みの復旧をローカルの自動テストで確認した。Stripe liveでの確認は残っている。

Sandboxでは実装コミット `e424037` をデプロイし、停止前に未決済JUDGEを作成した。停止中のWorkerバージョン `00000000-0000-4000-8000-00000000000a` では、新規作成が HTTP 503 (`purchases_paused`) になり、作成済みの同一JUDGEは決済画面を再開し、未決済の確認とキャンセルができた。停止解除後のバージョン `00000000-0000-4000-8000-00000000000b` では、停止中に拒否された作成要求の再送が HTTP 200 で成功した。検証用JUDGEは2件とも未決済のままキャンセルし、新規購入を受け付ける状態に戻した。

1. **設定変更の承認対象**は公開HTTPSホストとCloudflareアカウント、対象Worker・専用本番D1、現行URLの扱い、Stripe liveアカウント、Webhook送信先。Stripeは対象ホストをPayment method domainsに登録し、両ウォレットを個別に確認する。StripeのアカウントID、APIバージョン、live publishable keyとlive secret keyの対応を確認する。
2. 本番デプロイ前に対象指定でdry-runし、Worker名とD1名・UUID、`JUDGES_DB`、各レート制限、HTTPSルート、15分間隔のCron、アセットを確認する。承認後に対象D1に `0001`・`0002` を順に適用し、保留なしを確認する。Stripeキー、Webhook署名鍵、JUDGE作成用HMAC鍵、Jev/OpenAIキーはWorker Secretsに入れる。SandboxとはWorker、D1、Stripe鍵と署名鍵を分ける。
3. 公開前の制限下で有料版を検証する。Stripe Workbenchに本番用のsnapshot `checkout.session.completed` を `https://<公開ホスト>/api/stripe/webhook` へ設定する。Access例外が必要ならそのパスに絞り、他の保護対象が引き続き保護されることを確認する。TLS、Webhookのリダイレクトなし、署名なしのPOSTの400、旧 `POST /api/judge` の404、決済設定の有効化、Cronの起動と処理結果を確認する。旧公開URL・workers.dev・別名でも、公開切替後に旧無料APIへ到達できないようにする。同一オリジンへの切替を選ぶ場合はブラウザのHISTORYを維持できる。別ホストに移す場合は旧履歴へ自動でアクセスできない旨を案内する。
4. **本番決済の個別承認対象**はホスト、実機のOS・ブラウザとウォレット、1件あたり100円、実施件数、試験取引の返金要否。承認後に、表示・承認、Workbenchの署名付き配信HTTP 200、対応するD1の `paid_at` とPaymentIntent、判定自動開始、RESULT、HISTORY、`completed` を照合する。Webhook単独経路を確認する試験は `payment/verify` を遮断して別に実施する場合の件数に含める。
5. 確認後に公開。障害時は新規購入を止め、既存JUDGEの再開・Webhook・Cronを維持する。決済が入った後に旧無料版をそのまま戻すと有料JUDGEを処理できなくなるため、切替前に停止方法と復旧先のバージョンを決める。

[Stripe ドメイン登録](https://docs.stripe.com/payments/payment-methods/pmd-registration) · [Stripe Webhook](https://docs.stripe.com/webhooks) · [Cloudflare Cron](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [Worker手順](../../worker/README.md)

### JUDGE作成HMAC鍵の維持と漏えい対応

- 通常デプロイでは、同一D1に対する `JUDGE_REQUEST_HMAC_SECRET` と鍵バージョン1を維持する。Secretsの名前と対象Workerを確認し、通常デプロイの入力に鍵の生成・更新を含めない。この鍵は作成要求の再送照合用で、再開トークンやWebhook署名の鍵とは独立している。
- 漏えいの疑いがある場合は新規購入・作成を止める変更を優先し、既存取引の照合・再開・完了・Webhook・Cronを維持できるようにする。作成要求の停止中、Session未紐付けのJUDGEは運営側で照合する。影響したWorker、D1、アクセス経路と時間帯を特定し、秘密の値を転記せず、異常な作成や重複Sessionの有無を調べる。他の鍵への影響は別に調査する。
- 単純な鍵差し替えでは旧HMACが照合できず、同じ要求でJUDGEやSessionを再作成し得る。終端の生 `request_id` は削除済みのため、旧ハッシュを新鍵で一括再計算できない。新鍵バージョンを使う前に、保持期間内の旧鍵照合と、旧・新バージョン間で新規作成を競合させない移行を実装する。既存要求の再送・終端の再作成拒否・並行作成・既存決済の復旧をSandboxで検証し、切替後に新規作成を再開する。旧鍵を隔離下で照合に使えるかはインシデント対応で判断する。使えない場合は、既存要求の二重作成を防ぐ代替手順が確立するまで新規作成を停止する。

[確定仕様 §6](../specs/payment-judge-lifecycle-v0.1.md#6-judge-creation-idempotency)
