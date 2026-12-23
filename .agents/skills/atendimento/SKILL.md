---
name: atendimento
description: Módulo de atendimento (webhook do WhatsApp, envio, inbox, bot, IA, ferramentas, mídia, transbordo, expurgo). Usar ao alterar src/modules/nucleo/atendimento/ ou src/workers/atendimento.worker.js.
---

# Atendimento, bot e WhatsApp

O módulo é dividido por funcionalidade: cada pasta tem suas camadas e, quando preciso, `registro.js`. Pastas em [mapa](../../references/mapa.md).

## Regras

Entrada:

- Valide a assinatura sobre o corpo cru e só enfileire; Redis fora é 503, para a Meta reenviar.
- Descubra a empresa pelo `phone_number_id`; módulo ou flag desligados descartam com 200.
- Deduplique pelo id da mensagem da Meta; repetição só refaz efeito idempotente pendente.
- Status de entrega nunca regride: use `ANTERIORES_DO_STATUS`.

Envio:

- Todo envio passa por `envio.service`; nunca chame o canal direto.
- Preserve a ordem por conversa e nunca reenvie `incerto` sozinho.
- Fora da janela de 24 h, só template; marketing respeita opt-out e não sai se o CRM não responder.
- Contato bloqueado cala bot e automação, não o envio manual.

Bot e IA:

- Decida quem responde só em `quemResponde`: a ordem das regras é o contrato.
- Pessoa que respondeu ou transbordo pendente calam o bot até alguém devolver a conversa.
- Chame IA só por `ia.service`; trate `semIA` (sem teto definido, a IA fica bloqueada).
- Modelo novo entra em `PRECOS_IA`; fora da tabela de preços, a IA é recusada.
- Mascare dado pessoal antes do modelo e nunca grave nem logue o prompt.
- Ferramenta recebe empresa e ator do motor, tem entrada Zod estrita e nasce desligada; fora do modo automático, só sugere.

Dados:

- Mídia fica no armazenamento privado e segue a visibilidade do inbox; o BOT não lê arquivo.
- PDF de terceiro só é lido em processo filho, com prazo e teto de memória; nunca na API, no worker ou em thread.
- Cifre o token do canal com `CANAL_TOKEN_KEY` e decifre só na hora de usar.
- Anonimização é idempotente, apaga a mídia fora da transação e roda mesmo com o módulo desligado; expurgo só roda se a empresa ligou, e anonimiza em vez de apagar.
- Aviso em tempo real leva só ids e nunca lança erro; de fora do inbox, importe `tempo-real.publico.js`.

## Exemplar

- Funcionalidade completa: `src/modules/nucleo/atendimento/etiquetas/registro.js` e a pasta dela
- Repository: `src/modules/nucleo/atendimento/respostas-rapidas/adapters/respostas-rapidas.repository.js`
- Job: `src/modules/nucleo/atendimento/envio/services/fila-de-envio.service.js`
- Ferramenta: `src/modules/nucleo/atendimento/ferramentas/etiquetar.ferramenta.js`, registrada em `src/modules/nucleo/atendimento/ferramentas/catalogo.js`
- PDF isolado: `src/modules/nucleo/atendimento/conhecimento/documentos/extracao/pdf-isolado.js`
- Teste de banco com canal falso: `src/modules/nucleo/atendimento/envio-ordem.db.test.js`

## Armadilhas

- `jobId` do BullMQ não aceita `:`, e job retido bloqueia o mesmo id: reagendar exige sufixo.
- A chamada de IA que cruza o teto passa; a próxima é barrada.
- `metricas/` e `arquivos-enviaveis/` leem tabelas do CRM direto: é exceção, não modelo.
- Não logue `erro.message` nem `job.data` da entrada: levam texto e telefone.
- `docs/bot/contratos.md` tem mais de 3 mil linhas: busque o contrato (`rg "^#+ .*C8" docs/bot/contratos.md`). O topo de `docs/produto/atendimento.md` está atrasado; confira no código.

## Validar

- `pnpm exec vitest run src/modules/nucleo/atendimento`; com banco, veja [testes](../../patterns/testes.md) e defina também `CANAL_TOKEN_KEY`.
