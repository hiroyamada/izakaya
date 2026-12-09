// 全評価をまとめて1回: cart（投機・早期確定なし = セグメントごとに Jev 1リクエスト）
//   dev: seg a / b / c、holdout: seg a / c、data/session_cases.json の実 Jev リプレイ。
// 結果は logs/eval/<timestamp>.json に保存し、直前のファイルがあれば比較を出す。予算上限を超えそうなら止める。
//   node_modules/.bin/tsx scripts/eval-all.ts [--cap 0.15]
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cap = Number(process.argv.includes("--cap") ? process.argv[process.argv.indexOf("--cap") + 1] : 0.15);
const TSX = "node_modules/.bin/tsx";
const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const only = arg("--only")?.split(",").map((x) => x.trim()); // 例: --only "dev (c) 手動,holdout (c),session_cases"
const scale = Number(arg("--scale") ?? 1); // 見積の倍率（メニューが大きいとトークンが増える）
const menuFile = process.env.MENU_FILE ?? "data/menu_full.json";
const tmp = mkdtempSync(join(tmpdir(), "eval-all-"));
interface Res { n: number; ok: number; ghostsPerUtt?: number; ghostItemsPerUtt?: number; finalExtraPerUtt?: number; midMismatchPerUtt?: number; tokensPerReq?: number; latP50?: number; latP90?: number; candidateMisses?: { id: string; item: string }[]; ghostItemCases?: { id: string; item: string; text: string }[]; requests: number; cost: number; live: number; failures: any[] }
const steps: { name: string; args: string[]; est: number }[] = [
  { name: "dev (a) 句読点", args: ["src/eval-cart.ts", "--split", "dev", "--seg", "a"], est: 0.03 },
  { name: "dev (b) 全体1つ", args: ["src/eval-cart.ts", "--split", "dev", "--seg", "b"], est: 0.015 },
  { name: "dev (c) 手動", args: ["src/eval-cart.ts", "--split", "dev", "--seg", "c"], est: 0.025 },
  { name: "holdout (a)", args: ["src/eval-cart.ts", "--split", "holdout", "--seg", "a"], est: 0.03 },
  { name: "holdout (c)", args: ["src/eval-cart.ts", "--split", "holdout", "--seg", "c"], est: 0.025 },
  { name: "session_cases", args: ["scripts/replay-session.ts"], est: 0.015 },
];
const results: Record<string, Res | { skipped: string }> = {};
let spent = 0;
steps.forEach((st, i) => {
  st.est *= scale;
  if (only && !only.includes(st.name)) return;
  if (spent + st.est > cap) { results[st.name] = { skipped: `予算上限 $${cap} を超える見込み（使用済 $${spent.toFixed(4)} + 見積 $${st.est}）` }; console.log(`SKIP ${st.name}: ${(results[st.name] as any).skipped}`); return; }
  const out = join(tmp, `r${i}.json`);
  const extra = st.args[0] === "src/eval-cart.ts" ? ["--no-spec", "--no-early", "--concurrency", "4"] : [];
  const r = spawnSync(TSX, [...st.args, ...extra, "--json", out], { encoding: "utf8", env: process.env, timeout: 600_000 });
  if (r.status !== 0) { results[st.name] = { skipped: "実行失敗: " + (r.stderr || r.stdout).slice(-200) }; console.log(`FAIL ${st.name}`); return; }
  const j = JSON.parse(readFileSync(out, "utf8")) as Res; results[st.name] = j; spent += j.live;
  console.log(`done ${st.name}: ${j.ok}/${j.n}  (live $${j.live.toFixed(4)}, 累計 $${spent.toFixed(4)})`);
});

const dir = "logs/eval"; mkdirSync(dir, { recursive: true });
const prev = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().at(-1);
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const file = `${dir}/${stamp}.json`;
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), cap, menuFile, spentLive: spent, results }, null, 1));

const pc = (r: Res) => `${((r.ok / r.n) * 100).toFixed(1)}% (${r.ok}/${r.n})`;
console.log("\n| 評価 | 完全一致 | ghostItems | finalExtra | midMismatch(旧ghost) | req | tok/req | p50/p90 ms | cost(est) | live |\n|---|---|---|---|---|---|---|---|---|---|");
for (const [name, r] of Object.entries(results)) {
  if ("skipped" in r) { console.log(`| ${name} | ${r.skipped} |||||`); continue; }
  console.log(`| ${name} | ${pc(r)} | ${r.ghostItemsPerUtt != null ? r.ghostItemsPerUtt.toFixed(2) : "-"} | ${r.finalExtraPerUtt != null ? r.finalExtraPerUtt.toFixed(2) : "-"} | ${r.midMismatchPerUtt != null ? r.midMismatchPerUtt.toFixed(2) : "-"} | ${r.requests} | ${r.tokensPerReq != null ? Math.round(r.tokensPerReq) : "-"} | ${r.latP50 != null ? Math.round(r.latP50) + "/" + Math.round(r.latP90 ?? 0) : "-"} | $${r.cost.toFixed(4)} | $${r.live.toFixed(4)} |`);
}
console.log(`実支出(キャッシュ外) 合計 $${spent.toFixed(4)} / 上限 $${cap}`);
if (prev) {
  const old = JSON.parse(readFileSync(`${dir}/${prev}`, "utf8")).results as typeof results;
  console.log(`\n前回 (${prev}) との比較:`);
  for (const [name, r] of Object.entries(results)) { const o = old[name]; if ("skipped" in r || !o || "skipped" in o) continue; console.log(`  ${name}: ${pc(o)} → ${pc(r)}`); }
} else console.log("\n（前回ファイルなし。基線: dev(a) 78.8–80% / dev(c) 90%(36/40)→塩ルール後 87.5% / holdout 50%）");
console.log("\nghostItems（発話に言及のない品目が出たケース）:");
for (const [name, r] of Object.entries(results)) if (!("skipped" in r)) for (const g of r.ghostItemCases ?? []) console.log(`- ${name} ${g.id}: ${g.item} (「${g.text}」)`);
console.log("\n候補ミス（期待品目が選択肢に無かったケース）:");
for (const [name, r] of Object.entries(results)) if (!("skipped" in r)) for (const g of r.candidateMisses ?? []) console.log(`- ${name} ${g.id}: ${g.item}`);
console.log("\n失敗ケース（期待 vs 実際）:");
for (const [name, r] of Object.entries(results)) {
  if ("skipped" in r || !r.failures.length) continue;
  console.log(`## ${name}`);
  for (const f of r.failures) console.log(`- ${f.id}${f.utterance ? " 「" + f.utterance + "」" : ""}: ${f.wrong ? f.wrong.join("; ") : `expected ${JSON.stringify(f.expected)} got ${JSON.stringify(f.got)}`}`);
}
console.log("\nsaved:", file);
