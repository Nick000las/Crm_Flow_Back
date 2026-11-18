---
name: flow-kanban
description: Regras técnicas do módulo Kanban Universal (quadros nativos, permissões, fluxo de cards, dependências, lotes, histórico, arquivo, métricas e worker de e-mails). Usar ao alterar src/modules/nucleo/kanban-universal/ ou src/workers/kanban.worker.js; não usar para regras comerciais exclusivas do CRM.
---

# Módulo Kanban Universal

Regras técnicas do Kanban Universal. Combine com [flow-backend](../flow-backend/SKILL.md) e [multi-tenant.md](../../references/multi-tenant.md).

Documentação de referência: [docs/kanban-implementado.md](../../../docs/kanban-implementado.md), [docs/kanban-cards.md](../../../docs/kanban-cards.md), [docs/kanban-fluxo.md](../../../docs/kanban-fluxo.md) e [docs/produto/kanban.md](../../../docs/produto/kanban.md).

## Estrutura do módulo

- O Kanban nativo separa coordenação (`native-kanban.service.js`), regras (`native-kanban-rules.service.js`), casos de uso por assunto e SQL (`adapters/kanban.repository.js`).
- `schemas/flow.schema.js` valida regras de fluxo e lotes; `schemas/card.schema.js` valida metadados de cards (bloqueio, lead, links, anexos binários limitados, modelos, recorrência e automações); `services/flow-rules.js` concentra dependências, requisitos e cálculo de automações.

## Permissões e gestão de quadros

- DONO e MASTER gerenciam quadros e colunas; OPERADOR atua apenas nos quadros dos quais participa. Atribuições exigem participantes ativos do tenant.
- Participantes `leitor` consultam cards, comentários, histórico e arquivo, sem mutações no quadro. Revalide permissão também em recursos indiretos.
- Ao criar/editar quadros ou salvar equipe, inclua `context.userId` uma única vez como `editor`, independentemente da seleção do cliente, preservando permissões dos demais membros.
- Equipes grandes são persistidas em lote parametrizado com `unnest`, após validar todos os IDs ativos do tenant; preserve transação, remoção de atribuições e eventos após commit (não insira um participante por query).
- Modelos de quadro enviam `colunasIniciais` apenas na criação (até 10 nomes). Quadro, equipe e etapas são persistidos na mesma transação, com ordem desde zero e evento após commit; payload antigo sem etapas continua válido.

## Cards, `dados_extras`, arquivo e colaboração

- Preserve campos específicos dos tipos de quadro ao editar `dados_extras`. O PATCH de cards mescla campos do objeto e substitui arrays enviados. Não converta data de prazo sem horário para outro fuso.
- Preserve a verificação de `expectedUpdatedAt` e a política de conflito de cada operação; nunca sobrescreva silenciosamente uma edição que exige versão atual.
- Cards arquivados ficam fora do quadro e da reordenação ativa; restauração usa a etapa original. Colunas com cards arquivados não podem ser excluídas. Limite WIP é aviso, sem impedir operação.
- Edição de comentário pertence ao autor com acesso de edição ao quadro; exclusão mantém privilégios de gestão.
- Seguidores são alterados apenas por `PUT /kanban/cards/:id/seguir`, sempre para o usuário autenticado.
- Valide tenant do lead, etapas e participantes de regras antes de persistir metadados novos. Modelos ficam no mesmo armazenamento de cards e são separados das colunas na resposta do quadro.

## Fluxo nativo, dependências, lotes e métricas

- Configurações de fluxo ficam em `colunas.regras_fluxo`; o relógio `cards.etapa_desde` é mantido por trigger (nunca permita editar pelo body nem crie tabelas paralelas).
- Dependências usam apenas o snapshot do quadro autorizado e rejeitam ciclos. Cards bloqueados ou com dependências pendentes não podem avançar ou concluir (reordenar na mesma etapa continua permitido). Remova referências antes de excluir um card usado como dependência.
- Automações de coluna executam no backend após validar entrada, com prioridade das regras específicas do card. O prazo usa o fuso da empresa (lido como metadado de plataforma via `getAdminClient` com `tenantId` explícito). Tarefa criada por automação não dispara outra automação em cadeia; repetir o mesmo destino não duplica tarefas.
- Recorrência gera a próxima tarefa na transição para prazo concluído, na mesma transação, com datas de calendário e reiniciando checklist, bloqueio, dependências e próxima ação.
- `card.batch` serializa no mesmo lock/transação do quadro, valida todos os snapshots antes de escrever e reaproveita operações na mesma transação (versões intermediárias alteradas pela própria reordenação não são conflito externo). Publique um único evento do quadro após commit.
- `dependenciasResolvidas` na leitura lista apenas referências do mesmo quadro autorizado (incluindo arquivadas).
- Relatórios e `/metricas` usam o histórico (primeira conclusão + estado atual), excluem modelos e reordenações na mesma etapa, encerram permanências no arquivamento e mantêm arquivados concluídos nas métricas de entrega.

## Histórico, outbox e `kanban.worker.js`

- O gateway define o ator autenticado na transação; triggers gravam histórico e outbox junto da alteração, sem SMTP dentro da transação.
- O worker usa `getAdminClient` **somente** para descobrir tenants ativos com o módulo habilitado. Leitura, reserva (`SKIP LOCKED`) e confirmação da outbox passam sempre por `getTenantClient` com RLS.
- E-mails cobrem atribuição, menção explícita (`mencionados` com IDs separados do texto), seguidores, prazo do dia no fuso configurado e próxima ação (`next_action`, que exige responsável e usa dedupe por card/responsável/data/título).
- Antes de enviar, revalide acesso, participação, preferência de e-mail, estado/conclusão do card, correspondência da ação atual e lease. Use lotes limitados, reenvio com espera e `Message-ID` estável. Nunca envie ao autor nem a toda a equipe; nunca registre senhas, endereços ou conteúdo em logs; nunca use destinatários reais em testes.

## Validação

- Padrão: `pnpm check` (ou `pnpm test:unit` sem banco).
- Integração com banco isolado: `pnpm test:kanban:integration` (para testes de tempo real entre instâncias, defina `KANBAN_TEST_REDIS_URL`).
- Tabelas e schemas do módulo: consulte [db-index.md](../../references/db-index.md).

## Arquivos-modelo (Golden Files)

- **Coordenação e regras**: [native-kanban.service.js](../../../src/modules/nucleo/kanban-universal/services/native-kanban.service.js), [native-kanban-rules.service.js](../../../src/modules/nucleo/kanban-universal/services/native-kanban-rules.service.js), [flow-rules.js](../../../src/modules/nucleo/kanban-universal/services/flow-rules.js)
- **Lotes e recorrência**: [native-kanban-batch.service.js](../../../src/modules/nucleo/kanban-universal/services/native-kanban-batch.service.js), [recurrence.js](../../../src/modules/nucleo/kanban-universal/services/recurrence.js)
- **Schemas**: [card.schema.js](../../../src/modules/nucleo/kanban-universal/schemas/card.schema.js), [flow.schema.js](../../../src/modules/nucleo/kanban-universal/schemas/flow.schema.js)
- **Worker**: [kanban.worker.js](../../../src/workers/kanban.worker.js)
