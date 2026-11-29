# Handoff para o front: B3 (Esfriar por pipeline, origem Instagram e API pública)

Plano: docs/bot/contratos.md (C3 e C7) e docs/bot/sprint-0.md (S0-05 e S0-11). Antes: [B2](handoff-front-b2.md).

## O que mudou

- Dias de esfriar passam a ser por pipeline (FB5). Sem `pipelineId`, tudo continua como antes: vale o pipeline padrão (Vendas).
- A origem do registro ganhou "Instagram" (`instagram`, migration `0053`). O rótulo chega pelo catálogo de origens (ver abaixo).
- A API pública do CRM para o atendimento é só de back. Não tem tela, não tem rota HTTP e nada dela precisa de handoff visual.

## FB5: dias de esfriar por pipeline

### Seletor de pipeline na tela de inatividade

Use a lista de `GET /crm/configuracoes/pipelines` para montar o seletor. Ao trocar de pipeline, passe o `id` em `?pipelineId=`.

### GET /crm/configuracoes/inatividade?pipelineId=

Autenticado. Qualquer papel lê. Atrás da flag `crm.inatividade`.

- Sem `pipelineId`: pipeline padrão (Vendas), como antes.
- Resposta: a lista de todos os status do pipeline, na ordem configurada, ativos e inativos. Cada item traz `id`, `key`, `label`, `color`, `category`, `ativo` e `dias` (número, ou `null` = desligado).
- Só os status de `category: "aberto"` são configuráveis. Ganho e perdido vêm com `dias: null`: mostre-os sem campo editável, ou em modo somente leitura.

### PUT /crm/configuracoes/inatividade?pipelineId=

Corpo: `{ "status": { "<key>": 5, "<key2>": null } }`.

- Parcial: só os status enviados mudam. Status fora do mapa não mudam.
- Resposta 200: a lista completa do pipeline, já com os dias novos. Use essa resposta para atualizar a tela.
- Só DONO e MASTER. OPERADOR recebe 403 `FORBIDDEN`. A ordem é: papel primeiro, flag depois.

Erros (todos no envelope padrão):

| Status                  | Quando                                       | O que vem                                                                                        |
| ----------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 400 VALIDATION_ERROR    | `pipelineId` que não é UUID                  | Mensagem "Id de pipeline inválido" (em `error.fields`)                                           |
| 404 RESOURCE_NOT_FOUND  | Pipeline inexistente ou de outra empresa     | Mensagem "Pipeline não encontrado"                                                               |
| 400 VALIDATION_ERROR    | Chave de status que não existe no pipeline   | `error.fields["status.<key>"]` = `["Status \"<key>\" não existe"]`                               |
| 400 VALIDATION_ERROR    | Dias num status fechado (ganho ou perdido)   | `error.fields["status.<key>"]` = `["\"<Nome>\" é um status fechado (<categoria>) e não esfria"]` |
| 400 VALIDATION_ERROR    | Dias que não são inteiro, ou fora de 1 a 365 | Mensagem de validação do campo (em `error.fields`)                                               |
| 403 FORBIDDEN           | Papel OPERADOR                               | `error.message` = `"Permissão insuficiente para esta ação"`                                      |
| 403 FEATURE_NOT_ENABLED | Flag `crm.inatividade` desligada             | `error.details.featureKey` = `"crm.inatividade"`                                                 |

- Com 403 `FEATURE_NOT_ENABLED`, não mostre a tela.
- Os erros 400 de status são dados de um PUT parcial. Mantenha o que o usuário digitou e mostre o erro no campo do status.

### Campo de dias no editor de status do pipeline

Rota: `PUT /crm/configuracoes/pipelines/:id/status/:opcaoId`.

Corpo: `{ "staleDays": 5 }`, `{ "staleDays": null }` ou outros campos da edição (nome, cor, categoria, etc.). É parcial: envie só o que mudou.

