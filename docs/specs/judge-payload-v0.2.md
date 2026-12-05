# JUDGE API送信仕様 v0.2

有料JUDGEと旧 `POST /api/judge` に共通で適用する。決済と結果保存の仕様は [JUDGEライフサイクル v0.1](payment-judge-lifecycle-v0.1.md) を参照。

## Jev判定

`POST /v1/systemone` のリクエスト本文で、`state` に次の5キーを持つJSONオブジェクトを渡す。値はフォーム入力の文字列。

| キー | フォームの項目 |
| --- | --- |
| `vehicle` | 車両 |
| `usage` | 主な用途 |
| `part` | 装着を検討しているパーツ |
| `partDescription` | 製品について |
| `intent` | 装着意図 |

`state` と同じ階層にモデル `jev-1.14.0` と日本語の固定4軸 `questions` を渡す。4軸のID、採点基準、順序と総合点の算出はライフサイクル仕様に従う。

## OpenAIの補足コメント

Responses APIのユーザーメッセージの `content` に、次の構造をJSON文字列として渡す。

- `input` にJevの `state` と同じ5キーと値を入れる。
- `jev` に `model`、4軸の `answers`、確定済みの `super_normal_score` を入れる。

`instructions` で、判定コメントには `input` と `jev.answers` を参照し、入力情報についての注意では `input.partDescription` を `input.intent` に照らして確認するよう明示する。広告的・主観的な表現や、入力内に裏付けが示されていない効能の主張を確認する。装着意図に具体的な使用場面が複数ある場合は、製品説明で各場面の効果が確認できるかを個別に見て、判断に重要な情報が不足していれば、どの場面について何が確認できないかを示す。

出力はStructured Outputsの `comment` と `input_assessment` とし、`store: false` を指定する。
