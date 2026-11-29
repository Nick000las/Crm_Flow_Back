# Assistente

> Estado em 24/11/2026. Fonte: código do back (`src/modules/nucleo/crm/`).

## O que é

O Assistente é o ator automático do CRM: um usuário técnico por empresa, com papel `BOT`, que age no lugar de uma pessoa da equipe. Ele não tem login. Atrás da flag `crm.assistente`, o dono decide o que ele pode fazer: quais ações e quais campos. Tudo começa fechado. Nesta entrega (B2) o Assistente existe como ator e como configuração. A API pública que o atendimento vai usar (B3) ainda não existe, então nenhuma rota atual grava como BOT.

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
- **Ainda sem dado real:** nenhuma rota atual grava como BOT. Os registros com autoria do Assistente chegam com a API pública (B3).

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

- **Negado:** 403 `FORBIDDEN` com a mensagem "O Assistente não tem permissão para esta ação." e `details.acao` com a ação negada. Nenhuma rota humana chama essa checagem nesta entrega.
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

### Pipeline oculto

Pipeline oculto para o operador também fica oculto para o Assistente. Ele trata como o OPERADOR (`papelComPipelinesOcultos`).

## Estado

| Feature                                       | Back                                        | Front                | Flag             | Origem |
| --------------------------------------------- | ------------------------------------------- | -------------------- | ---------------- | ------ |
| Usuário técnico e login recusado              | pronto                                      | handoff B2 (autoria) | `crm.assistente` | B2     |
| Ações do Assistente (tela)                    | pronto                                      | handoff B2           | `crm.assistente` | B2     |
| Permissão por ação (`podeExecutar`/`exigir`)  | pronto; nenhuma rota humana chama           | não se aplica        | `crm.assistente` | B2     |
| Permissões por campo do BOT                   | pronto                                      | handoff B2           | `crm.assistente` | B2     |
| Autoria "Assistente"                          | pronto no dado; sem gravação como BOT ainda | handoff B2           | `crm.assistente` | B2     |
| Fora dos responsáveis, rodízio e distribuição | pronto                                      | não se aplica        | sempre ligado    | B2     |
| API pública para o atendimento                | fora deste marco                            | não se aplica        | `crm.assistente` | B3     |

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
- **Deploy:** a migration `0052_crm_ator_bot` roda com `pnpm db:migrate:deploy`, e depois `pnpm crm:reconcile`.

## Fica de fora

| Item                                                    | Motivo                                           | Quando volta                  |
| ------------------------------------------------------- | ------------------------------------------------ | ----------------------------- |
| API pública do CRM para o atendimento (`public-api.js`) | É a consumidora do Assistente; é o próximo marco | B3 (C3)                       |
| Nome configurável                                       | Decisão do dono: "Assistente" fixo               | Sem data                      |
| Assistente como responsável                             | Decisão do dono para a Sprint 0                  | Sem data                      |
| Restringir arquivar, excluir e atividades do operador   | Decisão em aberto (D-S0-5)                       | Sem data                      |
| Filtro do Assistente no seletor de membros do Kanban    | O Kanban é de outro dev                          | Dev do Kanban                 |
| Ação com contexto (o registro) em `podeExecutar`        | Nenhuma regra depende dele ainda                 | Quando a API pública precisar |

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
- Constantes: `constants/acoes.js` (ações, rótulos e prefixo `configurar.`).

**Deploy**: migration `0052_crm_ator_bot` e `pnpm crm:reconcile`.
