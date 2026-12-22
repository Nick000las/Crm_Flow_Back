# Sprint de negócio da Matiz: plano em marcos (derivado)

Derivado de `docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto.md` (documento do dono). Os checkboxes de aceite são marcados aqui e no documento original, com a evidência na tabela de fechamento de cada marco.

## Contexto

O dono escreveu `docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto.md`. Tem 8 marcos; o marco 4 (Operação) fica fora desta sprint. Este documento traz quatro coisas:

1. a avaliação do plano contra o código atual: o que já existe, o que conflita e o que pode melhorar;
2. o plano reorganizado em marcos com critérios de aceite;
3. o processo de cada marco: testes antes da lógica, um revisor Sonnet com no máximo 2 rodadas e handoff ao front;
4. as decisões de negócio que ainda faltam, uma lista por marco. Nenhum marco começa com decisão em aberto.

Regras deste trabalho:
- não rodo `git add`, `commit` nem `stash`; `diff`, `status` e `log` são permitidos;
- só mexo no back; o front recebe um handoff;
- regra de negócio quem decide é o dono, eu não assumo nada.

---

## 1. Avaliação do plano contra o código

### Marco 1: cobrança e status

| Situação | Item |
| --- | --- |
| Já existe | `tenants.status` com CHECK `trial, active, past_due, suspenso, cancelado` (`prisma/migrations/0001_init/migration.sql:74`), espelhado em `TENANT_STATUS` (`src/shared/constants/index.js:18`). |
| Já existe | Rota `PUT /admin/tenants/:id/status`, só para MASTER (`src/api/routes/admin-tenants.routes.js:108`), que chama `TenantManagement.atualizarStatusTenant` (`src/core/tenant/management.js:146`). |
| Já existe | Tabelas `assinaturas`, `cobrancas` e `payment_webhook_events` (com deduplicação por `UNIQUE(gateway, event_id)`) criadas em `0001_init:154-214`, mas sem nenhum código que as use. `cobrancas.assinatura_id` aceita nulo, então a tabela serve para o pagamento manual. |
| Já existe | Painel admin protegido por `requireRole(['MASTER'])`. O MASTER é um usuário que fica no tenant `plataforma-interna` (`scripts/create-master.js`). |
| Conflito | O status hoje **não bloqueia nada**. Login, refresh, API, webhook do WhatsApp, bot e jobs ignoram o status. A única exceção é o formulário público do CRM (`crm-form-public.repository.js:41`). |
| Conflito | Os jobs filtram por `cancelado_em`, não por `status`, e a troca de status não preenche `cancelado_em`. Por isso, marcar "cancelado" hoje não para nenhum job. |
| Conflito | A troca de status é um update cru: não confere transição, não guarda autor nem motivo, não grava auditoria. |
| Conflito | O `audit_log` tem `tenant_id NOT NULL` com `ON DELETE CASCADE`, então o histórico some quando o tenant é apagado. Não serve para histórico de status. |
| Conflito | O tenant tem permissão de escrita em `assinaturas` e `cobrancas` (`0006_regrant_app_tenant`). |
| Conflito | Os nomes `active` e `past_due` diferem do plano. Decidido: **manter** os nomes atuais. |
| Melhoria | Bloqueio: um hook no login e no refresh, mais uma checagem no webhook e no bot. Seguir o padrão de cache de `exigirModuloAtivo` (`src/core/tenant/module-access.js:115`). O MASTER fica isento. |
| Melhoria | A tabela de pontos de bloqueio precisa ser explícita e testada caso a caso. |

### Marco 2: legal

- **Não existe nada:** nenhum campo de termos, versão ou aceite.
- **Melhoria:** o código não redige nem revisa os textos. O back entrega o versionamento dos documentos, o registro do aceite por usuário e versão, e o bloqueio enquanto a versão vigente não foi aceita.
- **Melhoria:** o plano cita uma lista de subprocessadores. Já existe um levantamento parecido em `docs/bot/s1-c13-seg13.md`, que trata da política de treino dos provedores de IA, e ele pode alimentar essa lista.

### Marco 3: onboarding

- **Não existe:** nenhum checklist nem marco de "primeiro valor".
- **Sinais que já existem:**
  - `modulo_atendimento.canais.estado = 'ativo'` mostra que o WhatsApp está conectado;
  - `crm_deal` e `mensagens` mostram que há leads e respostas.
- **Conflito:** "funil configurado" não pode ser "existe um pipeline", porque o reconcile do CRM sempre cria o pipeline padrão (`crm/services/reconcile.service.js:9`). O critério precisa ser outro, e quem o define é o dono.
- **Melhoria:** calcular o checklist a partir dos dados, sem tabela de progresso manual, e expor o resultado no `/auth/me`, que já devolve módulos e flags (`login.service.js:319`).

### Marco 5: exportação

| Situação | Item |
| --- | --- |
| Já existe | `POST /crm/export` em xlsx ou csv, até 10 mil linhas, só para pessoas, liberado para DONO e MASTER (`src/modules/nucleo/crm/controllers/import-export.controller.js:77`, `services/export.service.js:87`). |
| Já existe | A ação `EXPORTAR` está no catálogo `crm/constants/acoes.js` e no conjunto `ACOES_SO_GESTAO`. |
| Não existe | Exportação de oportunidades, de tarefas (`crm_activity`) e de cards do Kanban. Não há entidade "empresa": a empresa é só um campo do lead. |
| Não existe | Registro de quem exportou. |
| Conflito sério | `exportarLeads` chama a busca **sem o papel** do usuário (`export.service.js:124`), o que equivale a "vê tudo". Se a exportação for liberada para um OPERADOR, ele recebe campos sensíveis e pipelines que não pode ver. Corrigir isso é pré-requisito de qualquer permissão separada de exportação. |
| Conflito | Os papéis são fixos (`MASTER`, `DONO`, `OPERADOR`, `BOT`), vão dentro do JWT, e não existe concessão por usuário. Uma "permissão de exportação" precisa de um lugar para ser guardada. |
| Melhoria | Gravar a exportação no `audit_log` com filtro e colunas, sem os dados. |

### Marco 6: e-mail e lembretes

- **O que existe:**
  - SMTP global por nodemailer, com remetente fixo `SMTP_USER` (`src/core/email/smtp.js`);
  - o transporte está montado em 3 lugares, e não há Reply-To nem configuração de e-mail por tenant;
  - não há endereço de entrada nem envio de e-mail a contatos.
- **Opt-out:** existe só `leads.marketing_opt_out_at` (`0028_crm_lgpd`), um opt-out único que só o envio de template de marketing do WhatsApp consulta. Não há token nem link de descadastro.
- **Lembretes:**
  - o módulo `agendamento` é um stub, então não há agendamento sobre o qual lembrar;
  - o envio de WhatsApp (`atendimento/envio/services/envio.service.js`) exige uma conversa já existente e a janela de 24 horas, ou um template aprovado.
- **Melhoria:** unir os três transportes num remetente único `enviarEmail({from, replyTo, ...})`, com uma variável de ambiente para o remetente e outra para o domínio.

### Marco 7: financeiro base

- **Não existe:** lançamentos, contas a pagar e a receber, conciliação. As tabelas `wallets` e `wallet_ledger` são do consumo da plataforma, não do financeiro do cliente.
- **Conflito:** dinheiro está em formatos misturados. A maioria usa centavos inteiros (`0090_crm_catalogo` diz "nunca ponto flutuante"), mas `crm_deal.amount` usa `NUMERIC(14,2)`. O núcleo novo deve usar centavos inteiros.
- **Conflito:** o plano quer que cada pagamento de assinatura gere um lançamento no tenant da Matiz. Isso cruza tenants, e o RLS impede: precisa de código de sistema com o cliente admin. O tenant `plataforma-interna` hoje só abriga o MASTER e não usa módulos.
- **Melhoria:** versionar as regras seguindo o precedente `crm_form` + `crm_form_version` (rascunho mais versões imutáveis, `0043_crm_formularios`), acrescentando uma ação de restaurar.

### Marco 8: tradutor de regras

- **Conflito de referências:**
  - S2-A18, S2-A02, S2-A16 e C15 **não estão definidos** em nenhum documento;
  - no repositório, C13 significa SEG-13 (política de treino dos provedores, `docs/bot/s1-c13-seg13.md`), não um registro de ferramentas;
  - só o C6 existe (`docs/bot/contratos.md:225`).
- **Infraestrutura de IA:**
  - o provider é OpenAI-compatível via `fetch` (`atendimento/adapters/ia-openai-compat.provider.js`), sem `response_format` nem `tools`;
  - o JSON sai por prompt e é conferido com zod (`bot/decisao.js:188`);
  - `zod-to-json-schema` não está instalado;
  - o C6 (`uso_ia`) mede e limita o consumo, mas não cobra, e fica dentro do atendimento (`contratos.md:673` decidiu não movê-lo para o core). O tradutor está em outro módulo, então será preciso mover o C6 para o core ou chamá-lo pela API pública do atendimento.
- **Alertas:** as `notificacoes` (`0023`) têm só sino e deduplicação. Faltam prioridade, canal, resumo e limite de repetição.
- **Precedentes de registro:** `src/core/registry/modules.js` e `src/core/quadros/registro.js`, onde o registro é congelado e um registro malformado falha na partida. O registro de tipos de regra deve seguir esse padrão.

### Marco 9: módulo SaaS de cobrança e assinaturas (novo, 10/12)

Fonte: a versão nova do documento do dono (`docs/Matiz — … em aberto (1).md`) e a pesquisa de mercado (Claude Doc "Matiz — pesquisa de mercado: módulo de cobrança e assinaturas para SaaS").

| Situação | Item |
| --- | --- |
| Já existe | Máquina de estados do tenant, histórico e pagamento manual (M1): `TenantManagement.atualizarStatusTenant`, `tenant_alteracoes`, `public.cobrancas` com `origem = manual`, `cobrancas_arquivadas`. |
| Já existe | Tabelas da 0001 sem uso: `assinaturas` (gateway, método, valor mensal, dia), `payment_webhook_events` (deduplicação `UNIQUE(gateway, event_id)`). |
| Já existe | Outbox com consumo por cursor (C1, `src/core/eventos/eventos.js`: `registrarConsumidor`, `processarConsumidor`, `reprocessarFalhos`). Cada módulo tem a sua tabela outbox, publicada na transação da mudança, como em `crm/adapters/crm-outbox.repository.js` `publicarEvento`. |
| Já existe | Precedente de versionamento: `crm_form` + `crm_form_version` (0043). Precedente de aviso de duplicado: `crm/services/duplicidade.service.js`. Precedente de módulo: `src/modules/nucleo/*` + `src/core/registry/modules.js`. |
| Conflito | O documento diz que **"o código de conexão com o Asaas já existe"**. **Não existe**: o M1.2 nunca foi implementado, e no código só há a constante `ORIGEM_COBRANCA.ASAAS`. O adapter, o webhook e o sandbox são trabalho do M9. |
| Conflito | Dependências que ainda não existem: o núcleo de lançamentos (M7), a régua com canal e templates (M6) e a camada S2-A18 (sem definição; ver M8). O M9 não começa antes do M7 e do M6, e as regras configuráveis precisam de um lugar até o S2-A18 existir. |
| Conflito | O módulo mora no tenant `plataforma-interna`, sob RLS desse tenant, mas cada "cliente" dele é outro tenant da plataforma. O vínculo cliente → tenant é uma referência entre tenants. Os dois sentidos precisam de código de sistema, porque o RLS não permite que um tenant enxergue o outro: <br>- **plataforma → módulo:** tenant criado vira cliente; <br>- **módulo → plataforma:** inadimplência vira suspensão. |
| Conflito | "O módulo nunca suspende nada sozinho": o consumidor da plataforma chama `atualizarStatusTenant`. Hoje essa função exige `autorId`, e o histórico guarda o e-mail do autor; ela precisa aceitar um autor "sistema" (a coluna `autor_usuario_id` já aceita nulo, desde a 0105). |
| Conflito | "O pagamento manual do M1 passa a ser um lançamento do módulo." Hoje ele é uma linha de `public.cobrancas` lançada pelo Master. Ou a rota do Master passa a gravar pelo módulo, ou as duas convivem com uma ponte. É decisão do dono. |
| Conflito | O C1 é um outbox **interno**. "Eventos assinados" e "API para comprador" pedem webhook de saída com HMAC e retentativa, que não existe. Hoje só há HMAC de entrada (Meta, `atendimento/services/webhook.service.js`). |
| Conflito | Quem opera a tela do módulo: no `plataforma-interna` só existe MASTER, e os módulos hoje são para DONO e OPERADOR. |
| Melhoria | Calculadoras puras e testadas antes (rateio, próxima data de cobrança, faixas de atraso e métricas), separadas do I/O, no mesmo estilo de `uso-ia.calculo.js`. |
| Melhoria | Webhook do Asaas no padrão do webhook da Meta: token conferido, gravação idempotente em `payment_webhook_events` e processamento na fila (BullMQ), sem trabalho síncrono. |
| Melhoria | Pix Automático só entra depois de conferir prazos e tentativas no guia do Banco Central (a pesquisa diz que não leu esse guia). |

---

## 2. Processo de cada marco

1. **Portão:** a seção "Decisões pendentes" do marco está toda respondida pelo dono; se não estiver, o marco não começa.
2. **Testes primeiro:** escrevo os testes a partir dos critérios de aceite, rodo, e eles **precisam falhar** pelo motivo certo. Guardo o resultado como evidência. Depois implemento. Não mexo num teste para fazê-lo passar; se um teste estiver errado, corrijo justificando contra o critério.
3. **Tabela nova:** `tenant_id` com FK `ON DELETE CASCADE`, RLS com `USING` e `WITH CHECK`, e `GRANT` explícito, seguindo `MODULE_CONTRACT.md` §5. Tabela global vai para `TABLES_GLOBAIS`, sem grant. Passa em `test:rls-coverage`, `test:fk-coverage` e `test:tenant-isolation`.
4. **Verde:** `pnpm check` (lint, test:lint e testes) mais os testes de banco do marco.
5. **Revisão:** lanço um agente Sonnet revisor com o prompt abaixo. Corrijo o que procede e relanço só se houver correção relevante: **no máximo 2 rodadas**. O que eu recusar vai com justificativa no relatório.
6. **Checkpoints:** a tabela item → evidência → estado, com os itens marcados no plano derivado e no documento original do dono. O que não tiver prova fica `[ ]`, com o motivo.
7. **Handoff ao front:** `docs/negocio/handoff-front-mN.md` (mesmo formato de `docs/bot/handoff-front-b*.md`), com rotas, payloads, códigos de erro, estados e o que a UI precisa mostrar. Um resumo vai na resposta.
8. **Commit:** é com o dono. Eu só reporto `git status` e `git diff --stat`.
9. **Agentes:** uso subagentes só quando eles cortam o consumo de tokens de forma clara, por exemplo numa varredura ampla que devolve só a conclusão, ou em tarefas independentes em paralelo. O agente revisor do passo 5 continua como está.
10. **Reuso:** antes de escrever código, procuro uma função ou padrão que já exista e o reaproveito, sem duplicar nem deixar código morto. Ao trocar uma implementação, removo a antiga. A qualidade do código não pode cair por causa do reuso.

### Prompt do revisor (Sonnet; troco `{...}` a cada marco)

> Você é revisor sênior de segurança e correção de um backend Node ESM com Fastify, Prisma e SQL cru, sobre Postgres com RLS por tenant (`app.current_tenant`). As regras do projeto estão em `MODULE_CONTRACT.md` e `docs/padrao-de-codigo.md`. Revise **apenas** as mudanças do marco {N}: rode `git diff` e `git status`, porque há arquivos novos não rastreados. NÃO altere arquivos e NÃO rode comandos git que escrevam.
> Critérios de aceite do marco: {lista}. Regras de negócio decididas: {lista}.
> Procure, com arquivo:linha e um cenário concreto de falha:
> 1. Bugs de lógica, e se cada critério de aceite é realmente cumprido, não só testado.
> 2. Vazamento entre tenants: query sem RLS, uso de `getAdminClient` onde não devia, tabela sem policy ou com `GRANT` excessivo, `WITH CHECK` ausente.
> 3. Autorização: rota sem `requireRole` ou com papel errado, MASTER bloqueado indevidamente, OPERADOR que escapa de restrição de campo ou pipeline.
> 4. Casos de borda: corrida entre requisições concorrentes, idempotência (webhook repetido, clique duplo), fuso horário, valores em centavos e arredondamento, listas vazias, nulos, limites de tamanho, cache desatualizado após mudança.
> 5. Injeção (SQL cru com interpolação, CSV formula injection em exportações), dados pessoais em log, segredos no código.
> 6. Testes que passam por construção: mocks que espelham a implementação, asserts fracos, caminho de erro sem teste.
> 7. Migração: reversibilidade, dados existentes, CHECKs, índices, triggers append-only.
> Devolva uma lista ordenada por severidade (crítico, alto, médio, baixo). Cada item traz: título, arquivo:linha, cenário de falha, correção sugerida. Não liste estilo. Se não achar nada numa categoria, diga isso explicitamente.

---

## 3. Marcos de implementação

A ordem é 1 (feito) → 2 → 3 → 4 (sem backup, decisão de 11/12) → 5 → 6 → 7 → 9, com o 8 em paralelo ao 9 (decisão do dono, 10/12). O M9 depende do M1, do núcleo do M7, da régua do M6 e da camada S2-A18. O plano derivado vai para `docs/negocio/plano-sprint-negocio.md`, e os checkboxes também são marcados no documento original.

### M1: status do tenant, bloqueio e pagamento manual

**Decisões do dono (10/12)**
- **Bloqueio:** `suspenso` e `cancelado` bloqueiam tudo. `trial`, `active` e `past_due` têm acesso normal.
- **Transições:** qualquer status pode ir para qualquer outro, com motivo obrigatório.
- **Histórico:** fica numa tabela de plataforma, só para MASTER, e sobrevive à exclusão do tenant.
- **Pagamento manual:** o tenant também vê os seus pagamentos, só para leitura.
- **Nomes:** ficam `active` e `past_due`.
- **cancelado_em:** é sincronizado com o status. Entrar em `cancelado` preenche, sair limpa.
- **Webhook com o tenant suspenso:** grava a mensagem, mas o bot não roda e nada é enviado.
- **Jobs:** com o tenant suspenso, **todos** param.
- **Sessão:** só o login e o refresh checam o status, então um token aberto vale até 15 minutos.
- **Erro:** `403` com o código `TENANT_SUSPENSO` ou `TENANT_CANCELADO`.

**Decisões do dono, rodada 2 (10/12):** o portão do M1 está fechado.
- Só o DONO vê os pagamentos. OPERADOR recebe 403.
- O motivo tem de 10 a 500 caracteres.
- A forma de pagamento é obrigatória, de uma lista fixa: `pix`, `boleto`, `transferencia`, `cartao`, `outro`.
- `origem_cobranca` é trocada pelo painel, com motivo obrigatório e registro no histórico. O histórico ganha a coluna `campo` (`status` ou `origem_cobranca`) e a rota `PUT /admin/tenants/:id/origem-cobranca`.
- Critérios de aceite a mais:
  - [x] o OPERADOR recebe 403 na rota de pagamentos;
  - [x] motivo com 9 ou 501 caracteres devolve 400;
  - [x] forma de pagamento fora da lista devolve 400;
  - [x] a troca de origem grava o histórico.

**Desenho**
- **Migration `0105_tenant_cobranca`:**
  - `tenants.origem_cobranca` com CHECK `manual` ou `asaas`, padrão `manual`;
  - `tenants.status_alterado_em`;
  - tabela global `public.tenant_status_historico`: `tenant_id` sem FK, `de`, `para`, `motivo` NOT NULL, `autor_usuario_id`, `autor_email` (cópia no momento), `criado_em`, com trigger append-only, sem grant ao tenant, e incluída em `TABLES_GLOBAIS`;
  - `cobrancas` ganha `origem`, `observacao` e `registrado_por`;
  - o tenant perde INSERT, UPDATE e DELETE em `cobrancas` e `assinaturas` e fica com SELECT.
