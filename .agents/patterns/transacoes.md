# Transações, concorrência e eventos

## Regras

- O repository abre a transação e entrega `tx` ao callback do service; o service chama operações nomeadas com esse `tx`.
- Valide e grave na mesma transação, com lock ou restrição no banco quando dois pedidos podem competir.
- Lance erro dentro do callback para desfazer tudo.
- Preserve a política de conflito da operação com `expectedUpdatedAt`; nunca sobrescreva em silêncio.
- Grave o evento no outbox na mesma transação da mudança.
- Publique no Socket.IO só depois do commit; falha ao publicar não repete a gravação.
- Chame SMTP, IA, WhatsApp, Google e armazenamento fora da transação.
- Use `Promise.all` só com operações independentes e em quantidade limitada.
- Se resultado parcial serve, use `Promise.allSettled`.
- Troque uma query por item por lote (`unnest`, `createMany`).
- Faça job e consumidor idempotentes: a entrega acontece ao menos uma vez.
- Reserve item de fila com `FOR UPDATE SKIP LOCKED` e prazo de posse.

## Exemplar

- Decisão com lock: `src/modules/nucleo/crm/services/rodizio.service.js` e `src/modules/nucleo/crm/adapters/crm-rodizio.repository.js`
- Consumo único: `src/core/auth/login/services/password-recovery-transaction.service.js`
- Consumidor de eventos: `src/core/eventos/eventos.js`

## Armadilhas

- Dentro de `tx`, `Promise.all` não ganha tempo: tudo passa pela mesma conexão, em série.
- Dividir a transação em duas conexões perde atomicidade, RLS e lock.
- `Promise.all` falha no primeiro erro sem cancelar o resto.
- Não paralelize: validar e gravar, criar e usar o id, consumir código e trocar senha, travar e ler, commit e evento.
- Transação interativa tem prazo curto; para segurar uma trava de propósito, passe `timeout` ao `getTenantClient`.

## Validar

- Teste a disputa com barreira ou promise controlada, nunca com `setTimeout`.
