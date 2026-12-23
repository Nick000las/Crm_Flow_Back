#!/bin/sh
# Reaplica papéis e senhas do .env.infra num banco que já existe (ex.: troca de senha).
# Depois, recrie API e workers: deploy/scripts/compose.sh up -d api web, e então up -d
set -eu
compose="$(cd "$(dirname "$0")" && pwd)/compose.sh"

# Recria o Postgres se as senhas do .env.infra mudaram; os dados ficam no volume.
"$compose" up -d --wait postgres
"$compose" exec -T postgres bash /docker-entrypoint-initdb.d/10-provisionar.sh flowcrm
