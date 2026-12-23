# Deploy em máquina virtual

Uma VM com Docker roda tudo: `web` (Caddy com HTTPS, front e proxy), `api`, quatro workers, `postgres` (18 com pgvector 0.8.2), `redis`, `migrate` (roda e termina) e `backup`. Só as portas 80 e 443 ficam públicas.

## 1. Preparar a VM

- Ubuntu ou Debian, 4 GB de RAM ou mais (o build do front usa memória), 40 GB de disco, Docker Engine com o plugin Compose.
- DNS do domínio apontando para a VM **antes** de subir: o certificado é emitido na primeira subida.
- Firewall: 22 (só o seu IP), 80 e 443 (TCP), 443 (UDP, opcional). Porta publicada pelo Docker passa por cima do `ufw`; use também o firewall do provedor.
- Os dois repositórios lado a lado, com acesso de leitura (deploy key):

```bash
sudo mkdir -p /opt/flow-crm && sudo chown "$USER" /opt/flow-crm && cd /opt/flow-crm
git clone <url-do-back> Crm_Flow_Back
git clone <url-do-front> Crm_Flow_Front
```

## 2. Segredos

```bash
cd /opt/flow-crm/Crm_Flow_Back
deploy/scripts/gerar-segredos.sh crm.seudominio.com.br
nano deploy/.env.app   # SMTP é obrigatório; WhatsApp, IA, Google e arquivos conforme o uso
```

O script cria `deploy/.env.infra` (domínio e senhas) e `deploy/.env.app` (aplicação), fora do Git. Guarde os dois num cofre de senhas.

**Vindo do Neon:** troque em `.env.app` as chaves `FORMS_TOKEN_KEY`, `AGENDA_LINK_TOKEN_KEY`, `CANAL_TOKEN_KEY` e `GOOGLE_TOKEN_KEY` pelas do ambiente antigo. Com chave nova, o que já foi cifrado não abre. Se `AGENDA_LINK_TOKEN_KEY` não existia lá, deixe vazia (vale a `FORMS_TOKEN_KEY`).

### Papéis do banco

`deploy/postgres/provisionar.sql` roda sozinho quando o volume é criado, antes das migrations:

| Papel          | Uso                              | Observação                                                                         |
| -------------- | -------------------------------- | ---------------------------------------------------------------------------------- |
| `postgres`     | Só administração, dentro da VM   | Superusuário; a aplicação não usa                                                  |
| `neondb_owner` | `DATABASE_URL`, migrate e backup | O nome é exigido pelas migrations (`ALTER DEFAULT PRIVILEGES`); não é superusuário |
| `app_tenant`   | `TENANT_DATABASE_URL`            | Preso ao RLS                                                                       |

A migration 0004 cria `app_tenant` com uma senha fixa e pública **se ele não existir**. Aqui ele já nasce com a `APP_TENANT_PASSWORD`, e a migration não mexe nele. Nunca aplique as migrations num banco sem provisionar antes.

Para trocar uma senha do banco: edite `.env.infra` e rode `deploy/scripts/provisionar-banco.sh`, `deploy/scripts/compose.sh up -d api web` e `deploy/scripts/compose.sh up -d`.

## 3. Subir

```bash
deploy/scripts/atualizar.sh
deploy/scripts/compose.sh run --rm api node scripts/create-master.js --email=voce@empresa.com --nome="Seu Nome"
```

O `atualizar.sh` compila, confere as variáveis, faz backup, aplica as migrations, roda o `reconcile` e troca os serviços. Se algo falhar antes da troca, a versão no ar continua. Por isso, toda migration precisa funcionar também com a versão anterior do código.

Confira: `https://DOMINIO/api/health` responde `ok`, o login funciona e o quadro do Kanban aparece conectado (tempo real).

Endereços externos:

- WhatsApp (Meta): `https://DOMINIO/api/webhooks/atendimento/whatsapp`
- Google Agenda: `https://DOMINIO/api/public/agenda/google/callback` (o mesmo valor em `GOOGLE_REDIRECT_URI`)

## 4. Trazer os dados do Neon

Com o sistema antigo parado, de um lugar que alcance o Neon. Use a conexão direta (sem `-pooler` no endereço):

```bash
cd /opt/flow-crm/Crm_Flow_Back
read -rs NEON_URL && export NEON_URL
docker run --rm -e NEON_URL pgvector/pgvector:0.8.2-pg18 \
  sh -c 'pg_dump --format=custom "$NEON_URL"' | sudo tee deploy/backups/neon.dump >/dev/null
deploy/scripts/restaurar-backup.sh --teste neon.dump
deploy/scripts/restaurar-backup.sh --trocar neon.dump
```

O script ignora as permissões dos papéis internos do Neon (`cloud_admin`, `neon_superuser`) e, ao subir, o `migrate` aplica o que faltar. Compare a contagem de empresas mostrada com a do ambiente antigo.

