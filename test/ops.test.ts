import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../src/config.ts";
import { applyOp, emptyState, OpsEngine } from "../public/ops.js";

const run = (...ops: any[]) => ops.reduce((s, o) => applyOp(s, { item: null, qty: null, ...o }), emptyState());
const obj = (s: any) => Object.fromEntries(s.cart);

test("追加: 個数指定なし=1、加算", () => {
  assert.deepEqual(obj(run({ op: "add", item: "a" })), { a: 1 });
  assert.deepEqual(obj(run({ op: "add", item: "a", qty: 2 }, { op: "add", item: "a", qty: 3 })), { a: 5 });
});
test("数量変更: 上書き", () => {
  assert.deepEqual(obj(run({ op: "add", item: "a", qty: 2 }, { op: "set", item: "a", qty: 5 })), { a: 5 });
});
test("取消: 全削除 / 個数指定は減算、0以下で削除", () => {
  assert.deepEqual(obj(run({ op: "add", item: "a", qty: 3 }, { op: "cancel", item: "a" })), {});
  assert.deepEqual(obj(run({ op: "add", item: "a", qty: 3 }, { op: "cancel", item: "a", qty: 1 })), { a: 2 });
  assert.deepEqual(obj(run({ op: "add", item: "a", qty: 1 }, { op: "cancel", item: "a", qty: 2 })), {});
});
test("直前の訂正(個数のみ): 直前の操作を取り消して個数だけ差し替え", () => {
  const s = run({ op: "add", item: "b", qty: 1 }, { op: "add", item: "a", qty: 2 }, { op: "fix", qty: 3 });
  assert.deepEqual(obj(s), { b: 1, a: 3 }); // 2+3=5 にならない
  assert.equal(s.last!.op.qty, 3);
  assert.deepEqual(obj(applyOp(s, { op: "fix", item: null, qty: 4 })), { b: 1, a: 4 }); // 訂正の連鎖
});
test("直前の訂正(品目あり): 同じ個数を新しい品目へ移す", () => {
  const s = run({ op: "add", item: "a", qty: 2 }, { op: "fix", item: "c" });
  assert.deepEqual(obj(s), { c: 2 });
});
test("直前の訂正: 直前の操作が無ければ何もしない", () => {
  assert.deepEqual(obj(run({ op: "fix", qty: 3 })), {});
});
test("その他/品目なしの操作: カートも last も変えない", () => {
  const s = run({ op: "add", item: "a" });
  assert.equal(applyOp(s, { op: "other", item: null, qty: null }), s);
  assert.equal(applyOp(s, { op: "add", item: null, qty: 2 }), s);
});
test("置換(OPS_REPLACE): 置換元を減らし置換先を増やす", () => {
  const s = run({ op: "add", item: "nama", qty: 3 }, { op: "replace", item: "lemon", from: "nama", qty: 1 });
  assert.deepEqual(obj(s), { nama: 2, lemon: 1 });
});
test("reducer は元の状態を変更しない", () => {
  const s0 = run({ op: "add", item: "a", qty: 1 });
  applyOp(s0, { op: "add", item: "a", qty: 1 });
  assert.deepEqual(obj(s0), { a: 1 });
});

// ---- エンジン ----
function mk() {
  const sent: any[] = [];
  const e = new OpsEngine(CONFIG, (r: any) => sent.push(r));
  return { e, sent };
}
const res = (o: any) => ({ op: "add", item: "a", qty: null, complete: 0.9, ...o });

