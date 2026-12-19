#!/usr/bin/env bash
# Traz a cópia da loja de produção (/internal/quotes) para <saída> (.json.gz), sem expor o token.
# Cada pedido segura o event loop do servidor por uns 0,3 s: uso manual, de vez em quando. O ssh às
# vezes corta a saída no meio: o gzip é conferido e, se veio quebrado, tenta mais uma vez.
#
#   .claude/skills/otimizar-sure-bot/scripts/baixar-dump.sh "$TEMP/quotes.json.gz"
set -euo pipefail
out="${1:-quotes.json.gz}"
dir="$(cd "$(dirname "$0")" && pwd)"
raw="$(mktemp)"
trap 'rm -f "$raw"' EXIT
for tentativa in 1 2; do
  "$dir/no-railway.sh" "$dir/dump.js" > "$raw" 2>&1 || true
  grep -m1 '^dump:' "$raw" || true
  tr -d '\r' < "$raw" | sed -n '/^-----BEGIN DUMP-----$/,/^-----END DUMP-----$/p' | sed '1d;$d' | base64 -d > "$out" 2>/dev/null || true
  if gzip -t "$out" 2>/dev/null; then
    ls -la "$out"
    exit 0
  fi
  echo "tentativa $tentativa falhou ($(wc -c < "$raw") bytes): $(head -c 300 "$raw")" >&2
done
exit 1
