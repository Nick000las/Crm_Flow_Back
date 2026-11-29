# Handoff para o front: B2 (Assistente: ações, permissões do BOT e autoria)

Plano: docs/bot/contratos.md (C2) e docs/bot/sprint-0.md (S0-03, S0-04). Antes: —

## O que mudou

- Nova tela Configurações → Assistente (FB1): liga e desliga as ações que o Assistente pode fazer. Só DONO e MASTER, e só com a flag `crm.assistente`.
- Coluna do Assistente (papel `BOT`) na tela de permissões por campo (FB1). Só aparece com `crm.assistente` ligada.
- Autoria "Assistente" no histórico e nas atividades (FB2).
- O Assistente sai de `GET /crm/usuarios` (FB2).
- Nada muda no login: o Assistente não entra no sistema.
- Nenhuma rota de gravação como Assistente chega agora. Ela vem com a API do atendimento (B3). Até lá, nenhum registro real tem autoria "Assistente".

## Como saber se a flag está ligada

- `GET /auth/me` devolve `data.user.featuresAtivas`, uma lista de strings. Com `crm.assistente` na lista, a flag está ligada.
- Esconda a entrada de menu e a tela quando a flag não estiver na lista. Isso é só UX: o back responde 403 `FEATURE_NOT_ENABLED` de qualquer jeito.
- A lista de flags tem cache de 30 segundos no back. Recarregue `/auth/me` ao abrir a tela.
- Em `GET /crm/configuracoes/permissoes`, o campo `papeis` também diz quais colunas existem (ver FB1).

## FB1: tela de ações do Assistente

### GET /crm/configuracoes/assistente/acoes

Sem corpo. Autenticado. Só DONO e MASTER.

Resposta:

```json
{
  "statusCode": 200,
  "data": {
    "liberaveis": [{ "acao": "pessoa.ler", "label": "Ler pessoas", "permitido": false }],
    "proibidas": [{ "acao": "pessoa.arquivar", "label": "Arquivar pessoas" }]
  }
}
```

- `liberaveis` vem na ordem da tela, com 11 ações. `permitido` é `false` quando a ação não tem linha gravada.
- `proibidas` vem com 7 itens. São só para mostrar, como texto de leitura.
- Use o `label` que vem na resposta. Os rótulos aprovados pelo dono estão em [Assistente](../produto/crm-assistente.md).

### PUT /crm/configuracoes/assistente/acoes

Corpo:

```json
{ "acoes": { "pessoa.criar": true, "tag.alterar": false } }
```

- Parcial: só as ações enviadas mudam. Os valores são booleanos. Ao menos uma ação é obrigatória.
- Só aceita ações de `liberaveis`. Não envie ações de `proibidas`.
- Resposta 200: o mesmo formato do GET, já com o estado novo.

Erros (todos no envelope padrão; a validação traz `error.fields`):

| Status                  | Quando                                 | O que vem                                                                                    |
| ----------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------- |
| 400 VALIDATION_ERROR    | Ação proibida (ex.: `pessoa.arquivar`) | `error.fields["acoes.pessoa.arquivar"]` = `["Esta ação nunca é liberada para o Assistente"]` |
| 400 VALIDATION_ERROR    | Ação desconhecida                      | `error.fields["acoes.<acao>"]` = `["Ação desconhecida"]`                                     |
| 400 VALIDATION_ERROR    | Valor que não é booleano               | `error.fields["acoes.<acao>"]` = `["Informe verdadeiro ou falso"]`                           |
| 400 VALIDATION_ERROR    | `acoes` vazio ou ausente               | `error.fields.acoes` = `["Informe ao menos uma ação"]` ou `["Informe as ações"]`             |
| 403 FEATURE_NOT_ENABLED | Flag `crm.assistente` desligada        | `error.details.featureKey` = `"crm.assistente"`                                              |
| 403 FORBIDDEN           | Papel OPERADOR                         | `error.message` = `"Permissão insuficiente para esta ação"`                                  |

- O nome do campo tem pontos: `acoes.pessoa.arquivar`. Tire o prefixo `acoes.` para achar a ação.
- A mensagem "O Assistente não tem permissão para esta ação." não aparece nesta entrega. Nenhuma rota a devolve ainda.

Sugestão de tela:

- Duas seções: "Pode fazer" (liberáveis, uma chave por ação, marcada conforme `permitido`) e "Nunca pode fazer" (proibidas, só leitura).
- Salve só as ações que mudaram.
- Com 403 `FEATURE_NOT_ENABLED`, não mostre a tela.

## FB1: coluna do Assistente nas permissões por campo

### GET /crm/configuracoes/permissoes

A rota já existe. Ela ganhou o papel `BOT`.

Resposta:

