# Assistente

> Estado em 28/11/2026. Fonte: código do back (`src/modules/nucleo/crm/`).

## O que é

O Assistente é o ator automático do CRM: um usuário técnico por empresa, com papel `BOT`, que age no lugar de uma pessoa da equipe. Ele não tem login. Atrás da flag `crm.assistente`, o dono decide o que ele pode fazer: quais ações e quais campos. Tudo começa fechado. O B2 criou o ator e a configuração. O B3 criou a API pública do CRM (`public-api.js`), a porta por onde o atendimento age como Assistente: identificar e criar pessoa pelo telefone, ler o contexto, editar campos e tags, criar e mover oportunidade, registrar atividade, gerar link de formulário e tratar o opt-out. Não há rota HTTP nova: quem chama é outro módulo do back.

## Features

### Usuário técnico

- **Um por empresa:** nome fixo "Assistente" e e-mail `bot+<tenantId>@assistente.invalid`, em domínio reservado (nenhum e-mail é entregue ali). Sem senha, sem login e sem MFA.
- **Criação:** quando o MASTER liga `crm.assistente`, o usuário técnico é criado. O reconcile do CRM (`pnpm crm:reconcile`) garante o usuário nas empresas que já têm a flag. Empresa sem a flag não tem usuário técnico.
- **Desligar a flag:** não apaga nem desativa o usuário técnico. Ele só deixa de poder qualquer coisa.
- **Nunca apagado:** só desativado. Desativado, não volta a ativo sozinho.
- **Login:** o e-mail dele responde como convite não encontrado, em `POST /auth/login` e em `/auth/login/password`. Nenhum token de BOT é válido: o papel não está em `ROLES_VALIDOS`.

### Fora dos responsáveis

O Assistente nunca é responsável, nem como padrão nem escolhido. Isso vale na Sprint 0.

- **Listas:** fica fora de `GET /crm/usuarios` (lista de responsáveis), do rodízio, do destino de regra da distribuição, dos grupos e do resumo de esfriando (que só pega DONO).
- **Escolha recusada:** escolher o Assistente como responsável dá o mesmo erro de responsável inválido ("Escolha um usuário ativo desta conta").
- **Criador:** pessoa criada pelo Assistente sem responsável escolhido fica sem responsável, ou segue a distribuição, se estiver ligada. Nunca fica com o Assistente.

### Autoria

- **Gravação:** histórico da pessoa, atividades e eventos gravam o id do Assistente quando a ação é dele.
- **Leitura:** o nome aparece como "Assistente", pelo join com os usuários. A resposta traz `autor: { id, nome, papel }`; o Assistente vem com `papel: "BOT"`, o que permite ícone próprio no front.
- **Dado real:** tudo que a API pública grava leva o Assistente como autor no histórico e nas atividades, e o evento vai para o outbox (`crm_event`) na mesma transação.

### Ações

Liberáveis: o dono libera uma a uma. Empresa nova nasce só com `pessoa.ler` ligada (sem ela não há pontuação da conversa); as outras nascem desligadas. Empresa que já existia não muda: o dono liga na tela.

| Ação                    | Rótulo                        |
| ----------------------- | ----------------------------- |
| `pessoa.ler`            | Ler leads                     |
| `pessoa.criar`          | Criar leads                   |
| `pessoa.editar`         | Editar leads                  |
| `oportunidade.criar`    | Criar negócios                |
| `oportunidade.mover`    | Mover negócios entre etapas   |
| `oportunidade.ganhar`   | Marcar negócio como ganho     |
| `oportunidade.perder`   | Marcar negócio como perdido   |
| `atividade.criar`       | Registrar atividades          |
| `tag.alterar`           | Adicionar e remover etiquetas |
| `formulario.gerar_link` | Gerar link de formulário      |
| `responsavel.atribuir`  | Atribuir responsável          |

Proibidas: sempre negadas ao Assistente, mesmo com linha gravada no banco. A tela as mostra só para leitura.

