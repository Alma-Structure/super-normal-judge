# SUPER NORMAL JUDGE
## Payment & JUDGE Lifecycle Implementation Specification — v0.1

> **位置づけ：決済・JUDGEライフサイクルの実装対象仕様（実装中）**
>
> この文書は、現在稼働している機能の説明ではなく、Stripe決済・D1による状態管理等を追加するための仕様です。
> `v0.1`はこの仕様のバージョンを示し、実装済みであることを意味しません。
> 現行機能と開発手順は[ルートREADME](../../README.md)、現行APIとデプロイ手順は[Worker README](../../worker/README.md)を参照してください。
> 決済・JUDGEライフサイクルの詳細仕様はこのファイルで管理し、READMEへ全文を重複掲載しません。
> この文書の配置・参照のみをもって、機能実装やデプロイを開始するものではありません。

## 1. Purpose

SUPER NORMAL JUDGEに、1 JUDGE 100円（税込）の都度決済と、決済後のJUDGE実行・再試行・結果再表示・完了・期限切れを安全に管理する仕組みを実装する。

本仕様では、以下を重視する。

- 二重課金を防ぐ
- 同一JUDGEの二重実行を防ぐ
- 決済済みJUDGEを通信切断やページ再読み込みによって失わない
- Jev判定成功後に同じJUDGEを再実行しない
- Jev失敗時には同一JUDGEを追加料金なしで再試行できる
- OpenAIコメント生成失敗をJUDGE失敗として扱わない
- JUDGE内容データを必要以上に保持しない
- ブラウザのUI状態ではなくD1をJUDGE状態の正本とする

既存のJev判定ロジック、OpenAIコメント生成ロジック、RESULT表示、HISTORY等は、本仕様に必要な範囲で変更する。

仕様変更が必要と思われる場合は、独断で仕様を変更せず、その理由と影響範囲を提示すること。


# 2. Service Rules

## 2.1 料金

- 1 JUDGE = 100円（税込）
- 1回の決済につき1 JUDGE
- アカウント登録なし
- サブスクリプションなし
- プリペイド残高・ポイント制なし
- 同一入力であっても、新たにJUDGEを開始する場合は新しいJUDGEとして扱い、新たに100円の決済が必要

## 2.2 1 JUDGEの考え方

1 JUDGEは、JUDGE THISから開始され、決済、判定処理、RESULT成立までを一単位とするJUDGEサイクルとして扱う。

決済成功により、そのJUDGEサイクルを正常完了させるまでの判定権が発生する。

Jevから正常な判定結果を取得し、その結果をD1へ正常に永続化できた時点をJUDGE成立点とする。

この時点でJUDGE権を消費する。

OpenAIによる補足コメントはJUDGEの付随機能であり、JUDGE成立条件には含めない。


# 3. JUDGE Lifecycle

基本状態は以下とする。

```text
pending_payment
    ↓ payment confirmed
paid
    ↓ /run（ブラウザから自動開始）
processing
    ├─ Jev failure / timeout
    │      ↓
    │   retryable
    │      ↓ /run
    │   processing
    │
    └─ Jev success + durable D1 save
           ↓
       result_ready
           ↓
      ┌────┴────┐
      ↓         ↓
 completed    expired
```

`pending_payment`からのみ、利用者による明示的なキャンセルによって以下へ遷移できる。

```text
pending_payment → canceled
```

## 3.1 Active JUDGE

以下をactive JUDGEとする。

- `pending_payment`
- `paid`
- `processing`
- `retryable`
- `result_ready`

以下はterminal stateとし、active JUDGEではない。

- `completed`
- `expired`
- `canceled`

同一ブラウザにactive JUDGEが存在する間、新しいJUDGEを開始できない。

同一オリジン・同一ブラウザのタブ間では、Web Locks APIの排他ロック内で作成情報を確認・生成・永続保存する。既存情報があれば再利用する。安全なコンテキストでロックを取得できない環境では作成要求を送信せず、対応環境を案内する。

ブラウザは既存active JUDGEを再開する。

`pending_payment`のみ利用者が明示的にキャンセルできる。

決済確認後のJUDGEはキャンセルによって新しいJUDGEへ逃がさず、現在のJUDGEを完了または再試行する。


# 4. Inputs

1 JUDGEにつき以下5項目を使用する。

- `vehicle`
- `usage`
- `part`
- `partDescription`
- `intent`

JUDGE作成時に5項目をD1へ一時保存する。

作成済みJUDGEの入力は固定し、同一JUDGE内では変更しない。

`retryable`からの再試行では、ブラウザから入力を再送せず、D1に保存済みの元入力を使用する。

入力内容を変更して判定する場合は、既存active JUDGE終了後に新しいJUDGEを作成する。


# 5. Browser-side Active JUDGE Credentials

## 5.1 judge_id

WorkerがJUDGE作成時に生成する。

`crypto.randomUUID()`等を使用する。

JUDGEを識別する公開可能な整理番号として扱う。

Stripeとの紐付け、D1、問い合わせ対応等に使用できる。

## 5.2 resume_token

ブラウザ側でJUDGE作成前に暗号学的に安全な256-bit乱数として生成する。

生成した `resume_token` は、JUDGE作成リクエストの送信前に `request_id` および5入力と一緒にブラウザ内へ永続保存する。詳細はSection 6に従う。

ブラウザは以下をactive JUDGE情報として保持する。

```text
active_judge_id
resume_token
```

Workerはraw `resume_token`を永続保存しない。

D1には`resume_token_hash`のみ保存する。

active JUDGE APIでは、

```text
judge_id
+
resume_token
```

によってアクセスを認証する。

Workerは受信したtokenをhash化し、D1の`resume_token_hash`と比較する。

ブラウザデータが削除され`resume_token`が失われた場合、サーバー側にactive JUDGEが残っていても、そのブラウザから安全に再取得できない場合がある。

この制約は利用規約・プライバシーポリシー・必要なUI表示との整合を実装後に確認する。


# 6. JUDGE Creation Idempotency

ブラウザは1回のJUDGE作成操作につきランダムな`request_id`を生成する。

初回の `POST /api/judges` の送信前に、`request_id`、`resume_token`、送信対象の5入力をひとまとまりの作成情報としてブラウザ内へ永続保存する。保存成功後に送信する。保存に失敗した場合は送信せず、エラーを表示する。

作成応答を受信できなかった場合やリロード後に同じ作成操作を再開する場合は、保存済みの作成情報を使って同じリクエストを送信する。

```text
request_id
resume_token
5 inputs
```

を`POST /api/judges`へ送信する。

同じ作成操作の通信再送では、同じ`request_id`と同じ`resume_token`を使用する。

Workerは`request_id`によってJUDGE作成を冪等化する。

初回作成時に、用途を区別したHMAC-SHA-256による `request_id_hmac` と鍵バージョンを保存し、一意制約で並行作成も防ぐ。鍵はWorker Secretで管理し、入力内容・IP・ブラウザ識別子はHMACの材料に含めない。鍵更新時も保持中の旧HMACを照合できるようにする。

HMACには専用の安定したWorker Secretを使用し、通常デプロイでは鍵とバージョンを変更しない。将来の更新では保持中の旧鍵による照合と、異なる鍵で稼働するWorker間でも同一要求の並行作成を防ぐ移行手順が必要。鍵ローテーション機構と鍵更新時の検証は将来の対応とする。現行の鍵は自動更新しない。

