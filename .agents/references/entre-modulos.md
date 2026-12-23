# Módulo novo e conversa entre módulos

Contrato completo no [MODULE_CONTRACT.md](../../MODULE_CONTRACT.md) §7; aqui, qual porta usar.

| Preciso de                  | Porta                                    | Exemplo                                                               |
| --------------------------- | ---------------------------------------- | --------------------------------------------------------------------- |
| Chamar outro módulo agora   | `apiPublica` + `obterApiPublica(key)`    | `src/modules/nucleo/crm/public-api.js`                                |
| Reagir a algo que aconteceu | `fonteDeEventos` + `registrarConsumidor` | `src/modules/nucleo/automacoes/services/consumidor.service.js`        |
| Mostrar conteúdo no Kanban  | `quadros` e `entidades`                  | `src/modules/nucleo/crm/services/quadro-comercial.service.js`         |
| Regra que o dono edita      | `configuracoes` + `lerConfiguracao`      | `src/modules/nucleo/crm/schemas/configuracoes-tenant.schema.js`       |
| Rota sem login              | `registerPublicRoutes` (`/public`)       | `src/modules/nucleo/crm/controllers/formulario-publico.controller.js` |
| Serviço de fora chama       | `registerWebhooks` (`/webhooks/<key>`)   | `src/modules/nucleo/atendimento/controllers/webhook.controller.js`    |
| Só a equipe da plataforma   | `registerAdminRoutes` (`/admin`)         | `src/modules/nucleo/atendimento/index.js`                             |
| Apagar dado da pessoa       | `anonimizarTitular`                      | `src/modules/nucleo/atendimento/services/anonimizacao.service.js`     |
| Liberar arquivo privado     | `autorizarArquivo`                       | `src/modules/nucleo/atendimento/services/arquivos.service.js`         |

## Quem depende de quem

- `atendimento` chama `crm` e `agenda`; `agenda` chama `crm` e `atendimento`; `automacoes` chama `crm` e `atendimento`.
- `crm` não chama ninguém: publica eventos e API.
- `kanban-universal` só conhece provedores de `#core/quadros`.
- O outro módulo pode estar desligado ou fora: quem chama decide o que fazer sem ele, e envio de marketing sem CRM não sai.

## Armadilhas

- Posição de evento é `(txid, seq)`, nunca a hora: ordenar por data perde evento de transação longa.
- Consumidor recebe o evento ao menos uma vez; após 5 falhas seguidas, ele vai para `evento_falho` e a fila anda.
- Processo fora da API (worker, script) chama `registrarModulos(MODULES)` antes de usar qualquer porta.
- Módulo novo só existe depois de entrar em `src/api/modules.js`; schema novo no banco exige grants ([banco](../skills/banco/SKILL.md)).
- Os contratos numerados (C1 a C15) estão em `docs/bot/contratos.md`: mude o código e o contrato juntos.