| Ação                | Rótulo                |
| ------------------- | --------------------- |
| `pessoa.arquivar`   | Arquivar leads        |
| `pessoa.excluir`    | Excluir leads         |
| `pessoa.mesclar`    | Mesclar leads         |
| `pessoa.anonimizar` | Anonimizar leads      |
| `importar`          | Importar planilhas    |
| `exportar`          | Exportar dados        |
| `configurar.*`      | Alterar configurações |

- **Negado:** 403 `FORBIDDEN` com a mensagem "O Assistente não tem permissão para esta ação." e `details.acao` com a ação negada. Só a API pública chama essa checagem; nenhuma rota humana.
- **Quem decide:** `podeExecutar` devolve sim ou não e nunca lança. `exigir` lança o 403 quando a resposta é não.
- **Papéis humanos:** nada muda. `configurar.*`, importar, exportar, mesclar e anonimizar continuam só de gestão. O OPERADOR não é restringido por ação (D-S0-5).

### Configuração (Configurações → Assistente)

- **Quem:** só DONO e MASTER, e só com `crm.assistente` ligada. O papel é conferido antes da flag, então o OPERADOR recebe o mesmo 403 de sempre.
- **Gravação:** liga e desliga ação a ação. O PUT é parcial: só muda o que foi enviado. Devolve o estado inteiro, como o GET.
- **Cache:** a leitura das ações fica em cache por 60 segundos e é invalidada pelo PUT.
- **Auditoria:** não grava `audit_log`, como as demais configurações de permissão.

### Permissões por campo do BOT

- **Lista de permitidos:** o Assistente só vê e edita o que o dono libera, Nome incluso. Detalhes e regras em [Pessoas e campos](crm-pessoas-e-campos.md).
- **Matriz:** a coluna BOT aparece em Configurações → Permissões só com `crm.assistente` ligada.
- **Sem flag:** sem `crm.assistente`, o Assistente não vê nenhum campo, mesmo com linhas gravadas.

### API pública para o atendimento (B3)

O atendimento obtém a API pelo registro do core (`obterApiPublica('crm')`), nunca importando arquivo do CRM. Toda função recebe o ator do Assistente e a empresa vem só dele. Cada uma confere a ação e chama o mesmo service das telas, então regras, histórico, outbox e permissão por campo são os mesmos. A empresa precisa estar com o CRM ativo; senão, 403 `MODULE_NOT_ENABLED`.

