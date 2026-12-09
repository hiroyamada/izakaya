#!/usr/bin/env bash
# APIキーを画面に表示せずに .env へ書き込む
set -euo pipefail
cd "$(dirname "$0")/.."

echo "接続先を選んでください: 1) OpenRouter  2) TypeSafe 直接"
read -r choice
if [ "$choice" = "1" ]; then
  base="https://openrouter.ai/api"
else
  base=""
fi

printf "APIキーを貼り付けて Enter（画面には表示されません）: "
read -rs key
echo
if [ -z "$key" ]; then echo "キーが空です。中止しました。"; exit 1; fi

umask 077
cat > .env <<EOF
TYPESAFE_BASE_URL=$base
TYPESAFE_API_KEY=$key
JEV_MODEL=jev-latest
EOF
chmod 600 .env
echo ".env に保存しました（接続先: ${base:-TypeSafe 直接}）。このタブは閉じて大丈夫です。"
