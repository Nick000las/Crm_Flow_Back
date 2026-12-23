# Logs, monitoramento e dado pessoal

## Regras

- Logue ids, contagens e códigos; nunca telefone, e-mail, documento, nome, texto de mensagem, token ou senha.
- Use `request.log` na API e o `console` protegido nos workers; não crie outro logger nem outro redator.
- Processo novo chama `iniciarObservabilidade` logo depois de `loadEnv()`.
- Redija URL com `redigirUrl`, nunca com `redigirTexto`.
- Parâmetro de query novo com texto do cliente entra em `PARAMETROS` de `src/core/observabilidade/constants.js`.
- Erro ao cliente nunca leva stack, SQL ou mensagem interna.
- Evento, outbox e fila levam só ids e códigos.
- Módulo que guarda dado de uma pessoa implementa `anonimizarTitular`, idempotente e devolvendo só contagens.

## Exemplar

- Redação: `src/core/observabilidade/redacao.js`
- Worker: `src/workers/kanban.worker.js`
- Anonimização: `src/modules/nucleo/atendimento/services/anonimizacao.service.js`

## Armadilhas

- A redação não reconhece nome de pessoa solto numa frase.
- Serializador do pino que lança erro derruba o processo.
- Erro de validação repete o valor recebido: não logue a mensagem crua.

## Validar

- `pnpm exec vitest run src/core/observabilidade src/api/url-para-log.test.js`