| Função                         | Ação exigida                                                         | O que faz                                                                                                                                                                                          |
| ------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identificarPessoa`            | nenhuma                                                              | O id da pessoa pelo telefone, para ligar a conversa, e `situacao` (`ativa` ou `arquivada`) quando acha                                                                                             |
| `identificarOuCriarPessoa`     | Nenhuma: criar pelo canal não exige `pessoa.criar` (D-C3-1)          | Acha pelo telefone ou cria a pessoa com a origem do canal; devolve `situacao` (`ativa` ou `arquivada`; a criada é `ativa`)                                                                         |
| `lerContextoPessoa`            | `pessoa.ler`                                                         | Campos que o Assistente lê, situação da pessoa e resumo das oportunidades                                                                                                                          |
| `atualizarCamposPessoa`        | `pessoa.editar`; o responsável também exige `responsavel.atribuir`   | Edita campos com a permissão por campo; versão velha é 409                                                                                                                                         |
| `gravarCamposPeloBot`          | `pessoa.editar`; só o ator BOT (S1-B06)                              | Grava campos extraídos da conversa, só os liberados; o resto é pendência                                                                                                                           |
| `listarCamposDaExtracao`       | só o ator BOT (S1-C04); sem `pessoa.editar`, lista vazia             | Os campos que o bot pode propor da conversa: liberados para editar na coluna BOT, fora das chaves próprias e do tipo usuário                                                                       |
| `listarCamposColetaveis`       | sem ação; só o ator BOT (CFG-05)                                     | Campos que `gravarCamposPeloBot` gravaria (chave, rótulo, tipo, sensível, opções) e `podeGravar` (`pessoa.editar`). Só metadado                                                                    |
| `adicionarTags`, `removerTags` | `tag.alterar` e editar o campo Tags                                  | Só tags que já existem                                                                                                                                                                             |
| `criarOportunidade`            | `oportunidade.criar`                                                 | Nova oportunidade no pipeline escolhido                                                                                                                                                            |
| `moverOportunidade`            | `oportunidade.mover`; Ganho também `ganhar`, Perdido também `perder` | Muda o status; Perdido sem motivo dá `CAMPOS_OBRIGATORIOS`                                                                                                                                         |
| `registrarAtividade`           | `atividade.criar` e a flag `crm.atividades`                          | Atividade com o Assistente como autor                                                                                                                                                              |
| `registrarResumoDaConversa`    | `atividade.criar` e a flag `crm.atividades`                          | Resumo da conversa como atividade concluída de WhatsApp (S1-B10)                                                                                                                                   |
| `gerarLinkFormulario`          | `formulario.gerar_link` e a flag `crm.formularios`                   | URL e validade do link pessoal; o atendimento envia                                                                                                                                                |
| `podeReceberMarketing`         | nenhuma (recebe a empresa)                                           | Se a pessoa pode receber marketing e, se não, o motivo                                                                                                                                             |
| `registrarOptOut`              | nenhuma (direito do titular)                                         | Marca o opt-out de marketing e mantém a data da primeira vez                                                                                                                                       |
| `obterDestinoOportunidade`     | nenhuma                                                              | Pipeline e etapa que o dono escolheu para a ação do bot, ou `null`                                                                                                                                 |
| `registrarOportunidadeDaAcao`  | `oportunidade.criar`; mover a aberta também `oportunidade.mover`     | Regra de segunda venda: atualiza a aberta no pipeline ou cria (S1-B07)                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listarTagsDoBot`              | só o ator BOT; sem `tag.alterar` ou sem o campo Tags, lista vazia    | S1-B09: as tags ativas que o bot pode propor (`{ tags: [{ chave, rotulo }] }`, até 100). Só metadado                                                                                               |
| `aplicarTagsPeloBot`           | `tag.alterar` e editar o campo Tags                                  | S1-B09: tags existentes e ativas, por id ou nome exato (sem diferenciar maiúscula); desconhecida vai para `ignoradas` (não erra); repetir não duplica; arquivada/anonimizada não gravam (`motivo`) |

**Pessoa arquivada: o Assistente lê e não grava (S1-B11)**

- Toda escrita do Assistente passa por UMA guarda, `garantirPessoaGravavelPeloBot(ator, pessoaId)` (em `services/api-publica.service.js`), chamada antes de gravar. Hoje a usam `atualizarCamposPessoa`, `adicionarTags`, `removerTags`, `criarOportunidade`, `moverOportunidade` (pela pessoa da oportunidade), `registrarAtividade` e `gerarLinkFormulario`.
- **Toda escrita nova do Assistente na API pública (campos S1-B06, oportunidade S1-B07, tags S1-B09, resumo S1-B10) tem de chamar essa guarda.** Quem cria a função e esquece a guarda deixa o Assistente gravar em pessoa arquivada.
- Recusa: 409 `RESOURCE_CONFLICT` com `details: { motivo: 'pessoa_arquivada', codigo: 'PESSOA_ARQUIVADA' }`; nada é gravado. Anonimizada: 409 com `motivo: 'pessoa_anonimizada'`. Lixeira ou oculta: 404.
- A leitura segue (`lerContextoPessoa` devolve `situacao: 'arquivada'`; identificar acha a arquivada). `registrarOptOut` é a única exceção e passa: é proteção do titular.
- O aviso ao atendente é do Atendimento (ver [Atendimento](atendimento.md), seção Pessoa arquivada).

**Identificar pelo telefone (na Sprint 0, só pelo telefone)**