```json
{
  "statusCode": 200,
  "data": {
    "papeis": ["OPERADOR", "BOT"],
    "campos": [
      {
        "id": "uuid-do-campo",
        "chave": "nome",
        "label": "Nome",
        "camada": 1,
        "sensivel": false,
        "podeRestringir": false,
        "acessos": { "OPERADOR": "edit", "BOT": "hidden" }
      }
    ]
  }
}
```

- `papeis` lista só as colunas com a flag ligada: `OPERADOR` com `crm.permissoes`, `BOT` com `crm.assistente`. Com só `crm.assistente`, a resposta traz `["BOT"]`. Sem nenhuma das duas, a rota dá 403 `FEATURE_NOT_ENABLED` com `featureKey` `"crm.permissoes"`.
- Em `acessos`, cada papel de `papeis` sempre vem com um valor: `edit` (pode ler e editar), `view` (só ver) ou `hidden` (oculto).
- Para o BOT, todo campo nasce `hidden`, inclusive o Nome. Sem linha = `hidden`. `view` e `edit` são as liberações.
- `podeRestringir` vem `false` para o Nome em todas as colunas, inclusive na do BOT. Na coluna do BOT, ignore essa flag: todo campo é configurável para o Assistente, inclusive o Nome. Na coluna do OPERADOR, siga a regra de sempre.
- Para o BOT, a regra de e-mail ou telefone não vale. Não mostre aviso sobre isso na coluna dele.

### PUT /crm/configuracoes/permissoes

Corpo: por papel, o mapa inteiro daquele papel.

```json
{
  "BOT": { "uuid-do-campo-nome": "edit", "uuid-do-campo-cargo": "view" }
}
```

- Cada papel enviado substitui o mapa dele. Campo que não está no mapa volta ao padrão (para o BOT, `hidden`).
- Papel que não vem no corpo fica como está. Dá para enviar `OPERADOR` e `BOT` juntos.
- Chave que não é `OPERADOR` nem `BOT` dá 400.
- Resposta 200: o mesmo formato do GET.

Erros:

| Status                  | Quando                                    | O que vem                                                                                              |
| ----------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 403 FEATURE_NOT_ENABLED | Flag do papel desligada                   | `error.details.featureKey` = `"crm.assistente"` (BOT) ou `"crm.permissoes"` (OPERADOR). Nada é gravado |
| 400 VALIDATION_ERROR    | Campo que não existe ou não está ativo    | `error.fields["BOT.<campoId>"]` = `["Escolha um campo ativo"]`                                         |
| 400 VALIDATION_ERROR    | Acesso fora de `edit`, `view` ou `hidden` | `error.fields["BOT.<campoId>"]` com a mensagem de acesso                                               |
| 403 FORBIDDEN           | Papel OPERADOR                            | `error.message` = `"Permissão insuficiente para esta ação"`                                            |

Sugestão de tela:

- A coluna do BOT aparece com o título "Assistente" (texto a cargo do Haiku, ver a divisão de trabalho).
- Toda célula da coluna do Assistente começa como oculta, e o usuário troca para "Só ver" ou "Editar".
- O Nome também entra nessa coluna, com as mesmas opções.

## FB2: autoria e seletores

### Autoria no histórico e nas atividades

- Rotas: `GET /crm/leads/:id/historico`, `GET /crm/leads/:id/atividades`, e também a resposta de `POST /crm/leads/:id/atividades` e `PUT /crm/leads/:id/atividades/:atividadeId`.
- Cada item traz `autor: { "id": "uuid", "nome": "Assistente", "papel": "BOT" }`, ou `autor: null` quando não há autor (sistema ou usuário removido).
- `autor.papel` é novo e só acrescenta: `MASTER`, `DONO`, `OPERADOR` ou `BOT`.
- Use `autor.papel === "BOT"` para dar ícone próprio ao Assistente. Não decida pelo texto do nome: um usuário real chamado "Assistente" seria confundido com o bot.

### Assistente fora de GET /crm/usuarios

- `GET /crm/usuarios` não traz mais o Assistente. Os seletores de responsável não precisam filtrar nada.
- Pendência: o seletor de membros do Kanban lista usuários ativos sem filtrar o papel, então o Assistente aparece nele. Quem cuida desse seletor (dev do Kanban) precisa filtrar o papel `BOT`. Não mexa nisso neste marco.

## Fora desta entrega

- API do atendimento que grava como Assistente (B3).
- Nome configurável do Assistente: fora. O nome é "Assistente".
- Filtro do seletor de membros do Kanban: é do dev do Kanban.

## Como dividir o trabalho

- Planejamento: Opus.
- Regras de exibição e permissão (colunas por flag, `podeRestringir` na coluna do BOT, `FEATURE_NOT_ENABLED`, valores de `acessos`): Opus, esforço médio.
- Telas e testes: Sonnet.
- Textos (rótulos, título da coluna "Assistente", mensagens de erro na tela): Haiku.
