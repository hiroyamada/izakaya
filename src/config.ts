// しきい値などの定数は全てここ。ブラウザには /api/config 経由で配る。
export const CONFIG = {
  /** 注文成立: 「口にしている」確率の下限 */
  MEN_MIN: 0.7,
  /** 注文成立: 個数選択肢（0以外）の確率の下限 */
  QTY_MIN_PROB: 0.6,
  /** 新規表示/個数変更に必要な連続判定回数 */
  ADD_CONSECUTIVE: 2,
  /** この確率以上なら連続判定を待たず即時反映 */
  IMMEDIATE_PROB: 0.9,
  /** 取り消しに必要な連続判定回数 */
  REMOVE_CONSECUTIVE: 1,
  /** リクエスト最小間隔 (ms) */
  MIN_INTERVAL_MS: 150,
  /** 同時 in-flight 上限 */
  MAX_INFLIGHT: 2,
  /** 発話が止まってから、確定待ちがあれば同じ状態を再送するまで (ms) */
  SETTLE_MS: 300,
  /** 低確率項目を薄く表示する境目 */
  DIM_BELOW: 0.8,
  /** 個数の最大 (選択肢 0..MAX_QTY) */
  MAX_QTY: 9,
  /** 料金: 入力トークン100万あたり USD */
  PRICE_PER_M_INPUT_USD: 0.042,
  // --- decomp モード（個数質問を分解）---
  /** men_<id> の下限（未満なら 0 個） */
  DECOMP_MEN_MIN: 0.7,
  /** cancel_<id> がこれ以上なら 0 個 */
  DECOMP_CANCEL_MIN: 0.6,
  /** base（fixed か first）の選択確率の下限 */
  DECOMP_Q_MIN: 0.6,
  // --- cart モード（現在の注文＋ASR確定セグメント単位）---
  CART_ITEM_MIN: 0.7,
  CART_QTY_MIN: 0.6,
  CART_KIND_MIN: 0.5,
  CART_TARGET_MIN: 0.5,
  CART_FIXQTY_MIN: 0.5,
  CART_TO_MIN: 0.6,
  /** eval の仮想時計専用: 話し終わりから Web Speech の final が届くまでの遅れ(ms)。ブラウザ側コードは何も待たない（Chrome 側の確定遅延を模擬するだけ） */
  CART_FINAL_DELAY_MS: 600,
  /** eval の仮想時計専用: 語が認識されてから interim として届くまで(ms) */
  CART_INTERIM_DELAY_MS: 100,
  /** 投機送信: 最小間隔(ms) と 最大並列数 */
  CART_SPEC_MIN_GAP_MS: 150,
  CART_SPEC_MAX_INFLIGHT: 2,
  /** 早期確定: interim の残りがこの時間(ms)変化しなければ、投機の答えで確定する */
  CART_STABLE_MS: 300,
  /** 仮表示のヒステリシス: 後の答えが「無い」と P がこの値以上で言い切ったときだけ消す（確定の判定には影響しない） */
  CART_PROV_DROP: 0.8,
  /** 仮表示: その品目自身の P がこの値を下回ったら消す */
  CART_PROV_HIDE: 0.4,
  /** 早期確定を使う（UI のトグル「早期確定」の初期値） */
  CART_EARLY_COMMIT: true,
  // --- Soniox リアルタイム ASR（Chrome Web Speech の代替。UI の ASR セレクタで切替）---
  SONIOX_MODEL: "stt-rt-v6",
  SONIOX_WS_URL: "wss://stt-rt.soniox.com/transcribe-websocket",
  SONIOX_LANGUAGE_HINTS: ["ja"],
  /** 一時キーの有効期間(秒): この間に新しいストリームを開ける。single_use なので 1 ストリーム 1 キー */
  SONIOX_KEY_TTL_S: 300,
  /** 1ストリームの最大時間(秒) */
  SONIOX_MAX_SESSION_S: 900,
  /** エンドポイント検出: 話し終わりから <end> まで待つ上限 (ms, 500-3000, 既定2000) */
  SONIOX_MAX_ENDPOINT_DELAY_MS: 1000,
  /** エンドポイント検出の遅延調整 0-3（0=既定。高いほど <end> は早いが発話の途中で分割しやすく精度も少し落ちる）。null で送らない */
  SONIOX_ENDPOINT_LATENCY_LEVEL: 0 as number | null,
  /** エンドポイント感度 -1..1。null で送らない */
  SONIOX_ENDPOINT_SENSITIVITY: null as number | null,
  /** 非確定テキストがこの時間(ms)変化しなければ {"type":"finalize"} を送って区切る（Soniox の確定は数秒遅れ、連続発話では <end> も来ないため）。null で無効 */
  SONIOX_FINALIZE_STABLE_MS: 300 as number | null,
  /** finalize は非確定テキストが 、。 などの句読点で終わっているときだけ送る（語の途中で切ると認識が崩れるため） */
  SONIOX_FINALIZE_NEED_PUNCT: true,
  /** AudioWorklet から送る PCM チャンク長 (ms) */
  SONIOX_CHUNK_MS: 40,
  // --- cart モードの選択肢の絞り込み（メニューが大きいときだけ）---
  /** 品目数がこの値を超えるメニューで、新規品目/置換先/訂正対象の選択肢を発話に関係する候補だけにする。0 で無効 */
  CART_CAND_ABOVE: 30,
  /** 候補の上限（カートの品目は必ず含むので超えることがある） */
  CART_CAND_MAX: 20,
  // --- ops モード（差分オペレーション方式）---
  /** 断片(tail)がこの語数以上で送信開始。以降は語が増えるたびに並列送信 */
  OPS_WORD_MIN: 2,
  /** complete 確率のしきい値（通常） */
  OPS_COMPLETE_MIN: 0.8,
  /** 無音トリガ送信のしきい値 */
  OPS_COMPLETE_MIN_SILENCE: 0.5,
  /** 無音とみなす時間 (ms, 推奨 400–600) */
  OPS_SILENCE_MS: 500,
  /** 1リクエストのタイムアウト (ms)。超えたら最新の tail で再送 */
  OPS_TIMEOUT_MS: 1000,
  // フォールバック案（未実装）:
  //  - 候補絞り込み: かな/別名一致した品目だけ質問に含める
  //  - 連続判定回数を 3 に上げる
} as const;
export type Config = typeof CONFIG;

