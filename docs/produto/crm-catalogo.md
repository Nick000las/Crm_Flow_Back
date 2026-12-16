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

`listarCatalogo(ator, { busca?, limite? })` na API pública do CRM (C3 v2, S1-B13) é a leitura do bot. Sem ação: o catálogo é dado do negócio, como a FAQ (D-C3-4). Vale a flag `crm.catalogo` e o CRM ativo (fora disso, 403 `FEATURE_NOT_ENABLED` ou `MODULE_NOT_ENABLED`).

- Só itens **ativos**, por nome. `busca` é a mesma busca do catálogo (nome ou descrição, sem diferenciar maiúscula); aparada, vazia vira "sem busca".
- `limite` padrão e máximo 200 (acima disso, 400). `truncado: true` se havia mais itens.
- Cada item devolve `{ id, nome, descricao, preco, atualizadoEm }`. `preco` é `{ centavos, aPartirDe }` ou `null` (sob consulta). Sem `ativo`, `criadoEm` nem dado pessoal.
- O bot usa o preço como regra: o que não está no catálogo não é preço prometido, e `aPartirDe: true` obriga a dizer "a partir de".
- Não há rota HTTP para essa leitura: ela existe só na API pública (`apiPublicaDoCrm`), usada pelo atendimento.

## Regras e limites

- Tabela `modulo_crm.catalogo_item` (migration `0090`), com `tenant_id`, RLS e `UNIQUE (tenant_id, id)`.
- O banco também recusa preço negativo, "a partir de" sem preço e nome vazio.
- Sem dado pessoal. O catálogo não é campo de pessoa e não passa pela permissão por campo.

## Estado

| Feature                | Back   | Front                                    | Flag           | Origem      |
| ---------------------- | ------ | ---------------------------------------- | -------------- | ----------- |
| CRUD do catálogo       | pronto | S1-B12-front                             | `crm.catalogo` | S1-B12-back |
| `listarCatalogo` (bot) | pronto | não se aplica                            | `crm.catalogo` | S1-B13      |
| Catálogo estruturado   | pronto | S2-AJ02 (tela "Catálogo" do Atendimento) | `crm.catalogo` | S2-AJ02     |

## Catálogo estruturado (S2-AJ02)

> Estado em 12/12/2026. Decisão 1 dos ajustes: **preço e composição** do que o bot e o orçamento
> dizem vêm do catálogo estruturado; o RAG (documentos, S2-C03) fica para FAQ e política.

### Modelo por item

Mesma tabela `modulo_crm.catalogo_item`, evoluída pela migration `0183` (colunas novas) e com a
trilha `modulo_crm.catalogo_item_auditoria` (`0184`). O id é o mesmo de sempre (estável): o
orçamento (`crm_orcamento_item.catalogo_item_id`) e o bot continuam apontando certo.

| Campo (API)                         | Coluna                                        | Regra                                                                                                                                                                                                                                              |
| ----------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                | `id`                                          | uuid estável                                                                                                                                                                                                                                       |
| `nome`                              | `nome`                                        | 1 a 120, único por empresa sem diferenciar maiúscula                                                                                                                                                                                               |
| `tipo`                              | `tipo`                                        | `produto` ou `servico` (padrão `produto`)                                                                                                                                                                                                          |
| `codigo`                            | `codigo`                                      | SKU opcional, até 40, único por empresa sem diferenciar maiúscula                                                                                                                                                                                  |
| `categoria`                         | `categoria`                                   | até 60                                                                                                                                                                                                                                             |
| `descricaoCurta`                    | `descricao_curta`                             | até 200; é o que vai ao prompt                                                                                                                                                                                                                     |
| `descricao`                         | `descricao`                                   | até 2000 (a de antes)                                                                                                                                                                                                                              |
| `preco`                             | `preco_centavos`, `a_partir_de`               | centavos inteiros; `null` = sob consulta                                                                                                                                                                                                           |
| `moeda`                             | `moeda`                                       | só `BRL`                                                                                                                                                                                                                                           |
| `unidade`                           | `unidade`                                     | unidade de venda (hora, kit, m²), até 30                                                                                                                                                                                                           |
| `precoEspecial`                     | `preco_especial_centavos`, `_inicio`, `_fim`  | exige preço e é menor que ele; `fim` > `inicio`; vigente = sem início ou já começou, e sem fim ou ainda não acabou                                                                                                                                 |
| `precoVigente`                      | calculado                                     | o especial vigente ou o normal, com `especial: true/false`                                                                                                                                                                                         |
| `composicao`                        | `composicao` (JSONB)                          | até 30 componentes `{ nome, inclusao: incluso \| opcional \| nao_incluso, precoAdicionalCentavos, quantidade }`; opcional exige preço adicional (0 vale), os outros não têm preço; nome não repete (o mesmo componente nunca é incluso e opcional) |
| `prazo`                             | `prazo_texto`, `prazo_valor`, `prazo_unidade` | texto até 120 + número (1 a 9999) e `dias`/`horas` juntos, opcionais                                                                                                                                                                               |
| `ativo`, `arquivado`, `arquivadoEm` | `ativo`, `arquivado_em`                       | arquivar = inativo + data (o banco proíbe arquivado ativo); desarquivar volta inativo                                                                                                                                                              |
| `ordem`                             | `ordem`                                       | 0 a 9999; a lista e o bot ordenam por ordem e nome                                                                                                                                                                                                 |
| `versao`, `atualizadoPor`           | `versao`, `updated_by`                        | a versão sobe em toda mudança (trigger, inclusive pela rota antiga)                                                                                                                                                                                |

