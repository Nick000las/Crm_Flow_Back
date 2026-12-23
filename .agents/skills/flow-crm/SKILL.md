---
name: flow-crm
description: Regras técnicas do módulo CRM (read-model de leads, oportunidades e pipelines, isolamento D4, camadas de acesso/flags, quadro comercial, formulários públicos, forecast, outbox crm_event, worker e reconcile). Usar ao alterar src/modules/nucleo/crm/, src/workers/crm.worker.js ou scripts/reconcile.js; não usar para regras exclusivas do Kanban nativo.
---

# Módulo CRM

Regras técnicas do módulo CRM. Combine com [flow-backend](../flow-backend/SKILL.md) e [multi-tenant.md](../../references/multi-tenant.md).

Documentação funcional por área (fonte de verdade de regras de negócio, flags e limites): [docs/produto/README.md](../../../docs/produto/README.md) e os arquivos `docs/produto/crm-*.md`.

## Camadas de acesso e flags

- Respeite a ordem cumulativa de restrição do produto:
  1. Módulo contratado (`MODULE_NOT_ENABLED`);
  2. Flag por funcionalidade (`FEATURE_NOT_ENABLED`, rollout/kill switch — não é cobrança);
  3. Papel RBAC (conferido antes da flag para manter o mesmo `403` em rotas de gestão);
  4. Permissão por campo do OPERADOR (`crm.permissoes`: editar, só ver ou oculto; campo sensível nasce oculto);
  5. Visibilidade por pipeline do OPERADOR (**regra D4**).
- **Isolamento D4**: um OPERADOR nunca pode ver pipelines ocultos em nenhuma superfície — quadro comercial, tabela/lista, ficha, busca, totais, contagens ou forecast.
- Não use nomes legados de flags de planos antigos (`crm.deals_v1`, `forms_v1`, `forecast_v1`); consulte as chaves reais em [docs/produto/README.md](../../../docs/produto/README.md).

## Leads, oportunidades e `crm-lead-read-model.js`

- Em bancos migrados para oportunidades (`crm_deal`), **reutilize** `adapters/crm-lead-read-model.js` para busca e detalhe de leads e listas.
- Campos comerciais exibidos na pessoa vêm da **oportunidade principal** (calculada, nunca escolhida manualmente: aberta mais recente em Vendas; senão última ganha; senão mais recente).
- Contagens de uso de opções de listas consideram todas as oportunidades.
- Nunca recrie tabelas antigas de lead para contornar diferenças entre versões; consulte [crm-oportunidades-e-pipelines.md](../../../docs/produto/crm-oportunidades-e-pipelines.md).

## Separação de código e SQL no CRM

- Mantenha a convenção já adotada em `src/modules/nucleo/crm/adapters/`:
  - `*.repository.js`: persistência e queries via `getTenantClient`;
  - `*.sql.js`: fragmentos SQL puros reutilizáveis (ex.: `crm-lead-ciclo.sql.js`, `crm-inatividade.sql.js`);
  - `*.adapter.js`: filas/integrações internas (ex.: `cnpj-queue.adapter.js`);
  - `*.provider.js`: provedores externos (ex.: `cnpj-brasilapi.provider.js`).
- Rodízio/distribuição e demais domínios seguem estritamente `controller → service → repository`, sem lógica de decisão ou autorização dentro de repositories.

## Outbox, quadro comercial, worker e reconcile

- Mudanças relevantes no CRM gravam eventos na tabela outbox `crm_event` (apenas IDs/metadados) **na mesma transação** da mutação.
- O quadro comercial integra com o Kanban via contrato de quadros de entidade (`crm.quadro_comercial` + `kanban_universal.quadros_entidade`), sem importar diretamente o módulo Kanban (use `#core/quadros` / contratos compartilhados).
- A lista de negócios (`GET /crm/oportunidades`) aceita em `filtros` (JSON) o mesmo filtro do quadro, inclusive `categoriaDaEtapa`: Quadro e Lista têm a mesma barra no front.
- Sem configuração salva, o enriquecimento por CNPJ vem desligado quando nenhum campo do tenant recebe os dados.
- `src/workers/crm.worker.js` processa rotinas assíncronas (importação `.xlsx`, purga da lixeira após 30 dias, resumo de esfriando, enriquecimento automático por CNPJ e snapshot semanal de forecast). Mantenha jobs idempotentes e com acesso a dados sempre via `getTenantClient` após descoberta de tenants.
- `pnpm crm:reconcile` (`scripts/reconcile.js --modulo=crm`) semeia campos padrão, listas e pipelines Vendas/Pós-venda. Alterações em metadados padrão do CRM devem permanecer idempotentes no reconcile.
- Formulários públicos (`/public`) respeitam rate limit e geração de link via `FORMS_TOKEN_KEY`; alterações em LGPD/anonimização devem preservar a consistência descrita em [crm-historico-arquivo-e-lgpd.md](../../../docs/produto/crm-historico-arquivo-e-lgpd.md).

## Dinheiro e orçamentos

- Valores em centavos inteiros e percentuais em centésimos de ponto; descontos truncados no centavo e multiplicação em BigInt (`services/orcamento-calculo.service.js`). Total sempre calculado no back.
- Teto de desconto: chave `atendimento.vendas.teto_desconto` lida pelo id via `#core/configuracao-tenant` (sem importar o atendimento); a conta é `#shared/dinheiro/teto-de-desconto.js`, a mesma do motor de ferramentas. Detalhes em [crm-orcamentos.md](../../../docs/produto/crm-orcamentos.md).

## Validação

- Padrão: `pnpm check` (ou `pnpm test:unit` sem banco).
- Testes de integração de CRM com banco isolado: `CRM_DB_TESTS=1 pnpm test:crm:db` (sem a flag `CRM_DB_TESTS=1` os testes são pulados).
- Alterações de schema/tabelas: consulte [db-index.md](../../references/db-index.md) e rode `pnpm test:rls-coverage`, `pnpm test:fk-coverage` e `pnpm test:tenant-isolation`.

## Arquivos-modelo (Golden Files)

- **Read-model e SQL puro**: [crm-lead-read-model.js](../../../src/modules/nucleo/crm/adapters/crm-lead-read-model.js), [crm-lead-ciclo.sql.js](../../../src/modules/nucleo/crm/adapters/crm-lead-ciclo.sql.js)
- **Repositories e integrações**: [crm-oportunidades.repository.js](../../../src/modules/nucleo/crm/adapters/crm-oportunidades.repository.js), [cnpj-queue.adapter.js](../../../src/modules/nucleo/crm/adapters/cnpj-queue.adapter.js), [cnpj-brasilapi.provider.js](../../../src/modules/nucleo/crm/adapters/cnpj-brasilapi.provider.js)
- **Controllers e testes de DB**: [oportunidades.controller.js](../../../src/modules/nucleo/crm/controllers/oportunidades.controller.js), [oportunidades.db.test.js](../../../src/modules/nucleo/crm/controllers/oportunidades.db.test.js)
- **Worker e reconcile**: [crm.worker.js](../../../src/workers/crm.worker.js), [reconcile.js](../../../scripts/reconcile.js)
