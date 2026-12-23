#!/bin/bash
# Restaura um backup da pasta BACKUP_DIR. Uso:
#   restaurar-backup.sh --teste flow-AAAAMMDDTHHMMSSZ.dump   confere num banco temporário
#   restaurar-backup.sh --trocar flow-AAAAMMDDTHHMMSSZ.dump  põe o backup no lugar do banco
# O banco atual nunca é apagado: na troca, ele vira flowcrm_antes_<data>.
set -euo pipefail
compose="$(cd "$(dirname "$0")" && pwd)/compose.sh"
modo="${1:-}"
arquivo="${2:-}"

if [[ "$modo" != --teste && "$modo" != --trocar ]] || [[ ! "$arquivo" =~ ^[A-Za-z0-9._-]+$ ]]; then
  sed -n '2,5p' "$0" >&2
  exit 2
fi

no_banco() { "$compose" exec -T postgres "$@"; }
sql() { no_banco psql -X -v ON_ERROR_STOP=1 -U postgres -d "$1" -Atc "$2"; }

carimbo=$(date -u +%Y%m%d%H%M%S)
novo="flowcrm_restauracao_$carimbo"
antigo="flowcrm_antes_$carimbo"

"$compose" up -d --wait postgres
no_banco test -r "/backups/$arquivo" || { echo "Não achei $arquivo na pasta de backups." >&2; exit 1; }

echo "==> Restaurando em $novo"
no_banco createdb -U postgres "$novo"
no_banco bash /docker-entrypoint-initdb.d/10-provisionar.sh "$novo" >/dev/null

# Backup vindo do Neon traz permissões de papéis internos dele, que não existem aqui.
if ! no_banco bash -c '
  set -euo pipefail
  lista=$(mktemp)
  trap "rm -f $lista" EXIT
  pg_restore --list "/backups/$1" | grep -vE "cloud_admin|neon_superuser" >"$lista"
  pg_restore -U postgres -d "$2" --use-list="$lista" --exit-on-error --single-transaction "/backups/$1"
' _ "$arquivo" "$novo"; then
  sql postgres "DROP DATABASE \"$novo\""
  echo 'A restauração falhou; o banco atual não foi tocado.' >&2
  exit 1
fi

sql "$novo" 'ANALYZE' >/dev/null
echo "Migrations no backup: $(sql "$novo" 'SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL')"
echo "Empresas no backup:   $(sql "$novo" 'SELECT count(*) FROM public.tenants')"

if [[ "$modo" == --teste ]]; then
  sql postgres "DROP DATABASE \"$novo\"" >/dev/null
  echo '==> Backup íntegro. O banco temporário foi apagado e nada mudou no sistema.'
  exit 0
fi

echo '==> Parando API e workers e trocando os bancos'
"$compose" stop --timeout 30 web api worker-crm worker-kanban worker-atendimento worker-agenda backup
sql postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('flowcrm', '$novo')" >/dev/null
no_banco psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres --single-transaction \
  -c "ALTER DATABASE flowcrm RENAME TO \"$antigo\"" \
  -c "ALTER DATABASE \"$novo\" RENAME TO flowcrm"

# Migrations mais novas que o backup são aplicadas pelo serviço migrate ao subir.
"$compose" up -d --wait api web
"$compose" up -d
echo "==> Restaurado. O banco anterior ficou em $antigo; apague quando não precisar mais."
