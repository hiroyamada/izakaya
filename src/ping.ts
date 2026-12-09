import { noul } from "@typesafe-ai/sdk";
import { runSystemOne, envFromProcess } from "./jev.ts";
import { loadDotenv } from "./env.ts";

loadDotenv();
const env = envFromProcess();
console.log(env.mock ? "[MOCK]" : `model=${env.model} base=${env.baseURL ?? "https://api.typesafe.ai"}`);
for (let i = 0; i < 3; i++) {
  const r = await runSystemOne("客の発話：「生ビールふたつください」", { q: noul("客は飲み物を注文している") }, env);
  console.log(`#${i + 1} noul=${r.answers.q.noul?.toFixed(3)} latency=${r.latencyMs}ms input_tokens=${r.usage.input_tokens}`);
}