/** 公開時の利用制限の既定値（環境変数で上書き。src/limits.ts） */
export const LIMIT_DEFAULTS = {
  /** 1日(JST)の予算 USD（Jev の実コスト + Soniox 推定） */
  DAILY_BUDGET_USD: 2,
  /** Soniox 推定単価 USD/時間 */
  SONIOX_USD_PER_HOUR: 0.12,
  /** 一時キー発行ごとに予約する音声時間（秒） */
  SONIOX_RESERVE_S: 60,
  /** 1セッションのマイク累計の上限（分） */
  SESSION_MIC_MIN: 10,
  /** 1セッションの注文確定回数 */
  SESSION_ORDERS: 20,
  /** 1セッションの /api/cart 回数 */
  SESSION_CARTS: 300,
  /** 1回の発話（マイク連続）の最大秒数。クライアントは自動停止、サーバは超過分を拒否 */
  MAX_UTTERANCE_S: 60,
  /** IP ごと・1時間あたり */
  IP_SESSIONS_PER_H: 10,
  IP_CARTS_PER_H: 600,
  IP_KEYS_PER_H: 10,
  /** /api/cart の文字数上限 */
  MAX_SEGMENT_CHARS: 200,
  MAX_PROCESSED_CHARS: 2000,
};
export type LimitDefaults = typeof LIMIT_DEFAULTS;
