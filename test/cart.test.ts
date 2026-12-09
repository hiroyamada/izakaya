import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCart, CartEngine, type CartAnswers } from "../public/cart.js";

const T = { item: 0.6, qty: 0.5, kind: 0.6, target: 0.6, fixqty: 0.5, to: 0.6 };
const no = { item: "none", p: 0.9, qty: "none", qp: 0.9 };
const nofix = { kind: "none", kp: 0.9, target: "none", tp: 0.9, qty: "none", qp: 0.9, to: "none", top: 0.9 };
const A = (o: Partial<CartAnswers>): CartAnswers => ({ new1: no, new2: no, new3: no, fix: nofix, ...o });
const cart = (o: Record<string, number>) => new Map(Object.entries(o));

test("cart: 新規追加（指定なし=1）と2品目", () => {
  const r = applyCart(cart({}), A({ new1: { item: "nama", p: 0.9, qty: "2", qp: 0.9 }, new2: { item: "edamame", p: 0.9, qty: "none", qp: 0.9 } }), T);
  assert.deepEqual([...r.cart], [["nama", 2], ["edamame", 1]]);
});
test("cart: 個数変更は上書き", () => {
  const r = applyCart(cart({ nama: 2 }), A({ fix: { ...nofix, kind: "qty", target: "nama", qty: "3" } }), T);
  assert.equal(r.cart.get("nama"), 3);
});
test("cart: 二重計上回避（新規 生3 かつ 個数変更 生→3）", () => {
  const r = applyCart(cart({ nama: 2 }), A({ new1: { item: "nama", p: 0.9, qty: "3", qp: 0.9 }, fix: { ...nofix, kind: "qty", target: "nama", qty: "3" } }), T);
  assert.equal(r.cart.get("nama"), 3); assert.equal(r.info.dup, true);
});
test("cart: 取消は削除、数指定なら減算", () => {
  assert.equal(applyCart(cart({ k: 3 }), A({ fix: { ...nofix, kind: "cancel", target: "k" } }), T).cart.has("k"), false);
  assert.equal(applyCart(cart({ k: 3 }), A({ fix: { ...nofix, kind: "cancel", target: "k", qty: "1" } }), T).cart.get("k"), 2);
});
test("cart: 置換は個数の確信が無ければ対象の全数を移す（明示の個数なら その数）", () => {
  const r = applyCart(cart({ nama: 3 }), A({ fix: { ...nofix, kind: "swap", target: "nama", to: "lemon" } }), T);
  assert.deepEqual([...r.cart].sort(), [["lemon", 3]]);
  const r2 = applyCart(cart({ nama: 3 }), A({ fix: { ...nofix, kind: "swap", target: "nama", to: "lemon", qty: "1" } }), T);
  assert.deepEqual([...r2.cart].sort(), [["lemon", 1], ["nama", 2]]);
});
test("cart: 同一セグメント内の撤回（唐揚げも…いややっぱなしで）は 0", () => {
  const r = applyCart(cart({}), A({ new1: { item: "k", p: 0.9, qty: "none", qp: 0.9 }, fix: { ...nofix, kind: "cancel", target: "k" } }), T);
  assert.equal(r.cart.size, 0);
});
test("cart: 低確率の回答は無視、0未満にならない", () => {
  const r = applyCart(cart({ nama: 1 }), A({ new1: { item: "k", p: 0.3, qty: "1", qp: 0.9 }, fix: { ...nofix, kind: "swap", target: "nama", qty: "5", to: "lemon" } }), T);
  assert.deepEqual([...r.cart], [["lemon", 1]]); // k は低確率で無視、qty 5 は対象(1)超過なので全数1を移す
});
test("CartEngine: 直列送信とカーソル（処理済みはセグメント末尾）", () => {
  const sent: any[] = [];
  const e = new CartEngine({ CART_ITEM_MIN: 0.6, CART_QTY_MIN: 0.5, CART_KIND_MIN: 0.6, CART_TARGET_MIN: 0.6, CART_FIXQTY_MIN: 0.5, CART_TO_MIN: 0.6 }, (r) => sent.push(r));
  e.addSegment("生2つと", 0); e.addSegment("枝豆", 10);
  assert.equal(sent.length, 1);
  e.onResponse(1, A({ new1: { item: "nama", p: 0.9, qty: "2", qp: 0.9 } }), 100);
  assert.equal(sent.length, 2); assert.equal(sent[1].processed, "生2つと"); assert.deepEqual(sent[1].cart, [["nama", 2]]);
});
test("cart: 置換先と同じ新規品目は二重に足さない／new1==new2 は1回", () => {
  const r = applyCart(cart({ nama: 3 }), A({ new1: { item: "lemon", p: 0.9, qty: "1", qp: 0.9 }, new2: { item: "lemon", p: 0.9, qty: "1", qp: 0.9 }, fix: { ...nofix, kind: "swap", target: "nama", to: "lemon", qty: "1" } }), T);
  assert.deepEqual([...r.cart].sort(), [["lemon", 1], ["nama", 2]]);
});
test("cart: 3品目の列挙（生・枝豆・ハイボール）", () => {
  const n = (item: string, qty = "none") => ({ item, p: 0.9, qty, qp: 0.9 });
  const r = applyCart(cart({}), A({ new1: n("nama", "2"), new2: n("edamame"), new3: n("highball") }), T);
  assert.deepEqual([...r.cart], [["nama", 2], ["edamame", 1], ["highball", 1]]);
});
test("cart: 3品目めも二重計上回避（new3 == 置換先 / new3 == 個数変更対象 / 重複）", () => {
  const n = (item: string) => ({ item, p: 0.9, qty: "1", qp: 0.9 });
  const r1 = applyCart(cart({ nama: 3 }), A({ new3: n("lemon"), fix: { ...nofix, kind: "swap", target: "nama", to: "lemon", qty: "1" } }), T);
  assert.deepEqual([...r1.cart].sort(), [["lemon", 1], ["nama", 2]]);
  const r2 = applyCart(cart({ nama: 2 }), A({ new3: { item: "nama", p: 0.9, qty: "3", qp: 0.9 }, fix: { ...nofix, kind: "qty", target: "nama", qty: "3" } }), T);
  assert.equal(r2.cart.get("nama"), 3);
  const r3 = applyCart(cart({}), A({ new1: n("k"), new3: n("k") }), T);
  assert.equal(r3.cart.get("k"), 1);
});

