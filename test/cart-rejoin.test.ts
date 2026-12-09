import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CartEngine, type CartAnswers } from "../public/cart.js";
import { CONFIG } from "../src/config.ts";
import { MENU } from "../src/menu.ts";
import { sonioxTerms, spokenName } from "../src/soniox.ts";

const no = { item: "none", p: 0.9, qty: "none", qp: 0.9 };
const nofix = { kind: "none", kp: 0.9, target: "none", tp: 0.9, qty: "none", qp: 0.9, to: "none", top: 0.9 };
const N = (item: string, qty = "none") => ({ item, p: 0.95, qty, qp: 0.95 });
const A = (o: Partial<CartAnswers>): CartAnswers => ({ new1: no, new2: no, new3: no, fix: nofix, ...o });
const aliases = new Map(MENU.map((m) => [m.id, [m.name, ...m.aliases]]));

/** 台本どおりの Jev 風の回答でセグメントを順に流す（ネットワークなし） */
function run(segs: string[], script: Record<string, CartAnswers>, withAliases = true) {
  const sent: any[] = [];
  const eng = new CartEngine({ ...CONFIG }, (r: any) => sent.push(r));
  eng.speculate = false; eng.earlyOn = false;
  if (withAliases) eng.aliases = aliases;
  let now = 0;
  for (const s of segs) { eng.addSegment(s, now += 100); while (sent.length) { const r = sent.shift(); eng.onResponse(r.id, script[r.text] ?? A({}), now += 100); } }
  return Object.fromEntries(eng.cart);
}

test("rejoin: 「あとレモン」|「サワー」 → レモンサワー 1（断片を新規にしない）", () => {
  const script = { "あとレモン": A({ new1: N("lemon_sour") }), "サワー": A({ new1: N("lemon_sour") }) };
  assert.deepEqual(run(["あとレモン", "サワー"], script), { lemon_sour: 1 });
  assert.deepEqual(run(["あとレモン", "サワー"], script, false), { lemon_sour: 2 }); // 安全網なしだと二重計上（これを防ぐ）
});

test("rejoin: 「レモンサワー1つ」|「サワー」 → 1 のまま", () => {
  const script = { "レモンサワー1つ": A({ new1: N("lemon_sour", "1") }), "サワー": A({ new1: N("lemon_sour") }) };
  assert.deepEqual(run(["レモンサワー1つ", "サワー"], script), { lemon_sour: 1 });
});

test("rejoin: 本当の追加注文は影響を受けない（名前が丸ごとある / 個数明示）", () => {
  const s1 = { "レモンサワー1つ": A({ new1: N("lemon_sour", "1") }), "レモンサワー": A({ new1: N("lemon_sour") }) };
  assert.deepEqual(run(["レモンサワー1つ", "レモンサワー"], s1), { lemon_sour: 2 });
  const s2 = { "あとレモン": A({ new1: N("lemon_sour") }), "サワー2つ": A({ new1: N("lemon_sour", "2") }) };
  assert.deepEqual(run(["あとレモン", "サワー2つ"], s2), { lemon_sour: 3 });
});

const sess = JSON.parse(readFileSync(new URL("../data/session_cases.json", import.meta.url), "utf8"));
const jevLike: Record<string, CartAnswers> = {
  "えっと、生2つと": A({ new1: N("nama_beer", "2") }),
  "えーと、ハイボールを1個と、": A({ new1: N("highball", "1") }),
  "えっと、ポテトフライ2つ、軟骨1。": A({ new1: N("potato_fry", "2"), new2: N("yagen_nankotsu", "1") }),
  "あとレモン。": A({ new1: N("lemon_sour") }),
  "サワー。": A({ new1: N("lemon_sour") }),
  "も2個。": A({ fix: { ...nofix, kind: "qty", target: "lemon_sour", qty: "2" } }),
  "ハイボール、ごめんなさい、キャンセルで生にしてください。": A({ fix: { ...nofix, kind: "swap", target: "highball", to: "nama_beer" } }),
};
for (const [name, c] of Object.entries<any>(sess).filter(([k]) => k.startsWith("soniox_"))) {
  test(`session: ${name}`, () => assert.deepEqual(run(c.segments, jevLike), c.expected));
}