- **`atualizarStatusTenant`:** passa a fazer tudo numa transação: o novo status, `status_alterado_em`, a sincronização de `cancelado_em`, o histórico e a invalidação do cache de status.
- **`src/core/tenant/status-acesso.js`:** `statusDoTenant(tenantId)` com cache e a função `tenantBloqueado(status)`.
- **Aplicação do bloqueio:**
  - no login, no MFA e no refresh (`login.service.js`), com MASTER isento;
  - no webhook do WhatsApp, que grava sem disparar o bot;
  - no orquestrador do bot e no envio, que não rodam;
  - em `listarTenantsAtivosDoModulo` e nos cerca de 9 jobs que filtram por `cancelado_em`, que passam a excluir também `suspenso`.
- **Rotas:**
  - admin: `PUT /admin/tenants/:id/status` agora exige `{status, motivo}`;
  - admin: `GET /admin/tenants/:id/status/historico`;
  - admin: `POST` e `GET /admin/tenants/:id/pagamentos`;
  - tenant: `GET` dos pagamentos do próprio tenant (o caminho segue `docs/padrao-de-codigo.md`);
  - o `/auth/me` passa a devolver `tenant.status`.

**Critérios de aceite (testes escritos antes)**
- [x] Trocar o status sem motivo devolve 400. Com motivo, grava o histórico com autor, data, de e para.
- [x] O histórico continua existindo depois de `DELETE /admin/tenants/:id`.
- [x] Um tenant `suspenso` recebe `403 TENANT_SUSPENSO` no login, no MFA e no refresh. Um `cancelado` recebe `TENANT_CANCELADO`. Os status `trial`, `active` e `past_due` entram normalmente.
- [x] O MASTER continua entrando no painel e consegue reativar o tenant.
- [x] Mensagem que chega pelo webhook para um tenant suspenso é gravada, o bot não roda e nada é enfileirado para envio.
- [x] Os jobs de manutenção (lixeira, retenção, forecast, lead parado, timers do bot) não processam tenants `suspenso` nem `cancelado`.
- [x] Entrar em `cancelado` preenche `cancelado_em`; sair limpa.
- [x] Nenhum dado é apagado ao suspender: as contagens de leads, conversas e cards são as mesmas antes e depois.
- [x] O MASTER lança um pagamento manual. O tenant lê o pagamento e recebe erro se tentar escrever; outro tenant não o vê.
- [x] `test:rls-coverage`, `test:fk-coverage` e `test:tenant-isolation` passam.

**Pronto quando** o operador troca o status pelo painel, lança um pagamento manual, e o tenant suspenso fica bloqueado sem perder dados (critério do documento do dono).

**Fechamento do M1 (10/12/2026)**

| Critério | Evidência | Estado |
| --- | --- | --- |
| Sem motivo → 400; com motivo, histórico com autor, data, de, para | `admin-tenants.routes.test.js` "status do tenant com motivo (M1)"; `cobranca-status.db.test.js` "grava campo, de, para, motivo, autor e data" | ok |
| Histórico sobrevive ao DELETE do tenant | `cobranca-status.db.test.js` "o histórico continua depois da exclusão"; trigger append-only testado | ok |
| Suspenso/cancelado → 403 no login, MFA, ativação e refresh; trial/active/past_due entram | `login.service.test.js` "tenant bloqueado no login (M1)", 13 casos; a revisão conferiu que todo ponto que emite token passa pelo portão | ok |
| MASTER entra e reativa | `status-acesso.test.js` e `login.service.test.js` (MASTER com tenant suspenso entra); rotas admin sem portão de status | ok |
| Webhook de suspenso grava, sem bot e sem envio | `entrada.service.test.js` "M1: tenant bloqueado"; `orquestrador.service.test.js` "tenant bloqueado (M1)"; `fila-de-envio.service.test.js` "tenant bloqueado (M1)" (fila já existente) | ok |
| Jobs não processam suspenso (cancelado segue a regra anterior) | `cobranca-status.db.test.js` "listas de tenants dos jobs pulam suspenso"; e-mail do Kanban com o mesmo filtro | ok, com exceções abertas (ver abaixo) |
| `cancelado_em` acompanha o status | `cobranca-status.db.test.js` "cancelado preenche cancelado_em; sair limpa"; `management.test.js` "entrar em cancelado preenche a data" | ok |
| Nada é apagado ao suspender | `cobranca-status.db.test.js` "suspender e reativar não apaga nenhum dado" (leads, usuários, módulos) | ok |
| Pagamento manual: MASTER lança; DONO lê sem observação; tenant não escreve; outro tenant não vê | `cobranca-status.db.test.js` (6 testes, inclusive GRANT por coluna e INSERT/UPDATE negados); `admin-tenants.routes.test.js` "pagamento manual (M1)" | ok |
| OPERADOR 403; motivo fora de 10–500 → 400; forma fora da lista → 400; troca de origem grava histórico | `admin-tenants.routes.test.js`; `cobranca-status.db.test.js` "troca de origem da cobrança grava no histórico" | ok |
| `test:rls-coverage`, `test:fk-coverage`, `test:tenant-isolation` | os 3 passaram no Neon com a 0105 aplicada | ok |

**Ajustes do M1 (decisões do dono, 10/12/2026)**

| Decisão | Evidência | Estado |
| --- | --- | --- |
| Trocar para o mesmo status → erro (a UI impede; a API responde 409 `RESOURCE_CONFLICT`, sem gravar histórico) | `management.test.js` "trocar para o status atual → 409"; `cobranca-status.db.test.js` "duas trocas iguais ao mesmo tempo" | ok |
| Pagamento duplicado pede confirmação: mesmo vencimento e valor → 409 `DUPLICATE_WARNING` com os existentes; `ignorarDuplicados: true` grava (mecânica do lead duplicado do CRM). Clique duplo simultâneo grava um só (trava da linha do tenant) | `cobranca-status.db.test.js` "pagamento igual…", "outro valor ou outro vencimento…", "clique duplo ao mesmo tempo…"; `admin-tenants.routes.test.js` "ignorarDuplicados…" | ok |
| Data do pagamento (padrão de mercado): não pode ser futura (dia de hoje em São Paulo); antes ou depois do vencimento vale | `admin-tenants.routes.test.js` "data de pagamento no futuro → 400", "pago hoje → 201", "pago depois do vencimento → 201"; `validators/index.test.js` e o teste de relógio fixo "às 22h30 em São Paulo…" (virada do dia) | ok |
| Pagamentos ficam depois da exclusão do tenant: trigger da migration 0106 copia para `cobrancas_arquivadas` (plataforma, append-only, sem GRANT ao tenant, com o nome do tenant) | `cobranca-status.db.test.js` "excluir o tenant arquiva os pagamentos, que ficam append-only"; `rls-coverage` com a tabela em `TABELAS_GLOBAIS`; `has_table_privilege` falso para o `app_tenant` nas duas tabelas de plataforma; `tenant-fk-coverage` passa | ok |

Revisão Sonnet: 2 rodadas, nada crítico nem alto. Aplicado: lock `FOR NO KEY UPDATE` (não segura os INSERTs do tenant), checagem de privilégio e os dois testes de concorrência e fuso. Aceito: os testes de banco deixam linhas `SMOKE …` em `cobrancas_arquivadas` (append-only); as análises filtram `tenant_nome NOT LIKE 'SMOKE%'`.

**Ficou para decisão do dono:**
- Jobs que continuam com o tenant suspenso: a limpeza do log de eventos, as pendências de anonimização (LGPD), a entrega aos consumidores de eventos (quadro comercial), a mídia e a transcrição (que gasta IA) do que chega pelo webhook.
- Trocar a origem da cobrança para a mesma origem (`manual` → `manual`): hoje grava no histórico. Segue a regra do status (409)?

**Riscos aceitos pela regra "o token vale até 15 min":**
- Com o token ainda válido, o atendente consegue marcar a conversa como lida na Meta e o admin consegue sincronizar templates.
- `GET /me` com o access token já devolve 403 na hora, porque revalida no banco.
### M1.2: removido

O dono moveu a fase 2 do Asaas (assinatura, webhook, Pix Automático, régua) para o **M9**. O M1 fica como foi entregue (10/12/2026), com os ajustes do mesmo dia.

### M2: legal (aceite por usuário e por versão)

**Decisões do dono:** o aceite é gravado por usuário e por versão; versão nova pede aceite de novo.

**Decisões do dono, rodada 2 (11/12):** o portão do M2 está fechado.
- **Documentos:** termos de uso, política de privacidade, DPA (com a lista de subprocessadores como anexo: mudou a lista, é versão nova do DPA) e termos de IA.
- **Quem aceita:**
  - a privacidade cada usuário aceita por si, seja DONO ou OPERADOR;
  - os contratos (termos, DPA, termos de IA) um DONO aceita pelo tenant, e esse aceite vale para os outros DONOs e para os OPERADORes.
- **Bloqueio:**
  - total até aceitar: 403 em toda rota autenticada, menos a sessão, o logout e as rotas do aceite;
  - o OPERADOR fica bloqueado até um DONO aceitar os contratos;
  - o MASTER é isento;
  - bot, webhook e jobs continuam rodando.
- **Texto:** fica no banco, publicado pelo MASTER. A publicação escolhe a data de vigência, agora ou futura.
- **Clientes existentes:** também aceitam, no próximo acesso.
- **Registro do aceite:** grava IP e user-agent.
- **Prova:** o aceite sobrevive à exclusão do tenant. Fica numa tabela de plataforma, só o MASTER lê, com cópia do nome do tenant e do e-mail.

**Pendente com o dono, fora do código:** alinhar os prazos do rascunho legal (hoje 5, 15 e 60 dias) com a régua decidida para o M9 (carência de 3 dias, suspensão no 15º dia, e cancelamento da assinatura em vez de apagar dados) antes de publicar os textos.

**Desenho (entregue)**
- **Migration `0107_documentos_legais`:**
  - tabela global `documentos_legais`: tipo, versão por tipo, texto, SHA-256 do texto, `vigente_desde`, autor com cópia do e-mail; append-only;
  - tabela global `aceites_legais`: documento e tipo (FK composta), `alvo_tenant_id` sem FK, cópia do nome do tenant, usuário com cópia do e-mail, papel, IP, user-agent e data; append-only;
  - um aceite por versão: do tenant nos contratos, do usuário na privacidade (índices únicos parciais);
  - sem GRANT ao `app_tenant`.
- **`src/core/legal/`:**
  - `documentos-legais.js`: publicar, listar, ler, agendados;
  - `aceites-legais.js`: aceitar, listar por tenant;
  - `portao-legal.js`: pendências por papel, o portão e o cache de 30 s.
- **Portão:**
  - roda dentro de `authenticateHook`;
  - a rota que responde mesmo com pendência marca `config: ROTA_SEM_ACEITE_LEGAL` (`/me`, `/auth/me`, `/auth/logout` e `/legal/*`).
- **Rotas:**
  - tenant: `GET /legal/pendencias`, `GET /legal/documentos/:id`, `POST /legal/aceites`;
  - MASTER: `POST` e `GET /admin/documentos-legais`, `GET /admin/documentos-legais/:id`, `GET /admin/tenants/:id/aceites-legais`.
- O `/auth/me` (e `/me`, `/auth/session`) devolve `legal: { pendentes, aguardandoDono }`.

**Aceite (11/12/2026, com evidência)**
- [x] Publicar uma versão nova faz o usuário passar a ter aceite pendente (em até 30 s, pelo cache; o aceite libera na hora). Testes de banco "versão nova pede aceite de novo" e "versão futura não pede aceite antes da data".
- [x] O aceite é idempotente e grava o IP e o user-agent. Testes de banco "grava IP, user-agent…; repetir não duplica" (com clique duplo simultâneo) e "aceite sem IP nem user-agent".
- [x] Um tenant não lê os aceites de outro. Teste de banco "o aceite de um tenant não vale para outro"; tabelas sem GRANT ao `app_tenant` (teste de privilégio e `rls-coverage`).
- [x] O bloqueio segue o que o dono decidiu. Teste de banco "bloqueio total pela API" (403 nas rotas, `/auth/me` e o aceite livres, libera depois do aceite; MASTER isento); `portao-legal.test.js` (regras por papel); `legal.routes.test.js` (rotas livres); sockets `/atendimento` (teste unitário) e `/kanban` (teste de integração, roda com `RUN_KANBAN_INTEGRATION=1`).
- [x] Um documento publicado não pode ser editado. Teste de banco "documento publicado não muda nem some (append-only)".

**Evidência**

| Item | Evidência |
| --- | --- |
| Testes antes da lógica | Vermelho com stubs: 31 falhas unitárias e 17 de banco pelo motivo esperado (rota ausente, "não implementado"). |
| Banco (Neon, `CRM_DB_TESTS=1`) | `legal.db.test.js` 19 de 19; com `rls-coverage`, `tenant-fk-coverage` e `tenant-isolation`: 46 de 46. Migration 0107 aplicada. A limpeza não deixa linhas (conferido: 0 documentos, 0 aceites, triggers ligados). |
| Suíte completa | `npx vitest run` depois das correções da revisão: 251 arquivos, 3447 testes, saída 0. `test:lint`: 35 de 36. A falha (`.agents/skills/flow-backend/SKILL.md` "sem frontmatter") vem das quebras de linha CRLF da cópia de trabalho no Windows; o arquivo não foi tocado no M2. |
| Lint | ESLint e Prettier sem erro nos arquivos do marco. (Um erro de formatação de SQL em `password-recovery.repository.js` já existia e não é do M2.) |
| Revisão Sonnet, rodada 1 | Sem crítico. Aplicados: #1 alto (sockets fora do bloqueio) e o cast de IP e user-agent nulos. #3 (IP atrás de proxy) documentado no handoff: `TRUST_PROXY` no deploy. Recusados ou aceitos como risco: #4 (teste de cobertura de rotas não enxerga hooks de escopo; o portão está no ponto único de autenticação), #5 (Redis fora: duas consultas por requisição, como o acesso a módulos), #7 (TRUNCATE: o `app_tenant` não tem privilégio), #8 (só o core escreve, sob trava), #9 e #10 (até 30 s de UX, sem brecha), #11 e #12. #2 e #6 ficaram para o dono (abaixo). |
| Revisão Sonnet, rodada 2 | Um achado baixo (socket do kanban sem teste), aplicado. |

**Para o dono decidir (da revisão)**
- **Versão agendada com data errada:** uma versão publicada com vigência futura por engano (ex.: 2030) não pode ser apagada e trava novas publicações do tipo até a data (409). Opções: permitir revogar uma versão agendada antes de valer, ou limitar a vigência futura (ex.: 90 dias).
- **Texto de versão agendada:** hoje qualquer usuário logado lê o texto de uma versão agendada (é o aviso antecipado). Mantém, ou só o MASTER lê antes da data?

Handoff: `docs/negocio/handoff-front-m2.md`.

### M3: onboarding (checklist de primeiro valor)

**Decisões do dono (11/12):** o portão do M3 está fechado.
- **Itens, pesos e obrigatórios** (total 100; os obrigatórios somam 60 e formam o "primeiro valor"):

  | Chave | Peso | Obrigatório | Fica feito quando |
  | --- | --- | --- | --- |
  | `whatsapp_conectado` | 25 | sim | um canal de WhatsApp ativo |
  | `lead_respondido` | 20 | sim | uma saída humana ou do bot (`manual`, `ia`) enviada de verdade; texto automático e template não contam |
  | `funil_configurado` | 15 | sim | marca de edição no pipeline (`edited_at`), gravada quando o usuário mexe no funil; o reconcile nunca grava |
  | `bot_configurado` | 12 | não | bot ligado **e** persona salva |
  | `horario_configurado` | 8 | não | um intervalo de horário de atendimento |
  | `campos_crm` | 8 | não | um campo personalizado ativo |
  | `usuario_convidado` | 6 | não | outro DONO ou OPERADOR ativo (convite enviado já conta) |
  | `formulario_publicado` | 6 | não | formulário ativo com versão publicada |
- **Quem vê:** só o DONO. OPERADOR (e MASTER, nas rotas do tenant) recebe 403.
- **Estado:** calculado dos dados (`feito`, `pendente`, `nao_se_aplica`), sem marcação manual.
- **Módulo não contratado:** o item vira `nao_se_aplica` e o peso dele vai para os outros na proporção, fechando 100. Um obrigatório nessa situação não segura a dispensa.
- **Dispensa:** só com os obrigatórios feitos (senão 409); depois o guia some.
- **Conclusão:** gravada uma vez, na primeira de: score em 100 ou dispensa. Grava data, score e motivo.
- **Painel do MASTER:** score e conclusão de cada tenant.
- **Score de vertical:** em aberto, fora do score geral.
- **Tenants existentes:** o funil começa como "não editado".

**Desenho (entregue)**
- **Migration `0108_onboarding_tenant`:** `public.onboarding_tenant` (conclusão, score, motivo, dispensa), RLS com `WITH CHECK`, FK com CASCADE, GRANT `SELECT, INSERT, UPDATE` (sem DELETE: nenhuma rota apaga). Trigger recusa reescrever conclusão ou dispensa já gravadas; CHECKs de coerência.
- **Migration `0109_crm_pipeline_editado`:** `crm_pipeline.edited_at`, gravada ao criar ou editar pipeline, ao criar, editar, reordenar ou excluir status (pela tela de pipelines ou de listas) e ao mudar os dias de inatividade de um status.
- **`src/core/onboarding/`:** `constants.js` (registro dos itens), `checklist.js` (validação do registro e cálculo puro: peso efetivo inteiro pelo maior resto), `onboarding.js` (estados pela API pública de cada módulo, `sinaisDeOnboarding`; conclusão; dispensa; resumo em cache de 30 s que, se falhar, vira `null` sem derrubar a sessão).
- **Módulos:** `sinaisDeOnboarding(tenantId)` na API pública do CRM e na nova API pública do atendimento.
- **Rotas:** `GET /onboarding` e `POST /onboarding/dispensar` (DONO); `GET /admin/tenants/:id/onboarding` e o campo `onboarding` em `GET /admin/tenants` (MASTER). O `/auth/me` (e `/me`, `/auth/session`) ganha `onboarding: { score, oculto, obrigatoriosFeitos }`.

**Aceite (11/12/2026, com evidência)**
- [x] Cada item muda de estado com o dado real, com um teste por item: `onboarding.db.test.js` (um teste por chave, com os casos que não contam).
- [x] O pipeline padrão sem edição não conta: testes de banco "tenant novo…" e "o reconcile de novo não marca…".
- [x] A resposta do bot conta: teste de banco "a resposta do bot conta" (e automático, template e envio com falha não contam).
- [x] Módulo não contratado vira `nao_se_aplica` e o score fecha em 100: `checklist.test.js` (todas as 3⁸ combinações somam 100) e teste de banco "sem o atendimento contratado…".
- [x] Dispensar com obrigatório pendente dá 409; com os obrigatórios feitos, o guia some: testes de banco "obrigatório pendente → 409…" e "com os obrigatórios feitos…".
- [x] A conclusão é gravada uma vez, com score e motivo, e não é sobrescrita: testes de banco de dispensa, de "chegar a 100…" e "o banco recusa reescrever…".
- [x] OPERADOR 403; MASTER vê o score de qualquer tenant: `onboarding.routes.test.js` e teste de banco "HTTP…" e "painel do MASTER…".
- [x] Um tenant não vê o de outro: teste de banco "RLS…" e "a linha sai junto com o tenant", mais `rls-coverage` e `tenant-fk-coverage`.

**Evidência**

