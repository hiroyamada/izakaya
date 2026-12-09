import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../src/config.ts";
import { Stabilizer, RequestScheduler } from "../public/pipeline.js";

const j = (id: string, qty: number, prob = 0.7, positive = true, first = 0) => ({ id, name: id, men: 0.9, qty, qtyProb: prob, first, positive });

test("新規は2連続で表示、高確率なら即時", () => {
  const s = new Stabilizer(CONFIG);
  s.apply([j("a", 1)]); assert.equal(s.list().length, 0);
  s.apply([j("a", 1)]); assert.equal(s.list().length, 1);
  s.apply([j("b", 1, 0.95)]); assert.equal(s.list().length, 2);
});
test("取り消しは1回で反映、個数変更は連続判定", () => {
  const s = new Stabilizer(CONFIG);
  s.apply([j("a", 2, 0.95)]);
  s.apply([j("a", 3)]); assert.equal(s.list()[0].qty, 2);
  s.apply([j("a", 3)]); assert.equal(s.list()[0].qty, 3);
  s.apply([j("a", 0, 0, false)]); assert.equal(s.list().length, 0);
});
test("同時追加は発話位置順", () => {
  const s = new Stabilizer(CONFIG);
  s.apply([j("late", 1, 0.95, true, 9), j("early", 1, 0.95, true, 1)]);
  assert.deepEqual(s.list().map((d) => d.id), ["early", "late"]);
});
test("スケジューラ: 最小間隔・同時数・古い応答の破棄", () => {
  const r = new RequestScheduler(CONFIG);
  r.offer("a"); const a = r.poll(0)!; assert.ok(a);
  r.offer("ab"); assert.equal(r.poll(100), null); // 150ms 未満
  const b = r.poll(200)!; assert.ok(b);
  r.offer("abc"); assert.equal(r.poll(400), null); // in-flight 2
  assert.equal(r.complete(b.seq), true);
  assert.equal(r.complete(a.seq), false); // 古い応答は捨てる
});
