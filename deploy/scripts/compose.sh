#!/bin/sh
# docker compose com o arquivo e o ambiente de produção. Ex.: deploy/scripts/compose.sh ps
set -eu
pasta=$(cd "$(dirname "$0")/.." && pwd)

for arquivo in .env.infra .env.app; do
  if [ ! -f "$pasta/$arquivo" ]; then
    echo "Falta $pasta/$arquivo. Rode deploy/scripts/gerar-segredos.sh." >&2
    exit 1
  fi
done

exec docker compose --env-file "$pasta/.env.infra" -f "$pasta/compose.prod.yaml" "$@"