test("エンジン: 2語未満では送らず、語が増えるたびに送る。無音で送る", () => {
  const { e, sent } = mk();
  e.setText("生", 0); assert.equal(sent.length, 0);
  e.setText("生ビール", 10); assert.equal(sent.length, 0); // 1語
  e.setText("生ビールふたつ", 20); assert.equal(sent.length, 1);
  e.setText("生ビールふたつください", 30); assert.equal(sent.length, 2);
  e.tick(30 + CONFIG.OPS_SILENCE_MS); assert.equal(sent.length, 2); // 同じ tail は再送せず無音扱いに格上げ
  assert.equal(sent[1].kind, "silence");
  e.setText("生ビールふたつください、", 600); e.tick(600 + CONFIG.OPS_SILENCE_MS); // 句読点のみ追加→新しい tail で無音送信
  assert.equal(sent[sent.length - 1].kind, "silence");
});
test("エンジン: フィラーのみは送らない", () => {
  const { e, sent } = mk();
  e.setText("あー、えっと", 0); e.tick(1000); assert.equal(sent.length, 0);
});
test("エンジン: complete>=0.8 で適用し、位置が進み、残りを再送する", () => {
  const { e, sent } = mk();
  e.setText("生ビールふたつ", 0);
  e.setText("生ビールふたつと枝豆あと", 10);
  const r1 = sent[0];
  e.onResponse(r1.id, res({ item: "nama", qty: 2 }), 50);
  assert.deepEqual(Object.fromEntries(e.cart), { nama: 2 });
  assert.equal(e.committed, r1.end + 1); // 直後の接続語「と」は読み飛ばす
  // 残り「枝豆あと」(>=2語) が新しい start で再送される
  const last = sent[sent.length - 1];
  assert.equal(last.start, r1.end + 1);
});
test("エンジン: 短い要求が未完了なら長い要求の結果は待つ。タイムアウトで解放", () => {
  const { e, sent } = mk();
  e.setText("生ビールふたつ", 0);
  e.setText("生ビールふたつください", 10);
  const [r1, r2] = sent;
  e.onResponse(r2.id, res({ item: "nama", qty: 2 }), 100);
  assert.equal(e.cart.size, 0); // r1 待ち
  e.onResponse(r1.id, res({ complete: 0.3 }), 120); // r1 は不成立 → r2 が適用
  assert.deepEqual(Object.fromEntries(e.cart), { nama: 2 });
});
test("エンジン: start が違う応答は無視（二重適用しない）", () => {
  const { e, sent } = mk();
  e.setText("生ビールふたつ", 0);
  e.setText("生ビールふたつください", 10);
  const [r1, r2] = sent;
  e.onResponse(r1.id, res({ item: "nama", qty: 2 }), 50); // 適用 → committed=r1.end
  e.onResponse(r2.id, res({ item: "nama", qty: 2 }), 60); // start が古い
  assert.deepEqual(Object.fromEntries(e.cart), { nama: 2 });
});
test("エンジン: 無音送信は閾値0.5、その他なら破棄して位置を進める", () => {
  const { e, sent } = mk();
  e.setText("生ビールください", 0); e.setText("生ビールくださいね", 5);
  e.tick(5 + CONFIG.OPS_SILENCE_MS);
  const s = sent.find((r: any) => r.kind === "silence");
  for (const r of sent) if (r !== s) e.onResponse(r.id, res({ complete: 0.1 }), 600);
  e.onResponse(s.id, res({ item: "nama", qty: 1, complete: 0.6 }), 700);
  assert.deepEqual(Object.fromEntries(e.cart), { nama: 1 });
  const { e: e2, sent: sent2 } = mk();
  e2.setText("今日は暑いですね", 0); e2.tick(CONFIG.OPS_SILENCE_MS);
  const s2 = sent2.find((r: any) => r.kind === "silence");
  e2.onResponse(s2.id, res({ op: "other", complete: 0.1 }), 600);
  assert.equal(e2.committed, s2.end); assert.equal(e2.cart.size, 0);
});
test("エンジン: タイムアウトで最新 tail を再送、429 は retry-after まで待つ", () => {
  const { e, sent } = mk();
  e.setText("生ビールふたつ", 0);
  e.tick(CONFIG.OPS_TIMEOUT_MS); assert.ok(sent.length >= 2);
  const { e: e2, sent: s2 } = mk();
  e2.setText("生ビールふたつ", 0);
  e2.onError(s2[0].id, { status: 429, retryAfterMs: 2000 }, 100);
  e2.tick(1000); assert.equal(s2.length, 1);
  e2.tick(2100); assert.ok(s2.length >= 2);
});
