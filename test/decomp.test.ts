import { test } from "node:test";
import assert from "node:assert/strict";
import { combine, NONE, type DecompIn } from "../src/decomp.ts";

const T = { men: 0.7, cancel: 0.6, q: 0.6 };
const base = (o: Partial<DecompIn> = {}): DecompIn => ({
  men: 0.95, cancel: 0.02, first: { choice: "1", p: 0.9 }, fixed: { choice: NONE, p: 0.9 }, added: 0, swapped: 0, ...o,
});

test("combine: 単純な注文は first を採用", () => {
  const r = combine(base({ first: { choice: "2", p: 0.9 } }), T);
  assert.equal(r.qty, 2); assert.equal(r.positive, true);
});
test("combine: 言い直しは fixed が first を置き換える（足さない）", () => {
  const r = combine(base({ first: { choice: "2", p: 0.9 }, fixed: { choice: "3", p: 0.8 } }), T);
  assert.equal(r.qty, 3); assert.equal(r.prob, 0.8);
});
test("combine: 追加は加算", () => {
  assert.equal(combine(base({ first: { choice: "2", p: 0.9 }, added: 1 }), T).qty, 3);
});
test("combine: 置換 A 側は減らし B 側(first=1)は加える", () => {
  const a = combine(base({ first: { choice: "2", p: 0.9 }, fixed: { choice: "3", p: 0.9 }, swapped: 1 }), T);
  const b = combine(base({ first: { choice: "1", p: 0.8 } }), T);
  assert.equal(a.qty, 2); assert.equal(b.qty, 1);
});
test("combine: 置換で 0 未満にならない", () => {
  assert.equal(combine(base({ swapped: 3 }), T).qty, 0);
});
test("combine: cancel>=しきい値で 0、men<しきい値で 0", () => {
  assert.equal(combine(base({ cancel: 0.7 }), T).positive, false);
  assert.equal(combine(base({ men: 0.5 }), T).qty, 0);
});
test("combine: base の確率が低いと不成立（qty は出る）", () => {
  const r = combine(base({ first: { choice: "2", p: 0.4 } }), T);
  assert.equal(r.qty, 2); assert.equal(r.positive, false);
});
test("combine: first=0（言っていない）は 0", () => {
  assert.equal(combine(base({ first: { choice: "0", p: 0.9 } }), T).positive, false);
});
