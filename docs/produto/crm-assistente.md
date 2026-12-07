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

Liberáveis: o dono libera uma a uma. Todas nascem desligadas para o Assistente.

| Ação                    | Rótulo                           |
| ----------------------- | -------------------------------- |
| `pessoa.ler`            | Ler pessoas                      |
| `pessoa.criar`          | Criar pessoas                    |
| `pessoa.editar`         | Editar pessoas                   |
| `oportunidade.criar`    | Criar oportunidades              |
| `oportunidade.mover`    | Mover oportunidades entre status |
| `oportunidade.ganhar`   | Marcar oportunidade como ganha   |
| `oportunidade.perder`   | Marcar oportunidade como perdida |
| `atividade.criar`       | Registrar atividades             |
| `tag.alterar`           | Adicionar e remover tags         |
| `formulario.gerar_link` | Gerar link de formulário         |
| `responsavel.atribuir`  | Atribuir responsável             |

Proibidas: sempre negadas ao Assistente, mesmo com linha gravada no banco. A tela as mostra só para leitura.

| Ação                | Rótulo                |
| ------------------- | --------------------- |
| `pessoa.arquivar`   | Arquivar pessoas      |
| `pessoa.excluir`    | Excluir pessoas       |
| `pessoa.mesclar`    | Mesclar pessoas       |
| `pessoa.anonimizar` | Anonimizar pessoas    |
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

| Função                         | Ação exigida                                                         | O que faz                                                                 |
| ------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `identificarPessoa`            | nenhuma                                                              | Só o id da pessoa pelo telefone, para ligar a conversa                    |
| `identificarOuCriarPessoa`     | Nenhuma: criar pelo canal não exige `pessoa.criar` (D-C3-1)          | Acha pelo telefone ou cria a pessoa com a origem do canal                 |
| `lerContextoPessoa`            | `pessoa.ler`                                                         | Campos que o Assistente lê, situação da pessoa e resumo das oportunidades |
| `atualizarCamposPessoa`        | `pessoa.editar`; o responsável também exige `responsavel.atribuir`   | Edita campos com a permissão por campo; versão velha é 409                |
| `adicionarTags`, `removerTags` | `tag.alterar` e editar o campo Tags                                  | Só tags que já existem                                                    |
| `criarOportunidade`            | `oportunidade.criar`                                                 | Nova oportunidade no pipeline escolhido                                   |
| `moverOportunidade`            | `oportunidade.mover`; Ganho também `ganhar`, Perdido também `perder` | Muda o status; Perdido sem motivo dá `CAMPOS_OBRIGATORIOS`                |
| `registrarAtividade`           | `atividade.criar` e a flag `crm.atividades`                          | Atividade com o Assistente como autor                                     |
| `gerarLinkFormulario`          | `formulario.gerar_link` e a flag `crm.formularios`                   | URL e validade do link pessoal; o atendimento envia                       |
| `podeReceberMarketing`         | nenhuma (recebe a empresa)                                           | Se a pessoa pode receber marketing e, se não, o motivo                    |
| `registrarOptOut`              | nenhuma (direito do titular)                                         | Marca o opt-out de marketing e mantém a data da primeira vez              |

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
| Origem do registro "Instagram"                | pronto                            | `origensRegistro` de `GET /crm/configuracoes/lgpd` | `crm.lgpd` (catálogo) | B3     |
| Consulta e registro de opt-out (C7)           | pronto                            | não se aplica                                      | sempre ligado         | B3     |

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

| Método e caminho                      | Para que serve                                              |
| ------------------------------------- | ----------------------------------------------------------- |
| `GET /configuracoes/assistente/acoes` | Ações liberáveis (com `permitido`) e proibidas (só leitura) |
| `PUT /configuracoes/assistente/acoes` | Liga e desliga ações liberáveis; só aceita as liberáveis    |
| `GET/PUT /configuracoes/permissoes`   | Matriz por campo, com a coluna BOT (`crm.assistente`)       |

O contrato de entrada e saída mora em `controllers/assistente.controller.js` e `schemas/assistente.schema.js`, e a matriz em `controllers/permissoes.controller.js`.

**Tabelas**

- `usuarios`: papel `BOT` no CHECK de `usuarios_role_check` e índice único parcial `uq_usuarios_bot_por_tenant` (um por empresa). Migration `0052_crm_ator_bot`.
- `modulo_crm.crm_acao_permissao`: `tenant_id`, `papel` (só `BOT`), `acao`, `permitido`, com RLS. Sem linha, a ação é negada. Migration `0052_crm_ator_bot`.
- `crm_field_permission`: linhas com `role = 'BOT'` (sem CHECK de papel, então não precisou de migration).

**Flag**: `crm.assistente` (`CRM_FEATURES.ASSISTENTE`, em `constants/acesso.js`). O gancho `aoLigarFeatures` cria o usuário técnico; o `reconciliar` o garante (`PASSOS_ASSISTENTE`).

**Services e constantes**

- `#core/tenant/usuario-bot.js`: `garantirUsuarioBot` (idempotente, seguro em corrida) e `buscarUsuarioBot`.
- `services/acoes.service.js`: `podeExecutar`, `exigir` e a configuração das ações. Adapter: `adapters/crm-acao-permissoes.repository.js`.
- `services/assistente.service.js`: gancho da flag e passo do reconcile.
- `services/permissoes.service.js`: matriz por campo, com o BOT como lista de permitidos.
- Constantes: `constants/acoes.js` (ações, rótulos e prefixo `configurar.`) e `constants/api-publica.js` (canais, motivos e chaves recusadas na edição).
- `public-api.js`: o objeto `apiPublica` do módulo. A lógica fica em `services/api-publica.service.js`, as entradas em `schemas/api-publica.schema.js` e as leituras próprias em `adapters/crm-api-publica.repository.js`.
- `#core/registry/modules.js`: `obterApiPublica(key)`. O contrato `apiPublica` é conferido por `assertModule` (`#core/types/module.js`).

**Deploy**: migrations `0052_crm_ator_bot` e `0053_crm_origem_instagram` (CHECK de `origem_registro` com `instagram`) e `pnpm crm:reconcile`.
