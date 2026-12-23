#!/bin/bash
# Backup do Postgres. "agora": um backup e sai. "agendado": um por dia, em BACKUP_HORA_UTC.
set -euo pipefail

PASTA="${BACKUP_PASTA:-/backups}"
umask 077

fazer_backup() {
  local final parcial
  final="$PASTA/flow-$(date -u +%Y%m%dT%H%M%SZ).dump"
  parcial="$final.parcial"

  # Só ganha o nome final depois de completo e legível. Sem `set -e` aqui (a função é
  # chamada dentro de `if`), por isso cada passo é conferido.
  if pg_dump --format=custom --file="$parcial" \
    && pg_restore --list "$parcial" >/dev/null \
    && mv "$parcial" "$final"; then
    echo "[backup] pronto: $final ($(du -h "$final" | cut -f1))"
  else
    rm -f "$parcial"
    echo '[backup] FALHOU: nenhum arquivo foi gravado e os antigos foram mantidos' >&2
    return 1
  fi

  # Os antigos só saem depois de um backup novo dar certo.
  find "$PASTA" -maxdepth 1 -name 'flow-*.dump' -mtime "+${BACKUP_DIAS:-14}" -print -delete
}

case "${1:-agora}" in
  agora)
    fazer_backup
    ;;
  agendado)
    # VM que ficou desligada na hora marcada: compensa ao subir.
    if ! find "$PASTA" -maxdepth 1 -name 'flow-*.dump' -mmin -1440 | grep -q .; then
      fazer_backup || true
    fi

    while true; do
      agora=$(date -u +%s)
      proximo=$(date -u -d "today ${BACKUP_HORA_UTC:-06}:00" +%s)
      [ "$proximo" -gt "$agora" ] || proximo=$((proximo + 86400))
      sleep "$((proximo - agora))"

      for tentativa in 1 2 3; do
        if fazer_backup; then
          break
        fi

        echo "[backup] tentativa $tentativa falhou" >&2
        sleep 300
      done
    done
    ;;
  *)
    echo 'Uso: backup.sh agora|agendado' >&2
    exit 2
    ;;
esac
