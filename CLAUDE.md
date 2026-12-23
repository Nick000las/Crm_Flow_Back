# Flow CRM Backend: regras para IA

Comece por [.agents/AGENTS.md](.agents/AGENTS.md): a tabela diz o que ler e como validar cada tarefa. Leia só o que ela indicar.

## Inegociáveis

- O banco do `.env` é compartilhado com migrations de outra branch: aplique só com `pnpm db:migrate:deploy`; nunca `pnpm db:migrate`, `prisma migrate dev`, `migrate reset` ou `db push`.
- `pnpm test` e `pnpm check` usam o banco do `.env`: sem banco de teste próprio, valide com `pnpm lint && pnpm test:lint && pnpm test:unit`.
- Dado de empresa só via `getTenantClient` em `adapters/`, com `tenant_id` explícito no `WHERE`; nunca use `DATABASE_URL` ou `getAdminClient` para contornar o RLS.
- `userId`, `tenantId` e `role` vêm da autenticação, nunca de body, query ou params.
- Nada de telefone, e-mail, documento, nome ou texto de mensagem em log, evento ou monitoramento.
- JavaScript ESM com JSDoc: sem TypeScript e sem framework novo.
- Módulo não importa módulo: use `obterApiPublica` ou `#core/*`.
- Não leia nem altere `.env`; não envie e-mail ou mensagem real.
- Trabalhe com o máximo de agentes em paralelo (Haiku, Sonnet, Opus), sem dividir arquivo: [agentes em paralelo](.agents/patterns/agentes-em-paralelo.md).
- Rode comando pesado com limite de memória: `systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 <comando>`.
- Mudou comportamento, padrão, comando ou deploy: atualize `.agents/` na mesma entrega.
- Commit só quando pedido e só dos arquivos da tarefa (nunca `git add -A`): `[ Tipo ] => descrição (back)`.

Regra nova vai em `.agents/`, não aqui.
