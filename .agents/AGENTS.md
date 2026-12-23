# Índice para agentes — Flow CRM Backend

Ponto de entrada único para IAs neste repositório (`package.json` na raiz).
Use a tabela abaixo para carregar apenas a skill, a referência e os docs necessários à tarefa.

## Invariantes globais (sempre válidas)

- **Stack**: JavaScript ESM puro (`.js`, Node >= 20.19), JSDoc, Fastify, Zod, Prisma, PostgreSQL e Redis. Não introduza TypeScript nem outro framework.
- **Camadas**: `controller → service → repository` (pasta `adapters/` nos módulos, `repositories/` em `src/core/auth/login/`). Services e controllers nunca executam SQL nem abrem transações diretas.
- **Fronteiras**: módulos de produto não importam uns aos outros; use aliases `#core/*`, `#shared/*`, `#modules/*`, `#api/*` ao sair do módulo.
- **Segurança e multi-tenant**: identidade (`userId`, `tenantId`, `role`) vem só da autenticação; queries de negócio passam por `getTenantClient` com RLS (`app_tenant`), nunca com fallback para `DATABASE_URL`.
- **Documentação**: toda mudança de comportamento, padrão, comando ou deploy atualiza `.agents/` na mesma entrega.
- **Dados pessoais**: nada de telefone, e-mail, documento, nome ou conteúdo de mensagem em log ou monitoramento (redação única em `src/core/observabilidade/`).
- **Fonte de verdade**: [eslint.config.js](../eslint.config.js), [eslint.rules.js](../eslint.rules.js) e [package.json](../package.json) prevalecem sobre exemplos antigos em documentação.
- **Agentes**: use o máximo em paralelo que a tarefa permitir (Haiku, Sonnet e Opus), seguindo [agentes-em-paralelo.md](references/agentes-em-paralelo.md).

## Roteamento por tarefa (o que ler e rodar)

| Tarefa / Área                                                  | Skill principal                                              | Referências e Docs                                                                                                                                      | Validação mínima                                              |
| -------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Arquitetura, rotas, services, schemas, concorrência            | [flow-backend](skills/flow-backend/SKILL.md)                 | [MODULE_CONTRACT.md](../MODULE_CONTRACT.md), [padrao-de-codigo.md](../docs/padrao-de-codigo.md)                                                         | `pnpm check`                                                  |
| Auth, `/me`, cookies, MFA, e-mails, bootstrap, Socket.IO       | [flow-platform-auth](skills/flow-platform-auth/SKILL.md)     | [plataforma.md](../docs/produto/plataforma.md), [api-contracts.md](references/api-contracts.md)                                                         | `pnpm check`                                                  |
| CRM (leads, oportunidades, pipelines, forms, forecast, worker) | [flow-crm](skills/flow-crm/SKILL.md)                         | [docs/produto/README.md](../docs/produto/README.md), `docs/produto/crm-*.md`                                                                            | `pnpm check` + `pnpm test:crm:db` (se DB)                     |
| Kanban Universal (quadros, cards, fluxo, métricas, worker)     | [flow-kanban](skills/flow-kanban/SKILL.md)                   | [kanban-implementado.md](../docs/kanban-implementado.md), [kanban-fluxo.md](../docs/kanban-fluxo.md), [kanban.md](../docs/produto/kanban.md)            | `pnpm check` + `pnpm test:kanban:integration` (se DB)         |
| Schema Prisma, DDL, RLS, nova tabela ou novo módulo            | [flow-backend](skills/flow-backend/SKILL.md)                 | [multi-tenant.md](references/multi-tenant.md), [migrations-and-testing.md](references/migrations-and-testing.md), [db-index.md](references/db-index.md) | `pnpm db:generate` + `test:rls-coverage` + `test:fk-coverage` |
| Revisão pré-PR, segurança multi-tenant, contratos públicos     | [flow-security-review](skills/flow-security-review/SKILL.md) | [multi-tenant.md](references/multi-tenant.md), [api-contracts.md](references/api-contracts.md)                                                          | `pnpm check`                                                  |
| Atendimento, bot, IA e WhatsApp                                | [flow-backend](skills/flow-backend/SKILL.md)                 | [atendimento.md](../docs/produto/atendimento.md), [docs/bot](../docs/bot/README.md)                                                                     | `pnpm check`                                                  |
| Agenda, reservas e Google Agenda                               | [flow-backend](skills/flow-backend/SKILL.md)                 | [agenda.md](../docs/produto/agenda.md)                                                                                                                  | `pnpm check`                                                  |
| Deploy na VM, banco, backup, logs e monitoramento              | [flow-backend](skills/flow-backend/SKILL.md)                 | [deploy-vm.md](../docs/deploy-vm.md), `deploy/`                                                                                                         | `pnpm check`                                                  |
| Regras de lint e formatação customizada                        | [flow-backend](skills/flow-backend/SKILL.md)                 | [eslint.rules.js](../eslint.rules.js), `tooling/eslint/`                                                                                                | `pnpm test:lint` + `pnpm lint`                                |
| Criar ou atualizar skills e regras de IA                       | —                                                            | [skill-governance.md](references/skill-governance.md)                                                                                                   | Conferir links + Prettier nos `.md`                           |

## Mapa rápido do repositório

> **Índices automáticos**: consulte [codebase-index.md](references/codebase-index.md) (arquivos de `src/` e `scripts/`) e [db-index.md](references/db-index.md) (modelos Prisma e tabelas SQL por schema) antes de varrer o repositório. Ao adicionar, remover ou renomear arquivos ou migrations, atualize com `pnpm index:agents`.

- `src/api/routes/` — rotas de plataforma (`auth`, `admin-*`, `anonimizacoes`, `configuracoes`, `notificacoes`, `health`) e bootstrap em `src/api/server.js`.
- `src/core/` — infraestrutura compartilhada (`anonimizacao`, `armazenamento`, `auth`, `cache`, `config`, `configuracao-tenant`, `crypto`, `db`, `email`, `errors`, `eventos`, `notificacoes`, `observabilidade`, `quadros`, `queue`, `realtime`, `registry`, `tenant`, `types`). Regra do negócio editável pelo dono vira chave em `Module.configuracoes`, lida por `#core/configuracao-tenant` (S2-A18).
- `src/shared/` — utilitários puros sem regras de produto.
- `src/modules/nucleo/` — módulos ativos (`agenda`, `atendimento`, `automacoes`, `crm`, `kanban-universal`) e esqueletos (`agendamento`, `pagamento-inchat`).
- `src/modules/verticais/` — verticais em esqueleto (`estetica-capilar`, `tatuagem`).
- `src/workers/` — workers assíncronos (`agenda`, `atendimento`, `crm` e `kanban`).
- `scripts/` — scripts operacionais (`create-master`, `create-tenant`, `create-user`, `reconcile`).
- `docs/produto/README.md` — mapa vivo de features entregues, flags, limites e pendências do produto.

## Governança das instruções de IA

- Centralize tudo em `.agents/` (`skills/` e `references/`); não crie instruções de IA na raiz nem pastas paralelas por ferramenta.
- As IAs devem evoluir as skills na mesma entrega ao aprovar ou alterar um padrão reutilizável, seguindo [skill-governance.md](references/skill-governance.md).
