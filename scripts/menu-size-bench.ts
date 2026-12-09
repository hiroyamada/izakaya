// メニュー規模（MENU_FILE）による cart リクエストのトークン数・遅延の比較。キャッシュは使わず実リクエストを N 回送る。
//   MENU_FILE=data/menu.json node_modules/.bin/tsx scripts/menu-size-bench.ts [N=20]
import { loadDotenv } from "../src/env.ts";
import { envFromProcess } from "../src/jev.ts";
import { estimateCart } from "../src/cart.ts";
import { costUSD } from "../src/estimate.ts";
import { MENU } from "../src/menu.ts";
import { pct } from "../src/eval-common.ts";

loadDotenv();
const N = Number(process.argv[2] ?? 20);
const texts = ["生2つ", "唐揚げ1個と枝豆", "ハイボール3つ", "つくねのたれを1個と塩を1個", "ポテトフライ2つ、軟骨1", "レモンサワー", "生ふたつとポテトフライ", "砂肝 2つ えっと", "やっぱりハイボールなしで", "生3つにして", "枝豆2つ", "あとレモンサワー2杯", "唐揚げ3つ", "ハイボール1個", "生ビール4つ", "ポテト1つ", "つくね2本", "ももの塩", "砂肝4本", "レモンサワー1つ"];
const cart: [string, number][] = [["nama_beer", 2]];
const env = envFromProcess();
const toks: number[] = [], lats: number[] = []; let cost = 0;
for (let i = 0; i < N; i++) {
  const est = await estimateCart(cart, "生2つ", texts[i % texts.length]! + (i >= texts.length ? "。" : ""), env, { cache: false });
  toks.push(est.usage.input_tokens); lats.push(est.latencyMs); cost += costUSD(est.usage);
}
console.log(JSON.stringify({ items: MENU.length, n: N, tokensPerReq: Math.round(toks.reduce((a, b) => a + b, 0) / N), latP50: Math.round(pct(lats, 50)), latP90: Math.round(pct(lats, 90)), costTotal: +cost.toFixed(5) }));
