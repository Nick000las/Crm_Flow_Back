#!/bin/sh
# Cria deploy/.env.infra e deploy/.env.app a partir dos exemplos, com segredos sorteados.
# Nunca sobrescreve. Uso: gerar-segredos.sh crm.seudominio.com.br
set -eu
umask 077
pasta=$(cd "$(dirname "$0")/.." && pwd)
dominio="${1:-}"

case "$dominio" in
  '' | *[!A-Za-z0-9.-]*)
    echo 'Informe só o domínio, sem https://. Ex.: gerar-segredos.sh crm.seudominio.com.br' >&2
    exit 2
    ;;
esac

for arquivo in .env.infra .env.app; do
  if [ -e "$pasta/$arquivo" ]; then
    echo "$pasta/$arquivo já existe; nada foi alterado." >&2
    exit 1
  fi
done

senha() { openssl rand -hex 32; }
chave() { openssl rand -base64 32; }

sed -e "s|^DOMINIO=.*|DOMINIO=$dominio|" \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(senha)|" \
  -e "s|^DB_OWNER_PASSWORD=.*|DB_OWNER_PASSWORD=$(senha)|" \
  -e "s|^APP_TENANT_PASSWORD=.*|APP_TENANT_PASSWORD=$(senha)|" \
  -e "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=$(senha)|" \
  "$pasta/env.infra.example" >"$pasta/.env.infra"

sed -e "s|^JWT_SECRET=.*|JWT_SECRET=$(senha)|" \
  -e "s|^JWT_REFRESH_SECRET=.*|JWT_REFRESH_SECRET=$(senha)|" \
  -e "s|^FORMS_TOKEN_KEY=.*|FORMS_TOKEN_KEY=$(chave)|" \
  -e "s|^AGENDA_LINK_TOKEN_KEY=.*|AGENDA_LINK_TOKEN_KEY=$(chave)|" \
  -e "s|^CANAL_TOKEN_KEY=.*|CANAL_TOKEN_KEY=$(chave)|" \
  -e "s|^GOOGLE_TOKEN_KEY=.*|GOOGLE_TOKEN_KEY=$(chave)|" \
  "$pasta/env.app.example" >"$pasta/.env.app"

echo "Criados $pasta/.env.infra e $pasta/.env.app."
echo 'Guarde uma cópia dos dois num cofre de senhas: sem as chaves *_TOKEN_KEY, o backup do'
echo 'banco volta, mas os tokens de canal, links e Google gravados não abrem.'
