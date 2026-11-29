# Atendimento

> Estado em 29/11/2026. Fonte: código do back (`src/modules/nucleo/atendimento/`, `src/workers/atendimento.worker.js`) e a migration `0070_atendimento_base`.

## O que é

O Atendimento é o módulo das conversas com clientes pelo canal WhatsApp, pela API oficial da Meta. Neste marco (B4) ele existe só como esqueleto: o módulo está registrado com a key `atendimento`, as tabelas do canal estão na migration `0070_atendimento_base`, as três feature flags estão declaradas e a reconciliação confere o que o Assistente precisa do CRM. Não há rota de negócio, webhook, envio, armazenamento de mídia nem tela.

O atendimento não cria o bot. O usuário técnico do Assistente nasce só quando o MASTER liga `crm.assistente` (ver [Assistente](crm-assistente.md)).

## Features

### Módulo e flags

- Módulo `atendimento`, nome "Atendimento", registrado no catálogo de módulos.
- Três flags, todas desligadas por padrão. O MASTER liga o módulo e, por empresa, cada flag:
  - `atendimento.canal_whatsapp`: canal WhatsApp.
  - `atendimento.midia`: mídia da conversa (imagem, áudio, documento).
  - `atendimento.ia`: respostas da IA.
- Neste marco nenhuma das três muda comportamento, porque ainda não há rota nem consumidor que as leia.

### Tabelas (migration 0070)

Schema `modulo_atendimento`. Todas as tabelas têm `tenant_id`, RLS (`tenant_isolation`) e grant para `app_tenant`. Toda FK entre tabelas do módulo é composta por tenant.

- **Canal (`canais`)**: a conexão do tenant com um número de WhatsApp. Tem rótulo, número formatado, `phone_number_id` (único no banco inteiro, porque o webhook chega sem tenant e acha o tenant por ele), `waba_id`, token cifrado (a cifra entra no B6) e segredo de verificação do webhook (nullable; o B6 decide como guardá-lo). Estado `ativo`, `inativo` ou `erro`, padrão `inativo`. Tipo só `whatsapp`.
- **Contato do canal (`contatos_canal`)**: quem fala pelo canal, identificado pelo `wa_id` (um por canal). Guarda chave de telefone e nome de perfil, e pode apontar para a pessoa do CRM (`lead_id`) quando ela já foi identificada.
- **Conversa (`conversas`)**: liga canal, contato e, opcionalmente, pessoa e usuário atribuído. Status `aberta`, `pausada` ou `resolvida`. Modo de IA `shadow`, `autopilot` ou `desativado`, com padrão `shadow`. Guarda o fim da janela de 24 h da Meta e a data da última mensagem.
- **Mensagem (`mensagens`)**: direção (`entrada` ou `saida`), tipo (`texto`, `imagem`, `audio`, `documento` ou `template`), quem enviou na saída (`manual`, `ia`, `automacao` ou `template_hsm`), conteúdo, transcrição de áudio, status de entrega (`enviado`, `entregue`, `lido` ou `falhou`) e código de erro. O `external_id` (id da mensagem na Meta) é único por canal e serve para não duplicar o webhook. A mídia não tem URL nesta tabela: `arquivo_id` existe, mas sem FK até o B5.
- **Template HSM (`templates_hsm`)**: nome e idioma únicos por tenant, corpo, categoria da Meta (`marketing`, `utility` ou `authentication`) e status de aprovação, com padrão `pendente`. Pode ser de um canal ou valer para o tenant (canal nulo).

### Pessoa do CRM

A pessoa do CRM é referência solta: o atendimento não importa nada do CRM. Excluir a pessoa zera só `lead_id` no contato e na conversa, e a linha continua. A regra exige PostgreSQL 15 ou superior, por causa da lista de colunas no `ON DELETE SET NULL`.

### Exclusão e histórico

- Canal com contato ou conversa não é excluído: a exclusão é recusada e o canal se desativa pelo `estado`.
- Excluir a conversa leva as mensagens junto. Excluir o tenant leva tudo.
- Usuário excluído: a atribuição da conversa e o autor da mensagem viram nulos, e a linha fica.
- Duas tabelas de outros módulos apontavam para a conversa na 0001: `manipulation_flags` (IA) e `cobrancas_inchat` (pagamento in-chat). As FKs agora são compostas por tenant e mantêm a regra de exclusão de antes.
- A migration para se a 0001 tiver linha nas tabelas do atendimento: não apaga dado de ninguém.

### Reconciliação

