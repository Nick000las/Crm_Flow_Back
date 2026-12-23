---
name: crm
description: Módulo CRM (leads, oportunidades, funis, visibilidade D4, campos, quadro comercial, formulários, forecast, orçamentos, outbox, worker e reconcile). Usar ao alterar src/modules/nucleo/crm/, src/workers/crm.worker.js ou scripts/reconcile.js.
---

# CRM

## Regras

Acesso, cada camada só restringe a anterior: módulo contratado, papel, flag, permissão por campo, funil visível (D4).

- Funil oculto não aparece para OPERADOR nem BOT em lugar nenhum: quadro, lista, ficha, busca, total, contagem, forecast, exportação.
- Leia pessoa por `fonteLeadsVisivel`, que já anula o campo comercial da oportunidade oculta.
- Rota fora de `/crm/leads/:id` e `/crm/oportunidades/:id` filtra D4 à mão: o hook só cobre essas duas.
- Passe o papel até o service: sem papel (job, chamada interna), nada é oculto.
- Campo oculto não sai na resposta; campo "só ver" no corpo é 403. Para o BOT, só vale o que foi liberado.

Pessoa e oportunidade:

- Reutilize `crm-lead-read-model.js` em busca, detalhe e lista; não recrie tabela antiga de lead.
- A oportunidade principal é calculada, nunca escolhida: aberta mais recente em Vendas, senão última ganha, senão a mais recente.
- Mexeu em oportunidade: chame `recalcularPessoa` na mesma transação.
- `GET /crm/oportunidades` aceita os mesmos `filtros` do quadro; filtro novo entra nos dois.

Eventos e jobs:

- Grave em `crm_event`, só com ids, na mesma transação da mudança.
- O quadro comercial fala com o Kanban por `#core/quadros`, sem import do módulo.
- `reconciliar` semeia campos, listas, funis, regras e BOT: mantenha idempotente.
- Job acessa dado por `getTenantClient`, depois de descobrir as empresas.
- Anonimização grava as pendências dos outros módulos na mesma transação.

Dinheiro:

- Valor em centavos inteiros, percentual em centésimos de ponto, multiplicação em BigInt, desconto truncado no centavo.
- Calcule o total sempre no back.
- Teto de desconto usa `src/shared/dinheiro/teto-de-desconto.js`, a mesma conta do bot; leia a chave por `#core/configuracao-tenant`.

## Exemplar

- Recurso simples: catálogo, em [backend](../backend/SKILL.md).
- Leitura com D4: `src/modules/nucleo/crm/adapters/crm-lead-read-model.js`
- SQL reutilizável: `src/modules/nucleo/crm/adapters/crm-lead-ciclo.sql.js`
- Fila e serviço externo: `src/modules/nucleo/crm/adapters/cnpj-queue.adapter.js` e `src/modules/nucleo/crm/adapters/cnpj-brasilapi.provider.js`
- Cálculo de dinheiro: `src/modules/nucleo/crm/services/orcamento-calculo.service.js`
- Função para outro módulo: `src/modules/nucleo/crm/public-api.js`

## Armadilhas

- Importação roda com `attempts: 1`: repetir sozinha duplicaria leads.
- Formulário público responde igual para qualquer motivo de indisponibilidade; não detalhe o erro.
- Link de formulário depende de `FORMS_TOKEN_KEY`; trocar a chave invalida os links já cifrados.
- Contagem de uso de opção de lista considera todas as oportunidades, não só a principal.
- Os nomes `crm.deals_v1`, `forms_v1` e `forecast_v1` dos planos antigos não existem.
- "Lead" na API e "pessoa" nos documentos são a mesma coisa.

## Validar

- `pnpm exec vitest run src/modules/nucleo/crm`; com banco, veja [testes](../../patterns/testes.md).
- Regra funcional por área: `docs/produto/crm-*.md`, pelo índice [docs/produto](../../../docs/produto/README.md).