test("terms: 括弧なし・ハイ/生一つなし・重複なし", () => {
  const t = sonioxTerms();
  assert.ok(!t.some((x) => /[（()）]/.test(x)) && !t.includes("ハイ") && !t.includes("生一つ") && new Set(t).size === t.length);
  assert.ok(t.includes("もも貴族焼 たれ"));
  assert.equal(spokenName("砂ずり（砂肝）", ["砂肝"]), "砂ずり"); assert.equal(spokenName("生ビール"), "生ビール");
  assert.ok(!MENU.some((m) => m.aliases.includes("ハイ") || m.aliases.includes("生一つ")));
});

// ---- 仮表示のヒステリシス ----
function specEng() { const e = new CartEngine({ ...CONFIG }, () => {}); e.speculate = false; e.earlyOn = false; return e; }
const answer = (e: CartEngine, text: string, ans: CartAnswers) => { e.sendSpec(text, 0); const id = (e as any).specs.at(-1).id; e.onResponse(id, ans, 0); return e.provisional ? Object.fromEntries(e.provisional) : null; };
const P = (item: string, p: number, qty = "none", qp = 0.9) => ({ item, p, qty, qp });

test("provisional: 「生」→「生一」→「生一つと」でちらつかない", () => {
  const e = specEng();
  assert.deepEqual(answer(e, "生", A({ new1: P("nama_beer", 0.93) })), { nama_beer: 1 });
  assert.deepEqual(answer(e, "生一", A({ new1: P("nama_beer", 0.61) })), { nama_beer: 1 }); // 閾値未満でも消さない
  assert.deepEqual(answer(e, "生一つと", A({ new1: P("nama_beer", 0.92, "1") })), { nama_beer: 1 });
});

test("provisional: 個数は低確信/なしでは下げない、言い切りなら下げる。遅れた prefix の答えは無視", () => {
  const e = specEng();
  assert.deepEqual(answer(e, "生2つ", A({ new1: P("nama_beer", 0.9, "2") })), { nama_beer: 2 });
  assert.deepEqual(answer(e, "生2つと", A({ new1: P("nama_beer", 0.9, "none") })), { nama_beer: 2 });
  assert.deepEqual(answer(e, "生2つと", A({ new1: P("nama_beer", 0.9, "1", 0.55) })), { nama_beer: 2 });
  assert.deepEqual(answer(e, "生", A({ new1: P("nama_beer", 0.3) })), { nama_beer: 2 }); // 長い文の答え済み → prefix は無視
  assert.deepEqual(answer(e, "生1つ", A({ new1: P("nama_beer", 0.9, "1", 0.95) })), { nama_beer: 1 }); // 言い切りの訂正
});

test("provisional: 本当の取り消し「唐揚げ…いややっぱなし」は消える", () => {
  const e = specEng();
  assert.deepEqual(answer(e, "唐揚げ", A({ new1: P("tori_karaage", 0.9) })), { tori_karaage: 1 });
  assert.deepEqual(answer(e, "唐揚げいややっぱなし", A({ new1: P("tori_karaage", 0.9), fix: { ...nofix, kind: "cancel", target: "tori_karaage" } })), {});
  const e2 = specEng();
  answer(e2, "唐揚げ", A({ new1: P("tori_karaage", 0.9) }));
  assert.deepEqual(answer(e2, "唐揚げやっぱなし", A({ new1: P("none", 0.95) })), {}); // 別の答えが言い切りで「無い」
  const e3 = specEng();
  answer(e3, "唐揚げ", A({ new1: P("tori_karaage", 0.9) }));
  assert.deepEqual(answer(e3, "唐揚げや", A({ new1: P("tori_karaage", 0.3) })), {}); // 自分の P が HIDE 未満
});

