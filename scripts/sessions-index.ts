// logs/sessions/*.json を1行ずつ要約する（定期レビュー用）。
//   node_modules/.bin/tsx scripts/sessions-index.ts [dir]
import { readdirSync, readFileSync } from "node:fs";
import { MENU } from "../src/menu.ts";

const dir = process.argv[2] ?? "logs/sessions";
const name = (id: string) => MENU.find((m) => m.id === id)?.name ?? id;
const pct = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!; };
const f = (x: number) => (Number.isFinite(x) ? String(Math.round(x)) : "-");

let files: string[] = [];
try { files = readdirSync(dir).filter((x) => x.endsWith(".json")).sort(); } catch { console.log(`(${dir} がありません)`); }
for (const file of files) {
  const s = JSON.parse(readFileSync(`${dir}/${file}`, "utf8"));
  const log: any[] = s.log ?? [];
  const commits = log.filter((x) => x.kind === "commit");
  const finals = log.filter((x) => x.kind === "final");
  const rollbacks = commits.filter((x) => x.rollback).length;
  const f2c = commits.filter((x) => !x.early && !x.rollback && typeof x.finalToCommitMs === "number").map((x) => x.finalToCommitMs as number);
  const lat = log.filter((x) => x.kind === "answer" && typeof x.latencyMs === "number").map((x) => x.latencyMs as number);
  const cart = (s.cart ?? []).map(([id, q]: [string, number]) => `${name(id)}${q}`).join(",") || "(空)";
  console.log([
    (s.savedAt ?? file).replace("T", " ").slice(0, 19), s.reason ?? "?", s.asr ?? "?", `seg=${finals.length || commits.length}`, `cart=${cart}`, `note=${s.note ? JSON.stringify(s.note) : "-"}`,
    `rollback=${rollbacks}`, `final→commit中央値=${f(pct(f2c, 50))}ms`, `jev p50/p90=${f(pct(lat, 50))}/${f(pct(lat, 90))}ms`,
  ].join(" | "));
}