terminal stateでは生の `request_id` を削除し、再作成防止用HMACは最小処理記録と同じ2年間保持する。terminalの照合値に一致する作成要求は拒否し、新しいJUDGE・Stripe Sessionや過去の内容を返さない。このHMACを再開・完了確認の認証には使わない。2年後の削除以降は、この方式による古い作成要求の識別は保証しない。

同一 `request_id` による正当な再送は既存JUDGEを再利用する。Checkout SessionがD1に紐付け済みなら既存Sessionを使い、未紐付けならSection 7.2に従って同一JUDGEのSession作成を復旧する。

同一 `request_id` で `resume_token` または5入力のいずれかが初回と異なる要求は拒否し、既存JUDGEを返さない。

入力内容そのものによる重複判定は行わない。


# 7. Stripe Payment

## 7.1 Payment Method

Stripe Checkout Sessions API + Express Checkout Elementを使用する。

custom / embedded UIとして実装する。

提供する決済方法は以下のみ。

- Apple Pay
- Google Pay

以下はv0.1では提供しない。

- カード番号入力フォーム
- Payment Element fallback
- Link
- PayPal
- その他の決済方法

OS名・ブラウザ名で決済ボタンを固定的に出し分けず、Express Checkout Elementが提示するApple Pay / Google Payを表示する。両方が提示された場合は両方を表示する。どちらも提示されない場合は購入できず、その旨を案内する。ボタン表示後に、ウォレット起動や承認の段階で利用できないと判明する場合は、Section 8に従って案内する。

SUPER NORMAL JUDGE側ではカード番号を取得・保存しない。

決済直前画面では、利用規約、プライバシーポリシー、特定商取引法に基づく表記を開けるようにする。利用規約への同意チェックは初期状態で未選択とし、利用可能なウォレットボタンはチェック前も表示する。チェック前と解除後は操作を無効にし、決済確認が未確定の間はチェックを変更できない。同意の状態は画面内で管理し、サーバーに送信・保存しない。

## 7.2 Checkout Session

Stripe Checkout SessionはJUDGEごとに作成する。

`judge_id`を `client_reference_id` に設定してStripe側と確実に紐付ける。Session IDが未保存の場合の照合にも使用する。

`resume_token`はStripeへ送信しない。

Checkout Session作成時にはStripe Idempotency Keyを使用する。

概念上、

```text
checkout-session:{judge_id}
```

等、同一JUDGEについて同じSession作成処理が重複しないキーとする。

Stripe Sessionの `expires_at` は、D1で初回作成時に確定したJUDGEの `created_at + 45 minutes` として事前固定する。Session作成要求（同一キーの再送を含む）は `created_at + 14 minutes` 未満に送信する。StripeのSession作成時点から最低30分という制約に対し約1分の余裕を設けるが、通信遅延で受付条件を満たさない場合も期限やキーを変更して作り直さない。JUDGE側の支払い操作停止・期限切れ候補は引き続き `created_at + 30 minutes` とする。

初回のStripe呼び出し前に、作成に使う確定パラメータ（期限を含む）と冪等キーをD1で再利用できるようにする。Session IDが未保存の場合は、同じJUDGE、同じパラメータ、同じキーで、Stripeの冪等性が有効な範囲内かつ作成期限内で復旧する。StripeからSessionを確認できたら、そのJUDGEとの紐付けをD1に永続化してからブラウザへ返す。並行する要求も同じキーを使い、同一JUDGEに別Sessionを紐付けない。

同一キーによる再送で結果を確定できない場合や冪等性の有効範囲を過ぎた場合は、既存Sessionの有無をStripe側で照合する。既存Sessionの有無が確定するまで、新しいキーでのSession自動作成や、有効範囲を過ぎた同一キーの再利用を行わない。照合できず自動復旧を続けられない場合は、決済画面への進行を止め、「決済の準備を復旧できませんでした。再決済せず、JUDGE IDを添えてお問い合わせください」等を案内する。

14分の送信期限以降は、既存結果の取得を目的としてもSession作成POSTを再送しない。同じIdempotency Keyでも未実行なら作成要求となるため、照合専用として扱わない。復旧は以下の読み取りで行う。

- 同じStripeアカウント・test/live環境で `GET /v1/checkout/sessions` を使用し、`created` の範囲で候補を絞り、`limit`・`starting_after`・`has_more` に従って全ページを照合する。時刻差や送信後の処理遅延を考慮し、14分の送信期限をSession作成時刻の厳密な上限としない。statusで候補を除外しない。
- 一覧APIには `client_reference_id`・metadata・Idempotency Keyによる直接の絞り込みがないため、返されたSessionの `client_reference_id` とJUDGE IDをWorker側で照合する。
- 候補が1件なら `GET /v1/checkout/sessions/:id` で現在状態を取得し、JUDGE ID、環境、mode、金額・通貨、固定期限等との整合を確認する。D1のSession IDが未設定または同一IDであることを条件に紐付け、別IDを上書きしない。
- 復旧後は決済済みならSection 7.3、30分以降ならSection 14.1に従う。支払い再開は30分未満かつ未決済のopen Sessionに限る。
- 署名検証済みWebhookのSession IDや、補助的な `GET /v1/events` の決済完了・期限切れイベントからも候補を得られる。イベント一覧は過去30日までであり、未決済open Sessionの存在確認をイベントの有無だけに依存しない。候補は同じ個別取得・照合を経る。

0件、複数件、照合不一致、ページ取得未完了、API障害、決済状態不明の場合は自動復旧を保留する。一覧に見つからないことを未作成の証明とせず、同じJUDGEに新しいSessionを作成しない。照合は通常の状態ポーリングと分け、期限切れ確定処理やサポートで再確認する。解決しない場合は上記の問い合わせ案内とし、データ削除を保留する。

