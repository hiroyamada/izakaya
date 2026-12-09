import { test } from "node:test";
import assert from "node:assert/strict";
import { candidateIds, normK } from "../src/candidates.ts";
import { MENU } from "../src/menu.ts";

const c = (text: string, cart: [string, number][] = []) => candidateIds(cart, text);

test("menu はフルメニュー（候補の絞り込みの前提）", () => assert.ok(MENU.length > 100));
test("candidates: 生3つハイボール → 生ビールとハイボール", () => { const r = c("生3つハイボール"); assert.ok(r.ids.includes("nama_beer") && r.ids.includes("highball")); assert.ok(r.ids.length <= 20); });
test("candidates: レモンサレー（ASR の聞き間違い）→ レモンサワー（曖昧一致）", () => { assert.ok(c("レモンサレー").ids.includes("lemon_sour")); const r = c("レモンサマー2つ"); assert.ok(r.ids.includes("lemon_sour")); assert.equal(r.reason["lemon_sour"], "fuzzy"); });
test("candidates: あとレモン → レモンサワー（前半だけ）", () => assert.ok(c("あとレモン。").ids.includes("lemon_sour")));
test("candidates: 砂肝 → 砂ずり", () => assert.ok(c("砂肝 2つ えっと").ids.includes("sunazuri")));
test("candidates: フィラーだけ → カートだけ（カート無しなら none だけにならないよう最小限）", () => {
  const r = c("えーと", [["nama_beer", 2]]); assert.deepEqual(r.ids, ["nama_beer"]); assert.equal(r.mode, "cart-only");
  assert.equal(c("個。", [["highball", 1]]).mode, "cart-only"); assert.equal(c("2つか。", [["highball", 1]]).mode, "cart-only");
  assert.ok(c("えーと").ids.length >= 1 && c("えーと").ids.length <= 3);
});
test("candidates: 内容があるのに何も一致しない → 全メニュー", () => { const r = c("ぱぴぷぺぽぴょ"); assert.equal(r.mode, "full"); assert.equal(r.ids.length, MENU.length); });
test("candidates: カートの品目は必ず含む。たれ/塩の兄弟を足す", () => {
  const r = c("つくねのたれを1個", [["sunazuri", 2]]); assert.ok(r.ids.includes("sunazuri") && r.ids.includes("tsukune_tare") && r.ids.includes("tsukune_shio"));
});
test("candidates: 上限（カート込みで 20 程度）", () => assert.ok(c("生ビールとハイボールとレモンサワーと枝豆と唐揚げとポテトとつくねとももと砂肝とチュロとアイスとサラダとチーズとうどんと餅と日本酒").ids.length <= 26));
test("normK: ひらがな/カタカナ・長音・小書き・全角数字・括弧", () => {
  assert.equal(normK("レモンサワー"), normK("れもんさわ")); assert.equal(normK("ジョッキ"), normK("じよつき")); assert.equal(normK("２つ"), "2つ"); assert.equal(normK("もも貴族焼（たれ）"), "もも貴族焼");
});
