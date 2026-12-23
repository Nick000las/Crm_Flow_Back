#!/bin/sh
# Publica o código que está nas pastas: compila, faz backup, migra e troca os serviços.
# Se compilar, copiar ou migrar falhar, a versão que está no ar continua.
set -eu
compose="$(cd "$(dirname "$0")" && pwd)/compose.sh"

echo '==> Compilando as imagens'
"$compose" build --pull api migrate web

echo '==> Conferindo as variáveis de ambiente'
"$compose" run --rm --no-deps -T api node -e "import('./src/core/config/env.js').then((env) => env.loadEnv())"

echo '==> Banco e Redis no ar'
"$compose" up -d --wait postgres redis

echo '==> Backup antes de migrar'
"$compose" run --rm --no-deps -T backup agora

echo '==> Migrations'
"$compose" run --rm --no-deps -T migrate

echo '==> Reconciliação das empresas'
"$compose" run --rm --no-deps -T api node scripts/reconcile.js

echo '==> Trocando os serviços'
# API e front primeiro: os workers podem levar até 90 s para parar e não devem segurá-los.
"$compose" up -d --wait api web
"$compose" up -d --remove-orphans

"$compose" ps
docker image prune --force >/dev/null
echo '==> Publicado'