- **Mesma pessoa:** o telefone é comparado pela chave da duplicidade, sem o 55 e sem o 9º dígito. `+55 (11) 98765-4321`, `11987654321` e `1187654321` são a mesma pessoa. Pessoa na lixeira ou anonimizada não conta. Na criação pelo canal (S1-B02), celular brasileiro que chega sem o 9 (10 dígitos, assinante começando de 6 a 9) é gravado com o 9: `+55 47 9100-0000` vira `47991000000`, e `+55 47 99100-0000` acha essa mesma pessoa. Fixo e estrangeiro não mudam.
- **Uma pessoa:** volta `criada: false`, sem aviso de duplicidade.
- **Mais de uma com o mesmo telefone:** vale a regra de duplicidade do telefone. "Bloquear" devolve a mais antiga, com os candidatos. "Avisar" não escolhe nem cria: devolve `pessoaId: null` com os candidatos. Sem a flag `crm.duplicidade`, ou com a regra desligada, volta a mais antiga com `duplicidade: { acao: "informar", candidatos }` (decisão do dono, 28/11/2026). `identificarPessoa` responde do mesmo jeito, sem o `criada`.
- **Nenhuma:** cria. Não exige a ação `pessoa.criar`: a pessoa nasce do recebimento da mensagem, não de uma decisão do bot (D-C3-1, como o opt-out), então o BOT cria mesmo sem a ação liberada. Telefone e nome entram sem olhar a permissão por campo; qualquer outro campo segue a permissão. Sem nome, o nome é o telefone formatado, ex.: "(11) 98765-4321".
- **Obrigatórios e regras:** a criação pelo canal não exige campo obrigatório de criação nem regra de obrigatoriedade (M8): a conversa nunca fica sem pessoa por isso. Toda edição depois segue as regras (decisão do dono, 28/11/2026).
- **Mensagens ao mesmo tempo:** busca e criação rodam com uma trava por empresa e telefone, então duas mensagens simultâneas do mesmo número criam uma pessoa só. Quem espera tenta de novo a cada 100 ms, por até 30 segundos; esgotado, 409.
- **Origem do registro:** o canal, "WhatsApp" ou "Instagram" (opção nova, migration `0053`).
- **Responsável:** o da distribuição automática, se estiver ligada; senão, nenhum. Nunca o Assistente.
- **Instagram sem telefone:** 400 no campo `telefone`. O identificador do Instagram (`handle`) fica para depois.

**Ler o contexto**

- `campos`: só o que o Assistente lê (ver ou editar), por chave, com os personalizados juntos. O filtro `campos` age dentro disso; chave oculta é ignorada, sem erro.
- `cicloDeVida`: o estágio da pessoa (`lead`, `oportunidade` ou `cliente`, o mesmo da tabela de pessoas), calculado sobre os pipelines que o Assistente vê. O ciclo não é um campo da matriz de permissões: ele sai junto com as datas do ciclo, então só aparece se o Assistente lê a Data de conversão; senão, vem `null`.
- `situacao`: `ativa`, `arquivada` ou `anonimizada`, sempre. Na lixeira, a pessoa não existe (404).
- `oportunidades`: as fora da lixeira e do arquivo, nos pipelines que o Assistente vê, com `id`, `pipelineId`, `statusKey`, `categoria`, `aberta`, `titulo` e `atualizadoEm`. O `valor` só sai se o Assistente lê o campo Valor. É a base da regra de segunda venda (D-S0-4): o atendimento vê se já há uma aberta no pipeline.

**Editar**

- Campo sem permissão: 403 listando os campos. Versão velha: 409 com o estado atual.
- Tags, status e opt-out não entram na edição: cada um tem a sua função (400 indicando qual).
- Tag desconhecida: 400 com a lista em `details.desconhecidas`. O Assistente nunca cria opção de lista.

**Gravar campos extraídos da conversa (S1-B06, CRM-02)**

`gravarCamposPeloBot(ator, pessoaId, campos, { conversaId? })`: o orquestrador do bot (S1-C01/C04) manda o que extraiu da conversa como `{ chave: valor }`, nativos e personalizados juntos (as chaves de `lerContextoPessoa`), até 50 por vez. Só o ator BOT (humano: 403) e exige `pessoa.editar` (sem ela, o 403 de `exigir` e nada grava).