// ---- ライブ run の回帰（swap 個数の漏れ / 早期確定の言いかけ） ----
import { earlySafe } from "../public/cart.js";
const TT = { item: 0.7, qty: 0.6, kind: 0.5, target: 0.5, fixqty: 0.5, to: 0.6 };
const swapA = (target: string, to: string, qty: string, qp: number): CartAnswers => A({ fix: { ...nofix, kind: "swap", target, to, qty, qp } });
const liveSegs = ["生一つ レモンサワー 2つ ハイボール2つ", "つくねのたれを1個と塩を1個", "砂肝 2つ えっと", "つくねのたれは砂肝 に変更してもらって", "ハイボールを全部 生ビールに変更してください"];
const liveScript: Record<string, CartAnswers> = {
  [liveSegs[0]!]: A({ new1: N("nama_beer", "1"), new2: N("lemon_sour", "2"), new3: N("highball", "2") }),
  [liveSegs[1]!]: A({ new1: N("tsukune_tare", "1"), new2: N("tsukune_shio", "1") }),
  [liveSegs[2]!]: A({ new1: N("sunazuri", "2") }),
  [liveSegs[3]!]: swapA("tsukune_tare", "sunazuri", "2", 0.55), // 文脈の「2」が低確信で漏れる
  [liveSegs[4]!]: swapA("highball", "nama_beer", "2", 0.33), // 「全部」: 個数なし
};
test("live: つくね→砂肝は 1 だけ、ハイボール全部→生は 2 全部（生3 レモン2 つくね塩1 砂肝3）", () => {
  assert.deepEqual(run(liveSegs, liveScript), { nama_beer: 3, lemon_sour: 2, tsukune_shio: 1, sunazuri: 3 });
});
test("swap/cancel: 対象の現在数を超えて動かさない", async () => {
  const { applyCart } = await import("../public/cart.js");
  const c = (o: Record<string, number>) => new Map(Object.entries(o));
  const r = applyCart(c({ a: 1, b: 2 }), A({ fix: { ...nofix, kind: "swap", target: "a", to: "b", qty: "2", qp: 0.9 } }), TT);
  assert.deepEqual([...r.cart].sort(), [["b", 3]]); // 2 > 1 なので全数(1)
  assert.deepEqual([...applyCart(c({ k: 1 }), A({ fix: { ...nofix, kind: "cancel", target: "k", qty: "3", qp: 0.9 } }), TT).cart], []);
  assert.deepEqual([...applyCart(c({}), swapA("a", "b", "none", 0.9), TT).cart], []); // 対象が無ければ何も動かない
});
test("early: 言いかけ（0.3〜しきい値）の品目があれば早期確定しない", () => {
  assert.equal(earlySafe(A({ new1: N("tsukune_tare", "1"), new2: { item: "tsukune_shio", p: 0.52, qty: "none", qp: 0.9 } }), TT), false);
  assert.equal(earlySafe(A({ new1: N("tsukune_tare", "1"), new2: N("tsukune_shio", "1") }), TT), true);
});
test("early: 実際の早期確定でも 塩 が言いかけなら待つ。接続語/品目名止まりも待つ", () => {
  const mk = () => { const sent: any[] = []; const e = new CartEngine({ ...CONFIG }, (r: any) => sent.push(r)); e.aliases = aliases; e.earlyOn = true; return { e, sent }; };
  const drive = (text: string, ans: CartAnswers) => {
    const { e, sent } = mk();
    e.onInterim(text, 0); e.tick(1000);
    const r = sent.at(-1); e.onResponse(r.id, ans, 1010); e.tick(1500);
    return e.events.length;
  };
  const tx = "つくねのたれを1個と塩を1個";
  assert.equal(drive("つくねのたれを1個と塩", A({ new1: N("tsukune_tare", "1"), new2: { item: "tsukune_shio", p: 0.52, qty: "none", qp: 0.9 } })), 0);
  assert.equal(drive(tx, A({ new1: N("tsukune_tare", "1"), new2: N("tsukune_shio", "1") })), 1); // 対照: 言い切りなら早期確定
  assert.equal(drive("唐揚げ2つと", A({ new1: N("tori_karaage", "2") })), 0); // 接続語止まり
  assert.equal(drive("唐揚げ2つと生", A({ new1: N("tori_karaage", "2"), new2: N("nama_beer", "1") })), 0); // 品目名止まり（個数がまだ）
});