## 5. Backup e restauração

- Diário, às `BACKUP_HORA_UTC` (06 = 03h em Brasília), em `deploy/backups/flow-*.dump`, guardado por `BACKUP_DIAS`. Um backup novo só vale depois de completo, e os antigos só saem depois disso.
- `deploy/scripts/compose.sh ps` mostra `backup` como `unhealthy` se passar de 26 h sem backup novo. Ninguém é avisado sozinho: ligue um monitor.
- **Copie para fora da VM.** Se a VM se perder, os backups vão junto. Ex.: `rclone copy` diário para um bucket privado e cifrado, pelo cron do root.
- Não entram no backup: os `.env`, os arquivos do S3 e as filas do Redis.

```bash
deploy/scripts/compose.sh exec backup bash /backup.sh agora     # backup na hora
sudo ls -lh deploy/backups
deploy/scripts/restaurar-backup.sh --teste flow-AAAAMMDDTHHMMSSZ.dump    # não muda nada; rode todo mês
deploy/scripts/restaurar-backup.sh --trocar flow-AAAAMMDDTHHMMSSZ.dump   # volta o sistema para o backup
```

Na troca, o banco anterior continua como `flowcrm_antes_<data>`. Para apagar depois de conferir:

```bash
deploy/scripts/compose.sh exec postgres dropdb -U postgres flowcrm_antes_AAAAMMDDHHMMSS
```

VM perdida: prepare outra (passo 1), recupere os dois `.env` do cofre, rode o `atualizar.sh`, ponha o `.dump` em `deploy/backups` e use `--trocar`.

## 6. Deploy pelo GitHub

Em Actions, **Deploy na VM** só roda à mão, pede a palavra `PUBLICAR` e para se faltar segredo. No environment `production`, cadastre:

| Segredo              | Valor                                                                    |
| -------------------- | ------------------------------------------------------------------------ |
| `DEPLOY_HOST`        | IP ou domínio da VM                                                      |
| `DEPLOY_USER`        | Usuário com acesso ao Docker (equivale a root: use um só para isso)      |
| `DEPLOY_PATH`        | `/opt/flow-crm`                                                          |
| `DEPLOY_SSH_KEY`     | Chave privada só deste deploy, sem senha                                 |
| `DEPLOY_KNOWN_HOSTS` | Saída de `ssh-keyscan <vm>`, conferida com a impressão digital do painel |

Voltar o código: rode de novo com o commit anterior. Migration não volta sozinha; se ela for o problema, restaure o backup feito logo antes.

## 7. Proxy

- `TRUST_PROXY` é o IP fixo do Caddy na rede do Docker (`172.30.90.10`), já preenchido. Só dele a API aceita o `X-Forwarded-For`, usado nos limites de login. Se a faixa conflitar com a sua rede, defina `SUBREDE_BORDA` e `IP_DO_PROXY` no `.env.infra`.
- Com Cloudflare ou outro proxy na frente, configure `trusted_proxies` no `Caddyfile` (repositório do front). Sem isso, todos os clientes aparecem com o IP do intermediário e dividem o mesmo limite.
- O Caddy espera até 120 s pela resposta da API (a IA pode levar 80 s) e repassa o WebSocket de `/api/socket.io`.
- O front é compilado com `https://DOMINIO/api`. Mudou o domínio, rode o `atualizar.sh`.
- Sem log de acesso no Caddy, porque os links de formulário e de agendamento levam token.

## 8. Logs e monitoramento de erros

- `SENTRY_DSN` no `deploy/.env.app` liga o envio de erros da API e dos quatro workers para o Sentry ou um compatível (ex.: GlitchTip). Vazia, nada é enviado. Depois de mudar: `deploy/scripts/compose.sh up -d`.
- `VITE_SENTRY_DSN` liga o mesmo no front. Entra na hora do build: defina onde o compose lê `DOMINIO` e reconstrua o serviço do front.
- Vai só tipo do erro, mensagem redigida, pilha, processo e `requestId`. Não vai corpo, cabeçalho, IP, usuário nem nome da máquina. O mesmo erro sai no máximo uma vez por minuto por processo.
- Log e monitoramento usam a mesma redação (`src/core/observabilidade`): telefone, e-mail, CPF, CNPJ, token, cabeçalhos, busca e filtros na URL e argumentos do Prisma viram `[oculto]`. Nome de pessoa solto no meio de uma frase não é reconhecido: não escreva um no log.
- O log da API guarda o IP de quem chama, para investigar abuso.

## Rotina

```bash
deploy/scripts/compose.sh ps
deploy/scripts/compose.sh logs -f --tail 100 api worker-atendimento
deploy/scripts/compose.sh exec postgres psql -U postgres flowcrm
```

Os workers de CRM e Kanban levam até 90 s para parar (as conexões Redis seguram o processo); a API e o front são trocados antes, sem esperar por eles.