- **Campo a campo:** primeiro a permissão (coluna BOT; sem `crm.assistente`, nenhum campo vale), depois se o campo existe, se a extração pode gravá-lo, se o valor não está vazio e se o tipo bate.
- **Gravação parcial:** os liberados e válidos gravam juntos, numa edição só (um histórico com o Assistente como autor e `detalhes: { origem: 'extracao_da_conversa', conversaId }`, um evento no outbox). O que não pode gravar não trava o resto: o bot não perde o que é dele por causa de um campo que é do atendente.
- **`pendencias`** (para o atendente, com o valor extraído): campo que o BOT só vê ou não vê (`campo_nao_liberado`) e e-mail, telefone, CNPJ ou CPF que já são de outra pessoa (`possivel_duplicidade`: o Assistente nunca passa por cima do aviso). O CRM não conhece a conversa: quem mostra a pendência é o atendimento (o orquestrador chama `avisarConversa` ou a nota interna do Bloco D/inbox).
- **`recusados`** (só para o bot): `campo_inexistente`, `campo_fora_da_extracao` (tags, status, opt-out, responsável, score, primeiro nome: têm função própria ou são do back) e `valor_invalido` (tipo errado ou vazio: o Assistente não limpa campos).
- **`negacao`:** o 403 do contrato (`FORBIDDEN`, mensagem e `fields` iguais aos de `atualizarCamposPessoa`) com os campos sem permissão, ou `null`. Não há rota HTTP para o bot: quem chama é outro módulo, e o 403 vem no resultado porque a gravação é parcial.
- **Erro na gravação:** se a edição recusar campos que vieram (400 com `fields` ou 409 de duplicidade), eles saem e a edição roda mais uma vez com o resto. Erro que não aponta campo sobe sem gravar nada.
- **Pessoa arquivada ou anonimizada:** 409 sem gravar nada; na lixeira ou oculta, 404. O aviso ao atendente é do S1-B11.
- **Sobrescrever:** campo liberado para editar é editado, mesmo que já tenha valor (o histórico guarda o antes e o depois).

**Situação da pessoa**

| Situação            | Leitura           | Escrita                           | Opt-out          | Marketing           |
| ------------------- | ----------------- | --------------------------------- | ---------------- | ------------------- |
| Ativa               | sim               | sim                               | sim              | sim, se sem opt-out |
| Arquivada           | sim               | 409 ("desarquive para alterá-la") | sim              | não (`arquivada`)   |
| Na lixeira          | 404               | 404                               | 404              | não (`arquivada`)   |
| Anonimizada         | sim, sem os dados | 409                               | `ok`, sem gravar | não (`anonimizada`) |
| Oculta por pipeline | 404               | 404                               | sim              | consulta normal     |

**Opt-out (C7)**

- `podeReceberMarketing` é obrigatória antes de todo envio de marketing. A ordem do motivo: anonimizada, depois opt-out, depois arquivada (a lixeira conta como arquivada).
- `registrarOptOut` grava o opt-out de marketing e mantém a data da primeira vez. O histórico grava o Assistente como autor e o canal em `detalhes.origemOptOut`. Registrar de novo não muda a data nem gera outro evento de histórico. Nenhuma regra de obrigatoriedade (M8) o barra, mesmo com a pessoa fora da regra. Pessoa anonimizada: devolve `{ ok: true }` sem gravar nada.

**Destino da oportunidade e segunda venda (S1-B07, CRM-03)**

