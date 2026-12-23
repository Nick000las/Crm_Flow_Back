# Flow CRM Backend: o que ler por tarefa

Inegociáveis: [CLAUDE.md](../CLAUDE.md). Leia a linha da sua tarefa e abra os outros links só quando o assunto aparecer.

| Tarefa                                          | Ler                                                                             | Validar além do padrão           |
| ----------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------- |
| Rota, service, schema Zod, repository           | [backend](skills/backend/SKILL.md) + a skill da área                            | testes da área                   |
| CRM                                             | [backend](skills/backend/SKILL.md) + [crm](skills/crm/SKILL.md)                 | `*.db.test.js` da área           |
| Kanban                                          | [backend](skills/backend/SKILL.md) + [kanban](skills/kanban/SKILL.md)           | `pnpm test:kanban:integration`   |
| Atendimento, bot, IA, WhatsApp                  | [backend](skills/backend/SKILL.md) + [atendimento](skills/atendimento/SKILL.md) | `*.db.test.js` da área           |
| Agenda, Google Agenda, automações               | [backend](skills/backend/SKILL.md) + [agenda](skills/agenda/SKILL.md)           | `*.db.test.js` da área           |
| Login, sessão, MFA, e-mail, Socket.IO, deploy   | [plataforma](skills/plataforma/SKILL.md)                                        | testes de `src/core` e `src/api` |
| Tabela, coluna, migration, RLS                  | [banco](skills/banco/SKILL.md) + [multi-tenant](references/multi-tenant.md)     | RLS, FK e isolamento             |
| Módulo novo, evento ou chamada entre módulos    | [entre módulos](references/entre-modulos.md)                                    | testes dos dois lados            |
| Mudar resposta, erro, cookie ou evento do front | [contratos com o front](references/contratos-com-o-front.md)                    | testes de rota                   |
| Revisar diff ou PR                              | [revisao](skills/revisao/SKILL.md)                                              | conforme o diff                  |
| Mudar `.agents/`, lint ou `tooling/`            | [manter instruções](patterns/manter-instrucoes.md)                              | `pnpm test:lint`                 |

Por assunto: [transações](patterns/transacoes.md) · [logs e dado pessoal](patterns/logs-e-dado-pessoal.md) · [testes](patterns/testes.md) · [agentes em paralelo](patterns/agentes-em-paralelo.md).

## Validação padrão

`pnpm lint && pnpm test:lint && pnpm test:unit`, com o limite de memória do CLAUDE.md. Durante o trabalho: `pnpm exec vitest run <pasta>`. Teste de banco só em banco descartável: [testes](patterns/testes.md).

## Achar código

- Pastas: [mapa](references/mapa.md).
- Todo arquivo de `src/` começa com `@file`: `rg -A2 "@file" src/modules/nucleo/crm/services -g '!*.test.js'`.
- Rota: `rg "'/crm/catalogo" src -g '*.controller.js'`.
- Tabela: `rg "(CREATE|ALTER) TABLE modulo_crm.crm_deal\b" prisma/migrations`.
- Regra de negócio, flag e limite: [docs/produto](../docs/produto/README.md). Em conflito, vale o código.
- Contrato de módulo: [MODULE_CONTRACT.md](../MODULE_CONTRACT.md), só a seção necessária (`rg "^##" MODULE_CONTRACT.md`).
