#!/usr/bin/env bash
# Roda um script Node local dentro do container do hero-sures (Railway), com o ambiente dele
# (PORT, INTERNAL_TOKEN...) e sem expor segredo nenhum aqui. O script vai em base64 pela linha de
# comando do ssh (até ~60 KB funciona).
#
#   .claude/skills/otimizar-sure-bot/scripts/no-railway.sh <script.js> [VAR=valor ...]
#   .claude/skills/otimizar-sure-bot/scripts/no-railway.sh .claude/skills/otimizar-sure-bot/scripts/perf.js SECS=90
set -euo pipefail
script="${1:?uso: no-railway.sh <script.js> [VAR=valor ...]}"
shift
b64=$(base64 -w0 "$script")
envs="$*"
npx railway ssh --service hero-sures -- sh -c "echo $b64 | base64 -d > /tmp/no-railway.js && $envs node --no-warnings /tmp/no-railway.js" 2>&1 | grep -v 'Using SSH key'
