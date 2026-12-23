---
paths:
  - 'prisma/**'
  - 'src/**/*.test.js'
  - 'vitest.config.js'
---

# Referência: Migrations, Prisma e Matriz de Testes

## Prisma e migrations

- Após alterar ou integrar `prisma/schema.prisma`, execute `pnpm db:generate`. Um campo presente no schema, mas desconhecido em `select`, indica client gerado desatualizado (`pnpm dev` gera automaticamente antes de iniciar; nunca remova o campo da API para contornar).
- Crie sempre **migrations novas** (`pnpm db:migrate` em dev / `pnpm db:migrate:deploy` em deploy). Nunca edite migrations já aplicadas, não use reset e não apague o histórico para resolver divergências.
- Não formate migrations já aplicadas nem arquivos gerados.
- Mantenha o Prisma do núcleo e o DDL dos módulos coerentes com [MODULE_CONTRACT.md](../../MODULE_CONTRACT.md).
- Nunca aplique migrations em ambientes ou destinos adicionais por iniciativa própria, nem declare uma migration aplicada sem conferir a execução.

- Produção é uma VM com Postgres próprio ([deploy-vm.md](../../docs/deploy-vm.md)), não um banco gerenciado. O dono do banco continua `neondb_owner` (as migrations dependem do nome) e os papéis são provisionados antes (`deploy/postgres/provisionar.sql`).
- O deploy migra antes de trocar os serviços: toda migration precisa funcionar com a versão anterior do código.

## Isolamento de banco e ambiente em testes

- Testes que gravam dados exigem **banco isolado de teste**. Nunca use o `.env` da aplicação para executar fixtures ou testes destrutivos.
- Para subir um Postgres 15 efêmero local espelhando o CI (porta `5433`), use `docker compose --profile test up -d postgres-test` (definido em [compose.yaml](../../compose.yaml)).
- Testes unitários de cache devem controlar `REDIS_URL` explicitamente e limpar store e stubs entre casos (importar Prisma pode carregar `.env`; não dependa do Redis real para testar hits/invalidação em memória).
- Testes de e-mail usam SMTP simulado; nunca envie e-mails para destinatários reais.
- Testes de concorrência devem verificar ordem de início/conclusão com barreiras ou promises controladas, nunca depender de timers frágeis.

## Matriz de comandos de validação (`package.json`)

| Escopo da mudança                           | Comando                                                                           | Observação                                                                                         |
| ------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Formatação e lint automático                | `pnpm lint:fix`                                                                   | Aplica ordenação de imports, espaçamento e Prettier; revise o diff depois.                         |
| Atualizar índices de IA                     | `pnpm index:agents`                                                               | Regenera `codebase-index.md` e `db-index.md` (obrigatório ao criar/mover arquivos ou migrations).  |
| Validação padrão (sempre antes de concluir) | `pnpm check`                                                                      | Executa `pnpm lint && pnpm test:lint && pnpm test`.                                                |
| Apenas lint + Prettier check                | `pnpm lint`                                                                       | ESLint (`--max-warnings=0`) + `prettier --check .`.                                                |
| Regras customizadas de ESLint e docs de IA  | `pnpm test:lint`                                                                  | Testa `tooling/eslint/*.test.js` (inclui integridade e sincronismo de `.agents/`).                 |
| Suíte unitária isolada (sem DB)             | `pnpm test:unit`                                                                  | Executa Vitest excluindo `src/core/db/__tests__/**`; ideal quando não há banco de teste ativo.     |
| Cobertura de RLS / FK / isolamento          | `pnpm test:rls-coverage` / `pnpm test:fk-coverage` / `pnpm test:tenant-isolation` | Obrigatório ao alterar schema, tabelas ou policies; requer banco de teste + `TENANT_DATABASE_URL`. |
| Integração CRM com banco                    | `CRM_DB_TESTS=1 pnpm test:crm:db`                                                 | Sem `CRM_DB_TESTS=1`, os testes de banco do CRM são pulados; requer banco isolado.                 |
| Integração Kanban com banco e Redis         | `pnpm test:kanban:integration`                                                    | Opt-in (`RUN_KANBAN_INTEGRATION=1`); testes de realtime usam `KANBAN_TEST_REDIS_URL`.              |

O pré-commit (`.githooks/`, ativado por `pnpm install`) roda ESLint e Prettier nos arquivos em stage; o CI (`.github/workflows/pr-checks.yml`) confere tudo. O ponta a ponta com o back real fica no repositório do front (`pnpm test:e2e:real`): mudança de contrato pode quebrá-lo.

Ao encerrar uma tarefa, informe sempre o que mudou, quais verificações passaram e qualquer verificação que não pôde ser executada (ex.: testes de banco sem ambiente isolado disponível).