O `reconciliar` do módulo confere se o tenant tem o que o Assistente precisa: módulo `crm` ativo, flag `crm.assistente` ligada e usuário bot existente. Não escreve nada e não falha por falta: devolve o relatório, com as pendências por código (sem dado pessoal). Pendências relatadas: `crm_modulo_inativo`, `crm_assistente_desligado` e `usuario_bot_ausente`.

### Worker

O `worker:atendimento` (serviço `worker-atendimento` no `compose.yaml`) sobe, conecta ao Redis e fica no ar. Não processa fila: as filas entram no B6.

## Estado

| Feature                                                  | Back                    | Front                | Flag                                | Origem |
| -------------------------------------------------------- | ----------------------- | -------------------- | ----------------------------------- | ------ |
| Módulo `atendimento` e catálogo de flags                 | pronto (esqueleto)      | não se aplica        | sempre registrado; flags desligadas | B4     |
| Tabelas de canal, contato, conversa, mensagem e template | pronto (migration 0070) | não se aplica        | sem flag própria                    | B4     |
| Reconciliação de dependências do CRM                     | pronto; só relata       | não se aplica        | sem flag própria                    | B4     |
| Worker `worker-atendimento`                              | esqueleto, sem filas    | não se aplica        | sem flag própria                    | B4     |
| Webhook da Meta e recebimento de mensagens               | não existe              | não se aplica        | `atendimento.canal_whatsapp`        | B6     |
| Armazenamento de mídia e tabela de arquivos              | não existe              | não se aplica        | `atendimento.midia`                 | B5     |
| IA (respostas, modo sombra e autopilot)                  | não existe              | não se aplica        | `atendimento.ia`                    | B7     |
| Telas do atendimento                                     | não existem             | plano do front no B9 | ver flags acima                     | B9     |

## Regras e limites

**Quem pode**

- Nenhuma rota neste marco, então nenhum papel tem acesso ainda.

**Números e valores fechados**

- Um `phone_number_id` por canal, no banco inteiro.
- Um contato por canal e `wa_id`. Um `external_id` por canal, em qualquer mensagem.
- Estado do canal: `ativo`, `inativo` (padrão) ou `erro`.
- Modo de IA da conversa: `shadow` (padrão), `autopilot` ou `desativado`.
- Faixa de migrations do módulo: `0070` a `0089`.

**Decisões do dono (29/11/2026)**

- Módulo com key `atendimento`, nome "Atendimento".
- Flags `atendimento.canal_whatsapp`, `atendimento.midia` e `atendimento.ia`, todas desligadas por padrão.
- O atendimento não cria o bot; o bot nasce só com `crm.assistente`.
- A pessoa do CRM é referência solta, com `ON DELETE SET NULL` só na coluna `lead_id`.
- Canal com histórico não é excluído: desativa-se por estado.

## Fica de fora

| Item                                                                             | Motivo                                                            | Quando volta |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------ |
| Webhook da Meta: verificação, assinatura, deduplicação e fila de entrada         | Entra com o canal WhatsApp de verdade, junto com a cifra do token | B6           |
| Armazenamento de mídia e tabela de arquivos (a FK de `arquivo_id` nasce com ela) | Marco próprio                                                     | B5           |
| IA: respostas, modo sombra e autopilot                                           | Marco próprio                                                     | B7           |
| Anonimização e retenção de conversa e mídia                                      | Marco próprio                                                     | B8           |
| Telas (inbox, canal, templates)                                                  | O plano do front sai no B9                                        | B9           |
| Envio e sincronização de templates HSM com a Meta                                | Sem marco definido                                                | Sem data     |
| Instagram                                                                        | Decisão do roadmap do bot                                         | Sprint 2     |

## Ideias de expansão e refinamento

> Sugestões para decidir, não decisões.

Nenhuma ideia registrada ainda.

## Mapa técnico

- **Módulo**: `src/modules/nucleo/atendimento/index.js` (objeto `atendimentoModule`), registrado em `src/api/modules.js`.
- **Constantes**: `src/modules/nucleo/atendimento/constants.js`. Os valores espelham os CHECKs da migration; mudar um é mudar o outro.
- **Reconciliação**: `src/modules/nucleo/atendimento/services/reconcile.service.js`, com `moduloAtivo`, `featureAtiva` e `buscarUsuarioBot` do core.
- **Migration**: `prisma/migrations/0070_atendimento_base/migration.sql`. Troca as tabelas `conversas`, `mensagens` e `templates_hsm` da 0001.
- **Worker**: `src/workers/atendimento.worker.js`; script `worker:atendimento` no `package.json`; serviço `worker-atendimento` no `compose.yaml`.
- **Testes**: `src/modules/nucleo/atendimento/atendimento.test.js` (unitários) e `atendimento.db.test.js` (banco, com `CRM_DB_TESTS=1`).