const CFGT = { CART_ITEM_MIN: 0.6, CART_QTY_MIN: 0.5, CART_KIND_MIN: 0.6, CART_TARGET_MIN: 0.6, CART_FIXQTY_MIN: 0.5, CART_TO_MIN: 0.6, CART_SPEC_MIN_GAP_MS: 150, CART_SPEC_MAX_INFLIGHT: 2 };
const ansEda: CartAnswers = A({ new1: { item: "edamame", p: 0.9, qty: "2", qp: 0.9 } });
test("CartEngine: interim が1語増えるたびに投機送信（最小間隔・最大2並列）", () => {
  const sent: any[] = [];
  const e = new CartEngine(CFGT, (r) => sent.push(r));
  e.onInterim("枝豆", 0); e.onInterim("枝豆", 10); // 同じ語数は送らない
  e.onInterim("枝豆2つ", 50); // 最小間隔未満
  assert.equal(sent.length, 1); assert.equal(sent[0].spec, true);
  e.onInterim("枝豆2つ", 200);
  assert.equal(sent.length, 2);
  e.onInterim("枝豆2つと砂肝", 400); // 飛行中が2つ → 送らない
  assert.equal(sent.length, 2);
});
test("CartEngine: final が投機と一致（空白・句読点無視）: 応答済みなら即採用、飛行中なら応答で確定", () => {
  const sent: any[] = [];
  const e = new CartEngine(CFGT, (r) => sent.push(r));
  e.onInterim("枝豆2つ", 0);
  e.onResponse(sent[0].id, ansEda, 300); // 仮表示用に保持
  assert.deepEqual([...(e.provisional ?? [])], [["edamame", 2]]);
  assert.equal(e.cart.size, 0); // 確定はまだ
  e.addSegment("枝豆 2つ。", 400);
  assert.equal(sent.length, 1); // 追加送信なし
  assert.deepEqual([...e.cart], [["edamame", 2]]); assert.equal(e.events[0].viaSpec, true);
  // 飛行中に final
  const s2: any[] = [];
  const e2 = new CartEngine(CFGT, (r) => s2.push(r));
  e2.onInterim("枝豆2つ", 0); e2.addSegment("枝豆2つ", 100);
  assert.equal(s2.length, 1); assert.equal(e2.cart.size, 0);
  e2.onResponse(s2[0].id, ansEda, 300);
  assert.deepEqual([...e2.cart], [["edamame", 2]]);
});
test("CartEngine: final が投機と違えば通常送信、古い投機の応答は無視", () => {
  const sent: any[] = [];
  const e = new CartEngine(CFGT, (r) => sent.push(r));
  e.onInterim("枝豆2つ", 0);
  e.addSegment("枝豆3つ", 100);
  assert.equal(sent.length, 2); assert.equal(sent[1].spec, false);
  e.onResponse(sent[0].id, ansEda, 200); // 投機の遅い応答（無視される）
  assert.equal(e.cart.size, 0);
  e.onResponse(sent[1].id, ansEda, 300);
  assert.equal(e.cart.size, 1);
});

