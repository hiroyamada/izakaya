#!/usr/bin/env bash
# Soniox の APIキーを画面に表示せずに .env へ書き込む（既存の行は置き換え）
set -euo pipefail
cd "$(dirname "$0")/.."

printf "Soniox の APIキーを貼り付けて Enter（画面には表示されません）: "
read -rs key
echo
if [ -z "$key" ]; then echo "キーが空です。中止しました。"; exit 1; fi

umask 077
touch .env
tmp=$(mktemp)
grep -v '^SONIOX_API_KEY=' .env > "$tmp" || true
printf 'SONIOX_API_KEY=%s\n' "$key" >> "$tmp"
mv "$tmp" .env
chmod 600 .env
echo ".env に SONIOX_API_KEY を保存しました。このタブは閉じて大丈夫です。"