- **Configuração:** por ação do bot, o dono escolhe pipeline e etapa (padrão HubSpot). Ações com destino: `lead_qualificado` (Lead qualificado) e `pedido_de_orcamento` (Pedido de orçamento); ação nova entra por PR (D-C3-5). Só pipeline ativo e visível ao operador, e etapa aberta e ativa dele. Rotas de gestão em Configurações → Assistente (a tela é a S1-B08).
- **Quando o destino vale:** pipeline existe, está ativo e não está oculto ao Assistente; etapa existe nele, está ativa e é aberta. Pipeline ou etapa apagados levam a configuração junto; desativados ficam gravados e voltam a valer se reativados. `obterDestinoOportunidade` devolve `null` quando não vale.
- **Sem destino válido:** `registrarOportunidadeDaAcao` não cria e dá 409 `RESOURCE_CONFLICT` com `details.motivo: 'destino_nao_configurado'` e `details.causa` (`sem_configuracao`, `pipeline_inativo`, `pipeline_oculto`, `etapa_inexistente`, `etapa_inativa` ou `etapa_fechada`).
- **Segunda venda:** se a pessoa já tem oportunidade aberta (fora da lixeira e do arquivo) no pipeline de destino, atualiza essa (`criada: false`); com mais de uma, a atualizada mais recentemente. Oportunidade aberta em outro pipeline não conta: cria no destino (`criada: true`).
- **O que "atualizar" faz (D-C3-3):** preenche título e valor só se estiverem vazios; move para a etapa do destino só para frente na ordem do pipeline (nunca para trás, nunca para ganho ou perdido). Sem `oportunidade.mover`, não move e avisa (`avisos: [{ codigo: 'ETAPA_NAO_MOVIDA' }]`). Cada gravação vai para o histórico com autoria do Assistente.
- **Sem sobrescrever ninguém:** o preenchimento leva a versão lida e o movimento confere, com a oportunidade travada, que a etapa ainda é a lida. Se alguém mexeu no meio, nada é gravado e volta `conflito: true`.
- **Mensagens ao mesmo tempo:** tudo roda com uma trava por empresa, pessoa e pipeline: duas rodadas do bot criam uma oportunidade só. Mesmos tempos da trava do telefone; esgotado, 409.
- **Pessoa:** arquivada ou anonimizada dá 409; na lixeira ou oculta, 404 (como as outras escritas).

### Pipeline oculto

Pipeline oculto para o operador também fica oculto para o Assistente. Ele trata como o OPERADOR (`papelComPipelinesOcultos`).

## Estado

| Feature                                       | Back                              | Front                                              | Flag                  | Origem |
| --------------------------------------------- | --------------------------------- | -------------------------------------------------- | --------------------- | ------ |
| Usuário técnico e login recusado              | pronto                            | handoff B2 (autoria)                               | `crm.assistente`      | B2     |
| Ações do Assistente (tela)                    | pronto                            | handoff B2                                         | `crm.assistente`      | B2     |
| Permissão por ação (`podeExecutar`/`exigir`)  | pronto; nenhuma rota humana chama | não se aplica                                      | `crm.assistente`      | B2     |
| Permissões por campo do BOT                   | pronto                            | handoff B2                                         | `crm.assistente`      | B2     |
| Autoria "Assistente"                          | pronto; gravado pela API pública  | handoff B2                                         | `crm.assistente`      | B2/B3  |
| Fora dos responsáveis, rodízio e distribuição | pronto                            | não se aplica                                      | sempre ligado         | B2     |
| API pública para o atendimento                | pronto                            | não se aplica                                      | `crm.assistente`      | B3     |
| Gravar campos extraídos (CRM-02)              | pronto; T3 escrito                | pendência mostrada pelo atendimento (Bloco D)      | `crm.assistente`      | S1-B06 |
| Origem do registro "Instagram"                | pronto                            | `origensRegistro` de `GET /crm/configuracoes/lgpd` | `crm.lgpd` (catálogo) | B3     |
| Consulta e registro de opt-out (C7)           | pronto                            | não se aplica                                      | sempre ligado         | B3     |
| Destino da oportunidade por ação e 2ª venda   | pronto                            | S1-B08 (Configurações → Assistente)                | `crm.assistente`      | S1-B07 |

## Regras e limites

**Quem pode**

- Ler e alterar as ações e a matriz do Assistente: DONO e MASTER.
- Ligar `crm.assistente`: MASTER, pelo painel de flags.

**Números**

- Ações liberáveis: 11. Proibidas: 7, uma delas a família `configurar.*`.
- Um usuário técnico por empresa (garantido por índice único no banco).
- Cache das ações: 60 segundos.

**Decisões do dono (24/11/2026)**

