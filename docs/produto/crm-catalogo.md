# Catálogo de produtos e serviços

> Estado em 06/12/2026. Fonte: código do back (`src/modules/nucleo/crm/`), tarefa S1-B12-back.

## O que é

O catálogo é a lista de produtos e serviços que a empresa vende, com descrição e preço. O dono cadastra em Configurações. É daqui que o Assistente tira o que pode dizer sobre preço: o que não está no catálogo não é preço prometido. Atrás da flag `crm.catalogo`.

## Features

### Cadastro

- **Campos:** nome (até 120 caracteres, obrigatório), descrição (até 2000, opcional), preço, ativo.
- **Preço:** em centavos inteiros, de 0 até 2.147.483.647. Pode vir vazio (`preco: null`), que significa "sob consulta". Com preço, `aPartirDe: true` marca o valor como "a partir de"; sem preço, "a partir de" não existe.
- **Nome único:** dentro da empresa, sem diferenciar maiúscula de minúscula, contando também os itens inativos. Repetir dá 409 `RESOURCE_CONFLICT` com o campo `nome`.
- **Desativar:** `PATCH { "ativo": false }`. O item continua no cadastro, mas sai do que o Assistente lê.
- **Excluir:** apaga o item de vez. Não há nada ligado ao catálogo hoje (oportunidades ainda não apontam para item).

### Rotas

Todas atrás da flag `crm.catalogo`. Escrita só para DONO e MASTER, com o papel conferido antes da flag (OPERADOR recebe 403 `FORBIDDEN` mesmo com a flag desligada).

| Método e caminho           | Quem           | O que faz                                                          |
| -------------------------- | -------------- | ------------------------------------------------------------------ |
| `GET /crm/catalogo`        | qualquer papel | Lista por nome. Query: `busca`, `ativo` (`true`/`false`), `limite` |
| `GET /crm/catalogo/:id`    | qualquer papel | Um item. 404 se não existe ou é de outra empresa                   |
| `POST /crm/catalogo`       | DONO e MASTER  | Cria. 201                                                          |
| `PATCH /crm/catalogo/:id`  | DONO e MASTER  | Altera só o que veio. `preco: null` volta para "sob consulta"      |
| `DELETE /crm/catalogo/:id` | DONO e MASTER  | Exclui. Devolve `{ removido: true }`                               |

Resposta de cada item (o mesmo formato de `ItemDoCatalogo` do `listarCatalogo`, C3 v2):

```json
{
  "id": "uuid",
  "nome": "Consultoria",
  "descricao": "Hora técnica",
  "preco": { "centavos": 15000, "aPartirDe": true },
  "ativo": true,
  "criadoEm": "2026-12-01T10:00:00.000Z",
  "atualizadoEm": "2026-12-01T10:00:00.000Z"
}
```

A lista vem em `{ itens, truncado }`: o `limite` padrão e máximo é 200 e `truncado: true` diz que havia mais. Sem o filtro `ativo`, vêm ativos e inativos (a tela de gestão mostra os dois).

### Para o Assistente

`listarCatalogo` na API pública (só ativos, com preço e descrição) é a S1-B13 e ainda não existe. O repository (`crm-catalogo.repository.js`, `listarItens` com `ativo: true`) e o formato (`formatarItem`) já servem a ele.

## Regras e limites

- Tabela `modulo_crm.catalogo_item` (migration `0056`), com `tenant_id`, RLS e `UNIQUE (tenant_id, id)`.
- O banco também recusa preço negativo, "a partir de" sem preço e nome vazio.
- Sem dado pessoal. O catálogo não é campo de pessoa e não passa pela permissão por campo.

## Estado

| Feature                | Back     | Front         | Flag           | Origem      |
| ---------------------- | -------- | ------------- | -------------- | ----------- |
| CRUD do catálogo       | pronto   | S1-B12-front  | `crm.catalogo` | S1-B12-back |
| `listarCatalogo` (bot) | pendente | não se aplica | `crm.catalogo` | S1-B13      |