// ---- 訂正の合図 + 味だけ → 置換（安全網） ----
const cueSegs = ["生1つ、レモンサワー2つ", "ハイボール1個", "ポテトフライ2つ", "つくね1個", "塩に変更で", "軟骨", "ももの塩", "やっぱたれで"];
const cueScript: Record<string, CartAnswers> = {
  [cueSegs[0]!]: A({ new1: N("nama_beer", "1"), new2: N("lemon_sour", "2") }),
  [cueSegs[1]!]: A({ new1: N("highball", "1") }),
  [cueSegs[2]!]: A({ new1: N("potato_fry", "2") }),
  [cueSegs[3]!]: A({ new1: N("tsukune_tare", "1") }),
  [cueSegs[4]!]: swapA("tsukune_tare", "tsukune_shio", "none", 0.9),
  [cueSegs[5]!]: A({ new1: N("yagen_nankotsu") }),
  [cueSegs[6]!]: A({ new1: N("momo_kizoku_shio") }),
  [cueSegs[7]!]: A({ new1: { item: "momo_kizoku_tare", p: 0.76, qty: "none", qp: 0.9 } }), // fix=none（実 run の答え）
};
test("cue: 「ももの塩」→「やっぱたれで」は もも塩→もも(たれ) の置換（追加ではない）", () => {
  assert.deepEqual(run(cueSegs, cueScript), { nama_beer: 1, lemon_sour: 2, highball: 1, potato_fry: 2, tsukune_shio: 1, yagen_nankotsu: 1, momo_kizoku_tare: 1 });
});
test("cue: 合図が無ければ別味は追加のまま（つくねのたれを1個と塩を1個 / 塩も）", () => {
  const s = { "つくねのたれを1個と塩を1個": A({ new1: N("tsukune_tare", "1"), new2: N("tsukune_shio", "1") }) };
  assert.deepEqual(run(["つくねのたれを1個と塩を1個"], s), { tsukune_tare: 1, tsukune_shio: 1 });
  const s2 = { "つくねたれ": A({ new1: N("tsukune_tare", "1") }), "塩も": A({ new1: N("tsukune_shio") }), "塩を1個": A({ new1: N("tsukune_shio", "1") }) };
  assert.deepEqual(run(["つくねたれ", "塩も"], s2), { tsukune_tare: 1, tsukune_shio: 1 });
  const s3 = { "つくねたれ": A({ new1: N("tsukune_tare", "1") }), "やっぱ塩を1個": A({ new1: N("tsukune_shio", "1") }) };
  assert.deepEqual(run(["つくねたれ", "やっぱ塩を1個"], s3), { tsukune_tare: 1, tsukune_shio: 1 }); // 個数が明示なら追加
});
test("cue: 実 run の答え（swap だが target=替え先, tp 低）も もも塩→もも(たれ) にする", () => {
  const sc = { ...cueScript, [cueSegs[7]!]: A({ fix: { ...nofix, kind: "swap", kp: 0.99, target: "momo_kizoku_tare", tp: 0.46, to: "momo_kizoku_tare", top: 0.75 } }) };
  assert.deepEqual(run(cueSegs, sc), { nama_beer: 1, lemon_sour: 2, highball: 1, potato_fry: 2, tsukune_shio: 1, yagen_nankotsu: 1, momo_kizoku_tare: 1 });
});