- Papel `BOT` novo. O OPERADOR fica como está.
- `crm.assistente` é ligada pelo MASTER, por empresa. Desligada: as rotas dão 403 `FEATURE_NOT_ENABLED`, a coluna BOT some e o Assistente não executa ação nem lê campo.
- Nome fixo "Assistente".
- O Assistente nunca é responsável na Sprint 0.
- Para o Assistente, tudo nasce fechado: nenhuma ação, nenhum campo. O Nome entra na lista de permitidos.

**Pendências**

- **Kanban:** o seletor de membros do Kanban lista usuários ativos sem filtrar o papel, então o Assistente aparece nele. Pendência do dev do Kanban, que filtra o papel `BOT`. O CRM não mexeu no Kanban.
- **`podeRestringir`:** vale para os papéis humanos e vem `false` para o Nome. Na coluna do BOT todo campo é configurável, inclusive o Nome; o front ignora `podeRestringir` nessa coluna.
- **Deploy:** as migrations `0052_crm_ator_bot` e `0053_crm_origem_instagram` rodam com `pnpm db:migrate:deploy`, e depois `pnpm crm:reconcile`.

## Fica de fora

| Item                                                  | Motivo                                 | Quando volta                  |
| ----------------------------------------------------- | -------------------------------------- | ----------------------------- |
| Nome configurável                                     | Decisão do dono: "Assistente" fixo     | Sem data                      |
| Assistente como responsável                           | Decisão do dono para a Sprint 0        | Sem data                      |
| Restringir arquivar, excluir e atividades do operador | Decisão em aberto (D-S0-5)             | Sem data                      |
| Filtro do Assistente no seletor de membros do Kanban  | O Kanban é de outro dev                | Dev do Kanban                 |
| Ação com contexto (o registro) em `podeExecutar`      | Nenhuma regra depende dele ainda       | Quando a API pública precisar |
| Identificar pelo Instagram (`handle`)                 | A Sprint 0 identifica só pelo telefone | Depois da Sprint 0            |

## Ideias de expansão e refinamento

> Sugestões para decidir, não decisões.

| Ideia                           | Valor para o cliente                    | Depende de                   | Esforço (P/M/G) |
| ------------------------------- | --------------------------------------- | ---------------------------- | --------------- |
| Nome do Assistente configurável | Empresa escolhe como o bot se apresenta | Decisão do dono sobre o nome | P               |

## Mapa técnico

**Rotas** (`/crm`; gestão: DONO e MASTER)

| Método e caminho                                  | Para que serve                                              |
| ------------------------------------------------- | ----------------------------------------------------------- |
| `GET /configuracoes/assistente/acoes`             | Ações liberáveis (com `permitido`) e proibidas (só leitura) |
| `PUT /configuracoes/assistente/acoes`             | Liga e desliga ações liberáveis; só aceita as liberáveis    |
| `GET/PUT /configuracoes/permissoes`               | Matriz por campo, com a coluna BOT (`crm.assistente`)       |
| `GET /configuracoes/assistente/destinos`          | Cada ação com o destino gravado, `valido` e `causa`         |
| `PUT /configuracoes/assistente/destinos/:acao`    | Grava `{ pipelineId, statusKey }` da ação                   |
| `DELETE /configuracoes/assistente/destinos/:acao` | A ação volta a "não configurado"                            |

O contrato de entrada e saída mora em `controllers/assistente.controller.js` e `schemas/assistente.schema.js`, e a matriz em `controllers/permissoes.controller.js`.

**Tabelas**

- `usuarios`: papel `BOT` no CHECK de `usuarios_role_check` e índice único parcial `uq_usuarios_bot_por_tenant` (um por empresa). Migration `0052_crm_ator_bot`.
- `modulo_crm.crm_acao_permissao`: `tenant_id`, `papel` (só `BOT`), `acao`, `permitido`, com RLS. Sem linha, a ação é negada. Migration `0052_crm_ator_bot`.
- `modulo_crm.crm_destino_oportunidade`: `tenant_id`, `acao`, `pipeline_id`, `status_key` (com `tipo_opcao = 'status'`), `atualizado_em`, `atualizado_por`; uma linha por empresa e ação, RLS, FKs compostas para o pipeline e para o status (`crm_option`) em cascata. Migration `0094_crm_destino_oportunidade`.
- `crm_field_permission`: linhas com `role = 'BOT'` (sem CHECK de papel, então não precisou de migration).

