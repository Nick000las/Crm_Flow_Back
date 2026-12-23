---
name: flow-backend
description: Arquitetura, contratos, concorrência, legibilidade e validação do backend JavaScript do Flow CRM. Usar como base ao criar ou alterar rotas, services, repositories, schemas Zod ou infraestrutura em src/; não rege o frontend nem substitui as skills específicas de Auth/Plataforma, CRM ou Kanban.
---

# Padrões centrais do backend Flow CRM

Trabalhe na pasta que contém `package.json`. A stack é **JavaScript ESM puro** com JSDoc, Fastify, Zod, Prisma e PostgreSQL. Não introduza TypeScript ou outro framework como parte de uma alteração de funcionalidade.

Antes de planejar uma mudança de produto, consulte o índice em [docs/produto/README.md](../../../docs/produto/README.md) e o contrato de módulos em [MODULE_CONTRACT.md](../../../MODULE_CONTRACT.md).

## Arquitetura e camadas

- Direção única de dependência: `controller → service → repository`.
  - **Controllers** (`controllers/`): validam entradas HTTP (Zod) e formatam respostas (`sendSuccess`/`sendError`).
  - **Services** (`services/`): concentram autorização, regras de negócio, coordenação e erros de aplicação (`AppError`).
  - **Repositories / Adapters**: nos módulos (`src/modules/`), ficam na pasta `adapters/` (regra imposta pelo ESLint), com sufixos por papel: `*.repository.js` para persistência/SQL, `*.adapter.js` para filas/integrações, `*.provider.js` para provedores externos e `*.sql.js` para fragmentos SQL puros. Em `src/core/auth/login/`, a pasta é `repositories/`.
- Controllers e services nunca executam SQL, não instanciam `PrismaClient` nem abrem transações diretas. O construtor puro `Prisma.sql` pode montar filtros sem executar queries.
- Não reintroduza casos de uso dentro de repositories para economizar arquivos; separe coordenação, regras e SQL em operações nomeadas.
- Examine um recurso vizinho antes de criar outra abstração: rotas de plataforma ficam em `src/api/routes`, infraestrutura em `src/core` e utilitários sem regras de produto em `src/shared`.
- Nenhum módulo de produto importa outro módulo de produto. Regras completas de fronteira, aliases `#*` e RLS estão em [multi-tenant.md](../../references/multi-tenant.md).

## Contratos HTTP, validação e erros

- Valide parâmetros, query, body e limites com Zod antes de persistir. Use `schemas/` para contratos complexos ou reutilizáveis e atualize typedefs e testes quando mudar o formato público.
- Preserve os envelopes `sendSuccess`/`sendError`, os códigos públicos existentes e `AppError`. Nunca exponha stack traces ou mensagens cruas de SQL ao cliente.
- Use constantes de HTTP e de domínio para limites (o lint bloqueia números mágicos). Não desative regras de lint para acomodar uma implementação.

## Autorização e exclusões

- O contexto de identidade (`userId`, `tenantId`, `role`) vem sempre da autenticação, nunca de `tenant_id`, papel ou autor enviados pelo cliente. A interface não substitui autorização no backend.
- Aplique permissões por lista explícita de perfis permitidos (ex.: `PAPEIS_GESTAO`).
- Exclusões devem validar acesso ao recurso real e suas dependências dentro de transação (cascatas, restrições de uso e remoção de vínculos). O modal de confirmação é responsabilidade do frontend; não crie campo `confirmed` na API como substituto de autorização.

## Concorrência e transações Prisma