// ---- 復唱は no-op / 注文確定の合図 ----
import { isOrderDone, isOnlyDone } from "../public/cart.js";
const hb2 = (extra: Record<string, CartAnswers> = {}) => ({ "ハイボール2つ": A({ new1: N("highball", "2") }), "ハイボール追加で2つ": A({ new1: N("highball", "2") }), "ハイボールもう1つ": A({ new1: N("highball", "1") }), "あとハイボール2つ": A({ new1: N("highball", "2") }), ...extra });
test("restate: 復唱は 2 のまま、追加/もう は足す、「あと」は合図ではない", () => {
  assert.deepEqual(run(["ハイボール2つ", "ハイボール2つ"], hb2()), { highball: 2 });
  assert.deepEqual(run(["ハイボール2つ", "ハイボール追加で2つ"], hb2()), { highball: 4 });
  assert.deepEqual(run(["ハイボール2つ", "ハイボールもう1つ"], hb2()), { highball: 3 });
  assert.deepEqual(run(["ハイボール2つ", "あとハイボール2つ"], hb2()), { highball: 2 });
});
const s4 = ["えー、生1つと、ハイボール。", "2つか。", "レモンサワー。", "唐揚げ1個。", "軟骨。", "軟骨やめて、やっぱ唐揚げに変更で。", "ハイボール2つ。", "一旦それで。"];
test("session: restate_session4（ハイボール2つの復唱で 4 にならない）", () => {
  const sc: Record<string, CartAnswers> = {
    [s4[0]!]: A({ new1: N("nama_beer", "1"), new2: N("highball") }),
    [s4[1]!]: A({ fix: { ...nofix, kind: "qty", target: "highball", qty: "2" } }),
    [s4[2]!]: A({ new1: N("lemon_sour") }), [s4[3]!]: A({ new1: N("tori_karaage", "1") }), [s4[4]!]: A({ new1: N("yagen_nankotsu") }),
    [s4[5]!]: swapA("yagen_nankotsu", "tori_karaage", "none", 0.9),
    [s4[6]!]: A({ new1: N("highball", "2") }),
  };
  assert.deepEqual(run(s4, sc), { nama_beer: 1, highball: 2, lemon_sour: 1, tori_karaage: 2 });
  assert.deepEqual(JSON.parse(readFileSync(new URL("../data/session_cases.json", import.meta.url), "utf8")).restate_session4.expected, { nama_beer: 1, highball: 2, lemon_sour: 1, tori_karaage: 2 });
});
test("done: 合図の検出（正）", () => {
  for (const t of ["以上で", "以上です。", "以上でお願いします", "以上で、お願いします", "一旦それで。", "いったんそれで", "とりあえずそれで", "それでお願いします", "えっと、以上で", "ハイボール2つ、以上で", "一旦それでお願いします"]) assert.equal(isOrderDone(t), true, t);
});
test("done: 合図の検出（負: 語の途中の「以上」・合図でない文）", () => {
  for (const t of ["以上", "3個以上で", "2つ以上お願いします", "以上のものを", "ハイボール以上です", "それで生2つ", "お願いします", "とりあえず生", "一旦ハイボール", "あとハイボール2つ", "これでいいですか", ""]) assert.equal(isOrderDone(t), false, t);
  assert.equal(isOnlyDone("一旦それで。"), true); assert.equal(isOnlyDone("ハイボール2つ、以上で"), false);
});
test("done: 同じ発話の注文を先に適用してから onDone。合図だけの発話は Jev を呼ばない", () => {
  const sent: any[] = []; const e = new CartEngine({ ...CONFIG }, (r: any) => sent.push(r)); e.speculate = false; e.earlyOn = false;
  const seen: any[] = []; e.onDone = (t) => seen.push({ t, cart: Object.fromEntries(e.cart) });
  e.addSegment("ハイボール2つ、以上で", 0); assert.equal(sent.length, 1); e.onResponse(sent.shift().id, A({ new1: N("highball", "2") }), 1);
  assert.deepEqual(seen, [{ t: "ハイボール2つ、以上で", cart: { highball: 2 } }]);
  e.addSegment("一旦それで。", 2); assert.equal(sent.length, 0); assert.equal(seen.length, 2); assert.deepEqual(Object.fromEntries(e.cart), { highball: 2 });
});

// ---- 仮表示: 取消/置換の対象は一度消えたら戻らない（ハイボールが3回消える回帰） ----
test("provisional: 「ハイボールなしでやっぱレモンサワーをもう1個追加で」で除去は1回だけ", () => {
  const e = specEng(); e.cart = new Map([["nama_beer", 1], ["lemon_sour", 2], ["highball", 1]]);
  const fx = (kind: string, kp: number, target: string, to = "none", top = 0.9) => ({ kind, kp, target, tp: 0.95, qty: "none", qp: 0.9, to, top });
  const seq: [string, CartAnswers][] = [
    ["すみません、ハ", A({ fix: fx("none", 0.99, "highball") })],
    ["すみません、ハイボールな", A({ fix: fx("none", 0.97, "highball") })],
    ["すみません、ハイボールなしで", A({ fix: fx("cancel", 0.98, "highball") })],
    ["すみません、ハイボールなしでやっぱレモン", A({ fix: fx("swap", 0.81, "highball", "lemon_sour", 0.56) })],
    ["すみません、ハイボールなしでやっぱレモンサワ", A({ fix: fx("swap", 0.83, "highball", "lemon_sour", 0.76) })],
    ["すみません、ハイボールなしでやっぱレモンサワーをもう", A({ fix: fx("swap", 0.82, "highball", "lemon_sour", 0.6) })],
    ["すみません、ハイボールなしでやっぱレモンサワーをもう1個", A({ new1: P("lemon_sour", 0.51), fix: fx("swap", 0.7, "highball", "lemon_sour", 0.5) })],
  ];
  const shows: boolean[] = [];
  for (const [t, a] of seq) { const r = answer(e, t, a); shows.push(!!r && "highball" in r); }
  assert.deepEqual(shows, [true, true, false, false, false, false, false]); // 表示→消える の1回だけ
  assert.ok(!("highball" in (Object.fromEntries(e.provisional!))));
});