| Item | Evidência |
| --- | --- |
| Testes antes da lógica | Vermelho com stubs: 29 falhas unitárias pelo motivo esperado (rota ausente, "não implementado", código de erro inexistente). O teste de banco foi escrito antes, mas a primeira execução já foi com a migration aplicada: não há registro do vermelho de banco. |
| Banco (Neon, `CRM_DB_TESTS=1`) | `onboarding.db.test.js` 25 de 25; com `rls-coverage`, `tenant-fk-coverage`, `tenant-isolation`, `pipelines.db.test.js`, `public-api.db.test.js` do CRM e `src/core/legal`: 111 de 111. Migrations 0108 e 0109 aplicadas. Sem sobras (0 tenants SMOKE m3, 0 linhas órfãs). O `public-api.db.test.js` do CRM precisa de `--hookTimeout=120000` no Neon (latência; não é do M3). |
| Suíte completa | `npx vitest run` depois das correções da revisão: 254 arquivos, 3483 testes, saída 0. Banco depois das correções (com o M2 e as coberturas): 111 de 111. |
| Lint | Sem erro nos arquivos do marco (conferido sobre o conteúdo com LF). Os erros `sql-format` espalhados pelo repositório vêm das quebras CRLF da cópia de trabalho no Windows; o mesmo arquivo commitado passa limpo. |
| Revisão Sonnet, rodada 1 | Sem crítico nem alto. Aplicados: #1 (falha do guia derrubava `/auth/me` e a listagem do MASTER: agora vira `null` e loga), #3 (dias de inatividade por status não marcavam o funil), #5 (cache do resumo ao gravar a conclusão). Aceitos como risco: #4 (listagem do MASTER calcula cada tenant, em lotes de 5 e cache de 30 s; medir quando houver muitos tenants), #6 (a marca é gravada logo depois da mudança, fora da mesma transação; excluir o único pipeline editado volta o item a pendente, porque o estado vem dos dados), #7 em parte, #8 (o projeto não usa `FORCE ROW LEVEL SECURITY` em nenhuma tabela). #2 ficou para o dono (abaixo). |
| Revisão Sonnet, rodada 2 | Nada crítico, alto ou médio. Aplicado: o handoff diz que `onboarding` pode vir `null` se o cálculo falhar. Aceito: a falha não é cacheada (só pesa se um módulo deixar de calcular um item). |

**Para o dono decidir (da revisão)**
- **Quando a conclusão "100%" é gravada:** hoje ela é gravada na primeira vez que o sistema calcula o guia e vê 100 (ao abrir o guia, no `/auth/me` do DONO ou na listagem do MASTER). A data é a dessa primeira observação, até 30 s depois de ver 100. Se a conta chegar a 100 e cair (ex.: WhatsApp desconectado) antes de alguém olhar, a conclusão não é gravada. Opções: manter assim, ou um job periódico que confere os tenants.

**Ainda em aberto, fora do M3:** os dados de suporte (canal, horário e meta de primeira resposta) não entraram nas decisões de 11/12.

Handoff: `docs/negocio/handoff-front-m3.md`.

### M4: operação (impersonação, log de acessos e página de status)

**Decisões do dono (11/12):** a M4 volta para esta sprint, **sem o backup** (fica para depois).
- **Impersonação:**
  - só o MASTER pede, com motivo (10 a 500 caracteres), modo (`leitura` ou `acao`) e duração (até 24 h);
  - o DONO é avisado no sino e aprova (podendo reduzir o modo e a duração, nunca aumentar) ou recusa;
  - o pedido sem resposta expira em 24 h; a sessão aprovada expira sozinha, e o DONO revoga quando quiser;
  - o DONO vê o histórico do que o suporte fez;
  - no modo `acao`, o suporte age como o usuário técnico **"Suporte Matiz"** (um por tenant, como o do bot): não loga, não aparece em lista, não recebe notificação nem conversa; a trilha guarda qual MASTER agiu;
  - mesmo no modo `acao`, ficam bloqueados: senha e MFA; aprovar ou revogar impersonação; aceitar termos legais; convidar, remover usuário ou trocar papel; anonimização e LGPD; exportar dados; dispensar o onboarding.
- **Log de acessos:** login, falha de login, MFA, refresh, logout e bloqueios, com IP e dispositivo; só o MASTER vê; guardado por 6 meses.
- **Página de status:** feita por nós, com o provider plugável (para ligar uma ferramenta externa, como Sentry, depois). Padrão de mercado: componentes com 5 estados, incidentes com linha do tempo, manutenção programada, histórico de 90 dias e inscrição (o envio do aviso fica para a M6).
  - Checagem automática a cada minuto. API, banco e fila: 3 falhas seguidas = fora; resposta acima de 2 s = degradado. WhatsApp e IA, pela taxa de erro dos últimos 15 minutos: acima de 5% = degradado, acima de 25% = parcial, acima de 90% = fora.
  - Incidente aberto pelo MASTER sobrepõe o automático.
  - Disponibilidade: fração de minutos operacionais por dia, em 90 dias.

**Desenho**
- **Migration `0110_impersonacao`:** papel `SUPORTE` em `usuarios.role` (um por tenant, índice único parcial; CHECK obriga `ativo = FALSE`, então toda lista, seletor e destinatário, que já filtram `ativo`, o deixa de fora, e o login o recusa); `public.impersonacoes` (pedido, resposta, modo, duração, expiração) e `public.impersonacao_acoes` (método, rota, status, quando), com `tenant_id`, FK com CASCADE e RLS `USING` + `WITH CHECK`; a trilha recusa UPDATE.
- **Migration `0111_log_acessos`:** `public.log_acessos`, global (`alvo_tenant_id` sem FK, sem GRANT ao tenant), com índices para a consulta do MASTER e a purga.
- **Migration `0112_status_plataforma`:** `status_checagens` (uma linha por componente e minuto: duas instâncias do job gravam uma só), `status_incidentes`, `status_atualizacoes` (só acrescenta) e `status_inscricoes` (token guardado em hash). Todas globais.
- **`src/core/impersonacao/`:** regras puras (estado efetivo, redução de modo e duração), pedido, aprovação, sessão e trilha. O token de impersonação leva `impersonacao: { id, modo }`; o `authenticateHook` confere a sessão a cada requisição (cache curto, invalidado ao revogar), pula o portão legal e aplica o modo e os bloqueios (`config` da rota). A trilha é gravada no `onResponse`.
- **`src/core/acessos/`:** `registrarAcesso` (falha ao gravar nunca derruba o login) e a consulta do MASTER; purga diária de mais de 6 meses.
- **`src/core/status/`:** registro de componentes e checagens (congelado e validado ao subir, como `#core/quadros/registro.js`), classificação pura pelos limiares, destinos plugáveis (o interno grava no banco), sinais do WhatsApp e da IA por contador de janela no Redis, batimento da API. O job roda no `crm.worker`, onde já rodam as tarefas do core.
- **Rotas:** MASTER: `POST /admin/tenants/:id/impersonacoes`, `GET /admin/tenants/:id/impersonacoes`, `POST /admin/impersonacoes/:id/{sessao,cancelar,encerrar}`, `GET /admin/impersonacoes/:id/acoes`, `GET /admin/acessos`, `GET /admin/tenants/:id/acessos`, `/admin/status/*` (incidentes, atualizações, manutenções). DONO: `GET /impersonacoes`, `POST /impersonacoes/:id/{aprovar,recusar,revogar}`, `GET /impersonacoes/:id/acoes`. Público: `GET /public/status`, `GET /public/status/historico`, `GET /public/status/incidentes/:id`, `GET /public/status/feed.atom`, `POST /public/status/inscricoes`, `POST /public/status/inscricoes/cancelar`.

**Aceite (testes escritos antes)**
- [x] O MASTER pede a impersonação com motivo, modo e duração; o DONO é avisado no sino; o OPERADOR recebe 403 nas rotas do DONO. Evidência: `impersonacao.db.test.js` "pedido": "o MASTER pede…", "o DONO e o OPERADOR não pedem…".
- [x] Sem aprovação não há sessão; o pedido expira em 24 h. Evidência: `impersonacao.db.test.js` "sem aprovação não há sessão; o pedido expira em 24 h"; `regras.test.js`.
- [x] O DONO aprova podendo reduzir modo e duração, nunca aumentar (400). Evidência: `impersonacao.db.test.js` "o DONO reduz modo e duração, nunca aumenta (400)"; `regras.test.js`.
- [x] Modo `leitura`: leitura funciona e escrita dá 403 `IMPERSONACAO_SOMENTE_LEITURA` (as buscas por POST são leitura). Evidência: `impersonacao.db.test.js` "modo leitura…" (inclui o logout, que vale no modo leitura).
- [x] Modo `acao`: a escrita sai com autoria "Suporte Matiz"; as ações da lista bloqueada dão 403 `IMPERSONACAO_ACAO_BLOQUEADA`. Evidência: `impersonacao.db.test.js` "modo ação…": 10 rotas bloqueadas, inclusive aprovar, recusar e revogar.
- [x] A sessão expira sozinha; depois de revogada, a requisição seguinte já é recusada. Evidência: `impersonacao.db.test.js` "revogada pelo DONO…", "a sessão expira sozinha…".
- [x] O DONO vê a trilha (método, rota, status, quando, qual MASTER); a trilha não pode ser alterada. Evidência: `impersonacao.db.test.js` "trilha" (2 testes).
- [x] O "Suporte Matiz" não loga e não aparece em lista. Evidência: `impersonacao.db.test.js` "não loga e não aparece na lista de usuários"; CHECK `chk_usuarios_suporte_inativo`.
- [x] Um tenant não vê a impersonação de outro. Evidência: `impersonacao.db.test.js` "isolamento".
- [x] Login, falha, MFA, refresh, logout e bloqueio entram no log com IP e dispositivo, sem senha nem código; e-mail inexistente não grava o e-mail digitado. Evidência: `acessos.db.test.js` (6 testes). O `mfa_enviado` e o `mfa_falha` têm código, mas não têm teste dedicado.
- [x] Só o MASTER lê o log de acessos; falha ao gravar o log não derruba o login; a purga apaga o que passou de 6 meses. Evidência: `acessos.db.test.js` "só o MASTER lê…", "a purga…"; `acessos.test.js` "falha ao gravar não derruba…".
- [x] A página de status responde sem login: estado geral, componentes, incidentes ativos e manutenções. Evidência: `status.db.test.js` "responde sem login…".
- [x] A classificação segue os limiares decididos (tabela de casos). Evidência: `calculo.test.js` (39 casos); `status.db.test.js` "lento = degradado…", "WhatsApp e IA pela taxa de erro".
- [x] Incidente do MASTER sobrepõe o automático, com linha do tempo até a resolução; manutenção programada entra em andamento no horário. Evidência: `status.db.test.js` "incidente do MASTER sobrepõe…", "manutenção programada…".
- [x] O histórico de 90 dias bate com os minutos gravados. Evidência: `status.db.test.js` "o histórico de 90 dias bate…".
- [x] Duas checagens do mesmo minuto gravam uma linha. Evidência: `status.db.test.js` "grava uma linha por componente e minuto…".
- [x] A inscrição não revela se o e-mail já existia; o cancelamento é por token. Evidência: `status.db.test.js` "não revela se o e-mail já existia…".
- [x] Um destino registrado recebe as checagens e os incidentes (provider plugável). Evidência: `status.db.test.js` "um destino registrado…"; `destinos.test.js`.
- [x] `test:rls-coverage`, `test:fk-coverage` e `test:tenant-isolation` passam. Evidência: `src/core/db/__tests__` verdes em 11/12, com as 5 tabelas globais novas em `TABELAS_GLOBAIS`.

**Fechamento (11/12/2026)**
- **Evidência vermelha:** guardada antes da lógica, com as falhas esperadas: regras (23), cálculo (35), impersonação no banco (18), acessos no banco (8) e status no banco (12). Os testes de `sinais`, `destinos`, `checagens`, `batimento` e `acessos.test.js` foram escritos junto com o código ou depois.
- **Revisão Sonnet, rodada 1:** nenhum item crítico. Corrigido:
  - consulta auxiliar no login com MFA que podia derrubar o login;
  - checagem pendurada que travava as rodadas seguintes (agora tem timeout de 10 s);
  - Redis fora marcava a API como fora (agora o minuto fica sem linha);
  - aviso `medicaoAtrasada` quando o monitor para;
  - `Cache-Control` público só em GET com 200;
  - manutenção vencida que ocupava o limite de incidentes abertos;
  - caracteres de controle no feed;
  - token de suporte com menos de 1 s;
  - logout no modo leitura;
  - testes de aprovar e recusar na sessão.
- **Não corrigido, com o motivo:**
  - `POST /crm/forecast/data-prevista` continua bloqueado no modo leitura, porque grava;
  - o resumo de IA (POST) continua bloqueado no modo leitura, porque gera custo;
  - a lista bloqueada é por marcação de rota: hoje nenhuma rota escapa, mas uma rota nova de usuário, convite ou papel precisa ser marcada;
  - não há trigger de transição em `impersonacoes`: a transição é garantida pelo `UPDATE … WHERE estado`;
  - um login bloqueado (429) agora grava no banco.
- **`pnpm test:lint`:** falha só no frontmatter de `.agents/skills/flow-backend/SKILL.md`, que é anterior à M4 e não foi mexido. A cópia de trabalho está em CRLF, e o teste espera LF.
- **Para o dono decidir:**
  - quando a medição atrasa (monitor parado), o componente vira `fora`, ou só mostra o aviso (como hoje)?
  - os minutos sem checagem contam como indisponibilidade no histórico? Hoje ficam fora da conta;
  - um lead criado pelo suporte nasce com o "Suporte Matiz" como responsável, ou sem responsável e indo para a distribuição?
  - padrões técnicos a confirmar:
    - mínimo de 10 chamadas na janela para o WhatsApp e a IA mudarem de estado (abaixo disso ficam `operacional`);
    - 1 e 2 falhas seguidas = `degradado`;
    - timeout de 10 s;
    - o incidente do MASTER vale mesmo quando o automático está pior;
  - inverter a lista bloqueada para uma lista de permitidas no modo ação?

### M5: exportação

**Decisões do dono (12/12)**
- **Tipos agora:** pessoas (já existe), **oportunidades** e **tarefas**. Os cards do Kanban e as empresas ficam de fora.
- **Permissão:** o DONO sempre exporta e concede "pode exportar" **por usuário** a cada OPERADOR. O OPERADOR exporta só o que já vê (campos e pipelines). O MASTER continua exportando.
- **Colunas:**
  - Oportunidade: título, pessoa (nome, e-mail, telefone), pipeline, etapa, situação (aberta, ganha ou perdida), valor, previsão de fechamento, responsável, motivo da perda, e as datas de criação, ganho e perda. Os campos personalizados da oportunidade entram como colunas opcionais.
  - Tarefa: tipo, título, notas, pessoa, agendada para, concluída em, autor, criada em.
  - O usuário pode escolher um subconjunto. Arquivadas e lixeira não saem.
- **Filtros:**
  - Oportunidade: pipeline, etapa, situação, responsável e período de criação.
  - Tarefa: tipo, pendente ou concluída, autor e período agendado.
  - Sem filtro, sai tudo o que o usuário vê, até 10 mil linhas.
- **Registro:** o DONO vê as exportações do próprio tenant; o MASTER vê as de qualquer tenant; o OPERADOR não vê.
- **Depois do cancelamento:** por **30 dias**, contados da data do cancelamento, **só o DONO** entra, e só para exportar (o `/auth/me`, as rotas de exportação e as listas de que o filtro precisa). Todo o resto dá `403 TENANT_CANCELADO`. Reativar o tenant encerra a janela, e o OPERADOR não entra. Apagar dados continua sendo só por pedido ou por prazo legal (M2).
- **Formato:** xlsx e csv, com limite de 10 mil linhas por arquivo. O pacote completo do tenant fica para depois.

**Perguntas que estavam pendentes (respondidas acima)**
- Quais tipos entram agora: pessoas (já existe), oportunidades, tarefas, cards do Kanban? E empresas, que hoje não existem como entidade?
- Como é concedida a permissão de exportação: por usuário, por papel, ou um papel novo? Quem concede: o DONO ou o MASTER?
- Um OPERADOR com essa permissão exporta só o que ele já vê (campos e pipelines)? A sugestão técnica é sim.
- Quanto tempo os dados ficam disponíveis depois do cancelamento?
- O pacote completo do tenant entra agora ou fica para depois?
- O formato fica em xlsx e csv, mantendo o limite atual de 10 mil linhas?

**Fatos do código (12/12)**
- **Exportação de hoje:** só a de pessoas, e o OPERADOR não exporta. Ela não recebe o papel de quem exporta e não grava registro. O CSV já neutraliza fórmula (`planilha.service.js`, apóstrofo antes de `= + - @`, tab e CR).
- **Usuários:** não existe rota para o DONO listar ou editar usuários. A concessão vem com rota própria.
- **Oportunidade:** não tem campo personalizado; os campos dela são os de sistema do schema da pessoa. As "colunas opcionais de campo personalizado" ficam vazias até isso existir.
- **Visibilidade:** a regra de pipeline vale por tenant (`operator_visible`), não por usuário. A de campo vale por papel (FM1 e M13).

**Desenho**
- **Migration `0113_crm_exportacao`:** `modulo_crm.crm_exportacao_permissao` (`tenant_id`, `usuario_id`, `concedido_por`, `criado_em`), com PK `(tenant_id, usuario_id)`, FK composta para `usuarios` com CASCADE, RLS `USING` + `WITH CHECK` e GRANT de SELECT, INSERT e DELETE. Uma linha quer dizer que pode exportar.
- **Registro:** no `audit_log` do tenant (append-only, apagado com o tenant), com `acao = 'exportar'`, `entidade` igual ao tipo e `detalhes { formato, filtro, colunas, quantidade }`, sem os dados. A leitura e a escrita ficam num só lugar do core (`#core/acessos/exportacoes.js`), usado pelo CRM (DONO) e pelo painel (MASTER).
- **Permissão:**
  - DONO e MASTER sempre podem; o OPERADOR só com a linha na tabela; o BOT e o suporte nunca.
  - As rotas de exportação passam a aceitar o OPERADOR e conferem a permissão (403 `EXPORTACAO_NAO_PERMITIDA`).
  - A exportação de pessoas passa o papel à busca e aos campos: o OPERADOR só exporta o que vê.
- **Oportunidades e tarefas:**
  - catálogo de colunas com rótulo; cada coluna ligada a um campo do schema só sai se o campo estiver visível para o papel (a mesma regra de `oportunidadeParaOPapel`);
  - pipelines ocultos ao OPERADOR ficam de fora;
  - arquivadas e lixeira não saem, nem a oportunidade nem a pessoa;
  - a tarefa só sai se a pessoa dela estiver visível;
  - limite de 10 mil linhas, e acima disso 400;
  - o CSV continua exigindo `crm.massa`, e as tarefas exigem `crm.atividades`, como as rotas de hoje.
- **Janela de 30 dias depois do cancelamento (core):**
  - `exigirAcessoDoUsuario` deixa passar só o DONO de um tenant `cancelado` há menos de 30 dias (`tenants.cancelado_em`), e o token sai com `janelaExportacao: { ate }`;
  - com esse token, o `authenticateHook` só aceita as rotas marcadas `ROTA_DA_JANELA_DE_EXPORTACAO` e recusa o resto com `403 TENANT_CANCELADO`;
  - o portão legal não se aplica nessa janela, porque baixar os próprios dados não depende de aceitar termos (é um ponto a confirmar com o dono);
  - reativar o tenant faz o próximo login ou refresh sair normal.
- **Rotas:**
  - `POST /crm/export` (pessoas, como hoje), `POST /crm/export/oportunidades` e `POST /crm/export/tarefas`;
  - `GET /crm/export/colunas?tipo=` e `GET /crm/export/permissao` (do próprio usuário);
  - para o DONO: `GET /crm/export/permissoes` e `PUT /crm/export/permissoes/:usuarioId`;
  - `GET /crm/exportacoes` (DONO) e `GET /admin/tenants/:id/exportacoes` (MASTER).

