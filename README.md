# 🍶居酒屋注文 — 音声リアルタイム注文デモ

客が日本語で注文を話すと、話している途中から注文リストが増減する単ページのデモです。
音声認識は Soniox のリアルタイム ASR（未設定なら Chrome の Web Speech API）、注文の解釈は TypeSafe の Jev モデル（OpenRouter 経由）で行います。メニューは 103 品（ドリンク・焼鳥・一品・ご飯もの・デザート）。

| デスクトップ（メニュー表示） | モバイル |
|---|---|
| ![desktop](screenshots/ui-desktop-menu-open.png) | ![mobile](screenshots/ui-mobile-menu-closed.png) |

## 仕組み

```
マイク → Soniox（または Chrome Web Speech）→ 文の区切り（セグメント）
      → cart モードの Jev（OpenRouter）→ reducer がカートを更新 → 画面
```

- **cart モード**: 「今の注文」「処理済みの発話」「新しい発話（1セグメント）」を渡し、新規品目・訂正（取消/個数変更/置換）だけを選択式の質問で答えさせます。**個数や在庫の算術はすべてコード側の reducer**（`public/cart.js` の `applyCart`）が行い、モデルには計算させません。
- **候補の絞り込み**（`src/candidates.ts`）: 全 103 品を毎回渡すとトークンも遅延も 4 倍になり精度も落ちるため、発話に関係する品目だけを選択肢にします（名前・別名の一致、かなの曖昧一致で ASR の聞き間違いを拾う、カートの品目、たれ/塩の兄弟、上限約 20。何も一致しなければ全品）。選ばれた候補は `logs/requests.jsonl` に記録されます。
- **投機送信と早期確定**: 発話の途中（interim）の文も先に送って仮表示し、文が安定したら確定を待たずに適用します（ヒステリシスつきで表示のちらつきを抑制）。
- **薄いサーバ**（`src/server.ts`）: API キーを保持し、ブラウザには Soniox の一時キーだけを発行します。
- `full` / `ops` / `decomp` の各推定方式は検証用の実験として参照のため残してあります（既定は cart）。

## セットアップ

Node 22 以上。

```sh
npm install
cp .env.example .env    # キーを記入（.env は git に入れない）
npm start               # http://localhost:3000
```

| 変数 | 内容 |
|---|---|
| `TYPESAFE_BASE_URL` / `TYPESAFE_API_KEY` / `JEV_MODEL` | OpenRouter なら `https://openrouter.ai/api` と OpenRouter のキー。TypeSafe 直接なら BASE_URL は未設定 |
| `SONIOX_API_KEY` | Soniox の長期キー。未設定/`REPLACE_ME` なら Chrome Web Speech |
| `ESTIMATOR` | `cart`（`npm start` の既定）。`full` `ops` `decomp` は実験用 |
| `MENU_FILE` | 既定 `data/menu_full.json`（103 品）。`data/menu.json` は 14 品の小メニュー |
| `PORT` | 既定 3000 |
| `JEV_MOCK=1` | 偽の推定器で配線確認（精度評価には使えない） |

## コマンド

| コマンド | 内容 |
|---|---|
| `npm start` | サーバ起動（cart） |
| `npm test` / `npm run typecheck` | 単体テスト / 型検査 |
| `npm run eval:all` | 全評価（dev / holdout / 実セッション）を実行し、前回結果と比較（`-- --cap 0.15` で実費上限、`--only "dev (c) 手動"`）。結果は `logs/eval/` |
| `npx tsx scripts/sessions-index.ts` | `logs/sessions/` の自動保存セッションを1行ずつ要約 |
| `npx tsx scripts/replay-session.ts` | 実セッションを Jev で再生 |
| `npx tsx scripts/menu-size-bench.ts` | メニュー規模ごとのトークン・遅延の計測 |

画面は通常、マイク開始/リセット/メニューを見る、だけ。`http://localhost:3000/?debug=1` で開発パネル（ASR 切替、低確率を薄く、仮表示、早期確定、デバッグ表、ログコピー、メモ）が出ます。セッションは自動保存されます（`logs/sessions/`）。

## 評価結果

cart モード、同じ評価セット（完全一致率）。コストは入力トークン換算の見積り。

| | 14 品 | 103 品（絞り込みなし） | 103 品 + 絞り込み |
|---|---|---|---|
| dev (c) 手動分割 | 87.5% | 72.5% | **92.5%** |
| holdout (c) | 90% | 70% | 90% |
| 実セッション | 4/4 | 2/5 | 4/5 |
| トークン/リクエスト | 7.2k | 27.9k | 約 6.3k |
| 遅延 p50 / p90 | 368 / 523 ms | 490 / 553 ms | 約 370 / 520 ms |
| コスト/リクエスト | 約 $0.0003 | 約 $0.0012 | 約 $0.00027 |

候補ミス（期待品目が選択肢に無かったケース）は評価セット全体で 0 件でした。

## 既知の制限

- 単独の「生」（生ビール）が、直前の品目名に引きずられて落ちることがある（例: 「生3つハイボール」）。
- Soniox の「api_key を start 設定に入れる」方式は 2027-01-15 以降非推奨。一時キー方式への移行が必要。
- レート制限なし。**そのまま公開ホスティングしないでください**（API を叩かれるとキーの費用が発生します）。
- `logs/` に発話の文字起こしと注文が保存されます。個人情報の扱いに注意し、git には含めません。