API仕様の参照: [Session一覧](https://docs.stripe.com/api/checkout/sessions/list)、[Session取得](https://docs.stripe.com/api/checkout/sessions/retrieve)、[冪等性](https://docs.stripe.com/api/idempotent_requests)、[イベント一覧](https://docs.stripe.com/api/events/list)。

## 7.3 Payment Confirmation

ブラウザの「決済成功」表示だけを信用しない。

決済確認は以下の2経路を使用する。

### Fast path

Apple Pay / Google Pay完了直後、ブラウザから

```text
POST /api/judges/:id/payment/verify
```

を呼ぶ。

ウォレット承認後の決済確定処理でエラーや応答消失が起きた場合も、このAPIでStripeの状態を確認する。決済結果が不明な間は再決済を促さず、キャンセルボタンの扱いはSection 8に従う。

WorkerがStripe Checkout Sessionを直接取得する。

`payment_status = paid`を確認できた場合、

```text
pending_payment → paid
```

へ遷移する。

### Reliable fallback

Stripe Webhookを常時有効にする。

Webhookでも決済成功を確認し、

```text
pending_payment → paid
```

へ遷移できる。

Fast pathとWebhookは冪等に処理する。

先に成功した方が状態遷移を行い、後から来た同一決済通知はno-opとする。

ブラウザの状態ポーリングからStripeへ直接問い合わせない。

ポーリングはD1のみを参照する。

`payment/verify`の応答または状態ポーリングでD1の`paid`を確認したら、ブラウザは`POST /api/judges/:id/run`を自動送信する。Webhookが先に到着した場合も同じフローとする。初回開始の操作を利用者に求めない。


# 8. Pending Payment Cancellation

`pending_payment`の決済画面では、Express Checkout Elementの `confirm` イベント受信時にキャンセルボタンを無効化する。決済状態が不明な間は無効のままとし、Stripeで未決済かつ支払い操作可能な `pending_payment` を確認できた場合にのみ再有効化する。決済済みの場合は同じJUDGEを継続する。ウォレットを閉じる `cancel` イベントでJUDGEのキャンセル要求は送信しない。承認を受け取る前にウォレットが閉じた場合は、その旨を案内し、同じJUDGEを維持する。

キャンセル要求時は、D1を即座に`canceled`へ変更しない。

以下の順序で処理する。

```text
cancel request
↓
Stripe Checkout Session確認
↓
open / unpaid であることを確認
↓
Stripe Checkout Sessionをexpire
↓
expire成功
↓
D1 pending_payment → canceled
↓
内容データ・認証情報を削除
```

Stripeで決済済みと確認した場合は、決済確認と同じ条件付き遷移で`paid`を反映し、現在のD1状態を返す。ブラウザは`paid`を受け取った場合に初回JUDGEを自動開始する。Sessionのexpireに失敗した場合はStripeの状態を再確認し、決済済みなら同様に扱う。expireの成功を確認できるまで`canceled`への遷移およびデータ削除を行わない。

これにより、決済成立とキャンセルの競合によって「料金だけ支払われ、JUDGEがcanceledになる」状態を防止する。


# 9. JUDGE Execution

## 9.1 /run

```text
POST /api/judges/:id/run
```

には開始元の状態を`expected_status`として送る。初回自動開始は`paid`、利用者が`RETRY JUDGE`を押した場合は`retryable`を指定する。

1. `resume_token`を認証し、期限を確認する。
2. D1で現在状態が`expected_status`と一致する行だけを条件付きで更新し、`processing`への遷移と新しい`processing_attempt_id`、`processing_started_at`の保存を一度に行う。
3. 更新に成功した要求だけが判定処理を`ctx.waitUntil()`へ渡し、ブラウザへ速やかに`202 Accepted`を返す。
4. 状態不一致の場合は現在状態を返し、ブラウザはその状態に応じた画面へ進む。遅れて届いた初回自動開始要求が`retryable`のJUDGEを開始することはない。

ブラウザはHTTPレスポンスでJUDGE結果を待たない。

以後、状態APIをポーリングする。

## 9.2 Jev timeout

Jev処理の最大時間は15秒とする。

Jev失敗または15秒timeoutの場合、

```text
processing → retryable
```

とする。

自動再実行しない。

利用者の`RETRY JUDGE`操作によってのみ再実行する。

## 9.3 processing_attempt_id

Jev実行ごとに新しい`processing_attempt_id`を発行する。

Jev成功結果をD1へ保存する際は、

```text
status = processing
AND
processing_attempt_id = current attempt
```

であることを条件とする。

古いattemptの遅延レスポンスは現在のJUDGE状態を書き換えてはならない。

Jev成功後、判定結果をD1へ正常に永続化できた場合のみ、

```text
processing → result_ready
```

とする。

この時点をJUDGE成立・JUDGE権消費点とする。

## 9.4 Stale Processing Recovery

通常のJev timeoutは15秒。

Worker異常等により正常なtimeout処理が行われなかった場合に備え、

```text
processing_started_at + 20 seconds
```

を超えてなお`processing`であるJUDGEはstaleとみなし、

```text
processing → retryable
```

へ復旧可能とする。

古いJevレスポンスが後から到着しても`processing_attempt_id`が一致しないため結果を確定できない。

APIアクセス時とCronは同じ復旧条件を用いる。現在も `processing` で、観測した `processing_attempt_id` が一致し、開始から20秒を超えている場合に限り、条件付きで復旧する。復旧したJUDGEにはSection 14.2の期限を適用する。


# 10. OpenAI Comment Generation

以下のJevモデル指定はv0.1時点のもの。v0.2のJevモデル（`jev-1.14.0`）、送信形式、コメント用プロンプトは、[JUDGE API送信仕様 v0.2](judge-payload-v0.2.md) を参照。

## 10.1 Jev判定とスコア

- Jevモデルは `jev-1.13.0` とし、`POST /v1/systemone` を使用する。
- 固定された4軸のIDは `original_character`、`daily_usability`、`performance_balance`、`overall_integration` とし、それぞれ0〜3点で判定する。
- 既存コードまたは当時の設計資料で正式な設問・criteria・順序・IDを確認し、原文と定義をそのまま使用する。設問やcriteriaの変更・要約・再生成は行わない。
- SUPER NORMAL度は `Math.round((4軸の合計点 / 12) * 100)` で算出する。丸めた整数に対し、80〜100は `SUPER NORMAL`、60〜79は `BORDERLINE`、0〜59は `NOT SUPER NORMAL` とする。

## 10.2 OpenAIコメント

Jev成功結果がD1へ保存され`result_ready`となった後、OpenAIによる補足コメントを生成する。

OpenAIはResponses APIを使用し、モデルを `gpt-6-luna`、reasoning effortを `low` とする。Structured Outputsで `comment` と `input_assessment` を返す。OpenAIの出力でJevのスコアを変更しない。

Structured Outputsの構造例を以下に示す。`comment` と `input_assessment.note` はstring、`input_assessment.has_caution` はbooleanとする。

```json
{
  "comment": "string",
  "input_assessment": {
    "has_caution": true,
    "note": "string"
  }
}
```

OpenAIはJUDGEの成立条件ではない。

```text
Jev success
↓
durable D1 save
↓
result_ready
↓
comment_status = pending
↓
OpenAI
├─ success → succeeded
└─ failure → failed
```

OpenAI失敗によってJUDGEを`retryable`へ戻さない。

OpenAI処理の最大時間は10秒を基本値とする。

ただし`ctx.waitUntil()`の30秒制約を使い切らない。

判定バックグラウンド処理全体に約27秒の内部デッドラインを設ける。

OpenAIに使用できる時間は、

```text
min(10 seconds, internal deadlineまでの残り時間)
```

とする。

Cloudflare側の30秒制約に対し、少なくとも約3秒を安全余白として確保する。

Jev成功結果の保存と同じD1更新で `result_ready`、`comment_status = pending`、`comment_started_at` を確定し、その後OpenAIを呼ぶ。pendingの復旧期限は `comment_started_at + 15 seconds` とする。これはAPIタイムアウトの延長ではなく、通常の成功・失敗保存が途切れた場合の復旧期限である。

認証済みの状態取得API（リロード復帰を含む）とCronは同じ復旧条件を使用する。現在も `result_ready + pending` で、観測した `processing_attempt_id` と `comment_started_at` が一致し、開始から15秒以上経過している場合だけ、条件付きで `failed` へ更新する。状態取得APIは更新後のD1状態を返し、RESULT表示のためにCronを待たせない。D1更新失敗時はブラウザだけで失敗確定とせず、状態取得を再試行する。

OpenAI成功・失敗の保存側も同じattemptとpending状態を条件とし、成功保存は処理期限内に限る。復旧済み・terminal移行済みの場合は遅延レスポンスを書き戻さない。通常の失敗では15秒を待たずfailedを保存し、全体約27秒の期限にはD1への確定保存も含める。Jev結果は保持し、コメント確定後だけRESULTを表示する。

OpenAI失敗時はJev判定結果のみRESULTとして提供する。


# 11. Polling and Reload Recovery

ブラウザはJUDGE処理中、

```text
GET /api/judges/:id
```

を約1秒間隔でポーリングする。

WebSocket / SSEは使用しない。

D1をJUDGE状態の唯一の正本とする。

ページ再読み込み時も、ブラウザにactive JUDGE credentialsが存在する場合はD1から現在状態を取得し、UIを復元する。

リロード後の取得結果が`paid`の場合も初回JUDGEを自動開始する。自動開始要求の応答が失われた場合はD1の現在状態を取り直し、引き続き`paid`なら通信回復後に自動開始を再試行する。`processing`なら判定中の表示に復帰し、`retryable`なら利用者の`RETRY JUDGE`操作を待つ。同一画面内で自動開始要求の送信中は次の自動送信を抑止する。

状態ごとの基本UIは以下。

```text
pending_payment
→ payment UI

paid
→ /runを自動送信して初回JUDGE開始

processing
→ 判定中

retryable
→ RETRY JUDGE

result_ready + comment pending
→ コメント生成中

result_ready + comment succeeded
→ RESULT

result_ready + comment failed
→ コメントなしRESULT
```

処理中メッセージはタイムスタンプからブラウザ側で判定する。

Jev:

```text
0–10 sec
判定しています...

10 sec以降
判定に時間がかかっています...
```

OpenAI:

```text
0–5 sec
コメントを生成しています...

5 sec以降
コメント生成に時間がかかっています...
```

リロード時にタイマーを0から再開しない。


# 12. RESULT Delivery and Completion

Jev結果および正常生成されたOpenAIコメントはD1へ一時保存する。

`result_ready`では同じ保存済み結果を再配送する。

JevやOpenAIを再実行しない。

RESULT表示後の処理順序は以下。

```text
result_ready
↓
RESULTをブラウザへ配送
↓
ブラウザで正常表示
↓
HISTORY保存
↓
POST /api/judges/:id/complete
↓
completed
↓
内容データ削除
```

HISTORY保存に失敗した場合はRESULTを表示したままエラーを出し、利用者に「再試行」と「保存せず終了」を提示する。選択を待つ間は`result_ready`として扱い、既定のRESULT再表示期限を適用する。

- 「再試行」は表示済みRESULTのHISTORY保存を再度試みる。保存に成功した場合に`complete`を呼び、失敗した場合は同じ選択肢を表示する。
- 「保存せず終了」を提示するときは「この結果はHISTORYに残らず、終了後は再表示できません」と事前に案内する。利用者が明示的に選択した場合は`complete`を呼ぶ。

`complete`の送信は、RESULTの正常表示後にHISTORY保存が成功した場合、または上記の案内後に利用者が「保存せず終了」を選択した場合に限る。どちらの経路でも`completed`への遷移に伴いSection 17の削除を行う。`complete`の応答が失われた場合は終了を確定表示する前に、既存の冪等な完了処理で再送を扱う。

`complete`は冪等にする。

初回送信前に、ブラウザは該当JUDGEの完了操作が確認待ちであることを永続保存する。応答が失われた場合やその後にリロードした場合は、保存済みのJUDGE IDと同じ `resume_token` を使い、Section 18の `/complete` を再送して結果を確認する。

D1がすでに `completed` の場合、完了後24時間未満で専用ハッシュにより認証できた同一JUDGEの再送だけを、副作用なく成功扱いとする。24時間経過後の復帰などで完了状態を確認できない場合は、その旨を画面に表示し、該当JUDGEの情報を保持する。完了済みとは表示せず、JUDGE IDを参照できるようにする。新規JUDGEの自動作成や再決済への誘導は行わない。 終了応答を確認できない場合はSection 21の手順で復旧する。


# 13. HISTORY

HISTORYはブラウザ内にのみ保存する。

サーバー側HISTORYは作成しない。

HISTORYには`judge_id`を保存し、同一JUDGEの再配送時に重複登録しない。

有料JUDGEのRESULTでは、問い合わせに使うJUDGE IDを表示し、コピーできるようにする。HISTORYから再表示したRESULTも同様とする。HISTORY一覧、旧無料版の結果、共有画像にはJUDGE IDを表示しない。

同じ`judge_id`が存在する場合はupdateまたはno-opとする。

HISTORY保存成功後、`complete`がサーバーで適用される前に通信が途切れた場合、D1は`result_ready`のまま残る。適用後に応答だけが失われた場合は、Section 12の冪等な完了処理に従う。

再配送されたRESULTをHISTORYへ重複登録せず、再度`complete`できること。

HISTORY保存失敗時の再試行および「保存せず終了」はSection 12に従う。


# 14. Expiration

## 14.1 pending_payment

期限:

```text
created_at + 30 minutes
```

この時刻を過ぎた `pending_payment` は期限切れ確定の候補とし、Section 15の確定処理でStripeのCheckout Sessionを確認する。

Stripeの自然失効はJUDGEの作成基準時刻から45分であり、30分は厳密な決済停止時刻ではない。支払い操作停止後でもexpireより先に決済が成立した場合は、以下に従って同じJUDGEを継続する。

- 決済済みを確認した場合は、決済確認と同じ条件付き遷移で `paid` を反映して同一JUDGEを継続する。
- Sessionが `open` かつ `unpaid` ならexpireする。expireが成功しない場合はStripeの現在状態を再確認する。
- 照会失敗、Session作成結果不明、決済状態未確定の場合は、期限切れ確定とデータ削除を保留して後で照合する。

StripeでSessionが `expired` かつ `unpaid` であることを確認し、D1が引き続き `pending_payment` の場合に限り、

```text
pending_payment → expired
expired_reason = pending_payment_timeout
```

とする。

内容データ・認証情報を削除する。

## 14.2 paid / retryable

期限:

```text
paid_at + 24 hours
```

期限内にJUDGEを正常成立させる。

期限超過時:

```text
→ expired
expired_reason = unfinished_judge_timeout
```

サービス側の障害等によって利用者がJUDGEを完了できなかった場合は、単純に判定権を失わせず、返金その他合理的な対応が可能な記録を残す。

staleな `processing` にも同じ `paid_at + 24 hours` の期限を適用する。期限内なら `retryable` へ復旧し、期限超過なら未成立のJUDGEとして `expired` に遷移し、`unfinished_judge_timeout` を記録する。期限超過による遷移もSection 9.4の条件を満たす場合に限り、Section 17に従って削除する。

## 14.3 result_ready

再表示可能期間:

```text
result_ready_at + 24 hours
```

期限超過時:

```text
→ expired
expired_reason = result_retention_timeout
```

JUDGEはすでに成立済みであるため、無料の再JUDGE対象とはしない。


# 15. Expiration Evaluation and Cron Cleanup

期限判定はCronだけに依存しない。

各APIアクセス時にもD1の期限を確認する。`paid`、`retryable`、`result_ready` の期限超過は従来どおりその場で論理的な期限切れ処理を行う。

`pending_payment` の通常の状態ポーリングはD1のみを参照する。期限超過を検出した場合は、支払い操作を停止し、期限確定待ちとして扱う。Stripe照会はポーリングと分け、Cronの期限切れ確定処理でSection 14.1に従って実行する。同一JUDGEへの重複照会を抑え、保留分は後続の確定処理で再確認する。

別途Cloudflare Cron Triggerを15分間隔で実行する。15分は起動間隔であり、個別JUDGEの期限切れ確定や物理削除までの所要時間は、処理待ちやStripeの照合状況によって変わる。利用者向けの案内では、支払い操作停止の時刻と期限切れ確定の時刻を区別する。

Cronは、アクセスされなくなったJUDGEの物理的なクリーンアップを担当する。

対象:

- 期限超過の `pending_payment` のStripe照合と、確定した期限切れのクリーンアップ
- 期限切れ`paid`
- 期限切れ`retryable`
- staleな `processing`。Sections 9.4・14.2に従い、アクセスがなくても復旧または期限切れ処理を行う
- 期限切れ`result_ready`
- `result_ready + comment pending` の15秒超過。Section 10.2と同じ条件付き復旧を行う
- 有効期限を過ぎた `complete` 再送認証用ハッシュ
- 保存期限2年を超えた最小処理記録

期限検索に使用するカラムには適切なINDEXを設定し、不要な全件scanを避ける。

ユーザー向け文書では「期限時刻ぴったりに物理削除される」と表現せず、期限経過後に定期削除される実装と整合させる。


# 16. D1 Data Model

D1をJUDGE状態の正本とする。

実際のSQL schemaは既存実装との整合を確認して決定してよいが、少なくとも以下の情報を管理できること。

## Identification

```text
judge_id
request_id
request_id_hmac
request_id_hmac_key_version
```

## Authentication

```text
resume_token_hash
complete_retry_token_hash
```

`complete_retry_token_hash` は完了後の `/complete` 再送確認専用とし、有効期限は `completed_at + 24 hours` とする。

## Status

```text
status
comment_status
expired_reason
```

`status`:

```text
pending_payment
paid
processing
retryable
result_ready
completed
expired
canceled
```

`comment_status`:

```text
pending
succeeded
failed
```

必要に応じて未開始状態はNULLとする。

`expired_reason`:

```text
pending_payment_timeout
unfinished_judge_timeout
result_retention_timeout
```

## Stripe

```text
stripe_checkout_session_id
stripe_payment_intent_id
```

Session作成中は、Section 7.2で定義する再送用の確定パラメータとStripe冪等キーを再利用できること。

PaymentIntent等、実際のStripe実装で利用可能な決済識別子を保存する。

## Inputs

```text
vehicle
usage
part
part_description
intent
```

## Jev

Jev判定結果を再配送可能な形で一時保存する。

既存の4軸結果およびoverall resultを保持できること。

Section 10.1で定義する4軸の個別結果（各0〜3点）と、SUPER NORMAL度および該当する判定区分を含むoverall resultを再配送できること。

## OpenAI

```text
comment
input_assessment
```

Section 10.2のStructured Outputsに対応する。

### OpenAI照会用記録の追加設計（未実装）

2026-11-28時点で実装は保留とし、当面は既存の記録で照会する。両社の回答と必要な項目・保存期間を確認して、実装要否と本設計を見直す。以下は実装済みの保存項目を示すものではない。

削除照会・障害調査・問い合わせ対応のため、有料JUDGEのOpenAI呼び出しごとの
識別情報をD1の別テーブル `openai_requests` に保存する。
TypeSafe AIはZDR有効化済みとのサポート回答を受領した。
2026-12-10に、TypeSafe AIのサポートから、現時点で障害調査のための個別呼び出しは照会できないとの
回答を受領した。TypeSafe AIへの個別照会を目的とする識別子や呼び出し別の記録は追加しない。
既存JUDGEや過去の呼び出しに記録が存在しない場合も、従来の再開・完了処理を継続できること。

| 項目 | 内容 |
| --- | --- |
| `client_request_id` | 呼び出しごとに生成するUUID。主キーとし、OpenAIの `X-Client-Request-Id` に送る |
| `judge_id` | 対象JUDGE。保持中の親行と関連付ける |
| `processing_attempt_id` | 呼び出し開始時の試行IDをコピーし、親行での消去後も照会可能にする |
| `model` | 送信時のモデル名 |
| `started_at` / `finished_at` | 呼び出し開始・結果観測時刻。結果未観測なら後者はNULL |
| `openai_request_id` | 応答ヘッダーの `x-request-id`。取得できない場合はNULL |
| `openai_response_id` | 応答本文のトップレベルID。取得できない場合はNULL |
| `http_status` | 応答を受けた場合のHTTPステータス |
| `outcome` | `started`、`succeeded`、`http_error`、`invalid_response`、`transport_error`、`timeout` |

外部送信前にUUIDを生成し、`started` の記録を永続化する。
この保存が失敗した場合はOpenAIを呼び出さず、付随コメントを失敗扱いにして、
保存済みのJev結果を通常のRESULT配送へ進める。
キー未設定・処理期限不足等で送信しない場合は、外部呼び出し記録を作成しない。
OpenAIの `store: false` と既存の処理期限を維持する。

応答ヘッダー受信後、非2xxでもリクエストIDとHTTPステータスを記録する。
応答本文を検証し、取得できた応答IDと結果種別を記録する。
自由文のエラー本文、入力、出力、認証情報は照会用記録に保存しない。
照会用更新の失敗でJev結果や正常なコメントを破棄しない。
送信前記録だけが残った場合は、送信・処理の成否が未確定として扱う。
保存処理も既存のバックグラウンド処理期限内に収める。

照会用記録の更新は当該UUIDの行に限定し、遅延応答でJUDGEの結果・終端状態を変更しない。
終端済みでも保持期間内の既存照会行は更新できるが、削除済みの行を再作成しない。
再試行時は新しいUUIDで別行を作り、過去の試行を上書きしない。
利用者向けAPI・HISTORY・共有画像には照会用識別情報を追加しない。

保持期間はJUDGEの終端確定から2年間とし、Section 17の親記録の削除と一体で
照会用記録も削除する。親の内容消去とは独立させ、孤立行を残さない。
各社の検索可能期間が判明した際に保持期間を見直す。
調査で保存延長が必要な記録は、非公開の対応記録の運用に従う。

実装時にはマイグレーション、Cron、保持条件の説明を更新する。
送信前保存失敗、非2xx、応答不正、タイムアウト、結果更新失敗、再試行、
完了と遅延応答の競合、既存データの再開、親と照会用記録の同時削除を検証する。
外部IDの取得・保存によって各社の検索や個別削除が保証されるものとは扱わない。

[OpenAIのリクエスト識別仕様](https://developers.openai.com/api/reference/overview#debugging-requests)

## Processing

```text
processing_attempt_id
processing_started_at
comment_started_at
```

## Timestamps

少なくとも以下を扱う。

```text
created_at
paid_at
result_ready_at
completed_at
expired_at
canceled_at
expires_at
```

必要に応じて`updated_at`等を追加してよい。


# 17. Data Cleanup and Retention

## 削除請求による内容消去

通常の終了とは別に、運営者が対象・本人確認・削除範囲を確認した後、管理者用CLIで
内容を消去できる。公開の削除APIは追加しない。
`0003_privacy_deletion.sql` で既存 `judges` に `deletion_requested_at`、
`content_deleted_at`、`deletion_closed_at` を追加する。外部AI照会用の別テーブルは未実装のまま保留する。

削除受付・内容消去・認証無効化・試行ID消去は1件の条件付き更新で行う。
以後、再開、開始、再試行、結果取得、完了再送、同じ作成要求の復旧を拒否する。
遅延したAI応答は内容を再保存しない。送信前にも削除状態を確認するが、
確認と送信の競合や送信済みリクエストの取り消しは保証しない。
決済・提供状況を示す既存statusを、削除のために完了済み等へ書き換えない。

未決済でも内容・認証・Session作成用の情報を先に消去し、決済識別子・スコープ・時刻に
よる照合を続ける。期限を現在以前にし、既存CronとWebhookで未決済の失効または支払済みを
確認する。削除対象の支払済みJUDGEでは判定を開始しない。返金は既存の個別判断に従う。
照合不明を未決済とみなさず、照合が済むまで削除対応の保持起算は未確定とする。

未終了だったJUDGEの最小記録とHMACは、内容消去と決済確認が済んだ
`deletion_closed_at` から2年間保持する。既に終了したJUDGEは元の終了日時を起算にし、
再実行で延長しない。2年経過後はCronで削除する。削除請求の対応台帳の完了・保存期間とは区別する。
取引記録自体の削除や保存延長が必要な場合は別途判断する。

具体的な対象確認、状態別の扱い、コマンド、収束確認、バックアップ復元時の再消去は
[D1の削除請求対応](../operations/privacy-deletion.md)に従う。


`completed`、`expired`、`canceled`のterminal stateでは、不要になった内容・認証データを削除する。

削除対象:

```text
resume_token_hash
request_id
vehicle
usage
part
part_description
intent
Jev result
comment
input_assessment
comment_status
processing_attempt_id
processing_started_at
comment_started_at
expires_at
transient error information
Stripe Session creation retry parameters and idempotency key
```

`completed` への遷移では、内容データと通常の `resume_token_hash` の削除、および再送認証用ハッシュの保存を一体で行う。再送認証用ハッシュの保持期間は暫定で完了後24時間とする。期限に達した時点で認証に使用できなくし、その後Cronで削除する。

最小限の取引・処理記録は2年間保持する。

Section 6の再作成防止用HMACと鍵バージョンも同じ記録の保持・削除時期に従う。生のrequest_idは保持せず、この照合情報は完全な匿名情報として扱わない。

例:

```text
judge_id
status
expired_reason
Stripe identifiers
created_at
paid_at
result_ready_at
completed_at / expired_at / canceled_at
```

2年経過後、Cronによって削除する。


# 18. API Design

作成はSection 6に従いtokenをリクエスト本文で送る。作成後の認証は `Authorization: Bearer <resume_token>` を使用し、URLに含めない。

支払い操作停止後の状態取得はHTTP 200と `payment_state: "expiration_pending"` を返す。Session照合保留は状態取得ではHTTP 200と `payment_state: "session_reconciliation_pending"`、決済操作の応答ではHTTP 409と `code: "session_reconciliation_pending"` を返す。両状態では決済用情報を返さない。終端に達した作成要求の再送にはHTTP 409と `code: "creation_already_terminated"` のみを返し、過去のJUDGEを識別する情報や内容を含めない。

有料版の公開時には旧 `POST /api/judge` を無効化する。旧APIでの開発確認は有料版の公開経路から分離する。

## POST /api/judges

Purpose:
新規JUDGE作成およびStripe Checkout Session作成。

Request:
- `request_id`
- `resume_token`
- 5 inputs

Behavior:
- `request_id`で冪等化
- `judge_id`生成
- `resume_token_hash`保存
- inputs保存
- Stripe Checkout Sessionを作成し、D1へ紐付け後に返す。作成途中の再送・結果不明はSections 6・7.2に従う
- `pending_payment`
- Checkout Session expires_atはJUDGEのcreated_at + 45分、作成POSTの送信は14分未満。JUDGEの支払い操作停止は30分

Rate Limit:

```text
5 requests / 60 sec / IP
```

## GET /api/judges/:id

Purpose:
active JUDGEの現在状態取得、ポーリング、リロード復旧、RESULT配送。

Authentication:
`resume_token`

Behavior:
- D1状態取得
- 期限判定。期限超過の `pending_payment` はSection 15に従い確定待ちを返す
- stale processing/commentの復旧
- 状態に応じた必要情報を返す
- `result_ready`でコメント処理が終了している場合は保存済みRESULTを返す

別の`/result` endpointは作成しない。

Rate Limit:

```text
60 requests / 60 sec / JUDGE
```

## POST /api/judges/:id/payment/verify

Purpose:
wallet決済直後のStripe直接確認。

Authentication:
`resume_token`

Allowed:
`pending_payment`

Behavior:
- Stripe Checkout Session取得
- `payment_status = paid`なら`paid`
- すでにWebhook等で`paid`以降ならStripeへ再問い合わせせず現在状態を返す
- ブラウザは応答のD1状態が`paid`なら`/run`を自動送信する

Rate Limit:

```text
3 requests / 60 sec / JUDGE
```

## POST /api/judges/:id/run

Purpose:
JUDGE開始またはRETRY。

Authentication:
`resume_token`

Request:
- `expected_status = paid`（初回自動開始）
- `expected_status = retryable`（利用者の`RETRY JUDGE`操作）

Behavior:
- Section 9.1に従い、D1の現在状態が`expected_status`と一致するときだけ`processing`へ遷移し、attempt情報を保存する
- 遷移に成功した要求だけが`ctx.waitUntil()`で判定を開始し、`202 Accepted`を返す
- 状態不一致時は現在状態を返す

Rate Limit:

```text
3 requests / 60 sec / JUDGE
```

## POST /api/judges/:id/complete

Purpose:
RESULT正常表示後、HISTORY保存成功または利用者による明示的な「保存せず終了」を受けてJUDGEを完了する。送信条件はSection 12に従う。

Authentication:
`resume_token`

Allowed:
- 初回は `result_ready` かつcomment処理終了後。通常の `resume_token_hash` で認証する。
- `completed` の再送は、有効期間内の `complete_retry_token_hash` でのみ認証する。このハッシュを他のAPIの認証には使用しない。

Behavior:
- 初回は `completed` に条件付きで遷移し、Section 17に従って削除と再送認証用ハッシュの保存を行う。
- 認証できた再送は完了成功のみを返す。再送によるデータ変更や保持期限の延長は行わない。
- 再送認証用ハッシュの期限経過後や認証失敗時は完了成功を返さない。

Rate Limit:

```text
3 requests / 60 sec / JUDGE
```

## POST /api/judges/:id/cancel

Purpose:
未決済JUDGEの明示的キャンセル。

Authentication:
`resume_token`

Allowed:
`pending_payment`

Behavior:
- サーバーでStripe Checkout Sessionの状態を確認する
- `open`かつ`unpaid`の場合はCheckout Sessionをexpireする
- expire成功後、D1が引き続き`pending_payment`の場合だけ`canceled`へ遷移し、内容・認証データを削除する
- すでに決済済みの場合やexpireと決済が競合した場合はSection 8に従う

Rate Limit:

```text
3 requests / 60 sec / JUDGE
```

## POST /api/stripe/webhook

Purpose:
Stripe決済イベント受信。

Authentication:
Stripe webhook signature verification。

未加工の本文と `Stripe-Signature`、Webhook用Secretで署名と時刻を検証する。Cloudflare Accessの実際の適用範囲はデプロイ前に管理画面等で確認し、必要な場合だけ `/api/stripe/webhook` に限定した例外を設定する。Worker全体・`/api/*`全体の保護は解除しない。Access例外は署名検証の代替ではない。リポジトリのWrangler設定だけでAccessの適用範囲を確定しない。

Application Rate Limit:
なし。

Behavior:
- Stripe署名を必ず検証
- 重複eventを安全に処理
- D1状態遷移を冪等化
- Fast pathと競合しても二重処理しない


# 19. Rate Limit Principles

Rate LimitはJUDGEの正当性や二重実行防止を担う仕組みとして使用しない。

Correctnessは以下で保証する。

```text
二重JUDGE作成
→ request_id

Stripe Session二重作成
→ Stripe Idempotency Key

JUDGE状態
→ D1

JUDGEアクセス
→ resume_token

Jev二重・遅延処理
→ status + processing_attempt_id

外部API乱打・abuse
→ Rate Limit
```

JUDGE単位Rate Limitは、可能な限り`resume_token`認証成功後に適用する。

routeごとに独立したkeyを使用する。

例:

```text
judge:{judge_id}:status
judge:{judge_id}:payment
judge:{judge_id}:run
judge:{judge_id}:complete
judge:{judge_id}:cancel
```

`POST /api/judges`のみ、JUDGE認証前のためIP単位とする。


# 20. Logging

Cloudflare Workers Observability / Logs / Tracesは現在OFFの運用を維持する。

以下をアプリケーションログへ意図的に出力しない。

- JUDGE入力
- Jev判定結果
- OpenAIコメント
- `resume_token` や認証ヘッダーの値。エラー出力やリクエストのダンプにも含めない

障害調査用情報が必要な場合も、

```text
judge_id
status
処理日時
エラー種別
```

等、必要最小限に限定する。


# 21. Existing HISTORY / Browser Data

既存HISTORYは引き続きブラウザローカル保存とする。

D1の一時データおよび最小処理記録はHISTORYとは別物である。

active JUDGE credentialsもブラウザ側に保持するが、HISTORYとは用途を分離する。

サーバー応答で `completed`、`expired`、`canceled` のいずれかを確認したら、該当JUDGEのactive情報、作成再送用データ、完了確認待ちの記録をブラウザから消去する。HISTORYは保持する。通信エラーや認証失敗だけで終端状態を確定せず、完了確認待ちの場合はSection 12に従う。

終了応答を受け取れず、通常の状態取得やSection 12の再送でも終端状態を確認できない場合は、終了未確認の画面でJUDGE IDと問い合わせ方法を表示する。サポートは問い合わせ元と取引の対応を確認したうえで、D1の最小処理記録から終端状態を確認する。JUDGE IDは照会の手がかりとして扱い、`resume_token` の提示は求めない。サポートが終端状態を確認して案内した場合に、利用者は画面の「確認済みのJUDGEを閉じる」操作で、該当JUDGEのactive情報と再送用データを消去できる。HISTORYは保持する。

サポートでも終端状態を確認できない場合は終了未確認として扱い、決済済み・未完了であれば同じJUDGEの復旧を案内する。この手順で新規JUDGEの自動作成や再決済は行わない。

ブラウザデータ削除によって、

- HISTORY
- active JUDGE credentials

が失われる可能性がある。


# 22. Error Handling Principles

外部APIや通信の一時障害によって、二重課金・二重JUDGE・判定権の意図しない消費を発生させない。

特に以下を守る。

- Stripe決済確認前に`paid`としない
- Jev成功結果のD1永続化前に`result_ready`としない
- `result_ready`後にJevを再実行しない
- OpenAI失敗をJev失敗として扱わない
- RESULT正常表示後、HISTORY保存成功または利用者の明示的な「保存せず終了」を経て`complete`を呼ぶ
- HISTORY保存失敗時はRESULTを表示したまま、保存の再試行と、再表示できなくなる旨を案内した上での「保存せず終了」を提示する
- stale処理の古い結果で新しいattemptを上書きしない
- terminal stateから通常のactive stateへ戻さない
- Stripe決済確認とSessionのexpire成功を経て、未決済JUDGEのみを`canceled`にする。決済成功が確認された場合は現在のJUDGEを継続する
- 初回自動開始が重複または遅延しても、D1の条件付き遷移によって判定を二重起動せず、`retryable`からの再試行は利用者操作を待つ


# 23. Implementation Verification

実装後、少なくとも以下をテストする。

## Payment

- 公開時に採用する表示設定で、対象OS・ブラウザごとにApple Pay / Google Payのボタン表示、ウォレット起動、正常決済、D1の `paid` を確認する
- 両ウォレットの表示、片方のみの表示、どちらも提示されない場合の購入不可案内、承認前にウォレットが閉じた場合の案内を確認する
- 対象ドメインのStripe登録と各ウォレットの有効状態、HTTPS、Stripeのtest/live設定とWebhook Secret、D1 binding・マイグレーションの対応を接続時に確認する
- 対象ブラウザでWeb Locksの取得、複数タブ同時作成、排他が利用できない環境で作成要求を送らないことを確認する
- 有料版の公開経路で旧 `POST /api/judge` が無効であることを確認する

- Fast pathがWebhookより先に到着
- WebhookがFast pathより先に到着
- ブラウザの `payment/verify` を遮断し、署名付きWebhook単独でD1が `paid` へ遷移することを確認する
- Webhook重複
- payment verify通信失敗
- Sessionの固定45分期限と14分の作成送信期限、JUDGE側30分の操作停止・期限切れ候補判定、および決済とexpireの競合
- 14分以降のSession ID欠落を一覧・個別取得で復旧。0件・複数件・照合失敗でも作成POSTを送らない
- Webhook経路のAccess例外の必要性、正規署名POSTの到達、不正署名の拒否、他経路の保護維持
- D1行作成後のStripe呼び出し失敗、およびStripe作成成功後の応答消失・D1紐付け失敗から、同じJUDGE・パラメータ・キーで復旧
- Stripe側の作成結果を確認できない場合、新規キーでSessionを自動作成せず利用者へ案内
- 期限超過時にWebhook未着でもStripeで決済済みならJUDGEを継続。失効済みかつ未決済の場合だけ期限切れを確定
- Stripe照会失敗やSession作成結果不明時は削除を保留し、通常ポーリングではStripeを照会しない
- 未決済の `pending_payment` でキャンセル可能。ウォレットの `confirm` から決済状態が確定するまでボタンが無効になり、未決済かつ支払い操作可能と確認できた場合に再有効化される
- 決済済みではキャンセル不可。決済と競合した場合は決済済みJUDGEを継続する
- 未決済キャンセル時にStripe Sessionのexpire成功後にのみD1が`canceled`となる。expire失敗時は`canceled`へ遷移しない

## JUDGE

- 通常Jev成功
- Jev即時失敗
- Jev 15秒timeout
- Jev遅延レスポンス
- retryableからRETRY
- 決済確認応答からの`paid`、Webhook先着後のポーリングでの`paid`、およびリロード復帰時の`paid`で、いずれも操作追加なしに自動開始
- `/run`の重複送信や応答消失後の復帰でも、同じ初回判定を二重起動しない
- 初回自動開始要求が`retryable`到達後に遅れて届いても、利用者が`RETRY JUDGE`を押すまで再実行しない
- processing中リロード
- processing中タブ終了
- stale processing復旧
- 利用者の再アクセスなしで、Cronがstaleな `processing` を期限内なら `retryable` へ復旧し、期限超過なら期限切れにして内容データを削除する。20秒を超えていないattemptや、照合後に更新されたattemptは変更しない
- 古いattemptが新しいattemptを上書きしない

## OpenAI

- 通常成功
- API失敗
- 10秒timeout
- 内部27秒deadline
- comment_started_atから15秒で状態取得APIとCronによるpending復旧。Cronを待たずRESULTへ進み、遅延レスポンスがfailedやterminalを上書きしない
- OpenAI失敗でもJev RESULTを表示

## RESULT / HISTORY

- 正常表示
- RESULT表示後、HISTORY保存成功を待って`complete`し、D1の内容データを削除する
- HISTORY保存失敗時、RESULTとエラーを表示し、選択前に`complete`を送らない
- 「再試行」でHISTORY保存のみを再試行し、再失敗時は選択肢に戻る。成功時は`complete`する
- 「保存せず終了」は、HISTORYに残らず終了後に再表示できない旨を事前に表示し、明示選択後に`complete`する。HISTORYに結果が残らず、D1の内容データが削除されることを確認する
- HISTORY保存後および保存せず終了を選択した後の `complete` 通信失敗と再送。通常認証用ハッシュと内容の削除後も、24時間以内は再送専用認証で成功し、他のAPIには使えない
- 完了応答消失後に再送認証期限を過ぎて復帰した場合、完了未確認と案内し、自動作成や再決済を行わない
- 終端状態の確認後に該当JUDGEのブラウザ内active情報と再送用データを消去し、HISTORYは保持する
- Cronによる期限切れ、キャンセル応答消失、または完了再送の認証期限経過で終了を確認できない場合、JUDGE IDを案内し、サポートの終端確認後に利用者が該当JUDGEの情報だけを消去できる。認証失敗だけで消去、自動作成、再決済を行わない
- 通常ログとエラーログに `resume_token` と認証ヘッダーの値が含まれない
- RESULT再配送
- HISTORY重複防止
- terminalで生の `request_id` を削除した後も、現行鍵で保存したHMACにより保持期間中の古い作成要求を拒否する。同一鍵での並行作成を防ぎ、保持期間終了後の削除を確認する
- result_ready 24時間期限切れ

鍵更新中の旧鍵照合と複数の鍵バージョン間での二重作成防止は、Section 6の移行手順を実装する際に検証する。

## Rate Limits

設計値:

```text
POST /api/judges             5 / 60 sec / IP
GET  /api/judges/:id        60 / 60 sec / JUDGE
payment/verify               3 / 60 sec / JUDGE
run                          3 / 60 sec / JUDGE
complete                     3 / 60 sec / JUDGE
cancel                       3 / 60 sec / JUDGE
```

正常利用がRate Limitへ到達しないことを実測する。

特に状態ポーリングが通常約1回/秒で動作し、処理終了後に確実に停止することを確認する。

## Timing

以下は初期設計値であり、実測結果に基づき必要なら調整する。

```text
Jev timeout                  15 sec
processing stale             20 sec
OpenAI timeout               max 10 sec
comment pending stale        15 sec
background internal deadline approx. 27 sec
polling interval             approx. 1 sec
Cron                         every 15 min
```


# 24. Post-implementation Legal / UI Review

実装完了後、実際の挙動を基準として以下を再確認・更新する。

- 特定商取引法に基づく表記
- 利用規約
- プライバシーポリシー
- 決済直前UI

終了未確認画面と決済復旧を保留した場合の案内から利用できる具体的な問い合わせ先を確認する。JUDGE作成用HMAC鍵を通常デプロイで維持する手順と、漏えいが疑われた場合の対応手順を運用資料に記載する。

特に以下を確認する。

## Payment

- Stripe Checkout Sessions + Express Checkout Element
- Apple Pay / Google Payのみ提供すること
- wallet非対応環境では購入不可であること
- カード番号をSUPER NORMAL JUDGE側で取得・保存しないこと
- pending paymentの30分期限
- 未決済キャンセル

## JUDGE lifecycle

- JUDGE成立点が「Jev成功結果のD1永続化」であること
- retryableとresult_readyの違い
- OpenAIコメントが付随機能であること
- `result_ready`から24時間の再表示可能期間と、HISTORY保存失敗時に「保存せず終了」を選んで完了した後は再表示できないこと
- paid / retryableの24時間期限

## Data storage

- 5入力をD1へ一時保存すること
- Jev結果・OpenAIコメントをD1へ一時保存すること
- terminal stateで内容データを削除すること
- 完了後の `/complete` 再送確認専用ハッシュの用途、24時間の有効期間、期限後の削除
- 期限経過後は15分間隔のCronで定期的に物理削除すること
- 「最大24時間保存」等、期限時刻と物理削除時刻を同一視する表現を修正すること
- 最小限の取引・処理記録と再作成防止用HMACを2年間保持すること

## Browser storage

- HISTORYはブラウザ内のみ
- active JUDGE credentialsもブラウザ側に保持すること
- ブラウザデータ削除によってresume_tokenが失われた場合、active JUDGEを再取得できない可能性があること

## Privacy / external services

- TypeSafe AI / Jevへの送信内容
- OpenAI APIへの送信内容および実際の保存設定・保持条件
- Stripeの実際の決済方式
- Cloudflare D1への一時保存
- 誤入力された個人情報への対応

既存文書内の開発用メモ・確認コメントは、公開前に除去する。


# 25. Out of Scope

本実装では以下を行わない。

- アカウント機能
- サブスクリプション
- プリペイド残高
- サーバー側HISTORY
- 海外向け決済
- カード番号直接入力
- Stripe Link
- PayPal
- Workflowsへの移行
- WebSocket / SSE
- 自動JUDGE retry
- OpenAI失敗時のJUDGE retry
- Jevに渡す入力の前処理や文脈理解の改善（v0.2以降の検討事項）
- 同一入力内容によるJUDGE deduplication
- receipt機能の新規実装

Cloudflare Workflowsは、将来JUDGE処理が長時間化・多段化した場合の移行候補とする。

v0.1ではD1状態管理、`ctx.waitUntil()`、stale recovery、idempotencyによって必要な範囲の耐障害性を確保する。


## 外部AIへの新規送信の停止・再開（2026-11-30）

`TYPESAFE_REQUESTS_PAUSED="true"` はJevへの新規送信を止め、判定は既存のretryable経路で
入力・決済を維持する。通常は新規購入停止も併用する。
`OPENAI_REQUESTS_PAUSED="true"` はコメント生成を省略し、成功済みの判定結果を提供する。
それぞれ明示的に `"false"` へ戻して再開する。APIキーは保持する。
判定再開は期限内の同じJUDGEで利用者の明示再試行による。期限延長・自動返金・終了済み
コメントの再生成は行わない。決済照合・Webhook・状態取得・Cronは維持する。
停止値反映前の実行・送信済みリクエストの即時取消しは保証しない。
停止値を通常デプロイで勝手に解除せず、環境指定・反映値・実行の収束を確認する。