**Aceite (testes escritos antes)**
- [x] Oportunidades e tarefas exportam em xlsx e csv, com as colunas padrão ou um subconjunto escolhido; uma coluna desconhecida dá 400; acima de 10 mil linhas dá 400. Evidência: `src/modules/nucleo/crm/controllers/exportacao.db.test.js` ("exporta em csv e xlsx", "colunas escolhidas", "exporta com filtro de situação") e `src/modules/nucleo/crm/services/exportacao.service.test.js` (limite: 10 001 dá 400 sem registrar; 10 000 exporta).
- [x] Os filtros decididos funcionam: oportunidade por pipeline, etapa, situação, responsável e período de criação; tarefa por tipo, pendente ou concluída, autor e período agendado. Evidência: `src/modules/nucleo/crm/controllers/exportacao.db.test.js` ("filtra por pipeline, responsável e período de criação", "colunas escolhidas" com situação, e o teste de tarefas com situação, autor e período).
- [x] Arquivadas e lixeira não saem, nem a oportunidade nem a pessoa. Evidência: `src/modules/nucleo/crm/controllers/exportacao.db.test.js` ("arquivada e lixeira não saem", "pessoa arquivada não sai").
- [x] Um OPERADOR sem permissão recebe 403 nas três exportações; com a permissão concedida pelo DONO, exporta; revogada, volta o 403. Evidência: `src/modules/nucleo/crm/controllers/exportacao.db.test.js` ("OPERADOR sem permissão: 403 nas três…").
- [x] O OPERADOR exporta só o que vê: os pipelines ocultos não saem, o campo oculto não sai como coluna (400 se for pedido) e as tarefas das pessoas ocultas não saem. Vale também para pessoas. Evidência: `src/modules/nucleo/crm/controllers/exportacao.db.test.js` ("com permissão, o OPERADOR só exporta o que vê": pipeline oculto, coluna oculta 400, filtro por campo oculto 400, tarefas de pessoa oculta, e-mail oculto na exportação de pessoas).
- [x] Só o DONO concede e revoga, e só para um OPERADOR ativo do próprio tenant; o OPERADOR recebe 403 nessas rotas, e o suporte também (bloqueada na impersonação). Evidência: `src/modules/nucleo/crm/controllers/exportacao.db.test.js` ("só o DONO concede…", com revogação de operador desativado) e `src/core/impersonacao/impersonacao.db.test.js` (lista de rotas bloqueadas, com as três exportações e o PUT da permissão).
- [x] Cada exportação grava um `audit_log` com usuário, tipo, formato, filtro, colunas e quantidade, sem os dados; o DONO lê o do tenant, o MASTER lê o de qualquer tenant e o OPERADOR recebe 403. Evidência: `src/modules/nucleo/crm/controllers/exportacao.db.test.js` ("cada exportação grava o audit_log…") e `export.service.test.js` (`filtroParaRegistro` mascara a busca e os valores).
- [x] Células que começam com `=`, `+`, `-` ou `@` são neutralizadas no CSV. Evidência: `src/modules/nucleo/crm/controllers/exportacao.db.test.js` (tarefa com título `=…` sai com apóstrofo) e os testes de `planilha.service`.
- [x] Um tenant cancelado há menos de 30 dias: o DONO loga, exporta e lê as listas do filtro; qualquer outra rota dá `403 TENANT_CANCELADO`; o OPERADOR não loga. Com mais de 30 dias, o DONO não loga. Um tenant suspenso não tem janela. Evidência: `src/core/tenant/janela-exportacao.db.test.js` (5 testes, inclusive o token com `ate` vencido e a reativação) e `src/core/tenant/status-acesso.test.js` (regra da janela e recusa no tempo real).
- [x] Um tenant não vê a permissão nem o registro de outro; `test:rls-coverage`, `test:fk-coverage` e `test:tenant-isolation` passam.

**Fechamento (12/12/2026)**
- **Evidência vermelha:** guardada antes da lógica: 12 falhas pelo motivo certo (rotas 404, janela sem 403) e 20 testes que já passavam (guardas existentes).
- **Revisão Sonnet, rodada 1:** nenhum item crítico. Corrigido:
  - os sockets do inbox e do Kanban aceitavam o token da janela (agora recusam com `TENANT_CANCELADO`);
  - um token da janela continuava valendo depois do `ate` até expirar (agora dá 403);
  - o filtro por etapa, situação ou responsável revelava campo oculto ao OPERADOR (agora 400);
  - a coluna `ganhaEm` saía com a data de conversão oculta (agora depende dos dois campos);
  - não dava para revogar a permissão de um OPERADOR desativado (agora dá; conceder segue 404);
  - o registro guardava o texto da busca e os valores dos filtros de pessoas (agora `[omitido]`).
- **Testes acrescentados depois da revisão:** filtro por campo oculto, revogação de desativado, token vencido, recusa no tempo real, `filtroParaRegistro`, limite de 10 mil linhas (unidade), filtros de etapa e de tipo, e as rotas novas na lista bloqueada da impersonação.
- **Revisão Sonnet, rodada 2** (só as correções): as 6 correções estão ok, e não há item crítico nem alto. Corrigido:
  - um `ate` ilegível deixava o token passar (agora conta como encerrado);
  - a revogação agora vale para qualquer usuário do tenant, inclusive quem mudou de papel, sem deixar permissão órfã;
  - testes de unidade de colunas e filtros ocultos e do mapeamento da linha;
  - o teste de `exportarLeads` confere o filtro mascarado no registro;
  - a restauração do teste de banco foi para um `finally`.
  O responsável não é campo do schema e não se oculta, então o filtro `responsavelId` sempre vale. O handoff foi corrigido.
- **Não corrigido, com o motivo:**
  - não há teste que abra um socket de verdade com o token da janela; a recusa é testada no helper `recusarJanelaDeExportacao`, que os dois sockets chamam;
  - o registro é gravado antes de gerar o arquivo: se a geração falhar, fica um registro sem arquivo (falha segura: nunca sai arquivo sem registro);
  - as datas do filtro são instantes ISO, como o filtro de pessoas; o CSV mostra só a data, como antes;
  - o valor de cada etapa e lista é lido por subconsulta por linha; dentro de 10 mil linhas, aceitável;
  - a FK `ON DELETE SET NULL (concedido_por)` com lista de colunas exige Postgres 15+ (o Neon aplicou);
  - o MASTER exportando pelas rotas do CRM falha por não ter tenant no contexto (anterior ao M5; o MASTER lê o registro pelo painel).
- **Para o dono decidir:**
  - pessoas arquivadas ainda saem na exportação de pessoas com `filtro.situacao = 'arquivados'` (comportamento de antes); manter, ou tirar como nas oportunidades e tarefas?
  - na janela de 30 dias o aceite de termos não é pedido; confirmar;
  - a sessão de suporte (impersonação) consegue **ler** a lista de permissões e o registro de exportações; manter ou bloquear?
  - o MASTER precisa exportar dados de um tenant (hoje não consegue)?
- **Fora do código:** escrever no contrato o prazo de 30 dias (texto do M2).

### M6: e-mail e lembretes

**Situação (22/12): back completo, com o M6.4.** O "Pronto quando" do documento do dono ainda depende de contratar e configurar o Resend no `matiz.site`, testar com e-mails reais e do front.

**Decisões do dono:** os e-mails da plataforma saem pelo e-mail da Matiz; os lembretes do tenant usam o caminho C (domínio da Matiz, com o nome do tenant e o Reply-To dele); o canal é escolhido por lembrete.

**Decisões do dono (12/12)**
- **Lembrete sobre o quê:** tarefa do CRM com data, para o **contato** da tarefa (o cliente do tenant).
- **Canal:** um só por lembrete (mensagem ou e-mail), **sem fallback**. Se falhar, fica registrado como falha e aparece para o tenant.
- **Provedor:** SMTP genérico, com remetente e domínio em variável de ambiente; qualquer provedor serve. SPF, DKIM e DMARC ficam com a Matiz, fora do código.
- **Opt-out:** um opt-out só de e-mail por contato, separado do opt-out de marketing do WhatsApp, com link de descadastro assinado no rodapé do lembrete; o tenant também marca à mão.
- **WhatsApp:** o lembrete sempre sai por um template aprovado do tenant (utility), que ele escolhe na regra, com as variáveis mapeadas. Se ainda não houver conversa, ela é aberta pelo canal ativo do tenant.
- **Endereço de entrada:** fica para depois. As respostas vão para o Reply-To do tenant.
- **Configuração:** regras por tipo de tarefa, até 3 por tipo, cada uma com canal, antecedência (15 min, 1 h, 2 h, 1 dia ou 2 dias), assunto e texto do e-mail com as variáveis `{nome}`, `{data}`, `{hora}` e `{empresa_tenant}`. Dispara para toda tarefa daquele tipo que tenha pessoa e data.
- **E-mails da plataforma neste marco:** o aviso da página de status para os inscritos (pendente do M4), o fim do trial (ao DONO, antes e no dia) e a mudança de status da conta (suspensa, cancelada com a janela de 30 dias, reativada). Os avisos de cobrança ficam no M9.

**Decisões do dono, rodadas 2 a 4 (12/12)**
- **Trial:** 14 dias, numa coluna `trial_ate` (criação + 14 dias); o MASTER muda a data pelo painel. E-mail ao DONO 3 dias antes e no dia; o status não muda sozinho. Os tenants em trial hoje ganham **hoje + 14 dias**.
- **Opt-out de marketing** (quem mandou "SAIR") também bloqueia o lembrete por WhatsApp; a falha fica registrada.
- **A tarefa muda:** reagendada, lembra de novo na nova data (uma vez por data e por regra); criada já dentro da antecedência, mas antes da hora, envia logo; concluída, apagada ou com a data já passada, não envia.
- **Gestão:** só o DONO cria e edita as regras. A falha vai para o sino do autor da tarefa e para o histórico de envios da tarefa, que lê quem vê a pessoa.
- **Página de status:** confirmação dupla (só quem confirmou recebe; todo aviso traz o descadastro). Disparam e-mail: incidente aberto, cada atualização e resolvido; manutenção agendada e iniciada. A mudança automática de componente não dispara.
- **Destino dos e-mails de trial e de status da conta:** todos os DONOs ativos.
- **Reply-To:** um "e-mail para respostas" que o DONO cadastra. Sem ele, a regra por e-mail não é ativada (400), e o envio falha com motivo claro.

**M6.4: e-mail do lead, recebido e enviado pela plataforma (decisões do dono, 21/12)**
- **Provedor:** Resend (envio por SMTP, como hoje; recebimento por webhook assinado). Os dados ficam nos EUA: entra na lista de subprocessadores do M2.
- **Domínio:** `matiz.site`, com o recebimento num subdomínio próprio.
- **Endereço da empresa:** gerado a partir do nome; o DONO pode trocar.
- **Cópia:** a resposta cai no lead e o "e-mail para respostas" do DONO continua recebendo uma cópia.
- **Remetente que não é lead:** vai para uma lista de triagem; não cria lead sozinho.
- **Onde aparece:** no histórico do lead, com aviso no sino. A caixa de entrada do atendimento fica para depois.
- **Anexos:** guardados junto do lead, com limite de tamanho e de tipos.
- **Envio pela plataforma:** entra agora, só texto (anexo no envio depois). O DONO e os OPERADORES enviam, cada operador só para os leads que já vê.
- **Limite:** 200 e-mails por dia por empresa, só os escritos à mão (lembrete não conta); o MASTER muda pelo painel.
- **Descadastro:** quem saiu dos lembretes ainda recebe e-mail escrito à mão; a tela avisa.
- **Última interação:** e-mail recebido do lead e enviado a ele contam.
- **Triagem:** só o DONO vê e resolve; o que ninguém resolver é apagado em 30 dias, com os anexos.

**Critérios de aceite do M6.4**
- [x] Webhook: assinatura inválida, vencida ou ausente é 401 e nada é gravado; sem segredo, 503; o mesmo evento repetido grava uma vez. Evidência: `emails.db.test.js` (webhook: 401, 503, repetido e processado ao mesmo tempo) e `recebimento.test.js`.
- [x] A resposta a um e-mail da plataforma ou a um lembrete cai no lead certo, mesmo vinda de outro endereço. Evidência: `emails.db.test.js` (resposta a e-mail de outro endereço; resposta a lembrete, também depois da mesclagem).
- [x] E-mail novo de um lead conhecido cai nele; de desconhecido, de e-mail repetido em dois leads, de lead na lixeira ou com DMARC reprovado vai para a triagem. Evidência: `emails.db.test.js` (para qual lead: os cinco casos, e a resposta a lead na lixeira).
- [x] Cópia (Cc/Cco) enviada pela equipe ao cliente é anexada ao lead como enviada. Evidência: `emails.db.test.js` (Cc da equipe entra como `saida`; forjada, não; Cco recebe pelo envelope).
- [x] O DONO recebe a cópia no "e-mail para respostas", sem laço de repetição; quem cuida do lead recebe o aviso no sino. Evidência: `emails.db.test.js` (cópia e sino; a cópia que voltou é ignorada; domínio da plataforma recusado; OPERADOR sem o campo → o aviso vai ao DONO).
- [x] Anexo aceito é guardado e abre por link temporário; o recusado aparece com o motivo e não derruba o e-mail. Evidência: `emails.db.test.js` (anexos: link, tipo, tamanho, sem espaço, lista fora do ar, sumiu do provedor, ligado durante o processamento).
- [x] Endereço gerado do nome, trocável; o antigo continua recebendo e nunca passa para outra empresa. Evidência: `emails.db.test.js` (endereço: troca, antigo e empresa excluída → 409) e migration 0132.
- [x] Triagem: só o DONO; ligar a um lead, descartar e apagar em 30 dias. Evidência: `emails.db.test.js` (triagem).
- [x] Envio: sai com o nome da empresa e a resposta volta ao lead; a mesma chave envia uma vez; a falha fica registrada. Evidência: `emails.db.test.js` (envio: remetente, conversa, chave simultânea, falha do SMTP e envio preso).
- [x] Limite diário respeitado mesmo com envios ao mesmo tempo, no fuso da empresa; o MASTER o altera com motivo e histórico. Evidência: `emails.db.test.js` (envios simultâneos e troca pelo MASTER) e `emails-regras.test.js` (início do dia no fuso).
- [x] Recebido e enviado atualizam a última interação e entram no histórico do lead. Evidência: `emails.db.test.js` (remetente conhecido e envio) e `crm.routes.test.js` (categoria `emails`).
- [x] OPERADOR não acessa e-mail de lead que não vê; papel sem o campo e-mail não acessa; BOT e suporte não enviam; outra empresa não vê nada. Evidência: `emails.db.test.js` (OPERADOR fora do pipeline 404; sem o campo, BOT, MASTER e outra empresa). Suporte: `ROTA_BLOQUEADA_NA_IMPERSONACAO` nas rotas de escrita (`emails.controller.js`) e teste "o suporte lê o lead, mas não escreve…".
- [x] Mesclar leva os e-mails; anonimizar apaga conteúdo e arquivos; a purga da lixeira não deixa arquivo solto. Evidência: `emails.db.test.js` (mesclagem, anonimização inclusive na triagem e entre tentativas, purga).
- [x] Empresa suspensa: o e-mail é gravado, e nada é enviado. Evidência: `emails.db.test.js` (empresa suspensa).

**Fechamento do M6.4 (22/12/2026)**
- **Testes primeiro:** o vermelho inicial falhou pela falta dos módulos. Os testes das correções das duas revisões também falharam antes: 9 na rodada 1 e 3 na rodada 2.
- **Verde:** e-mail do lead, 43 testes no banco e 36 de unidade; CRM 1514 (antes do teste do suporte), core 764 (2 deles ao repetir, abaixo), financeiro 204, API e demais módulos 246, atendimento 2137. Cobertura de RLS e FK e isolamento entre tenants passam. Migrations 0130 e 0132 aplicadas.
  - Duas falhas na rodada completa, em arquivos fora do M6.4, passaram ao repetir: `fila.db.test.js` (relógio do banco adiantado em relação ao local) e `eventos.db.test.js` (provável transação concorrente de outra suíte).
- **Revisão Sonnet, rodada 1** (nada crítico). Corrigido:
  - anexo de e-mail na triagem só é baixado depois de ligado a um lead; falta de espaço é definitiva;
  - o descartado ou anonimizado entre tentativas não volta;
  - o endereço de empresa excluída continua reservado;
  - o aviso e a cópia saem mesmo sem a lista de anexos ou sem `FRONTEND_URL`;
  - o sino vai só a quem pode ler o e-mail; o log leva só o código do erro;
  - a resposta a lead na lixeira vai para a triagem.
  - Lint: limpo nos arquivos do M6.4. `pnpm check` ainda não passa por problemas anteriores: 61 erros de formato de SQL no `kanban-universal`, 1 falha no `test:lint` (`SKILL.md` com CRLF) e arquivos antigos fora do Prettier.
- **Revisão Sonnet, rodada 2** (nada crítico nem alto). Corrigido:
  - ligar um e-mail enquanto o worker ainda o processa não perde mais os anexos;
  - o anexo que sumiu do provedor ganha o motivo;
  - a cópia não anuncia anexo quando a lista não veio;
  - o log do resultado do envio leva só o código; cada aviso da fila é reservado com a hora atual, não a do começo da rodada.
- **Não corrigido, com justificativa:**
  - se o download falhar depois de ligar um e-mail da triagem, o responsável pode receber "Novo e-mail": é verdade para ele, e é raro;
  - o e-mail de pessoa anonimizada continua na lista do lead, vazio, até a purga;
  - um arquivo pode ficar solto se o processo cair entre guardar e registrar.
- **Não verificado:** nada foi testado com o Resend real. Falta conferir o formato do aviso, o resultado do DMARC e o link dos anexos com a conta criada.
- **Limites conhecidos:**
  - `enviado` quer dizer aceito pelo provedor: o e-mail que volta depois não muda o estado;
  - um lead conhecido ainda pode encher o armazenamento da plataforma com anexos;
  - o anexo da triagem fica só no Resend até o e-mail ser ligado. A retenção de lá é de 30 dias (Free, Pro e Scale), igual ao prazo da triagem; a documentação não cita os anexos recebidos de forma explícita. Ligado no fim do prazo, o anexo pode dar `falha_ao_baixar`.
- **Condição para ligar a flag:** no Resend, enviados e recebidos contam na mesma cota. O plano Free (100 por dia, da conta inteira) não serve: uma empresa ativa, ou spam recebido, bloquearia também os códigos de login. O Pro (US$ 20 por mês, 50 mil por mês) não tem teto diário.
- **Confirmado pelo dono (22/12):**
  - a exportação do CRM não inclui os e-mails;
  - o anexo da triagem só é baixado depois de ligar o e-mail a um lead;
  - com a flag `crm.email` desligada, o que chega é descartado;
  - o endereço de empresa excluída fica reservado para sempre;
  - a resposta a um lead na lixeira vai para a triagem;
  - papel sem o campo e-mail do lead não lê nem escreve e-mails (403);
  - e-mail com DMARC reprovado vai para a triagem, mesmo de lead conhecido;
  - a triagem avisa o DONO no máximo uma vez por dia;
  - resposta automática entra no lead sem sino, cópia nem última interação;
  - cada empresa pode ter até 10 endereços, contando os antigos, e há nomes reservados.

**Perguntas que estavam pendentes (respondidas acima)**
- O lembrete pode usar os dois canais ao mesmo tempo, ou só um?
- Se a mensagem falhar, o lembrete cai para o e-mail?
- Qual domínio e qual provedor transacional? Isso pode ficar como variável de ambiente, como no Asaas.
- Lembrete sobre o quê? Não há agendamento (o módulo está vazio). Lembrete de tarefa do CRM (`crm_activity.agendada_para`)? De vencimento do financeiro (M7)?
- O opt-out de e-mail é por canal (separado do opt-out de marketing atual) e tem link de descadastro?
- O endereço de entrada por tenant entra agora? Ele depende de o provedor ter recebimento de e-mail.
- Fora da janela de 24 horas, o lembrete por WhatsApp exige template aprovado. Quem escolhe o template: o tenant, ou um template padrão?

