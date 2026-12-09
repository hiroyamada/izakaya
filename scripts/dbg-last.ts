import { loadDotenv } from "../src/env.ts";
import { envFromProcess } from "../src/jev.ts";
import { estimateCart } from "../src/cart.ts";
loadDotenv();
for (const t of ["生3つハイボール", "生ふたつと枝豆"]) {
  const est = await estimateCart([], "", t, envFromProcess(), { cache: true });
  const a = est.ans; console.log(t, JSON.stringify([a.new1, a.new2, a.new3]));
}
