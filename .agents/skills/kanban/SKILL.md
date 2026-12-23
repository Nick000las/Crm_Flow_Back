---
name: kanban
description: Kanban Universal (quadros, equipe, cards, fluxo, dependências, lote, histórico, métricas, lembretes e quadros de outros módulos). Usar ao alterar src/modules/nucleo/kanban-universal/ ou src/workers/kanban.worker.js; não usar para regra comercial do CRM.
---

# Kanban Universal

## Regras

Acesso:

- DONO e MASTER gerem quadros e colunas; OPERADOR atua só nos quadros de que participa.
- `leitor` só consulta, inclusive em comentário, histórico e arquivo.
- Trave o quadro antes de conferir a participação, para a revogação em andamento valer.
- Ao salvar equipe, inclua o autor uma vez como `editor` e preserve a permissão dos demais.
- Responsável e participante são usuários ativos da empresa; remover o membro zera o responsável dos cards dele.
- Comentário só é editado pelo autor com edição no quadro; a gestão pode excluir.
- Seguir card vale só para o usuário autenticado (`PUT /kanban/cards/:id/seguir`).

Cards e fluxo:

- PATCH mescla as chaves de `dados_extras` e substitui os arrays enviados; preserve as chaves do tipo do quadro.
- Prazo sem hora não muda de fuso; automação de prazo usa o fuso da empresa.
- Card bloqueado ou com dependência pendente não muda de etapa; reordenar na mesma etapa pode.
- Dependência só aponta para card do mesmo quadro, sem ciclo; remova a referência antes de excluir o card.
- Card arquivado sai do quadro e da ordem, volta à etapa original e impede excluir a coluna.
- Limite WIP é aviso, não impede.
- `etapa_desde` é do trigger: não aceite pelo corpo.
- Automação roda no back após validar; tarefa criada por automação não dispara outra.
- Recorrência gera a próxima tarefa na transição para concluído, na mesma transação.
- Lote valida todas as versões antes de gravar e publica um evento só.
- Métrica conta a primeira conclusão, ignora modelos e reordenação, e mantém arquivados concluídos.

Avisos:

- Histórico e outbox são gravados por trigger, com o ator definido na transação.
- Antes de enviar e-mail, revalide acesso, preferência, estado do card e posse; nunca envie ao autor nem à equipe toda.
- Operação aninhada repassa `tx` e `notificacoes`; só a chamada externa notifica, após o commit.

## Exemplar

- Coordenação, lock e aviso: `src/modules/nucleo/kanban-universal/services/native-kanban.service.js`
- Caso de uso: `src/modules/nucleo/kanban-universal/services/native-kanban-card-movement.service.js`
- Regras puras: `src/modules/nucleo/kanban-universal/services/flow-rules.js`
- Schema: `src/modules/nucleo/kanban-universal/schemas/card.schema.js`
- Quadro vindo de outro módulo: `src/modules/nucleo/kanban-universal/testing/provedor-falso.js`

## Armadilhas

- `card.move` com versão velha grava mesmo assim e devolve `conflito: true`; editar, arquivar e lote recusam.
- Sair da etapa e voltar repete a automação e cria outra tarefa.
- E-mail (`KANBAN_EMAIL_ENABLED`) e lembrete no sino rodam no servidor HTTP; o `worker:kanban` só faz a varredura diária de vínculos.
- O vínculo com outro módulo só sai por `comVinculo`, que passa pelo provedor; `present()` o esconde de propósito.

## Validar

- `pnpm exec vitest run src/modules/nucleo/kanban-universal`; com banco e Redis, veja [testes](../../patterns/testes.md).
- Contratos: [kanban-implementado](../../../docs/kanban-implementado.md), [cards](../../../docs/kanban-cards.md), [fluxo](../../../docs/kanban-fluxo.md) e [produto](../../../docs/produto/kanban.md).