Teto: **500 itens por empresa** (arquivados contam), conferido no service (409) e garantido no banco
por trigger com trava por tenant. RLS `tenant_isolation` nas duas tabelas; a auditoria é append-only
(o `app_tenant` só lê e insere) e guarda só os NOMES dos campos que mudaram.

### Migração (estratégia)

Evoluir em lugar, sem mover dado: só `ADD COLUMN` com padrão ou nulo. Os itens de antes ficam com
tipo `produto`, moeda `BRL`, composição vazia, sem preço especial, sem prazo, ordem 0 e versão 1, e a
leitura nova (`formatarItemEstruturado`) é o leitor de compatibilidade. Idempotente (`IF NOT EXISTS`,
constraints recriadas, `CREATE OR REPLACE`); verificado reaplicando as duas migrations duas vezes num
banco com itens antigos, sem diferença nas colunas da 0090. O desfazer está em comentário no fim da
`0183` e da `0184` (perde só o que foi preenchido nas colunas novas). Escolhido em vez de tabela nova +
adapter porque mantém um único lugar de verdade e não quebra o orçamento nem o `listarCatalogo`.

### Rotas novas (tela "Catálogo" do Atendimento)

Flag `crm.catalogo`. Leitura: qualquer papel. Escrita, auditoria e importação: DONO e MASTER.

