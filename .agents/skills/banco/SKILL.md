---
name: banco
description: Migrations, schema Prisma, tabelas novas, RLS e grants. Usar ao criar ou alterar tabela, coluna, índice, policy ou schema em prisma/; não usar para consulta que não muda o banco.
---

# Banco e migrations

## Regras

- Escreva a migration à mão em `prisma/migrations/NNNN_area_descricao/migration.sql`; não gere com `migrate dev`.
- Numere acima da maior de todas as branches: `git log --all --name-only --format= -- prisma/migrations | sort -u | tail -5`.
- Um só agente cria migrations por rodada.
- Aplique só com `pnpm db:migrate:deploy`, só no banco configurado, e confira a saída antes de dizer que aplicou.
- Nunca edite, renomeie, apague ou formate migration já aplicada; corrija com outra nova.
- Faça a migration funcionar com a versão anterior do código: o deploy migra antes de trocar os serviços.
- Comece com um comentário: tarefa, o que muda e as decisões.
- Tabela do núcleo (`public`) também muda em `prisma/schema.prisma`; depois rode `pnpm db:generate`. Tabela `modulo_*` é só SQL.
- Configuração padrão por empresa entra por `reconciliar` do módulo, não por migration; se vale só para empresa nova, por `aoCriarTenant`.

Toda tabela com dado de empresa:

- `tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` e `UNIQUE (tenant_id, id)`.
- FK composta `(tenant_id, x_id)`; em `ON DELETE SET NULL`, cite só a coluna, `SET NULL (x_id)`, senão o banco tenta anular o `tenant_id`.
- `ENABLE ROW LEVEL SECURITY` e policy `tenant_isolation` com `USING` e `WITH CHECK`.
- Índice que começa por `tenant_id` para cada consulta.
- `TIMESTAMPTZ` para instante e `DATE` para prazo sem hora.
- Referência a outro módulo é id solto, sem FK.
- Se a aplicação não apaga a linha, `REVOKE DELETE` do `app_tenant`.

## Exemplar

- Tabelas novas em schema existente: `prisma/migrations/0209_agenda_lista_de_espera/migration.sql`
- Schema `modulo_*` novo, com grants: `prisma/migrations/0116_agenda_base/migration.sql`

## Armadilhas

- Schema novo não herda permissão: exige `GRANT USAGE` e `ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner` para `app_tenant`. Tabela nova em `public` exige `GRANT` explícito.
- As migrations dependem do nome `neondb_owner` como dono, inclusive na VM (`deploy/postgres/provisionar.sql`).
- Aplicar com outro usuário falha ou cria tabela sem grant. O `postgres-test` do `compose.yaml` nasce com o usuário `tester`: provisione `neondb_owner` e aplique como ele, como no CI (`.github/workflows/pr-checks.yml`).
- Sem provisionar antes, a 0004 cria `app_tenant` com senha pública.
- Campo do schema que o client não reconhece: falta `pnpm db:generate`; não remova o campo.
- `pnpm test:rls-coverage` só confere se o RLS está ligado; quem prova o isolamento é `pnpm test:tenant-isolation`.
- `schema.prisma.part` e `scripts/build-schema.js` são restos sem uso: a verdade são as migrations.

## Validar

- Em banco de teste ([testes](../../patterns/testes.md)): `pnpm test:rls-coverage`, `pnpm test:fk-coverage` e `pnpm test:tenant-isolation`.