const CFGE = { ...CFGT, CART_EARLY_COMMIT: true, CART_STABLE_MS: 300 };
/** 早期確定させるヘルパー: interim を流し、投機応答を返し、安定時間後に tick */
function earlyCommit(e: CartEngine, sent: any[], text: string, ans: CartAnswers, t0: number) {
  const n0 = sent.length;
  e.onInterim(text, t0);
  if (sent.length === n0) e.tick(t0 + 300); // 語数が増えず投機が出ていなければ tick が送る
  e.tick(t0 + 400);
  const spec = sent[sent.length - 1];
  e.onResponse(spec.id, ans, t0 + 500);
  e.tick(t0 + 700);
}
const ansSuna: CartAnswers = A({ new1: { item: "sunazuri", p: 0.9, qty: "4", qp: 0.9 } });

test("早期確定: 安定して投機の答えがあれば final を待たずに確定", () => {
  const sent: any[] = []; const e = new CartEngine(CFGE, (r) => sent.push(r));
  earlyCommit(e, sent, "枝豆2つ", ansEda, 0);
  assert.deepEqual([...e.cart], [["edamame", 2]]); assert.equal(e.events[0].early, true);
  assert.equal(e.processed, "枝豆2つ");
});
test("早期確定 (a): final が同じなら何もしない（再送なし・二重適用なし）", () => {
  const sent: any[] = []; const e = new CartEngine(CFGE, (r) => sent.push(r));
  earlyCommit(e, sent, "枝豆2つ", ansEda, 0);
  const n = sent.length;
  e.addSegment("枝豆 2つ。", 1000);
  assert.equal(sent.length, n); assert.deepEqual([...e.cart], [["edamame", 2]]); assert.equal(e.events.length, 1); assert.equal(e.events[0].confirmed, true);
});
test("早期確定 (b): final が延長 → 残りだけ新セグメントとして処理", () => {
  const sent: any[] = []; const e = new CartEngine(CFGE, (r) => sent.push(r));
  earlyCommit(e, sent, "枝豆2つ", ansEda, 0);
  e.addSegment("枝豆2つ砂肝4本で", 1000);
  const req = sent[sent.length - 1];
  assert.equal(req.spec, false); assert.equal(req.text, "砂肝4本で"); assert.equal(req.processed, "枝豆2つ");
  e.onResponse(req.id, ansSuna, 1400);
  assert.deepEqual([...e.cart], [["edamame", 2], ["sunazuri", 4]]); assert.equal(e.processed, "枝豆2つ砂肝4本で");
});
test("早期確定 (c): final が食い違う → ロールバックして final 全体を通常処理", () => {
  const sent: any[] = []; const e = new CartEngine(CFGE, (r) => sent.push(r));
  earlyCommit(e, sent, "枝豆2つ", ansEda, 0);
  e.addSegment("枝豆3つ", 1000);
  assert.equal(e.cart.size, 0); assert.equal(e.processed === "", true);
  assert.equal(e.events.some((x) => x.rollback), true);
  const req = sent[sent.length - 1]; assert.equal(req.text, "枝豆3つ"); assert.equal(req.spec, false);
  e.onResponse(req.id, A({ new1: { item: "edamame", p: 0.9, qty: "3", qp: 0.9 } }), 1400);
  assert.deepEqual([...e.cart], [["edamame", 3]]);
});
test("早期確定: 同じ Chrome セグメントで複数回確定でき、(c) は最初の確定前まで戻す", () => {
  const sent: any[] = []; const e = new CartEngine(CFGE, (r) => sent.push(r));
  earlyCommit(e, sent, "枝豆2つ", ansEda, 0);
  earlyCommit(e, sent, "枝豆2つ砂肝4本で", ansSuna, 1000); // 残りは「砂肝4本で」
  assert.deepEqual([...e.cart], [["edamame", 2], ["sunazuri", 4]]); assert.equal(e.events.filter((x) => x.early).length, 2);
  assert.equal(sent[sent.length - 1].text, "砂肝4本で");
  e.addSegment("枝豆2つ砂肝4本で", 2000); // (a)
  assert.equal(e.events.length, 2);
  // 別セグメントで 2回早期確定 → final が食い違い → 最初の確定前へ
  const e2 = new CartEngine(CFGE, (r) => sent.push(r));
  earlyCommit(e2, sent, "枝豆2つ", ansEda, 0); earlyCommit(e2, sent, "枝豆2つ砂肝4本で", ansSuna, 1000);
  e2.addSegment("生3つ", 2000);
  assert.equal(e2.cart.size, 0);
});
test("早期確定: interim が変化し続ける間は確定しない", () => {
  const sent: any[] = []; const e = new CartEngine(CFGE, (r) => sent.push(r));
  e.onInterim("枝豆", 0); e.onInterim("枝豆2", 100); e.onInterim("枝豆2つ", 200); e.tick(350);
  assert.equal(e.events.length, 0); assert.equal(e.nextWake(), 500);
});