| Método e caminho                                         | O que faz                                                                                                                                                                               |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /crm/catalogo/itens`                                | `busca`, `tipo`, `categoria`, `estado` (`atuais` padrão, `ativos`, `inativos`, `arquivados`, `todos`), `limite` (padrão e máx. 500) → `{ itens, truncado, total, limites, categorias }` |
| `GET /crm/catalogo/itens/:id`                            | um item                                                                                                                                                                                 |
| `POST /crm/catalogo/itens`                               | cria (201); 409 nome, código ou teto                                                                                                                                                    |
| `PUT /crm/catalogo/itens/:id`                            | salva o item inteiro com `versao`; 409 `fields.versao` se alguém salvou antes                                                                                                           |
| `POST /crm/catalogo/itens/:id/arquivar` e `/desarquivar` | arquiva ou volta (inativo)                                                                                                                                                              |
| `GET /crm/catalogo/itens/:id/auditoria`                  | `{ eventos: [{ acao, versao, usuarioId, campos, criadoEm }] }`, até 50                                                                                                                  |
| `POST /crm/catalogo/importacao/previa`                   | `{ texto }` → prévia linha a linha (`criar`, `atualizar`, `erro` com a coluna), `podeImportar`                                                                                          |
| `POST /crm/catalogo/importacao`                          | `{ texto }` → `{ criados, atualizados }`; tudo ou nada                                                                                                                                  |
| `GET /crm/catalogo/exportacao`                           | `{ nomeDoArquivo, conteudo }` (CSV `;` com BOM)                                                                                                                                         |

Importação: CSV com `;` ou `,`, ou tabela colada (TAB); 1ª linha é o cabeçalho (apelidos aceitos,
sem acento); até 500 linhas e 500 000 caracteres. Colunas: `nome; tipo; codigo; categoria;
descricao_curta; descricao; preco; a_partir_de; unidade; preco_especial; especial_inicio;
especial_fim; inclusos; opcionais; nao_inclusos; prazo; prazo_valor; prazo_unidade; ativo; ordem`.
Listas com `|`; opcional como `Suporte (+50,00)`; quantidade como `2x Cabo`. Atualiza pelo código
ou, sem código, pelo nome. O exportado reimporta sem perda (testado no banco). As rotas antigas
`/crm/catalogo` (CAT-01) continuam iguais.

### Consumidores

- **Bot (C3 `listarCatalogo`)**: cada item ganha só os campos estruturados preenchidos (`tipo`,
  `categoria`, `descricaoCurta`, `unidade`, `composicao`, `prazo`); com preço especial vigente,
  `preco` é o especial e `precoCheio`/`especialAte` vão junto. Inativos e arquivados não vêm.
- **Prompt** (`bot/vendas/catalogo.js`): linha compacta `- Kit Pro (R$ 1.200,00): resumo; inclui:
A, B; opcional: C (+R$ 50,00); não inclui: D; prazo: 5 dias úteis`; o item relevante à última
  pergunta do cliente primeiro; teto de 40 itens e 6 000 caracteres (~1 500 tokens), descrição
  cortada em 160. Medição (4 caracteres por token): 10 itens curtos 230 → 230 tokens; 50 itens com
  descrição de 380 caracteres 5 065 → 1 532 (32 itens no prompt); 50 kits com composição e prazo
  5 040 → 1 584 (27 itens). O que fica de fora do prompt continua sendo fonte da trava.
- **Trava (S2-AJ09)** e **precedência (S2-AJ08)**: o item vira frases ("X inclui A.", "X não inclui
  B.", "C é opcional no X, cobrado à parte: R$ 50,00.", "Prazo do X: …") pelos pontos de extensão que
  elas já têm (`montarFontesDaTrava`, entrada de catálogo de `textosDasFontes`); valores autorizados
  incluem o preço normal e o adicional de cada opcional. Regra de preço (VEN-04): idem.
- **Orçamento (S2-D02)**: `buscarItensDoCatalogoPorIds` devolve o preço VIGENTE.
- **Ferramentas do bot (S2-D04)**: `listarItensDoCatalogo(ator, { ids?, ativos? })` na API pública
  do CRM (C3), no formato `ItemEstruturado`.

### Política de preço e mídias (0186, fecha parte das pendências do AJ02)

| Campo (API)     | Coluna            | Regra                                                                                                                                                    |
| --------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `politicaPreco` | `politica_preco`  | `mostrar` (padrão), `apos_diagnostico` ou `ocultar`. Ausente no PUT/POST/CSV = não mexe (criação usa `mostrar`)                                          |
| `midias`        | `midias` (UUID[]) | até 5 ids de arquivos da biblioteca enviável (S2-D01); sem repetir. Ausente = não mexe. Sem FK de array: o bot só envia o que a `enviar_arquivo` oferece |

- **Bot**: `mostrar` = como antes. `apos_diagnostico`: o valor vai ao prompt com a ordem "só informe o
  preço depois de entender o que o cliente precisa" (e continua autorizado na trava). `ocultar`: o
  valor NÃO chega ao bot (`preco: null`, sem `precoCheio` nem adicional dos opcionais), a linha diz
  "passe ao vendedor" e nenhum preço do item é autorizado na trava. O orçamento da equipe segue com o
  preço do item.
- **Mídias**: a linha do item no prompt traz `arquivos para enviar (enviar_arquivo): <ids>` e a
  regra de enviar junto da explicação. Os arquivos anexados a itens ativos entram primeiro na lista
  do bloco "Arquivos que você pode enviar" (a lista é curta), para o id sempre estar entre os
  oferecidos. A importação/exportação CSV não leva as duas colunas; reimportar preserva o que a tela
  configurou.
- A auditoria do item inclui `politicaPreco` e `midias` entre os campos que mudaram.

### Pendências

- Política por **etapa** do funil (só por item foi feita) e variantes (tamanho, cor) como itens filhos:
  cada variante é um item.
- A tela antiga do CRM (Configurações → Catálogo) e o seletor do orçamento seguem nas rotas antigas
  e mostram o preço normal; o orçamento aceita o preço vigente.
