---
name: flow-security-review
description: Checklist de revisão pré-PR de segurança, isolamento multi-tenant, contratos HTTP/Socket e integridade transacional no Flow CRM Backend. Usar quando o usuário pedir revisão de diff, auditoria de PR ou checagem de segurança antes do merge; não usar para implementação de features comuns.
---

# Revisão de Segurança e Qualidade Pré-PR

Use este checklist ao revisar diffs ou pull requests antes do merge. Combine com [multi-tenant.md](../../references/multi-tenant.md) e [api-contracts.md](../../references/api-contracts.md).

## 1. Isolamento Multi-tenant e RLS

- Toda query de negócio passa por `getTenantClient` dentro de `adapters/` (`*.repository.js`) ou `repositories/` no core, com filtro explícito de `tenant_id` e tagged template parametrizado (zero `*Unsafe`, zero concatenação SQL).
- `DATABASE_URL` nunca é usado como fallback para `TENANT_DATABASE_URL`.
- `getAdminClient` aparece apenas em fluxos de plataforma, leitura de metadados (`public.tenants` com `tenantId` explícito) ou descoberta de tenants em workers — nunca para ler/escrever dados de negócio de módulos.
- Novas tabelas/migrations incluem `tenant_id UUID NOT NULL`, FK para `tenants`, RLS habilitado, policy e (se schema `modulo_*` novo) grants + `ALTER DEFAULT PRIVILEGES` para `app_tenant`.

## 2. Autorização, Sessão e Isolamento de Domínio

- Identidade (`userId`, `tenantId`, `role`) vem exclusivamente do contexto autenticado, nunca do body/query/params.
- Permissões usam lista explícita de perfis permitidos (`PAPEIS_GESTAO`, etc.), conferidas antes de flags.
- **CRM (regra D4)**: pipelines ocultos para `OPERADOR` não vazam em quadro, lista, ficha, busca, totais, contagens ou forecast; campos ocultos/sensíveis respeitam `crm.permissoes`.
- **Kanban**: participante `leitor` não executa mutações; exclusões e movimentações revalidam acesso ao quadro e dependências.
- **Sessão/Cookies**: cookies `refresh_token` e `admin_refresh_token` nunca se misturam; `scope=admin` exige papel MASTER; `/me` envia `Cache-Control: no-store`; `/auth/session` não mascara erros `5xx`.

## 3. Transações, Concorrência e Tempo Real

- Operações com `expectedUpdatedAt` preservam a política de conflito (sem sobrescrita silenciosa).
- Não há `Promise.all` tentando paralelizar validação + mutação, lock + leitura protegida, nem consultas dividindo uma mesma transação Prisma (`tx`).
- Eventos Socket.IO e notificações externas (SMTP) nunca rodam dentro da transação SQL — eventos são publicados **após commit** e sem dados sensíveis/tokens.

## 4. Vazamento de Dados e Contratos com o Frontend

- Log e monitoramento usam a redação de `src/core/observabilidade/`; arquivo de terceiro é lido isolado.
- Nenhum log, resposta de erro ou e-mail expõe senhas, tokens, credenciais SMTP, stack traces ou SQL cru.
- Envelopes `sendSuccess`/`sendError`, códigos de erro públicos e formatos de datas/`dados_extras` seguem [api-contracts.md](../../references/api-contracts.md).
- Mudanças de arquivo/schema foram refletidas nos índices (`pnpm index:agents`) e validadas com `pnpm check` (mais testes de DB/RLS quando aplicável).
