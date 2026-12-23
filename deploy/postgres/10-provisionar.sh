#!/bin/bash
# Roda na criação do volume (docker-entrypoint-initdb.d) e por scripts/provisionar-banco.sh.
# Uso: 10-provisionar.sh [banco]
set -euo pipefail

for nome in DB_OWNER_PASSWORD APP_TENANT_PASSWORD; do
  senha="${!nome:-}"

  # A senha da migration 0004 (ci_local_dev_only_change_me) é pública e também cai aqui.
  if [[ ! "$senha" =~ ^[A-Za-z0-9]{24,}$ ]]; then
    echo "provisionar: $nome precisa ter 24+ caracteres, só letras e números." >&2
    exit 1
  fi
done

# As senhas são lidas do ambiente dentro do SQL (\getenv), nunca pela linha de comando.
psql --no-psqlrc --username "${POSTGRES_USER:-postgres}" \
  --dbname "${1:-${POSTGRES_DB:-flowcrm}}" \
  --file "${PROVISIONAR_SQL:-/provisionar/provisionar.sql}"