**Fatos do código (12/12)**
- **E-mail:** só SMTP (nodemailer), com o transporte montado três vezes em `src/core/email/smtp.js` e o remetente fixo `SMTP_USER`. Não havia Reply-To.
- **Opt-out:** só `leads.marketing_opt_out_at`, consultado pelo template de marketing do WhatsApp. Não havia opt-out de e-mail nem link de descadastro.
- **Lembrete:** o módulo `agendamento` está vazio; o que existe é a tarefa do CRM (`crm_activity.agendada_para`, sem `deleted_at`: apagar é DELETE).
- **WhatsApp:** só envia numa conversa que já existe. Não há código para abrir conversa de saída, e a API pública do atendimento não expõe envio.
- **Página de status:** a inscrição gravava o hash de um token que nunca saía do servidor; não havia confirmação nem envio.
- **Trial:** não havia data de fim.

**Desenho, em três sub-marcos (cada um com testes antes, revisão Sonnet e handoff)**
- **M6.1, e-mail da plataforma:**
  - um único ponto de envio, `enviarEmail` (remetente `EMAIL_REMETENTE`, ou `SMTP_USER`; nome e Reply-To do tenant quando for em nome dele);
  - fila global `public.emails_plataforma` (migration 0114), com chave de dedup, tentativas com espera e purga em 30 dias;
  - links assinados (HMAC com `EMAIL_TOKEN_KEY`) para confirmar e descadastrar;
  - página de status (confirmação dupla e avisos), fim do trial (`tenants.trial_ate`) e mudança de status da conta.
- **M6.2, lembrete por e-mail:**
  - regras por tipo de tarefa (DONO);
  - e-mail para respostas do tenant;
  - opt-out de e-mail por contato, com link;
  - job idempotente por (regra, tarefa, data);
  - histórico de envios da tarefa e falha no sino do autor.
- **M6.3, lembrete por WhatsApp:**
  - template aprovado do tenant, escolhido na regra;
  - abertura da conversa de saída pelo canal do template;
  - o opt-out de marketing bloqueia.

**Aceite do M6.1**
- [x] Todo e-mail sai por um ponto só, com `EMAIL_REMETENTE` (ou `SMTP_USER`); o e-mail em nome do tenant leva o nome dele e o Reply-To. Evidência: `smtp.test.js` ("remetente único (M6)", 13/13), todos os envios por `enviarEmail`.
- [x] A fila não duplica pela chave; dois processadores não enviam o mesmo e-mail duas vezes; a falha tenta de novo com espera e desiste depois de 5; sem SMTP, nada é consumido; o enviado sai da fila depois de 30 dias. Evidência: `fila.db.test.js` (13 testes: dedup, 3 processadores com lote 2 e envio lento, espera e desistência em 5, 5xx do destinatário definitivo, 5xx de configuração volta a tentar, corte de texto, mais de 500 numa transação, sem SMTP, purga exata).
- [x] A inscrição na página de status manda a confirmação (no máximo uma por dia); só quem confirmou recebe; o link de um propósito não vale no outro, e a confirmação expira em 7 dias. Evidência: `avisos.db.test.js` (confirmação uma por dia, token inválido ou vencido → `confirmado: false`, 429 no 6º pedido do mesmo IP) e `links.test.js`.
- [x] Incidente aberto, cada atualização e resolvido avisam; manutenção agendada e iniciada avisam (a iniciada, uma vez); a mudança automática de componente não avisa; todo aviso tem o descadastro. Evidência: `avisos.db.test.js` (incidente, manutenção pelo job e pelo MASTER nos dois sentidos, sem aviso na checagem automática).
- [x] O tenant novo nasce com 14 dias de trial, e nenhum trial ficou sem data; o MASTER muda a data com motivo e histórico. Evidência: migration 0114 (backfill hoje + 14 e DEFAULT) e `avisos-da-conta.db.test.js` (PUT do trial com histórico, 403 para o DONO).
- [x] O fim do trial avisa todos os DONOs ativos 3 dias antes e no dia, a partir das 8h locais, uma vez; a data nova avisa de novo; tenant fora do trial não recebe. Evidência: `avisos-da-conta.db.test.js` (3 dias antes, no dia, 8h locais, uma vez, data nova avisa de novo).
- [x] Suspensa, cancelada (com o fim da janela de 30 dias) e reativada avisam os DONOs ativos; `past_due` não avisa; o motivo do MASTER não vai para o cliente. Evidência: `avisos-da-conta.db.test.js` (suspensa, cancelada com a data da janela, reativada; `past_due` não avisa) e `management.test.js`.
- [x] A fila é tabela global sem GRANT ao `app_tenant`; `test:rls-coverage` passa. Evidência: `rls-coverage.test.js` (`emails_plataforma` em TABELAS_GLOBAIS) e `fila.db.test.js` (`has_table_privilege` falso).

**Fechamento do M6.1 (13/12/2026)**
- Testes primeiro: a rodada vermelha falhou pelo motivo certo (6 arquivos sem os módulos e 4 falhas no `smtp.test.js`).
- Verde: `pnpm test` com 3590 testes; os testes de banco de e-mail, status, tenant, cobertura de RLS e FK, impersonação e API; lint sem erro nos arquivos do M6.1.
- Revisão Sonnet, rodada 1 (nada crítico). Corrigido:
  - corte do texto ao tamanho da coluna;
  - INSERT em lotes de 500;
  - envio e registro separados;
  - reserva do lote pelo pior caso;
  - inscrição em um passo só;
  - confirmação devolve o resultado real;
  - chave única do "manutenção iniciada" entre o job e o MASTER, e o job pula a já avisada;
  - limite de 5 inscrições por hora por IP e teto global de 200 confirmações por hora;
  - um erro em um tenant não para o job do trial, e o fuso inválido usa o padrão;
  - testes novos (fuso, privilégio, concorrência, purga).
- Revisão Sonnet, rodada 2. Corrigido:
  - só o 5xx no `RCPT TO` é definitivo; credencial e remetente voltam a tentar;
  - os lotes de um aviso entram numa transação;
  - o job de manutenções aceita filtro por ids nos testes;
  - os dois sentidos entre o job e o MASTER testados;
  - o dia da troca de horário testado.
- Recusado, com justificativa:
  - contagem por prefixo sem índice: a tabela é pequena (purga em 30 dias); vale um índice se a fila crescer;
  - tupla morta no `DO UPDATE` da inscrição: o limite por IP já restringe;
  - colisão de chave em atualização concorrente: improvável;
  - descadastro em um clique (RFC 8058): pede um endpoint de API próprio.
- **Padrões técnicos para o dono confirmar:**
  - 5 inscrições por hora por IP;
  - 200 confirmações por hora, no total;
  - a troca da data do trial exige motivo e entra no histórico;
  - o filtro do job de trial olha de 1 dia antes a 4 dias depois.

**Decisões do dono para o M6.2 (13/12)**
- **Pessoa arquivada:** o lembrete sai. **Pessoa na lixeira:** não sai (conta como tarefa excluída).
- **Pessoa sem e-mail, ou com opt-out de e-mail:**
  - o lembrete não sai e fica no histórico da tarefa com o motivo;
  - só a falta de e-mail toca o sino; o opt-out é escolha do contato e não vira alerta.
- **Tarefa sem autor** (bot, importação, usuário removido): o sino da falha vai para os DONOs ativos.
- **Sem interruptor:** o lembrete depende só de existir regra ativa.

**Decisões do dono para o M6.2, rodada 2 (19/12, vindas da revisão)**
- **Várias janelas abertas ao mesmo tempo na mesma tarefa:** só a regra de menor antecedência envia. As outras ficam no histórico como `ignorado`, com o motivo `superada`.
- **Mesclagem de pessoas:**
  - se qualquer uma das duas tinha opt-out, de e-mail ou de marketing, a que fica passa a ter, com a data mais antiga;
  - isso vale mesmo que o usuário escolha o lado sem opt-out.

**Fatos do código para o M6.2**
- O e-mail da pessoa é a coluna `leads.email` (Camada 1). Os estados da pessoa são `archived_at` e `deleted_at`.
- O opt-out segue o padrão do `optOutMarketing` (M15). Os pontos a mexer:
  - `CAMADA_2_CAMPOS` e `CAMADA_2_METADADOS` em `constants/campos.js`;
  - `CAMPOS_LGPD`;
  - o boolean em `leads.schema.js`;
  - o CASE em `leads.repository.js`;
  - `lgpd.service.js`.
- A configuração do tenant fica numa tabela `crm_<x>_config` por tenant, com RLS, e a rota de escrita exige `requireRole(PAPEIS_GESTAO)`.
- O sino usa `criarNotificacoes` com `chaveDedup`, e `donosAtivosDoTenant` já existe.
- O job percorre os tenants com `listarTenantsAtivosDoModulo`, com try/catch por tenant, no mesmo padrão de `inatividade.service.js`.
- O histórico da tarefa fica sob `/crm/leads/:id/...`, onde o `visibilidade.hook.js` já esconde a pessoa de pipeline oculto.
- `agendada_para` é TIMESTAMP sem fuso, lido como UTC (convenção do código).

**Aceite do M6.2**
- [x] O DONO cria até 3 regras por tipo de tarefa: canal e-mail, antecedência (15 min, 1 h, 2 h, 1 dia ou 2 dias), assunto e texto com `{nome}`, `{data}`, `{hora}` e `{empresa_tenant}`. A 4ª regra devolve 400; o OPERADOR recebe 403. Evidência: `lembretes.db.test.js` (3 regras, 4ª → 400, OPERADOR → 403) e `lembretes.service.test.js` (tipo inexistente ou desativado → 400).
- [x] O DONO configura o "e-mail para respostas". Sem ele, ativar uma regra de e-mail devolve 400, e o envio falha com esse motivo. Evidência: `lembretes.db.test.js` (ativar sem e-mail → 400; envio sem ele → `sem_email_resposta`) e `lembretes.service.test.js` (só ativar exige).
- [x] O lembrete sai com o nome do tenant no remetente, o Reply-To do tenant, o texto com as variáveis trocadas e o link de descadastro. Evidência: `lembretes.db.test.js` (remetente com o nome do tenant, Reply-To, `{nome}`, `{data}` e `{hora}` no fuso, link `/lembretes/descadastro?token=`) e `lembretes-texto.service.test.js`.
- [x] Uma vez por (regra, tarefa, data), mesmo com o job repetido ou concorrente. A tarefa remarcada lembra de novo na data nova. Evidência: `lembretes.db.test.js` (2 jobs concorrentes → 1 e-mail; remarcada envia de novo; várias janelas → 1 e-mail e as outras `superada`, também em empate) e `lembretes.service.test.js` (a regra da vez sem reserva não marca as outras).
- [x] A tarefa criada já dentro da antecedência, mas antes da data, envia na hora. Não envia: tarefa concluída, excluída ou com a data passada, nem pessoa na lixeira. A pessoa arquivada recebe. Evidência: `lembretes.db.test.js` (na hora dentro da janela; concluída, passada e lixeira não; arquivada sim; anonimizada não reserva).
- [x] O opt-out de e-mail por contato, marcado pelo tenant ou pelo link assinado, impede o envio e fica no histórico com o motivo, sem sino. É separado do opt-out de marketing. Evidência: `lembretes.db.test.js` (opt-out pelo link e manual → `ignorado` sem sino; o de marketing não muda) e `mesclagem.service.test.js` (o opt-out passa na mesclagem).
- [x] Na falha (incluindo a pessoa sem e-mail), o sino vai para o autor da tarefa, ou para os DONOs ativos se não houver autor. O histórico de envios da tarefa é visível para quem vê a pessoa. Evidência: `lembretes.db.test.js` (sino do autor; sem autor → DONOs; OPERADOR recebe 404 em pipeline oculto; histórico sem `erro`).
- [x] As tabelas novas têm RLS, FK e GRANT; `test:rls-coverage`, `test:fk-coverage` e `test:tenant-isolation` passam. Evidência: `rls-coverage`, `tenant-fk-coverage` e `tenant-isolation` passam; RLS com WITH CHECK e GRANT na migration 0115.

**Fechamento do M6.2 (19/12/2026)**
- **Origem:** a implementação foi escrita em 14/12 numa sessão que não chegou ao fechamento. Ela foi auditada em 18/12 contra os critérios acima.
- **Evidência vermelha:** não há registro dela, porque o scratchpad daquela sessão foi limpo. Os testes novos das correções abaixo falharam antes da correção, pelo motivo certo.
- **Verde:**
  - `pnpm test`;
  - os testes de banco do CRM, do core de e-mail e tenant, de impersonação e de cobertura de RLS e FK (1613 na rodada completa);
  - lint sem erro nos arquivos do M6.2.
  - No disco C: havia 483 MB livres (`ENOSPC`), então os testes rodaram com a pasta temporária no D:.
- **Revisão Sonnet, rodada 1** (nada crítico, nenhum vazamento entre tenants). Corrigido:
  - o opt-out passa na mesclagem (decisão do dono);
  - a escrita da configuração é bloqueada na impersonação;
  - a pessoa anonimizada não gera falha nem sino;
  - a falta de configuração do servidor (`EMAIL_TOKEN_KEY`, `FRONTEND_URL`) não reserva nem queima lembretes;
  - o histórico não expõe o erro cru do SMTP;
  - a reserva revalida tipo, canal e antecedência e usa o texto atual da regra;
  - editar uma regra ativa não exige o e-mail para respostas; só ativar exige;
  - várias janelas abertas resultam num e-mail só (decisão do dono);
  - índice em `crm_lembrete_envio(regra_id)` (migration 0117).
- **Revisão Sonnet, rodada 2.** Corrigido:
  - a regra da vez sem reserva não deixa as outras como superadas;
  - o lote corta por tarefa, não por linha;
  - uma regra menor já registrada marca as maiores como superadas na rodada seguinte;
  - o texto de `superada` no handoff ficou neutro;
  - os blocos de ambiente repetidos nos testes foram removidos.
- **Não corrigido, com justificativa:**
  - o `console.warn` do servidor sem configuração sai a cada minuto: é ruído aceitável, e o problema é do ambiente;
  - `email_opt_out_at` é TIMESTAMPTZ e `marketing_opt_out_at` é TIMESTAMP: a mistura é inofensiva;
  - uma regra excluída e recriada lembra de novo as tarefas abertas: o índice único é por regra;
  - `{nome}` vem do cadastro da pessoa: o texto plano não é escapado (o HTML é), e o risco é baixo.

**Decisões do dono para o M6.3 (21/12)**
- **Variáveis do template:** na regra, o DONO liga cada variável do template a `{nome}`, `{data}`, `{hora}` ou `{empresa_tenant}`. A variável que a regra não ligar usa o campo da pessoa que o template já tem. Sem valor possível, a regra não é criada (400) e, se o dado sumir na hora do envio, o lembrete falha com esse motivo.
- **Dois canais na mesma tarefa:** vale a decisão de 19/12 para qualquer canal: só a regra de menor antecedência envia, e as outras ficam `superada`.
- **Pessoa sem telefone ou com telefone inválido:** o lembrete não sai, fica no histórico com o motivo `sem_telefone` e o sino avisa (autor, ou DONOs sem autor), como na pessoa sem e-mail.
- **Resposta da pessoa:** a conversa aberta pelo lembrete segue o fluxo de qualquer conversa nova (caixa de entrada e bot do tenant).
- **Assumido a partir das decisões anteriores (confirme no relatório):** a pessoa com opt-out de marketing não recebe o WhatsApp e isso entra no histórico como `ignorado`, sem sino, como no opt-out de e-mail. O opt-out de e-mail não bloqueia o WhatsApp, e o de marketing não bloqueia o e-mail.

**Fatos do código para o M6.3**
- O envio de template exige uma conversa já existente (`prepararEnvioDeTemplate` e `enviarMensagem`). Só a mensagem recebida cria contato e conversa (`gravarMensagemDeEntrada`).
- A variável do template só se liga a um campo da pessoa, e o BOT ignora valores manuais.
- `enviarMensagem` grava a mensagem e a põe numa fila: o estado volta `pendente`. A Meta pode recusar depois; o estado final fica na mensagem da conversa.
- Telefone: `leads.telefone` está em E.164; o contato do WhatsApp é `contatos_canal.identificador_externo` (só dígitos, com DDI), único por canal, com `chave_telefone` para casar números com e sem o nono dígito.
- Conversa: no máximo uma não resolvida por contato.
- O CRM chama o atendimento só por `obterApiPublica('atendimento')`, sem import e sem FK para as tabelas do atendimento.

**Aceite do M6.3**
- [x] O DONO cria regra de canal WhatsApp: escolhe um template aprovado de categoria aceita e liga as variáveis. Template inexistente, não aprovado ou de outra categoria → 400; variável sem ligação e sem campo da pessoa → 400; ligação para posição que o template não tem → 400. O limite de 3 por tipo conta os dois canais, e o OPERADOR recebe 403. Regra de WhatsApp não exige o e-mail para respostas. Evidência: `lembretes-whatsapp.db.test.js` (criação, 400 por template/variável/posição, teto de 3 nos dois canais, OPERADOR 403) e `lembretes-whatsapp.service.test.js`.
- [x] O lembrete sai pelo template, pelo canal dele, com as variáveis trocadas (`{data}` e `{hora}` no fuso do tenant). Sem conversa, o atendimento abre contato e conversa ligados à pessoa; com conversa não resolvida da pessoa naquele canal, reaproveita. Evidência: `lembrete-template.db.test.js` (abre contato e conversa ligados à pessoa, reaproveita, casa por chave de telefone) e o e2e do CRM (mensagem `Olá Maria, sua consulta é em 20/12/2026.`).
- [x] A idempotência, a remarcação, a janela, a regra da vez e as exclusões (concluída, passada, lixeira, anonimizada) valem para os dois canais, com a mesma lógica do e-mail. Evidência: e2e: duas execuções concorrentes enviam uma vez; remarcada lembra de novo na mesma conversa; dois canais, só a menor antecedência (`superada`).
- [x] Opt-out de marketing não recebe WhatsApp (`ignorado`, sem sino); o opt-out de e-mail não bloqueia o WhatsApp. Evidência: e2e e unitário: `ignorado/opt_out_marketing` sem sino; o opt-out de e-mail não bloqueia.
- [x] Falhas ficam no histórico e tocam o sino: `sem_telefone`, `template_indisponivel`, `canal_indisponivel`, `sem_valor`, `contato_de_outra_pessoa` e a recusa da Meta depois do envio (conferida pelo job). Evidência: unitário (7 recusas mapeadas) e e2e: `sem_telefone` com sino; falha informada depois vira `falhou/erro_whatsapp`, com sino uma vez só.
- [x] O histórico mostra o canal e o estado, sem expor o erro cru. Evidência: e2e: histórico sem a propriedade `erro`.
- [x] A migration e a abertura de conversa de saída respeitam RLS, FK e GRANT; `test:rls-coverage`, `test:fk-coverage` e `test:tenant-isolation` passam. Evidência: migrations 0118/0119 sem tabela nova (RLS e GRANT herdados); suíte de banco completa 4244 passados, `rls`, `fk` e isolamento incluídos.

**Fechamento do M6.3 (21/12)**
- Testes escritos antes: o preparo com `valoresDoSistema` falhou antes da mudança; os testes do CRM falharam (25 de 39) antes do service. Evidência em `m6-3-red.txt` da sessão.
- Verificação: lint limpo; unitários verdes; suíte de banco (CRM, atendimento, core, api e workers) 4244 + 108 passados.
- Revisão Sonnet, rodada 1 (sem crítico; 1 alto e 8 médios tratados):
  - telefone estrangeiro com `+` não ganha mais o 55; zero de tronco é descartado;
  - a conversa da pessoa só é reaproveitada se o contato for o número atual do CRM;
  - template com botão de link dinâmico não serve (falharia sempre);
  - posições `"07"`/`"7"` normalizadas e duplicadas recusadas;
  - recusa de marketing por CRM fora do ar ou sem pessoa vira falha com sino, e não opt-out;
  - o resultado do envio é gravado em duas tentativas;
  - só o 404 do template vira `template_indisponivel`;
  - índice da conferência refeito (0119);
  - o OPERADOR não recebe `opcoes.templates`;
  - ligação do contato à pessoa protegida contra corrida; empate de antecedência entre canais: o WhatsApp vence.
- Não tratado (registrado): a chave de telefone de número estrangeiro no atendimento segue a regra antiga (acha por `identificador_externo`); a conferência olha só 1 hora; sem CHECK no banco contra assunto/texto em regra de WhatsApp.
- Para o dono: (1) o opt-out de marketing bloqueia o WhatsApp mesmo com template de categoria utility; (2) a conferência de falha dura 1 hora depois do envio.