- Use `await Promise.all([consultaA(), consultaB()])` apenas para operações de I/O independentes (sem dependência de resultado, autorização ou ordem de commit). Inicie todas as chamadas antes de aguardá-las; não use `await` nos itens do array.
- Nunca paralelize: validação e mutação, criação e uso do ID gerado, consumo de código e troca de senha, aquisição de lock e leitura protegida, nem commit e publicação de evento.
- Em uma transação interativa Prisma (`tx`), todas as queries compartilham a mesma conexão e executam em série mesmo dentro de `Promise.all`. Nunca divida uma transação em várias conexões para simular paralelismo (isso quebra atomicidade, RLS e locks). Para reduzir round trips, use operações em lote (`unnest`, `createMany`) quando compatíveis.
- `Promise.all` rejeita na primeira falha sem cancelar as demais. Quando resultados parciais forem válidos, trate por item ou use `Promise.allSettled`. Evite disparar arrays sem limite que possam esgotar o pool.
- Referência oficial: [transações no Prisma 6](https://www.prisma.io/docs/orm/v6/prisma-client/queries/transactions).

## Logs, monitoramento e arquivos de terceiros

- Log e Sentry (`SENTRY_DSN`; vazio não envia) passam pela redação de `src/core/observabilidade/` (`redacao.js`, `logger.js`, `monitoramento.js`). Não escreva nome de pessoa no meio da mensagem (a redação não o reconhece) nem crie outro logger ou redator. URL usa `redigirUrl`, nunca `redigirTexto`; parâmetro de query novo com texto do cliente entra em `PARAMETROS` (`constants.js`). Serializador do pino não pode lançar: derruba o processo. Worker novo usa `processo.js`.
- PDF de terceiro só é lido em processo filho com prazo e teto de CPU e memória ([pdf-isolado.js](../../../src/modules/nucleo/atendimento/conhecimento/documentos/extracao/pdf-isolado.js)); nunca no processo da API ou do worker, nem em thread.

## Legibilidade, lint e validação

- Arquivos de produção em `src/` começam com `@file` descrevendo finalidade e limites. Imports ficam no topo em grupos ordenados; separe preparação, validação, execução e retorno com linhas em branco.
- SQL completo em tagged templates é formatado automaticamente como PostgreSQL.
- As regras reais ficam em [eslint.rules.js](../../../eslint.rules.js), [eslint.config.js](../../../eslint.config.js) e `tooling/eslint/` — elas prevalecem sobre exemplos antigos em [docs/padrao-de-codigo.md](../../../docs/padrao-de-codigo.md).
- Rode `pnpm lint:fix` para ajustar imports, espaçamento e Prettier nos arquivos alterados, revise o diff e valide com `pnpm check`. Não reformate arquivos sem relação nem migrations já aplicadas.
- Para migrations, bancos de teste e a matriz completa de testes, consulte [migrations-and-testing.md](../../references/migrations-and-testing.md).
- Para manter ou evoluir esta e outras skills, siga [skill-governance.md](../../references/skill-governance.md).

## Checklist de entrega (Definition of Done)

1. Rodar `pnpm lint:fix` nos arquivos alterados e revisar o diff.
2. Rodar `pnpm index:agents` se algum arquivo de `src/`, `scripts/` ou migration foi criado, removido ou renomeado.
3. Validar com `pnpm check` (ou `pnpm lint && pnpm test:lint && pnpm test:unit` quando não houver banco de teste ativo).
4. Atualizar `.agents/` (e `docs/`) se a mudança alterou comportamento, padrão, comando ou deploy.
5. Relatar o que mudou, o que passou e qualquer teste de DB/integração não executado.

## Arquivos-modelo (Golden Files)

Consulte estes exemplos reais antes de criar arquivos novos:

- **Controller HTTP + Zod**: [boards.controller.js](../../../src/modules/nucleo/kanban-universal/controllers/boards.controller.js)
- **Schema Zod**: [quadro.schema.js](../../../src/modules/nucleo/kanban-universal/schemas/quadro.schema.js)
- **Repository multi-tenant (`getTenantClient`)**: [crm-options.repository.js](../../../src/modules/nucleo/crm/adapters/crm-options.repository.js)
- **Envelopes e erros**: [response.js](../../../src/shared/http/response.js), [app-error.js](../../../src/core/errors/app-error.js)
- **Teste unitário**: [boards.controller.test.js](../../../src/modules/nucleo/kanban-universal/controllers/boards.controller.test.js)
