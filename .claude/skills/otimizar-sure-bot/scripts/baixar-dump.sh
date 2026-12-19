#!/usr/bin/env bash
# Traz a cópia da loja de produção (/internal/quotes) para <saída> (.json.gz), sem expor o token.
#
#   .claude/skills/otimizar-sure-bot/scripts/baixar-dump.sh "$TEMP/quotes.json.gz"
set -euo pipefail
out="${1:-quotes.json.gz}"
dir="$(cd "$(dirname "$0")" && pwd)"
"$dir/no-railway.sh" "$dir/dump.js" | tr -d '\r' | sed -n '/^-----BEGIN DUMP-----$/,/^-----END DUMP-----$/p' | sed '1d;$d' | base64 -d > "$out"
ls -la "$out"