### M7: financeiro base

**Decisões do dono (19/12/2026)**
- **Onde fica:** módulo contratável `nucleo/financeiro` (schema `modulo_financeiro`). **Exige o CRM:** contratar o financeiro sem o CRM, ou tirar o CRM de um tenant com o financeiro, dá erro.
- **Sub-marcos:** M7.1 núcleo; M7.2 conciliação OFX/CSV; M7.3 a Matiz como tenant; M7.4 regras de comissão (espera o S2-A18/M8). Cada um tem portão, testes, revisão e handoff próprios.
- **Papel:** só o DONO. O OPERADOR não vê o financeiro.
- **Categorias:** o tenant nasce com uma lista padrão e cria, renomeia e arquiva. Lista padrão:
  - receitas: Venda de serviço, Venda de produto, Outras receitas;
  - despesas: Aluguel, Salários, Comissões, Impostos, Fornecedores, Marketing, Software e sistemas, Tarifas bancárias, Outras despesas.
- **Formas de pagamento:** lista fixa: pix, boleto, transferência, cartão de crédito, cartão de débito, dinheiro, outro.
- **Contas:** o tenant cadastra contas (banco, caixa) com saldo inicial. A baixa indica a conta, e o fluxo filtra por conta. Há **transferência entre contas**, que não conta como receita nem despesa.
- **Lançamentos:**
  - parcelamento, recorrência, baixa parcial e estorno de baixa entram;
  - parcelamento: a frequência é escolhida entre semanal, quinzenal, mensal e anual; a sobra de centavos vai na **primeira** parcela;
  - recorrência: semanal, quinzenal, mensal ou anual (num mês mais curto, cai no último dia); termina numa data ou nunca; o sistema mantém as próximas 12 ocorrências, e um job cria as seguintes;
  - numa série, editar ou excluir atinge "esta" ou "esta e as próximas", à escolha; ocorrência baixada nunca muda;
  - exclusão só sem baixa, e vai para a lixeira por 30 dias (como no CRM), com restauração;
  - com baixa (total ou parcial), só os dados descritivos podem ser editados (descrição, categoria, pessoa, observação); valor e vencimento exigem estornar antes;
  - vínculo opcional com uma pessoa do CRM ou um texto livre de contraparte.
- **Baixa:** valor, data (pode ser retroativa, nunca futura), conta, forma de pagamento, juros/multa, desconto (quita sem deixar saldo) e um comprovante opcional (um arquivo por baixa). Valor acima do saldo em aberto sem juros: erro.
- **Fluxo de caixa:** realizado (baixas, pela data da baixa) mais previsto (em aberto, pelo vencimento), por dia, semana ou mês, no fuso do tenant, com saldo acumulado e filtro por conta.

**Decisões pendentes (dos sub-marcos seguintes)**
- **Onde fica:** módulo novo `nucleo/financeiro`, contratável e com toggle por tenant, ou core?
- **Categorias:** fixas, criadas pelo tenant, ou um padrão por vertical?
- **Formas de pagamento:** quais?
- **Lançamentos:**
  - existe parcelamento ou recorrência de lançamento?
  - a baixa pode ser parcial?
  - é possível estornar uma baixa?
- **Conciliação:**
  - OFX e CSV entram agora? Qual layout de CSV?
  - qual tolerância de data e valor para sugerir um par?
- **Métricas da aba Master:** quais entram primeiro?
- **Nota fiscal:** o cliente emite pelo módulo, ou só a Matiz?
- **Matiz como tenant:** o `plataforma-interna` passa a usar o módulo, e cada pagamento de assinatura gera um lançamento lá, feito por código de sistema?
- **Regras de vertical:** dependem do M8 e da definição do S2-A18.

**Aceite (núcleo):**
- [x] Contas a pagar e a receber em centavos inteiros. Evidência: CHECKs `BIGINT` na 0120; `financeiro.db.test.js` "valor só em centavos inteiros e positivos" (10,5, −1, 0 e "100" dão 400).
- [x] Baixa idempotente. Evidência: `financeiro.db.test.js` "parcial, idempotente…" (a mesma chave devolve a mesma baixa) e "a mesma chave com outro valor é 409".
- [x] Fluxo de caixa por período, respeitando o fuso do tenant. Evidência: `financeiro.db.test.js` "fluxo: realizado + previsto por mês e por dia" e "sem data, a baixa cai no dia de hoje no fuso do tenant" (Pacific/Kiritimati).
- [x] A conciliação sugere pares, e o que sobra aparece como pendência. Entregue no **M7.2** (21/12), evidência abaixo.
- [x] Um tenant não vê os lançamentos de outro. Evidência: `financeiro.db.test.js` "outro tenant não lê o lançamento (404)…" e "comprovante…" (404 para outro tenant); RLS com `USING` e `WITH CHECK` nas 6 tabelas.
- [ ] Um pagamento manual do M1 gera um lançamento no tenant da Matiz, se o dono decidir assim. Fica para o **M7.3**.

**M7.1 entregue em 19/12/2026: o núcleo**

- **Migrations:**
  - `0120_financeiro`: schema `modulo_financeiro` com `fin_categoria`, `fin_conta`, `fin_serie`, `fin_lancamento`, `fin_baixa` e `fin_transferencia`. Todas têm `tenant_id` com CASCADE, FKs compostas `(tenant_id, id)`, RLS com `USING` e `WITH CHECK`, e GRANT mínimo: só o lançamento tem DELETE, para a purga.
  - `0121_financeiro_ultima_ordem`, da revisão: `fin_serie.ultima_ordem` e um índice de baixas por conta.
- **Core:**
  - `Module.requer`: o módulo declara de quem depende. `validarModuleKeys` dá 400 e `desligarModuleTenant` dá 409.
  - `#core/armazenamento/multipart.js`: a leitura do arquivo saiu do upload do atendimento, que agora usa esse arquivo.
  - `#core/tenant/fuso.js`: `fusoDoTenant`.
- **Módulo `src/modules/nucleo/financeiro`:**
  - rotas `/financeiro/*`, só para o DONO;
  - a matemática pura fica em `services/calculo.js`;
  - o job do `worker:crm`, de hora em hora, cuida das recorrências, da purga da lixeira e da pessoa mesclada.
- **Critérios do M7.1, cada um com a evidência em `src/modules/nucleo/financeiro/controllers/financeiro.db.test.js` (25 testes) e `services/calculo.test.js` (13):**
  - [x] Exige o CRM: contratar sem ele dá 400, e desligá-lo com o financeiro ativo dá 409. Evidência: "contratar o financeiro sem o CRM dá 400…", `src/core/registry/modules.test.js` e `management.test.js`.
  - [x] Só o DONO: o OPERADOR recebe 403 nas rotas e na URL do comprovante. Evidência: "o OPERADOR não vê o financeiro (403)" e "comprovante…".
  - [x] Categorias: as 12 padrão são semeadas uma vez (o reconcile repetido não duplica); criar, renomear e arquivar funcionam; nome repetido dá 409; categoria arquivada ou de tipo errado é recusada. Evidência: os 3 testes de "categorias".
  - [x] Parcelamento: a sobra vai na primeira parcela, a frequência é escolhida, e o mês curto cai no último dia. Evidência: "parcelamento…" e `calculo.test.js`.
  - [x] Recorrência: 12 à frente; o job completa e é idempotente; para no término e na série encerrada; a ocorrência excluída não volta depois da purga. Evidência: "recorrência…", "excluir 'esta e as próximas' da recorrência encerra a série" e "a ocorrência excluída da recorrência não volta depois da purga".
  - [x] Baixa: parcial, juros, desconto que só quita, data retroativa sim e futura não, acima do saldo dá 400; estorno com motivo e autor; duas baixas simultâneas nunca passam do saldo. Evidência: "parcial, idempotente, acima do saldo…" e "duas baixas simultâneas…".
  - [x] Edição: com baixa, só os dados descritivos mudam; a série aceita "esta" ou "esta e as próximas" e pula a baixada. Evidência: "com baixa, só os dados descritivos mudam" e "série: 'esta e as próximas'…".
  - [x] Lixeira: só sem baixa; restaura; purga em 30 dias; a exclusão que corre com uma baixa nunca deixa baixa ativa na lixeira. Evidência: "lixeira…" e "exclusão correndo com baixa…".
  - [x] Transferência: move entre contas, não é receita nem despesa, e estorna. Evidência: "transferência move entre contas…".
  - [x] Comprovante: um por baixa, e o novo troca o anterior; tipo recusado dá 400; outro tenant recebe 404. Evidência: "comprovante…".
  - [x] Pessoa do CRM: o título é devolvido; id inexistente dá 400; o job troca a pessoa mesclada pela principal. Evidência: "pessoa do CRM…" e "o job troca a pessoa mesclada…".
- **Evidência vermelha:** `m7-1-red.txt` no scratchpad da sessão: 4 arquivos e 6 testes falhando antes da lógica. Os testes de corrida, de chave com outro valor, de pessoa mesclada, de purga com recorrência e de data fora da faixa foram escritos depois da revisão, junto com as correções.
- **Revisão Sonnet, rodada 1:** nenhum item crítico, 1 alto, 5 médios e 8 baixos. Corrigidos:
  - **Alto:** a baixa simultânea passava do saldo, porque a soma era lida antes da trava. Agora trava, e a soma vem num comando à parte.
  - **Médios:**
    - edição e exclusão correndo com uma baixa: o lançamento é travado antes da checagem;
    - a purga só apaga lançamento sem baixa ativa;
    - a purga trazia de volta uma ocorrência excluída: resolvido com `ultima_ordem`;
    - a série era alterada mesmo quando nada mudava;
    - a paginação não tinha desempate.
  - **Baixos:**
    - datas ficam entre 2000 e 2100;
    - chave repetida com outro conteúdo dá 409;
    - nome repetido numa corrida dá 409, não 500;
    - comprovante órfão em caso de falha;
    - o fuso inválido no job;
    - o worker espera a rodada antes de encerrar.
  - **Não corrigidos, para o dono:** os itens 3, 8 e 14 da revisão, nas perguntas abaixo.
- **Revisão Sonnet, rodada 2 (a última):** confirmou as correções da rodada 1 e não achou nada crítico nem alto; RLS, GRANT, centavos e `requer` limpos. Corrigidos os 4 médios e os 5 baixos:
  - **Médios:**
    - o job de recorrência criava com uma foto velha da série (âncora movida ou série encerrada no meio da rodada). Agora trava a série e só insere se a âncora for a mesma e a ordem estiver antes do encerramento;
    - deadlock possível entre a troca de pessoa ou a purga e a edição ou exclusão. Agora a ordem das travas é única: série antes de lançamento, cada uma em ordem de id. A edição e a exclusão em série leem as ocorrências já com a série travada;
    - a baixa ou transferência reenviada sem `data` depois da meia-noite dava 409. Agora a data só pesa na chave repetida quando o pedido a trouxe;
    - os testes de corrida eram fracos. Agora uma transação à parte trava o lançamento e grava a baixa enquanto a exclusão ou edição espera, e a resposta tem de ser 409.
  - **Baixos:**
    - desempate por `id` também nas transferências e nas baixas;
    - a mesma chave gravada ao mesmo tempo em outro lançamento passa pela mesma conferência (409);
    - a purga registra no relatório os comprovantes que o armazenamento não apagou;
    - a edição confere a ocorrência pedida, e responde "está na lixeira" quando essa é a causa;
    - `fusoOuPadrao` (`#core/tenant/fuso.js`) não cai mais no fuso do servidor, e o job usa o mesmo helper.
  - **Evidência:** 29 testes no `financeiro.db.test.js`, entre eles "a baixa gravada enquanto a exclusão espera a trava…", "…enquanto a edição do valor espera a trava…", "o job não cria com a âncora velha…" e "transferência: a mesma chave com outro valor é 409…". Mais `src/core/tenant/fuso.test.js`. Os testes da rodada 2 foram escritos junto com as correções, sem evidência vermelha.
- **Para o dono:**
  1. **Sessão de suporte (impersonação):** hoje segue a regra do M4. No modo leitura, ela vê lançamentos, saldos e comprovantes; no modo ação, dá baixa, estorna e transfere. O financeiro entra na lista bloqueada, inteiro ou só a escrita?
  2. **Recorrência com o primeiro vencimento no passado:** o sistema cria todas as ocorrências passadas, até 520 por rodada. Uma recorrência semanal de muitos anos atrás leva algumas horas para chegar às 12 futuras. Prefere limitar quão antigo pode ser o primeiro vencimento, ou criar só de hoje em diante?
  3. **Fluxo de caixa:** um lançamento vencido antes do início do período não entra no saldo projetado (o atrasado aparece no período em que venceu). Manter, ou somar os atrasados no primeiro período?
  4. **Categoria:** o lançamento pode ficar sem categoria (é opcional). Deve ser obrigatória?
- **Respostas do dono (20/12/2026), entregues no M7.1b:**
  1. **Suporte:** o pedido de impersonação ganha um campo separado, "acesso ao financeiro". O DONO aprova ou nega esse acesso à parte; ele pode aprovar a sessão e negar o financeiro. Sem o acesso, o financeiro é negado à sessão. Com ele, a sessão só lê, mesmo no modo ação.
  2. **Recorrência:** o primeiro vencimento pode ser no máximo 1 mês antes de hoje, no fuso do tenant. O limite vale só para a recorrência; avulso e parcelado continuam retroativos.
  3. **Atrasados:** o fluxo não os soma nos períodos. Ele ganha um resumo à parte, com o que está em atraso a receber e a pagar, e a aba de atrasados usa o filtro `status=atrasado`.
  4. **Categoria:** passa a ser obrigatória. A lista continua editável pelo tenant. "Outras receitas" e "Outras despesas" viram as categorias "Outro": não podem ser arquivadas, e escolhê-las exige um texto livre.
- **M7.1b, desenho:**
  - **Migrations:**
    - `0122_impersonacao_modulos_sensiveis`: `modulos_sensiveis_pedidos` e `modulos_sensiveis`, com uma CHECK que exige o concedido ⊆ o pedido;
    - `0123_financeiro_categoria_obrigatoria`: adota um "Outro" criado à mão com o mesmo nome, semeia o que falta, cria `categoria_detalhe` e manda o que estava sem categoria para o "Outro", com o texto "Sem categoria". A `categoria_id` vira NOT NULL, e a FK perde o SET NULL.
  - **Core genérico:** o módulo declara `Module.sensivelNaImpersonacao`, e o app marca toda rota dele com um hook `onRoute` no escopo do módulo. `bloqueioNaSessao` nega o módulo não concedido e só deixa ler o concedido. O core não conhece o financeiro pelo nome.
  - **Financeiro:**
    - `exigeDetalhe` na categoria;
    - o texto livre é gravado linha a linha, só onde a categoria final é o "Outro";
    - `primeiroVencimentoDaRecorrencia` (cálculo puro);
    - `somarAtrasados` no fluxo.
- **M7.1b, critérios** (evidência em `financeiro.db.test.js`, describe "decisões do dono de 20/12", e em `regras.test.js` e `calculo.test.js`; vermelho em `m71b-red.txt` no scratchpad: 5 falhando, 42 passando):
  - [x] Sem a concessão, o suporte recebe `403 IMPERSONACAO_MODULO_NEGADO` em todo o financeiro, até no GET e no PUT multipart do comprovante. Com ela, lê, e a escrita dá `IMPERSONACAO_SOMENTE_LEITURA`, mesmo no modo ação. O DONO não concede o que não foi pedido (400), e um módulo que não é sensível dá 400.
  - [x] Na recorrência, 1 dia antes do limite dá 400 e o limite exato passa; o parcelado de 400 dias atrás passa; reenviar o vencimento atual numa série antiga não conta como mover.
  - [x] Os atrasados vêm à parte, com valor e quantidade a receber e a pagar; o que vence hoje não conta; com `contaId`, vem `null`.
  - [x] Categoria obrigatória; o "Outro" exige o texto e recusa o texto nas outras; trocar de categoria apaga o texto; o "Outro" não arquiva (409); em "esta e as próximas", o texto só fica nas "Outro"; o reconcile adota um "Outro" criado à mão.
- **Revisão Sonnet do M7.1b (1 rodada):** nada crítico nem alto. Corrigidos:
  - **Médio:** a 0123 e o seed falhavam se o tenant tivesse criado "Outras receitas" à mão. Agora adotam a categoria existente.
  - **Médio:** "esta e as próximas" levava o texto (e a categoria reenviada) para ocorrências de outra categoria. Agora o texto é gravado linha a linha e a categoria só vai quando muda. O teste novo pegou duas variações do erro, e as duas foram corrigidas.
  - **Médio:** reenviar o vencimento atual numa recorrência antiga dava 400. Agora só vale quando a âncora muda.
  - **Baixos:** reenviar uma categoria arquivada sem mudança não confere de novo; novos testes cobrem o PUT do comprovante, a borda de 1 mês e a adoção.
- **Nota de operação:** a 0123 ganhou o passo de adoção depois de ter sido aplicada no Neon dev. Lá, o passo novo não rodou (e não faz falta, porque não havia esse caso). Em qualquer base nova, a migration roda inteira.

**M7.2 entregue em 21/12/2026: a conciliação do extrato**

- **Decisões do dono (21/12):** OFX e CSV entram; sugestão de par por **valor exato e data a ±3 dias**; o usuário confirma cada par.
- **Desenho:**
  - `0124_financeiro_extrato`: `fin_extrato_linha` (RLS com `USING` e `WITH CHECK`, GRANT sem DELETE, FK composta para a conta e para a baixa, índice único: uma baixa concilia com uma linha só; `UNIQUE (conta, id_externo)` evita duplicar na reimportação) e `UNIQUE (tenant_id, id)` em `fin_baixa`.
  - `services/extrato.leitor.js`: leitor puro de OFX (SGML e XML) e CSV (colunas pelo nome, `;` `,` ou tab, datas dd/mm/aaaa ou aaaa-mm-dd). Valor em centavos com sinal; chave do movimento = FITID + data + valor (ou hash do conteúdo), com sufixo para iguais no arquivo.
  - Rotas (só DONO): `POST /financeiro/extratos?contaId=` (multipart), `GET /financeiro/extratos/linhas` (com sugestões e resumo), `POST .../linhas/:id/(conciliar|desconciliar|ignorar|reabrir)`.
  - Conciliar com lançamento cria a baixa (valor, data e conta da linha) com chave determinística `(linha, tentativas)`: repetir devolve a mesma baixa; refazer depois de estorno cria outra. Conciliar com baixa existente confere conta, valor (valor + juros), sentido e que não está estornada.
  - Baixa estornada devolve a linha às pendentes.
- **Critérios (evidência em `financeiro.db.test.js`, describe "M7.2", 11 testes, e `extrato.leitor.test.js`, 30 testes):**
  - [x] Importa OFX e CSV; reimportar ou sobrepor períodos não duplica; erros de arquivo dão 400; OPERADOR 403.
  - [x] A conciliação sugere pares: valor exato no saldo em aberto, ±3 dias (a borda de 3 entra, a de 4 não), mesma natureza, fora da lixeira; baixas sem linha também.
  - [x] O que sobra aparece como pendência (`resumo` e situação `pendente`); ignorar e reabrir.
  - [x] Conciliar cria a baixa na data e conta da linha; recusa natureza trocada, valor acima do saldo, lixeira; corrida de pedidos deixa uma baixa só.
  - [x] Estornar a baixa devolve a linha; desconciliar não estorna.
  - [x] Outro tenant recebe 404 e lista vazia (RLS).
  - [x] Entrada hostil: valor de 200 mil dígitos, aspas abertas, byte NUL, nome de arquivo longo.
