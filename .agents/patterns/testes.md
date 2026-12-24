# Testes

## Regras

- Todo service novo tem teste unitário com o repository simulado (`vi.mock`).
- Toda rota nova tem teste de rota: sucesso, validação, papel negado e flag desligada.
- Teste de banco termina em `.db.test.js` e só roda com `CRM_DB_TESTS=1`, em qualquer módulo.
- Rode teste de banco só em banco descartável, passando `DATABASE_URL` e `TENANT_DATABASE_URL` no comando.
- Simule SMTP, WhatsApp, IA e Google; nunca use destinatário real.
- Teste de cache define `REDIS_URL` e limpa store e stubs entre casos.
- Teste comportamento e código de erro, não texto interno.

| Mudou                      | Comando                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------- |
| Qualquer código, sem banco | `pnpm lint && pnpm test:lint && pnpm test:unit`                                         |
| Uma pasta                  | `pnpm exec vitest run <pasta>`                                                          |
| Uma pasta, com banco       | `CRM_DB_TESTS=1 pnpm exec vitest run <pasta> --testTimeout=120000 --hookTimeout=120000` |
| Todos os `.db.test.js`     | `CRM_DB_TESTS=1 pnpm test:crm:db`                                                       |
| Kanban, com banco e Redis  | `KANBAN_TEST_REDIS_URL=<url> pnpm test:kanban:integration`                              |
| Tabela, RLS ou FK          | `pnpm test:rls-coverage`, `pnpm test:fk-coverage`, `pnpm test:tenant-isolation`         |

## Exemplar

- Service: `src/modules/nucleo/crm/services/catalogo.service.test.js`
- Rota: `src/modules/nucleo/crm/controllers/catalogo.routes.test.js`
- Banco: `src/modules/nucleo/crm/services/catalogo.db.test.js`
- Variáveis e papéis do banco de teste: `.github/workflows/pr-checks.yml`

## Armadilhas

- Importar o Prisma carrega o `.env`: `pnpm test` e `pnpm check` rodam `src/core/db/__tests__` no banco configurado.
- Teste unitário que deixa leitura sem simular vai ao banco do `.env` e fica lento ou instável: simule o repository ou o `#core/db/tenantClient.js`.
- Sem a variável, o teste de banco é pulado e a suíte fica verde: diga no relatório que não rodou.
- O ponta a ponta com o back real está no repositório do front (`test:e2e:real`): mudança de contrato pode quebrá-lo.

## Validar

- O pré-commit confere lint e Prettier dos arquivos em stage; o CI roda tudo, com banco.