**Flag**: `crm.assistente` (`CRM_FEATURES.ASSISTENTE`, em `constants/acesso.js`). O gancho `aoLigarFeatures` cria o usuário técnico; o `reconciliar` o garante (`PASSOS_ASSISTENTE`).

**Services e constantes**

- `#core/tenant/usuario-bot.js`: `garantirUsuarioBot` (idempotente, seguro em corrida) e `buscarUsuarioBot`.
- `services/acoes.service.js`: `podeExecutar`, `exigir` e a configuração das ações. Adapter: `adapters/crm-acao-permissoes.repository.js`.
- `services/assistente.service.js`: gancho da flag e passo do reconcile.
- `services/permissoes.service.js`: matriz por campo, com o BOT como lista de permitidos.
- Constantes: `constants/acoes.js` (ações, rótulos e prefixo `configurar.`) e `constants/api-publica.js` (canais, motivos e chaves recusadas na edição).
- `services/campos-pelo-bot.service.js` (S1-B06): triagem campo a campo, o 403 dos campos sem permissão e a tradução do erro da gravação em recusa. Constantes em `constants/api-publica.js` (`MOTIVOS_CAMPO_DO_BOT`, `CHAVES_FORA_DA_EXTRACAO`).
- `public-api.js`: o objeto `apiPublica` do módulo. A lógica fica em `services/api-publica.service.js`, as entradas em `schemas/api-publica.schema.js` e as leituras próprias em `adapters/crm-api-publica.repository.js`.
- `services/destino-oportunidade.service.js`: quando o destino vale (`resolverDestino`) e a configuração da gestão; controller `controllers/destino-oportunidade.controller.js`, entrada `schemas/destino-oportunidade.schema.js`, adapter `adapters/crm-destino-oportunidade.repository.js` (destinos, a oportunidade aberta no pipeline e a trava da segunda venda) e constantes `constants/destino-oportunidade.js`.
- `#core/registry/modules.js`: `obterApiPublica(key)`. O contrato `apiPublica` é conferido por `assertModule` (`#core/types/module.js`).

**Deploy**: migrations `0052_crm_ator_bot` e `0053_crm_origem_instagram` (CHECK de `origem_registro` com `instagram`), `0094_crm_destino_oportunidade` (S1-B07) e `pnpm crm:reconcile`.

### Resumo da conversa como atividade (S1-B10)

`registrarResumoDaConversa(ator, pessoaId, { conversaId, resumo, periodo? })` grava o resumo como atividade **concluída** do tipo WhatsApp (opção semeada de "Tipo de atividade"; sem migration), com o título "Resumo da conversa no WhatsApp" e o Assistente como autor. Concluir leva a última interação da pessoa a agora, e como o "esfriando" nasce da última interação, ele zera na próxima leitura.

- Idempotente por conversa e período: a última linha das notas é a referência (`Ref.: conversa:<id>[:<período>]`). Repetir devolve a atividade que já existe (`criada: false`) e não mexe na última interação. Chamadas em paralelo também não duplicam (trava por transação). Sem `periodo`, a conversa tem um resumo só; com ele (ex.: o ciclo de encerramento), um por período.
- Pessoa arquivada ou anonimizada: não grava e responde `{ registrada: false, motivo }`, sem erro, para o encerramento da conversa não falhar. Na lixeira ou oculta por pipeline: 404.
- O texto vai até 4.800 caracteres (as notas da atividade vão até 5.000, com a referência). Se o tipo WhatsApp estiver desativado na lista do tenant, a chamada falha com 400.
- Quem gera o resumo (a IA) é o encerramento da conversa, no atendimento; o CRM só grava. O ponto de chamada está em `docs/produto/atendimento.md`.
