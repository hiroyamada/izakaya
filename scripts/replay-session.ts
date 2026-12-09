// data/session_cases.json の Soniox セグメントを実 Jev の cart パイプラインに通す（セグメント単位・投機なし）。
//   node_modules/.bin/tsx scripts/replay-session.ts [--mock]
import { readFileSync, writeFileSync } from "node:fs";
import { CONFIG } from "../src/config.ts";
import { loadDotenv } from "../src/env.ts";
import { envFromProcess } from "../src/jev.ts";
import { estimateCart } from "../src/cart.ts";
import { costUSD } from "../src/estimate.ts";
import { MENU } from "../src/menu.ts";
import { CartEngine } from "../public/cart.js";

loadDotenv();
const env = envFromProcess(process.argv.includes("--mock") ? { mock: true } : {});
const cases = JSON.parse(readFileSync("data/session_cases.json", "utf8")) as Record<string, { segments: string[]; expected: Record<string, number> }>;
let cost = 0, live = 0, requests = 0;
const failures: { id: string; expected: unknown; got: unknown }[] = [];
const jsonPath = process.argv.includes("--json") ? process.argv[process.argv.indexOf("--json") + 1] : null;
for (const [name, c] of Object.entries(cases)) {
  const sent: any[] = [];
  const eng = new CartEngine({ ...CONFIG }, (r: any) => sent.push(r));
  eng.speculate = false; eng.earlyOn = false; eng.aliases = new Map(MENU.map((m) => [m.id, [m.name, ...m.aliases]]));
  for (const s of c.segments) {
    eng.addSegment(s, 0);
    while (sent.length) {
      const r = sent.shift();
      const est = await estimateCart(r.cart, r.processed, r.text, env, { cache: true });
      requests++; cost += costUSD(est.usage); if (!est.cached) live += costUSD(est.usage); if (process.env.DBG) console.log(JSON.stringify(r.text), JSON.stringify(est.ans.fix), est.ans.new1.item); eng.onResponse(r.id, est.ans, 0);
    }
  }
  const got = Object.fromEntries(eng.cart);
  const ok = JSON.stringify(Object.entries(got).sort()) === JSON.stringify(Object.entries(c.expected).sort());
  if (!ok) failures.push({ id: name, expected: c.expected, got });
  console.log(`${ok ? "OK  " : "FAIL"} ${name}: ${JSON.stringify(got)}  expected ${JSON.stringify(c.expected)}`);
}
console.log(`est. $${cost.toFixed(5)}`);
if (jsonPath) writeFileSync(jsonPath, JSON.stringify({ n: Object.keys(cases).length, ok: Object.keys(cases).length - failures.length, requests, cost, live, failures }));