- `staleDays` aceita de 1 a 365 (inteiro) ou `null` (desliga). Só vale para status com categoria `aberto`.
- Status `ganho` ou `perdido` com número dá 400 (`error.fields.staleDays`, "Status da categoria \"<categoria>\" não esfria"). Com `null`, passa.
- Mostre o campo de dias só quando a categoria do status for `aberto`. Se o usuário trocar a categoria para ganho ou perdido, envie `staleDays: null` no mesmo PUT.
- **Gravar dias exige a flag `crm.inatividade`.** Com `staleDays` no corpo (inclusive `null`) e a flag desligada, o PUT responde 403 `FEATURE_NOT_ENABLED` (`error.details.featureKey` = `"crm.inatividade"`) e não grava nada. Sem `staleDays` no corpo, a flag não importa e os outros campos salvam normalmente. Só mostre o campo de dias se a flag estiver ligada.
- **A resposta deste PUT não traz `staleDays`.** Não tente atualizar o campo com o retorno dele. Depois de salvar, releia os dias por `GET /crm/configuracoes/inatividade?pipelineId=`.

### Criar status com dias

`POST /crm/configuracoes/pipelines/:id/status` (e `POST /crm/configuracoes/listas/status`, para o pipeline padrão) aceita `staleDays` opcional, de 1 a 365.

- Só para categoria `aberto`. Status `ganho` ou `perdido` com número dá 400 (`error.fields.staleDays`).
- Com `staleDays` e a flag `crm.inatividade` desligada: 403 `FEATURE_NOT_ENABLED`, sem criar o status.
- Sem o campo, o status nasce com os dias desligados (`null`), como antes.

### Status fechado com `dias` no GET

O `GET /crm/configuracoes/inatividade` pode trazer `dias` com número num status `ganho` ou `perdido` (um valor de antes de a categoria mudar). É inerte: status fechado não esfria. O front ignora esse valor e mostra esses status sem campo editável.

### Dias sugeridos em pipeline novo

- Pipeline novo de Vendas: Novo = 1 dia.
- Pipeline novo de Atendimento: Aguardando início = 1 dia, Em atendimento = 5 dias.
- Status fechados nascem com `null`.
- Pipelines que já existiam não mudam. O dono ajusta na tela.
- O front não calcula nada: mostre o valor que vier.

## Origem "Instagram"

- O catálogo de origens do registro vem em `GET /crm/configuracoes/lgpd`, no campo `origensRegistro: [{ key, label }]`. A lista tem `formulario`, `importacao`, `whatsapp`, `instagram`, `manual` e `api`.
- O rótulo é "Instagram" (chave `instagram`). Use o `label` da resposta.
- Essa rota exige a flag `crm.lgpd`. Se ela estiver desligada, o catálogo não vem por aqui. As opções do campo de origem também vêm da definição de campos, então use o que vier do schema.
- Atenção: "Instagram" também existe na lista **Fonte do lead** (Configurações → Listas, `fonte_lead`). São duas listas diferentes: origem do registro (`origem_registro`, imutável, gravada pelo canal) e fonte do lead (lista configurável). Não misture os valores.

## API pública do CRM: sem tela

- A API pública para o atendimento (`obterApiPublica('crm')`, contrato C3) é usada só pelo módulo de atendimento. Não existe rota HTTP nem tela para ela.
- Não crie tela, menu ou rota para essa API. Ela aparece para o usuário só pelos efeitos que já têm tela: autoria "Assistente" (B2), origem "Instagram" e os dados que o Assistente grava.
- Detalhes das funções e regras: [Assistente](../produto/crm-assistente.md).

## Fora desta entrega

- Tela própria para a API pública: não existe e não vai existir neste marco.
- Identificar pessoa pelo Instagram (`handle`): depois da Sprint 0.
- Filtro do seletor de membros do Kanban (papel BOT): é do dev do Kanban, como no B2.
- D4 (visibilidade por pipeline) no resumo de esfriando e na checagem de duplicados: pendência do back.

## Como dividir o trabalho

- Planejamento: Opus.
- Regras de exibição (seletor por `?pipelineId=`, campo de dias só em status aberto, tratamento dos erros 400 e 404, releitura depois de salvar): Opus, esforço médio.
- Telas e testes (seletor, campo de dias no editor de status, testes das regras): Sonnet.
- Textos (rótulos, mensagens de erro na tela, rótulo "Instagram"): Haiku.
