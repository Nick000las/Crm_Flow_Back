---
name: agenda
description: Agenda (reservas, expediente, link público, lista de espera, Google Agenda) e automações (gatilhos por etapa, data e tempo). Usar ao alterar src/modules/nucleo/agenda/, src/modules/nucleo/automacoes/ ou src/workers/agenda.worker.js.
---

# Agenda e automações

## Regras

Reserva:

- Grave e remarque só dentro de `naTravaDoRecurso`; o `EXCLUDE` do banco é a garantia final.
- Dentro da trava, nesta ordem: confira a chave de idempotência, expire vencidas, valide o horário, grave, publique o evento.
- Chave repetida só vale com o mesmo recurso e início; senão é 409.
- Calcule expediente, data e limite diário no fuso da empresa (`fuso.js`); hora inexistente é `null`.
- Cadastro é só da gestão; agendar, remarcar e cancelar é também do OPERADOR (`controllers/acesso.js`).
- Outro módulo usa só `obterApiPublica('agenda')`; quem chama confere módulo e permissão.
- Lista de espera só avisa, nunca reserva; quem envia é o atendimento.

Link público:

- Responda o mesmo 404 e o mesmo sucesso, sem revelar se a pessoa existe.
- Mantenha os limites por IP, link e telefone e o campo isca.
- Guarde do token só o hash e a cópia cifrada.

Google:

- Falha do Google nunca impede reserva: use o último horário ocupado conhecido.
- O consumidor só marca a fila; o worker compara com o estado atual, e só reserva confirmada vira evento.
- Ignore na leitura os eventos criados pelo próprio sistema.
- Cifre os tokens com chave versionada e nunca os logue.

Automações:

- Registre a execução antes de agir (`ON CONFLICT DO NOTHING`): no máximo uma vez, sem repetir após erro.
- Preserve as travas: anti-laço, cascata, opt-out, bloqueio e teto de mensagens; envio é só template.
- A ação roda em nome do DONO ativo que salvou a configuração.
- Reconfira o contexto ao executar e ao aprovar; só impedimento passageiro reagenda.

## Exemplar

- Rota: `src/modules/nucleo/agenda/controllers/reservas.controller.js`
- Service: `src/modules/nucleo/agenda/services/reservas.service.js`
- Repository: `src/modules/nucleo/agenda/adapters/agenda-reservas.repository.js`
- Fila com posse: `src/modules/nucleo/agenda/google/services/sincronizacao.service.js`
- Concorrência: `src/modules/nucleo/agenda/reservas.db.test.js`
- Automação: `src/modules/nucleo/automacoes/services/motor.service.js`

## Armadilhas

- Nenhum job chama `expirarReservasPendentes`: toda leitura precisa tratar a pendente vencida como livre.
- `confirmarReserva` não revalida bloqueio nem expediente; remarcar zera a confirmação do cliente.
- Automações rodam no `worker:atendimento`; lembretes e avisos de vaga moram em `atendimento/`, mas rodam no `worker:agenda`.
- Aprovação manual pula anti-laço, cascata e horário.
- `agendamento` é um módulo vazio; o ativo é `agenda`.
- O contrato das automações está em `docs/bot/contratos.md` (C15), não em `docs/produto/`.

## Validar

- `pnpm exec vitest run src/modules/nucleo/agenda src/modules/nucleo/automacoes`; com banco, veja [testes](../../patterns/testes.md).
- Regra funcional: [docs/produto/agenda.md](../../../docs/produto/agenda.md).
