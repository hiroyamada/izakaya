// 仮説検証: 真の操作境界ごとに「その位置で終わる要求が送られ/返り/適用されたか」と、厳密な断片に対する complete の値。
// 使い方: OPS_REPLACE=1 tsx src/diag-boundary.ts <eval-ops --dump の出力.json>   （--probe で厳密断片を Jev に直接問い合わせ）
import { readFileSync } from "node:fs";
import { loadDotenv } from "./env.ts";
import { envFromProcess } from "./jev.ts";
import { estimateOp } from "./ops.ts";
import { wordCount } from "../public/words.js";
import { pct, fmt } from "./eval-common.ts";

loadDotenv();
const dump: { id: string; reqLog: any[] }[] = JSON.parse(readFileSync(process.argv[2], "utf8"));
const probe = process.argv.includes("--probe");
const segs: Record<string, { t: string; op: boolean }[]> = JSON.parse(readFileSync("data/op_segments.json", "utf8"));
const env = envFromProcess(), replace = process.env.OPS_REPLACE === "1";
const JOIN = /[とで、。，,\s]+$/; // 末尾の接続語/句読点（核の終端を求める）

let n = 0, sentAny = 0, sentExact = 0, answered = 0, ge = 0, applied = 0;
const why: Record<string, number> = {};
const lowC: string[] = [];
const probeRows: { frag: string; words: number; core: boolean; complete: number }[] = [];
for (const d of dump) {
  const sg = segs[d.id]; if (!sg) continue;
  let pos = 0;
  for (let i = 0; i < sg.length; i++) {
    const start = pos, f = pos + sg[i].t.length; pos = f;
    if (!sg[i].op) continue;
    n++;
    const full = sg[i].t, core = full.replace(JOIN, "") || full;
    const e = start + core.length;
    const rs = d.reqLog.filter((r) => r.end === e || r.end === f);
    if (rs.length) sentAny++;
    const ex = rs.filter((r) => r.start === start);
    if (ex.length) {
      sentExact++;
      const ans = ex.filter((r) => r.res);
      if (ans.length) {
        answered++;
        const best = Math.max(...ans.map((r) => r.complete ?? 0));
        if (best >= 0.8) { ge++; if (ex.some((r) => r.applied)) applied++; else why["exact fragment ≥0.8 but not applied (stale/blocked)"] = (why["exact fragment ≥0.8 but not applied (stale/blocked)"] ?? 0) + 1; }
        else { why["exact fragment answered, complete<0.8"] = (why["exact fragment answered, complete<0.8"] ?? 0) + 1; lowC.push(`${d.id}「${full}」=${best.toFixed(2)}`); }
      } else why["exact fragment sent but unanswered (timeout/error)"] = (why["exact fragment sent but unanswered (timeout/error)"] ?? 0) + 1;
    } else {
      const startedHere = d.reqLog.some((r) => r.start === start);
      const k = !startedHere ? "never sent: engine's committed position was not at this op's start (cascade)"
        : wordCount(core) < 2 ? "never sent: fragment is 1 word (< OPS_WORD_MIN=2)" : "never sent: other (word granularity)";
      why[k] = (why[k] ?? 0) + 1;
    }
    if (probe) for (const [frag, isCore] of [[core, true], [full, false]] as const) {
      if (!isCore && full === core) continue;
      const r = await estimateOp(frag, env, { replace, cache: true });
      probeRows.push({ frag, words: wordCount(frag), core: isCore, complete: r.complete });
    }
  }
}
console.log(`真の操作境界 ${n} 件`);
console.log(`  その位置で終わる要求が(どの start でも)送られた: ${sentAny}`);
console.log(`  start も一致する「厳密断片」が送られた:        ${sentExact}`);
console.log(`    うち応答あり ${answered} / complete>=0.8 ${ge} / 実際に適用 ${applied}`);
for (const [k, v] of Object.entries(why)) console.log(`  - ${k}: ${v}`);
if (lowC.length) console.log("  低complete例: " + lowC.slice(0, 8).join(" ; "));
if (probe) {
  const cs = (f: (r: (typeof probeRows)[number]) => boolean) => probeRows.filter(f).map((r) => r.complete);
  for (const [name, f] of [["核(接続語なし) 1語", (r: any) => r.core && r.words < 2], ["核(接続語なし) 2語以上", (r: any) => r.core && r.words >= 2], ["接続語つき", (r: any) => !r.core]] as const) {
    const x = cs(f as any);
    console.log(`  [probe] ${name}: n=${x.length} 中央値 ${fmt(pct(x, 50), 2)} / >=0.8 が ${x.filter((v) => v >= 0.8).length} 件 / >=0.5 が ${x.filter((v) => v >= 0.5).length} 件`);
  }
}