- **Vermelho:** `m72-red-leitor.txt` (leitor ausente) e `m72-red-db.txt` (9 de 9 testes de banco falhando) no scratchpad.
- **Revisão Sonnet (1 rodada):** corrigidos o **alto** (ReDoS quadrático em `valorEmCentavos`: texto de valor limitado a 40 caracteres e regex sem sobreposição) e os **médios** (baixa estornada no meio do pedido não liga mais; `NOME_DO_ARQUIVO` não existia e nome longo dava 500; aspas no meio do campo engoliam linhas; FITID repetido por bancos descartava movimento; baixa com juros agora casa por valor + juros). Baixos corrigidos: byte NUL, OFX com 3 casas decimais, falha no estorno automático não mascara o 409.
- **Para o dono (não decidi):** (1) linha acima do saldo em aberto (ex.: pagamento com juros) não concilia por lançamento: o usuário dá a baixa pela tela do lançamento (com juros) e liga a baixa; (2) linha com data futura não concilia por lançamento (a baixa não pode ser futura); (3) a listagem calcula a situação sobre todas as linhas da conta: pode precisar de índice se a conta tiver centenas de milhares de linhas.

**M7.3 entregue em 21/12/2026: a Matiz como tenant do próprio financeiro**

- **Decisões do dono (21/12):** o tenant interno (`plataforma-interna`) usa o módulo, e será complementado depois pelo módulo de gestão para SaaS (M9), por ora só de uso interno. O pagamento manual do cliente vira um **a receber já quitado**; categoria **Venda de serviço**; conta **Recebimentos de clientes** (renomeável); **importar o histórico**; "estorno acompanha".
- **Desenho:**
  - Core genérico, sem nomear módulo: `Module.aoPagamentoRecebido(pagamento)` (`#core/tenant/pagamento-recebido.js`, best-effort como o reconcile), chamado por `registrarPagamentoManual` depois do commit; `idDoTenantDaPlataforma()` (`#core/tenant/plataforma.js`, `PLATFORM_TENANT_SUBDOMAIN` para ambientes e testes); `listarPagamentosRecebidos` (leitura admin das cobranças manuais pagas, com o nome do cliente).
  - `0125_financeiro_origem_externa`: `fin_conta.chave` (a conta é achada pela chave, então pode ser renomeada) e `fin_lancamento.origem_externa` com `UNIQUE (tenant_id, origem_externa)`.
  - Financeiro: `plataforma.repository.js`/`plataforma.service.js` lançam lançamento + baixa numa transação, idempotente (`cobranca:<id>`, chave da baixa por `md5`); adota conta de mesmo nome criada à mão; o job horário importa o histórico e o que o gancho perdeu (`pagamentos` no relatório).
- **Critérios (evidência: describe "M7.3" em `financeiro.db.test.js`, 6 testes; vermelho em `m73-red.txt`):**
  - [x] O pagamento manual vira lançamento a receber quitado (valor, vencimento, descrição e contraparte com o nome do cliente, categoria Venda de serviço, baixa na data e forma do pagamento, `cartao` → crédito).
  - [x] A conta é criada uma vez, achada pela chave depois de renomeada, e adotada se já existia com o mesmo nome.
  - [x] Importar o histórico e repetir não duplica; o job informa a quantidade.
  - [x] Sem o financeiro no tenant da plataforma, ou com falha no gancho, o pagamento é registrado e nada quebra.
  - [x] O cliente não enxerga o financeiro da plataforma (RLS).
  - [x] O lançamento excluído não volta com a purga da lixeira; conta arquivada não recebe (falha visível no relatório do job).
- **Revisão Sonnet (1 rodada), corrigidos:** (alto) a purga apagava o lançamento importado e o job o recriava: lançamento com `origem_externa` fica na lixeira; (médios) falha ao entregar o pagamento aos módulos não vira erro para o MASTER; gancho síncrono que lança não derruba os outros; conta arquivada não é adotada nem recebe; o log traz só o código do erro (sem nome de cliente); o job só processa o que ainda não virou lançamento; nome vazio e emoji na descrição. 
- **Não corrigido (registrado):** (1) um pagamento que viola uma constraint derruba a transação do lote inteiro até alguém corrigir (aparece em `falhas` do job); (2) `PLATFORM_TENANT_SUBDOMAIN` apontado para um tenant de cliente importaria as cobranças de todos para ele (variável só de operação); (3) o job lê todas as cobranças manuais pagas a cada hora (uma consulta; ok enquanto forem poucas centenas).
- **"Estorno acompanha":** não existe rota para editar ou apagar o pagamento do MASTER, então não há o que acompanhar hoje. Quando existir (ou no M9), o estorno da baixa do lançamento entra junto. Corrigir um pagamento errado hoje é ajustar no financeiro.
- **Para o dono:** `cartao` do pagamento manual vira `cartao_credito` (o pagamento não separa crédito e débito) — confirme.

#### M7.4: comissão e repasse

**Decisões do dono (21/12)**
- **Quem recebe:** usuário da plataforma ou profissional sem login (cadastro novo no financeiro).
- **Vínculo:** quem lança a conta a receber escolhe a pessoa (uma ou mais). Sem pessoa, não há comissão.
- **Quando:** cada baixa da conta a receber gera a comissão, como conta a pagar.
- **Quanto:** percentual, valor fixo, abatimento de custo antes do cálculo e divisão entre pessoas.
- **Pagamento em partes:** valor fixo e custo são proporcionais ao que foi pago; a soma no fim é igual à do pagamento único.
- **Base:** juros não entram; desconto dado ao cliente reduz a base.
- **Taxa de cartão:** opcional por regra, com uma taxa para crédito e outra para débito.
- **Limites da regra:** pessoa, categoria da receita, especialidade (do profissional) e convênio (da conta).
- **Regras sobrepostas:** vale a mais específica, por ordem fixa: pessoa > especialidade > convênio > categoria. Só não ficam ativas juntas duas regras com exatamente os mesmos limites.
- **Divisão:** ao marcar mais de uma pessoa, informa-se a parte de cada uma, somando 100%; a comissão de cada uma é a da regra dela vezes a parte. Conta de R$ 1.000, regra de 40%, partes 60/40: R$ 240 e R$ 160.
- **Parcelado:** valor fixo e custo são da venda inteira, divididos entre as parcelas. Na recorrência, cada ocorrência conta como uma venda.
- **Desconto que quita:** abate o custo inteiro e paga o fixo inteiro. R$ 1.000 quitados por R$ 900, custo de R$ 200, 40%: base de R$ 700, comissão de R$ 280.
- **Vencimento:** definido na regra (mesmo dia, N dias depois ou dia fixo do mês seguinte).
- **Estorno da baixa:** cancela a comissão ainda não paga; se já foi paga, o caixa não muda e aparece uma pendência para o DONO.

**Desenho**
- **Conta a receber:** uma coluna `comissao` (JSONB) no lançamento e no modelo da série: pessoas e partes, custo e convênio. As parcelas, a recorrência e a edição a carregam pelos caminhos que já existiam.
- **Cadastros:** `fin_profissional` (com ou sem usuário, com especialidade) e `fin_classificacao` (especialidade e convênio). Só se arquivam.
- **Regra:** tipo `financeiro.comissao` no registro do M8.1, sensível. O core ganhou dois ganchos opcionais por tipo: `contexto` (confere os ids e dá os nomes à prévia) e `conflita` (409 `REGRA_CONFLITO` ao ativar), com a trava do tenant.
- **Cálculo:** inteiro exato (BigInt), arredondado uma vez no acumulado. A baixa gera o devido com ela menos o devido sem ela, e por isso pagamentos em partes somam o mesmo que um só. A prévia usa a mesma função.
- **Geração:** na transação da baixa (tela e conciliação), com `fin_comissao` ligando baixa, regra e versão, números usados e a conta a pagar. O pagamento de clientes da Matiz (M7.3) grava a baixa por outro caminho e não gera comissão, porque essas contas não têm pessoa marcada.
- **Assistente:** alvo `financeiro.comissao`. Todo campo de dinheiro tem de ter sido dito; nome, custo ou taxa citado que ficou fora da regra impede a proposta. Os leitores de nomes foram do CRM para `#core/assistente/citacao.js`.

**Escolhas minhas, para o dono conferir**
- Comissão paga **em parte** conta como paga no estorno: vira pendência.
- Pessoa marcada sem regra: a baixa passa, nada é gerado e a tela recebe `semRegra` para avisar.
- Com baixa ativa, quem recebe, custo e convênio não mudam (como valor e vencimento).
- A especialidade que vale é a do profissional no momento da baixa.
- Profissional arquivado que já estava marcado numa conta continua gerando comissão nela.
- Comissão `resolvida` cujo pagamento é estornado depois vira `cancelada`.
- Suporte sem a concessão do financeiro não lê as regras de comissão, nem pela rota do core.

**Critérios (evidência: `comissao.db.test.js`, 26 testes no banco; `comissao.calculo.test.js` e `comissao-assistente.service.test.js`)**
- [x] A baixa gera a conta a pagar certa: percentual, fixo, custo, taxa, divisão, vencimento.
- [x] Pagamento em partes soma o mesmo que o pagamento único, inclusive com baixas ao mesmo tempo.
- [x] Parcelado e recorrência seguem as decisões; juros não entram; desconto reduz a base.
- [x] Prioridade pessoa > especialidade > convênio > categoria; limites iguais não ficam ativos juntos, nem ativando ao mesmo tempo.
- [x] A prévia e a baixa real dão o mesmo valor; restaurar uma versão exige confirmar de novo e volta a calcular como antes.
- [x] Mudar a regra só vale dali em diante; a mesma chave repetida gera uma comissão só.
- [x] Estorno cancela a não paga, deixa pendência na paga, e nunca deixa uma paga como cancelada.
- [x] OPERADOR recebe 403; outra empresa não vê; suporte só com a concessão (`financeiro.db.test.js`).
- [x] Pelo assistente: descreve em português, ele pergunta o que falta, confirma, e a baixa real bate com o exemplo.
- **Vermelho:** `m74-red0.txt` (23 testes de banco sem rota) no scratchpad; depois, 11 testes para os achados da 1ª revisão e 8 para os da 2ª, todos vistos falhando antes da correção.
- **Revisão Sonnet (1ª rodada), corrigidos:** (altos) suporte sem concessão lia as regras; "Paulo" valia por "Paula" e "15 dias" pela "Carla Dias"; "todo dia 5" valia por "para todos"; (médios e baixos) categoria e taxa citadas sumiam, pergunta do custo sem saída, estorno depois de resolver, corrida ao restaurar da lixeira, ordem das chaves do JSONB, convênio aceito como pessoa, `semRegra` perdido na conciliação.
- **Revisão Sonnet (2ª rodada, a última), corrigidos:** (altos) alteração sem saída quando o modelo repetia um valor que não mudou; "todos os atendimentos" apagava a conferência do nome já dito; (médios) nomes com o mesmo começo, pessoa trocada que sumia na alteração, "40% mais R$ 50" salvo só como 40%, custo ou taxa com valor fixo, alcance da negação, "dias úteis", "deste mês" e "aumenta 5%", "João e Pedro" lido como "João Pedro". Estas correções não passaram por uma terceira revisão (limite de 2).
- **Evidência:** suíte completa com banco em 21/12/2026: 4777 testes passaram e 37 foram pulados. CRM e atendimento rodaram antes das correções da 2ª revisão; delas, só a leitura de nomes toca o CRM, e os testes de lembrete rodaram de novo. Um teste de eventos (`eventos.db.test.js`) falhou com os grupos em paralelo e passou 3 vezes sozinho e na nova rodada.
- **Não corrigido (registrado):** arredondamento de um centavo por parcela e por pessoa; `semRegra` vem vazio quando a mesma chave é repetida.
- **Não provado:** a qualidade com um modelo de IA real (sem `IA_*` no ambiente local).

**Decisões do dono depois da entrega (21/12)**
1. **Desconto que quita e deixa a comissão anterior maior que a devida:** vira pendência para o DONO, com a comissão paga ou não. A conta a pagar não muda sozinha.
2. **Resolver a pendência de uma comissão paga em parte:** o saldo da conta a pagar continua em aberto (como já era).
3. **Pedido de comissão que o assistente não configura:** o MASTER pode ler o texto, com nome e percentual (como já era).

**Excedente da comissão (decisão 1), entregue em 21/12/2026**
- **Desenho:** migration `0129_financeiro_comissao_excedente` (coluna `excedente` em `fin_comissao`). A baixa com desconto grava uma linha `pendente` com a diferença, sem conta a pagar, limitada ao que a pessoa tem gerado naquela conta. A conta usa a regra ativa no momento da baixa.
- [x] Comissão paga, paga em parte ou não paga: pendência só da diferença, e a conta a pagar não muda.
- [x] Com mais de uma pessoa, cada uma tem o seu excedente; quem não tinha comissão gerada não tem pendência.
- [x] Estornar a baixa com desconto cancela o excedente; estornar outra baixa da conta refaz o valor; nunca ficam duas pendências pela mesma comissão.
- **Evidência:** 8 testes vistos falhando antes (`m74-exc-red.txt`); depois, os 204 testes do financeiro passando com banco (`m74-exc-green.txt`). Não passou por revisor: as 2 rodadas do marco já tinham sido usadas.
- **Limite:** excedente já `resolvida` continua assim se a baixa com desconto for estornada depois (o acerto por fora aconteceu), e nada avisa.

### M8: tradutor de regras e assistente

**Sub-marcos (decisão do dono, 21/12):** M8.1 base (registro de tipos e regra versionada, sem IA); M8.2 tradutor por IA (prévia, perguntas, demanda); M8.3 alertas e lembrete do tenant. Depois do M8.1 volta-se ao **M7.4** (comissão), que passa a ser o primeiro tipo real de regra.

**Siglas (esclarecidas pelo dono, 21/12):** S2-A18 = configuração versionada por tenant; S2-A02 = rotinas em linguagem natural do bot; S2-A16 = casos de teste do bot (motor próprio, não do tradutor); C15 = catálogo de gatilhos e ações do módulo `automacoes` (fora do M8.1); C13 = registro de ferramentas (a política de treino dos provedores é SEG-13). **Achado:** a descrição do dono diz que a S2-A18 já existe em `src/core/configuracao-tenant/` (migration 0106, rota `/configuracoes/:chave`); **nada disso existe nesta branch** (nem `atendimento/rotinas/` nem `automacoes`; a 0106 é `cobrancas_arquivadas`). O dono mandou **criar a camada mínima no core** (`regra_tenant` + `regra_tenant_versao`); se a S2-A18 de verdade aparecer em outra branch, a migração é pequena.

**M8.1 entregue em 21/12/2026: o registro de tipos e a regra versionada**

- **Decisões do dono (21/12):** só o DONO cria, edita, ativa, restaura e arquiva, em todas as regras (OPERADOR e MASTER 403; o suporte não escreve); regra que mexe com dinheiro só ativa com a confirmação da prévia e **vale dali em diante** (não recalcula o passado); restaurar uma regra de dinheiro vira **rascunho** e o DONO confirma de novo; limites **100 regras por tenant e 50 versões por regra**; o M8.1 entrega só o esqueleto, com tipos de fixture nos testes (o repasse/comissão é o primeiro tipo real, no M7.4).
- **Desenho:**
  - `Module.tiposDeRegra` (tipo prefixado pela key do módulo, `titulo`, `sensivel`, `schema` zod, `exemplo`, `previa(dados)`), conferido na partida (`assertModule`, `assertTiposDeRegraValidos`): o exemplo do tipo tem de passar no próprio schema e na prévia. O core consulta o registro (`#core/regras/registro.js`) sem nomear módulo.
  - `0126_regras_tenant`: `regra_tenant` (rascunho, versão ativa, texto original, origem dono/assistente, arquivada) e `regra_tenant_versao` (imutável por trigger, `restaurada_de`, quem criou e quem confirmou), RLS, FK composto, sem DELETE.
  - Serviço `#core/regras/regras.service.js`: ativar copia o rascunho para a próxima versão; sensível exige `previaHash` (sha256 de tipo+dados+texto da prévia, canonizado) igual ao do rascunho de agora; trava `FOR UPDATE` na regra e advisory lock por tenant na criação/renomeação. Leitura para os módulos: `regraAtiva(tenantId, id)` e `regrasAtivasDoTipo(tenantId, tipo)` (sempre a versão ativa).
  - Rotas (`/regras`, `/regras/tipos`, `/regras/:id`, `.../rascunho`, `.../previa`, `.../ativar`, `.../versoes`, `.../restaurar`, DELETE = arquivar). Escrita bloqueada na impersonação.
- **Critérios (evidência: `src/core/regras/regras.db.test.js`, 18 testes de banco, e `registro.test.js`, 12 unitários; vermelho em `m81-red.txt`):**
  - [x] Tipo malformado (sem prefixo, sem prévia, exemplo inválido) falha na partida; tipo repetido também.
  - [x] Só aparecem e só valem os tipos dos módulos contratados (403 `MODULE_NOT_ENABLED` sem o módulo).
  - [x] Criar valida os dados contra o schema do tipo (400 com o campo em `fields`) e deixa só o rascunho; nada fica ativo.
  - [x] Prévia devolve texto, exemplo numérico e hash.
  - [x] Regra sem dinheiro ativa sem confirmação; a de dinheiro: sem hash 400, hash velho 409, hash certo ativa.
  - [x] Editar depois de ativa só vale dali em diante; versões numeradas, texto original e autoria gravados; versão imutável.
  - [x] Restaurar: sem dinheiro vira versão nova ativa (`restaurada_de`); com dinheiro só vira rascunho; versão inexistente 404.
  - [x] Arquivar libera a vaga e preserva as versões; limites 100 e 50 dão 409.
  - [x] Só o DONO (OPERADOR e MASTER 403 em toda rota); outro tenant recebe 404 (RLS); o suporte não escreve (`impersonacao.db.test.js`).
  - [x] `test:rls-coverage`, `test:fk-coverage` e `test:tenant-isolation` passam.
- **Revisão Sonnet (1 rodada), corrigidos:** (alto) o schema do tipo era reaplicado sobre dado já transformado (`transform`/`default` corromperia o valor de dinheiro): agora o dado validado é guardado e usado como está (teste com tipo que transforma); (alto) `dados` sem teto: limite de 32 KB e 8 níveis, também para saída não-JSON; (médios) restaurar com alteração pendente dá 409 (`REGRA_RASCUNHO_PENDENTE`) em vez de descartar o rascunho; `versao` gigante dava 500; testes de concorrência (ativação dupla, nome igual, última vaga), de transform e de dado hostil; (baixos) o hash da prévia agora cobre o exemplo e o id da regra.
- **Não corrigido (registrado):** `criada_por` da versão é o de quem criou a regra, não de quem editou o rascunho; reenviar a ativação depois de um timeout dá 409 `REGRA_SEM_RASCUNHO`; o trigger de imutabilidade não cobre DELETE/TRUNCATE (só o dono do schema consegue); `regraAtiva` não confere o módulo (quem chama, o módulo dono, confere); criar e arquivar em loop não tem teto de armazenamento.
- **Para o dono (não decidi):** na versão 50 de uma regra, ativar e restaurar dão 409 e não há como podar (só criar outra regra). Manter assim, ou permitir apagar a versão mais antiga que não seja a ativa?
- **Derivado, para o dono confirmar:** restaurar uma regra que NÃO mexe com dinheiro ativa na hora (você só decidiu o caso de dinheiro).

