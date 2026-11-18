---
paths:
  - 'src/core/db/**'
  - 'prisma/**'
  - 'src/modules/nucleo/*/**'
  - 'src/modules/verticais/*/**'
---

# Referência: Multi-tenant, RLS e Fronteira de Módulo

Backend em **JavaScript puro (ESM, Node >= 20.19)** — sem TypeScript e sem build step.
Tipagem é documental, via JSDoc; garantia de contrato é runtime (`assertModule`) + Zod na borda HTTP.

Este repositório não usa workspaces — a fronteira entre módulos é garantida por
subpath imports do Node (`package.json#imports`) + ESLint (`eslint-plugin-boundaries` + `eslint-resolver-imports.cjs`).

## Regras inegociáveis

1. **Gateway multi-tenant exclusivo na camada de dados**: toda query de negócio passa por `getTenantClient(tenantId, ...)`, chamado apenas em `adapters/` nos módulos (arquivos `*.repository.js`) ou `repositories/` no core. Nunca em `controllers/` ou `services/`.
2. **Direção de camadas**: `controller → service → repository` (pasta `adapters/` nos módulos, `repositories/` em `src/core/auth/login/`). Services não executam SQL nem abrem transações diretas; construtores puros de fragmentos (`Prisma.sql`, `*.sql.js`) não equivalem a acesso ao banco.
3. **Sem fallback de conexão**: o client tenant é inicializado sob demanda. Importar serviços não exige `TENANT_DATABASE_URL`; uma operação tenant sem essa variável deve falhar com erro de configuração. **Nunca** use `DATABASE_URL` como fallback: ela conecta como dono da tabela e ignora RLS.
4. **`getAdminClient` restrito à plataforma**: reservado a fluxos administrativos, metadados de plataforma (`public.tenants`, ex.: fuso da empresa com `tenantId` explícito) e descoberta operacional de tenants ativos em workers. Nunca conceda acesso a `public.tenants` ao role `app_tenant` nem use `getAdminClient` para contornar RLS de módulos.
5. **SQL seguro**: use sempre filtro explícito de `tenant_id` e SQL parametrizado por tagged template. Nunca use métodos `*Unsafe` nem concatene SQL com dados do usuário.
6. **Imports e fronteiras**:
   - Imports saindo da pasta do módulo usam sempre aliases (`#core/*`, `#shared/*`, `#modules/*`, `#api/*`).
   - Dentro do próprio módulo, imports relativos são permitidos (`../services/x.js`).
   - Todo import ESM leva extensão explícita `.js`, inclusive por alias e `index.js`.
   - Nenhum módulo de produto importa outro módulo de produto. Código compartilhado pertence a `#core` ou `#shared`.
7. **DDL e RLS para novas tabelas/schemas**:
   - Toda tabela de módulo tem `tenant_id UUID NOT NULL`, FK para `tenants`, RLS habilitado, policy e referências compostas coerentes entre empresas (ver `prisma/migrations/0001_init/rls.sql`).
   - `getTenantClient()` conecta como o role restrito `app_tenant` (não-dono, migration `0004_tenant_role_least_privilege`).
   - Tabelas novas em schema `modulo_*` já existente herdam privilégios padrão automaticamente. **Schema `modulo_*` novo** (novo módulo/vertical) exige grants `USAGE ON SCHEMA` e `ALTER DEFAULT PRIVILEGES` para `app_tenant`, seguindo a migration `0004`.

## Validação após mudanças de schema ou fronteira

- Schema/DDL/RLS: rodar `pnpm test:rls-coverage`, `pnpm test:fk-coverage` e `pnpm test:tenant-isolation` em banco isolado de teste.
- Fronteiras e imports: rodar `pnpm lint` (ou `pnpm check`).

Contrato completo de módulos: [MODULE_CONTRACT.md](../../MODULE_CONTRACT.md).
