#!/usr/bin/env bash
# Roda um script Node local dentro do container do hero-sures (Railway), com o ambiente dele
# (PORT, INTERNAL_TOKEN...) e sem expor segredo nenhum aqui. O script vai em base64 pela linha de
# comando do ssh. No Windows o npx passa pelo cmd.exe, que corta a linha em ~8 KB ("Linha de
# comando muito longa"): acima de ~6 KB de base64 o script sobe em pedaços, um ssh (~3 s) por
# pedaço.
#
#   .claude/skills/otimizar-sure-bot/scripts/no-railway.sh <script.js> [VAR=valor ...]
#   .claude/skills/otimizar-sure-bot/scripts/no-railway.sh .claude/skills/otimizar-sure-bot/scripts/perf.js SECS=90
set -euo pipefail
script="${1:?uso: no-railway.sh <script.js> [VAR=valor ...]}"
shift
b64=$(base64 -w0 "$script")
envs="$*"
CHUNK=6000
ssh_() { npx railway ssh --service hero-sures -- sh -c "$1" 2>&1 | grep -v 'Using SSH key'; }
run="node --no-warnings /tmp/no-railway.js"
if [ ${#b64} -le $CHUNK ]; then
  ssh_ "echo $b64 | base64 -d > /tmp/no-railway.js && $envs $run"
  exit
fi
ssh_ ": > /tmp/no-railway.b64" || true
for ((i = 0; i < ${#b64}; i += CHUNK)); do
  ssh_ "printf %s '${b64:i:CHUNK}' >> /tmp/no-railway.b64" || true
done
ssh_ "test \$(wc -c < /tmp/no-railway.b64) -eq ${#b64} || { echo 'upload incompleto, rode de novo'; exit 1; }; base64 -d /tmp/no-railway.b64 > /tmp/no-railway.js && rm -f /tmp/no-railway.b64 && $envs $run"