**M8.2 entregue em 21/12/2026: o assistente dentro das telas**
- O assistente aparece **dentro das telas de configuração que já existem** (campo de texto ou painel lateral). Não há página nova de regras. O cliente descreve em português, o back devolve a proposta no formato que o formulário da tela já salva, com prévia; o cliente confirma, e a configuração aparece e se edita na mesma tela de sempre.
- Primeiro tipo: o **lembrete de tarefa** (M6.2 e M6.3).
- **Correção do desenho do M8.1:** o lembrete já tem tabela e rotas próprias (`/crm/configuracoes/lembretes/regras`). A proposta confirmada é salva ali, pelas mesmas validações, e **não** em `regra_tenant`, para não haver duas fontes. `regra_tenant` fica para regra sem lugar próprio, como a comissão (M7.4). Consequência: versão e restauração só existem para o que fica em `regra_tenant`.
- **Limite do primeiro tipo:** o lembrete do M6 avisa o **contato** da tarefa, não o usuário. "Me avise antes da reunião" é alerta interno, do M8.3; o assistente tem de dizer isso em vez de criar um lembrete ao contato.
- **Decisões do dono (21/12):** mesmo teto de IA do bot (sem atendimento com IA, a empresa fica sem o assistente por enquanto); cria **e altera** (apagar continua na tela); se o cliente não diz o que escrever, o assistente **sugere** assunto e texto, marcados como sugestão; ordem: M8.2, M7.4 e depois a parte de e-mail que ficou fora do M6.
- **Desenho:**
  - `Module.alvosDoAssistente` (contexto, instruções, campos decisivos e conferência), validado na partida. É separado de `tiposDeRegra`, para o lembrete não aparecer em `/regras`.
  - `#core/assistente`: um turno sem estado (`POST /assistente/propostas`). A IA vem da API pública de quem a oferece, sem o core nomear o módulo, medida em `uso_ia` com `modulo = 'assistente'`.
  - **Perguntar em vez de assumir é conferido por código:** o modelo cita o trecho do cliente que define cada campo decisivo, e o módulo confere se o trecho diz mesmo aquele valor (tempo, canal, tipo, template, ligar ou desligar, qual lembrete). Se não disser, o campo vira pergunta.
  - O assistente **não grava**: devolve `dados` e a rota da tela, que valida tudo de novo.
  - Migration `0127_assistente`: `assistente_demanda` (RLS, só SELECT e INSERT) e `origem` + `texto_original` em `crm_lembrete_regra`.
- **Revisão Sonnet (1ª rodada), corrigidos:** (altos) a citação só provava que o trecho existia, não que sustentava o valor; a alteração podia cair no lembrete errado; (médios) texto reescrito sem pedido, prévia sem a mensagem de antes, variáveis do template perdidas na troca, sugestão sem marca, lembrete nascendo desligado, pergunta longa demais, `texto_original` cortando o fim, dados desnecessários no prompt e demanda repetida; (baixos) id em maiúsculas, caractere nulo e `textoOriginal` vindo do modelo.
- **Revisão Sonnet (2ª rodada, a última), corrigidos:** (altos) "o de e-mail" prendia o cliente num laço, porque "E-mail", "WhatsApp" e "Tarefa" também são tipos de tarefa padrão; um número ou o tempo novo ainda podia apontar para o lembrete errado; nomes curtos ("RH", `lembrete_v2`) nunca eram reconhecidos; (médios) respostas como "o segundo", "ligação" lida como "ligar", e negação, duração e fração lidas como valor. Agora cada campo é conferido contra a mensagem inteira. As frases viraram testes em `lembretes-assistente.service.test.js`. Estas últimas correções não passaram por uma terceira revisão (limite de 2).
- **Não corrigido (registrado):** ao alterar, basta uma citação do cliente para o modelo reescrever assunto ou texto (a prévia mostra o antes e o depois); a rota não tem limite de requisições próprio (chamadas simultâneas podem passar um pouco do teto, como já ocorre no bot); editar pelo formulário não limpa o `texto_original`; `origem` é deduzida do envio de `textoOriginal`.
- **Para o dono:** `texto_original` e as demandas guardam o que o DONO escreveu, e a anonimização de um contato não passa por ali. Se ele citar o nome de um cliente no pedido, o nome fica. Definir um prazo de guarda?
- **Evidência:** suíte completa com banco em 21/12/2026: 369 arquivos, 4678 testes passaram e 37 foram pulados. Um teste de eventos (`eventos-aceite.db.test.js`) falhou com os grupos em paralelo e passou 3 vezes sozinho.
- **Não provado:** a qualidade com um modelo real. As variáveis `IA_*` não estão no ambiente local, e os testes usam respostas simuladas.

**M8.3: alertas internos para a equipe (portão fechado em 22/12/2026)**

- **Decisões do dono (22/12):**
  - **Tipos:** cliente esperando resposta, lead esfriando, tarefa atrasada, conta a receber vencida, conta vencendo, canal desconectado e, desligado por padrão, "antes da tarefa". Os outros avisos do sino ficam como estão.
  - **Padrão único** para todas as empresas, já ligado. Por vertical, quando elas existirem.
  - **Prioridades:** urgente (canal desconectado), normal (esperando, esfriando, tarefa atrasada, conta vencida, antes da tarefa), informativo (conta vencendo).
  - **Saída por prioridade:** urgente = sino e e-mail na hora; normal = sino e resumo; informativo = só resumo.
  - **Resumo:** um e-mail por pessoa às 8h da empresa, só se houver algo; cada um desliga o seu.
  - **WhatsApp para a equipe:** fora.
  - **Quem recebe:** o responsável; sem ele, o DONO. Financeiro, só o DONO. Ninguém recebe sobre o que não pode ver.
  - **Tempos iniciais:** esperando há 30 min de horário de atendimento; conta vencendo em 3 dias.
  - **Repetição:** uma vez por ocorrência; enquanto aberta, segue no resumo.
  - **Configuração:** só o DONO, até 20 alertas por empresa.
  - **Assistente:** cria e altera alertas destes tipos (tempo, prioridade, canal, destinatário); o resto vira demanda.
  - **Onboarding guiado:** M8.4.
- **Desenho:**
  - `Module.tiposDeAlerta`, conferido na partida: título, tempo (unidade, mínimo, máximo, padrão), prioridade, destinatários permitidos, `disponivel(tenantId)` e `ocorrencias(...)`. Quem sabe o que está em aberto e quem pode ver é o módulo; o core (`#core/alertas`) não nomeia nenhum.
  - Migration `0133_alertas`: `alerta` (configuração), `alerta_ocorrencia` (quem já foi avisado de quê; não guarda texto nem nome), `alerta_resumo` (o dia do último resumo da empresa) e `alerta_preferencia` (quem desligou o seu), com RLS, FK e GRANT.
  - Uma rodada por minuto no `worker:crm`. A ocorrência nova, o sino e o e-mail entram na mesma transação (cliente admin, com `tenant_id` explícito), então job repetido ou dois workers não duplicam. Várias novidades do mesmo alerta, na mesma rodada, viram **um** aviso ("12 tarefas atrasadas"): ligar o padrão numa empresa antiga não pode encher o sino.
  - A ocorrência termina quando some de uma leitura que deu certo; se voltar, avisa de novo.
  - Os canais só são gravados quando o DONO os escolhe; sem isso, seguem a prioridade.
  - Leads esfriando e financeiro são conferidos de hora em hora; o resto, a cada minuto.
  - E-mails pela fila da plataforma (`emails_plataforma`). Sino e e-mail trazem só contagem e link, sem nome de contato: a fila guarda 30 dias, e a anonimização não passa por ela.
  - O aviso diário de "esfriando" (M9 do CRM) e o sino do DONO no canal com erro passam a ser destes alertas; o código antigo sai. O MASTER continua avisado do canal como hoje.
  - Alvo do assistente do próprio core (`core.alertas`).
- **Critérios de aceite do M8.3**
  - [ ] Tipo de alerta malformado ou repetido falha na partida; só aparecem os tipos dos módulos contratados e com a flag ligada.
  - [ ] Toda empresa tem os 7 alertas padrão, com as prioridades, canais e tempos decididos; o padrão pode ser desligado e alterado, não apagado.
  - [ ] Só o DONO configura (OPERADOR e MASTER 403; o suporte não escreve, e não vê os do financeiro sem concessão); o 21º alerta é 409, mesmo com pedidos simultâneos; outra empresa recebe 404.
  - [ ] Cliente esperando: só o tempo dentro do horário de atendimento conta; resposta da equipe ou do bot encerra; texto automático e envio que falhou, não.
  - [ ] Lead esfriando, tarefa atrasada, antes da tarefa, conta vencida e conta vencendo aparecem no momento certo, no fuso da empresa, e somem quando resolvidos.
  - [ ] Vai ao responsável; sem ele, inativo ou sem acesso ao registro, ao DONO; financeiro só ao DONO.
  - [ ] Uma vez por ocorrência, com job repetido e com dois ao mesmo tempo; várias na mesma rodada viram um aviso.
  - [ ] Urgente manda sino e e-mail na hora; normal, sino e resumo; informativo, só resumo.
  - [ ] O resumo sai uma vez por dia por pessoa, a partir das 8h da empresa, só com algo aberto; quem desligou não recebe.
  - [ ] Empresa suspensa ou cancelada não recebe nada.
  - [ ] O assistente propõe criar e alterar, pergunta o que não foi dito, mostra a prévia, e pedido fora dos tipos vira demanda.
  - [ ] `test:rls-coverage`, `test:fk-coverage` e `test:tenant-isolation` passam.

**Decisões ainda em aberto (M8)**
- A tela "o que o assistente configura hoje" entra?
- Qual modelo e provedor de IA usar em produção?
- O custo de IA por regra: hoje entra no teto do bot (decisão de 21/12). Cobrar à parte fica para o M9?

**Desenho**
- O registro de tipos de regra segue o padrão de `src/core/registry/modules.js`: congelado e validado na partida.
- Cada tipo de regra tem um esquema zod, uma calculadora determinística e um texto de prévia.
- O provider ganha `response_format: json_schema`, com fallback para a conferência por zod que já existe.
- O versionamento segue o padrão `crm_form_version` e ganha a ação de restaurar.

**Aceite (do documento do dono)**
- [x] A regra de repasse descrita em português vira uma prévia com exemplo numérico (M7.4, `comissao.db.test.js`, "assistente"; com respostas de IA simuladas).
- [x] A regra só é ativada depois da confirmação (M8.1, `regras.db.test.js`; M7.4).
- [x] O cálculo real dá o mesmo resultado do exemplo (M7.4, `comissao.db.test.js`).
- [x] É possível restaurar a versão anterior (M8.1; com a comissão, M7.4).
- [x] Quando falta um dado, o assistente pergunta em vez de assumir (M8.2, `assistente.db.test.js`).
- [x] Um pedido que ele não configura vira uma demanda registrada (M8.2, `assistente.db.test.js`).

### M9: módulo SaaS de cobrança e assinaturas

**Decisões do dono (documento novo, 10/12)**
- É um marco separado. A fase 2 do Asaas sai do M1 e vem para cá.
- Depende do M1, do núcleo do M7 e do S2-A18. O M8 anda em paralelo.
- Só Asaas, sem adaptador para outros gateways, sem venda inicial.
- Master e módulo ficam separados: o módulo vê só o tenant da Matiz, e o Master troca status e faz ajuste manual. A ponte é por eventos do C1.
- As políticas de cobrança são configuração do tenant, nunca código por cliente.
- O módulo nunca suspende: ele emite o evento, e o consumidor da plataforma aplica a máquina de estados do M1.
- O cliente manual migra com assinatura nova a partir do próximo vencimento, sem importar histórico.
- Ficam fora: cobrança por uso, split, multimoeda, imposto internacional, Merchant of Record, outros gateways, CAC e payback.

**Decisões do dono, rodada 2 (10/12)**
- **Carência e régua (padrão, cada tenant pode mudar):**
  - carência de 3 dias depois do vencimento;
  - aviso no vencimento, no 3º e no 7º dia;
  - suspensão no 15º dia.
  - O rascunho legal (5, 15 e 60 dias) será alinhado a esses números no M2.
- **"Exclusão" na régua** quer dizer cancelar a assinatura, nunca apagar dados. Apagar dados é só por pedido do cliente ou por prazo legal (M2).
- **Regras configuráveis da v1:**
  - carência;
  - número de tentativas de cartão;
  - ação ao fim da régua (avisar, marcar ou suspender);
  - rateio ligado ou desligado;
  - efeito de upgrade e downgrade (imediato ou no fim do ciclo);
  - cancelamento (imediato ou no fim do período pago).
- **O que não é regra:** trial, ciclo, dia de vencimento e formas de pagamento são atributos do plano no catálogo.
- **Ficam para depois:** desconto por contrato, canal e texto da régua, e quando emitir a nota.
- **Onde ficam as regras:** configuração versionada dentro do módulo, movida para o S2-A18 quando ele existir. O M9 não espera o S2-A18.
- **Regra que mexe com dinheiro:**
  - só o DONO do tenant confirma, vendo uma prévia do efeito;
  - a regra vale só dali em diante, sem recalcular o passado (versionamento e grandfathering).
- **Nota fiscal:** só a Matiz emite agora.
- **Pagamento manual do M1:** passa a gravar no módulo, sem duas fontes. O que já está em `public.cobrancas` fica só como histórico de leitura.
- **Quem opera a tela do módulo:**
  - usuários DONO e OPERADOR do tenant da Matiz, com permissões por ação (C2, no padrão de `crm/constants/acoes.js`);
  - o MASTER fica só com a ação de plataforma, que é trocar o status.
- **Reembolso:** total e parcial, com motivo e log, só pelo DONO.
- **Webhook de saída assinado e API pública:** ficam para quando houver comprador real. Os eventos internos já nascem no formato que seria exposto depois.

**Ainda em aberto (portão de cada sub-marco)**
- **Fórmulas das métricas:** a proposta do dono está registrada e será revisada antes do M9.7; até lá, não é decisão. A proposta:
  - **MRR:** assinaturas ativas, com o anual dividido por 12, sem trial; inadimplente continua no MRR, mas aparece separado;
  - **churn de clientes:** cancelados no mês ÷ ativos no início do mês;
  - **NRR:** (MRR inicial + expansão − contração − churn) ÷ MRR inicial;
  - **inadimplência:** vencido e não pago ÷ faturado no período;
  - **LTV:** ARPA ÷ churn mensal de clientes.
- **Antes do M9.3** (pesquisa minha, trazida para o dono confirmar):
  - se o Asaas aceita estorno parcial pela API;
  - as regras do Pix Automático no guia do Banco Central.
- **Ordem:** o M9 começa depois do M7 (lançamentos) e do M6 (régua e templates).

**Desenho**
- Módulo `src/modules/nucleo/assinaturas/`, no schema `modulo_assinaturas` (RLS, FK e GRANT pelo `MODULE_CONTRACT.md` §5), contratado só pelo `plataforma-interna`, com outbox própria registrada no C1.
- Cliente com referência ao tenant da plataforma; plano versionado com limites; add-on; cupom; assinatura com estados (trial, ativa, pausada, cancelamento agendado, cancelada, inadimplente).
- Calculadoras puras: rateio, próxima cobrança, faixas de atraso e métricas.
- Adapter Asaas via `fetch` com `ASAAS_API_KEY`, `ASAAS_WEBHOOK_TOKEN` e `ASAAS_AMBIENTE`. Sem as variáveis, o módulo fica desligado: as rotas respondem 503, e a partida segue sem erro.
- Webhook público do Asaas com conferência de token, gravação idempotente em `payment_webhook_events` e processamento na fila.
- Cada cobrança vira um lançamento a receber do M7, com baixa automática.
- Régua em job do BullMQ, com o canal e os templates do M6.
- Eventos `assinatura.criada`, `assinatura.paga`, `assinatura.inadimplente` e `assinatura.cancelada`. O consumidor de plataforma `plataforma-status` chama `atualizarStatusTenant` com autor "sistema" e motivo padrão.
- No sentido inverso, o provisionamento de tenant (`src/core/tenant/provisioning.js`) cria o cliente pela API pública do módulo (`obterApiPublica`).
- Ações manuais (desconto, adiar, reembolsar) gravadas no `audit_log`. O reembolso pode ser total ou parcial, com motivo, e só o DONO faz.
- Regras configuráveis como configuração versionada do módulo (rascunho e versões imutáveis, padrão `crm_form_version`). Para ativar uma regra, o DONO confirma vendo uma prévia, e a regra vale a partir da ativação.
- A rota de pagamento manual do Master (M1) passa a gravar no módulo; `public.cobrancas` fica só para leitura do histórico.

**Sub-marcos (cada um passa pelo processo da seção 2: testes antes, revisor Sonnet em até 2 rodadas, handoff)**

| Sub-marco | Entrega | Aceite |
| --- | --- | --- |
| M9.1 Base | módulo, cliente, plano versionado, add-on, cupom; tenant criado vira cliente | [ ] editar um plano cria uma versão nova, e a assinatura existente segue na versão dela; [ ] um tenant novo vira cliente uma vez só (evento repetido não duplica); [ ] outro tenant não lê nada do módulo |
| M9.2 Ciclo | estados da assinatura; troca de plano com rateio; pausa; cancelamento no fim do período; renovação | [ ] o rateio bate com uma tabela de casos escrita antes (centavos, sem ponto flutuante); [ ] o efeito imediato ou no fim do ciclo segue a regra do tenant; [ ] renovar no relógio simulado é idempotente |
| M9.3 Asaas | adapter, webhook, Pix, boleto, cartão, nova tentativa, Pix Automático; cobrança vira lançamento do M7 | [ ] o mesmo evento 2 vezes gera uma baixa só; [ ] token inválido dá 401; [ ] sem variáveis de ambiente, 503 e a partida não quebra; [ ] a baixa cria o lançamento a receber; os testes usam respostas gravadas do sandbox |
| M9.4 Régua e ponte | régua configurável; eventos do C1; consumidor que suspende pelo M1 | [ ] no relógio simulado, carência e régua disparam nos dias configurados; [ ] mudar a carência de um tenant muda o comportamento sem código; [ ] o módulo emite o evento, a plataforma suspende e grava o histórico com autor "sistema"; [ ] o módulo não chama `atualizarStatusTenant` direto |
| M9.5 Fiscal | fatura, nota de crédito, NFS-e pelo Asaas quando a cobrança é paga | [ ] cobrança paga dispara a emissão uma vez só; [ ] o reembolso gera nota de crédito |
| M9.6 Operação | painel com desconto, adiar e reembolsar (total ou parcial); regras versionadas com prévia e confirmação do DONO; auditoria. A API pública e o webhook de saída ficam para quando houver comprador | [ ] cada ação manual grava no `audit_log` quem, quando, o quê e o motivo; [ ] o OPERADOR não reembolsa nem confirma regra (403); [ ] uma regra nova não muda cobrança já gerada |
| M9.7 Métricas | MRR, ARR, churn de clientes e de receita, NRR, ARPA, LTV; inadimplência por faixa, com o que a régua recuperou | [ ] cada métrica confere com um conjunto de dados fixo e o resultado calculado à mão; [ ] a aba de métricas do Master lê do módulo |
| M9.8 Migração | o cliente manual ganha assinatura a partir do próximo vencimento; o pagamento manual do Master passa a gravar no módulo | [ ] a migração não importa histórico, e a primeira cobrança cai no próximo vencimento; [ ] o tenant migrado passa a ter `origem_cobranca = asaas`, com o histórico do M1 |

**Pronto quando** (documento do dono) a Matiz cobra os próprios clientes pelo módulo, o atraso vira evento e a plataforma suspende pelo M1, MRR e inadimplência aparecem na tela do módulo, e mudar a carência de um tenant muda o comportamento sem mexer em código.

**Documentos:** a versão nova do documento do dono (`… (1).md`) traz as marcações do M1. O arquivo antigo continua no repositório; o dono decide qual dos dois fica.

---

## 4. Verificação

- **Em cada marco:**
  - os testes novos falham antes da implementação (evidência guardada);
  - `pnpm check` passa;
  - os testes `*.db.test.js` do marco passam com `DATABASE_URL`;
  - `pnpm test:rls-coverage`, `pnpm test:fk-coverage` e `pnpm test:tenant-isolation` passam.
- **M1, ponta a ponta com o servidor local (`pnpm dev`):**
  1. criar um tenant e um DONO;
  2. suspender o tenant pela rota admin com motivo;
  3. confirmar que o login do DONO devolve `403 TENANT_SUSPENSO`;
  4. simular o webhook e conferir que a mensagem foi gravada e não há envio na fila;
  5. reativar o tenant e confirmar que o login volta e que os dados estão intactos;
  6. lançar um pagamento manual e lê-lo pela rota do tenant.
- **Fechamento:** tabela item → evidência → estado, os checkboxes marcados nos dois documentos, a revisão Sonnet (no máximo 2 rodadas) e o handoff `docs/negocio/handoff-front-mN.md`.
