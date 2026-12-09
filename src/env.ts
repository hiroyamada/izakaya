import { existsSync } from "node:fs";
/** .env をカレントから読む（Node 組み込み）。無ければ何もしない。 */
export function loadDotenv(path = ".env") {
  if (existsSync(path)) process.loadEnvFile(path);
}
