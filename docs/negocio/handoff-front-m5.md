# Handoff para o front: M5 (exportação de dados)

Plano: docs/negocio/plano-sprint-negocio.md (M5). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto (1).md (Marco 5).

## O que mudou

- **Tipos de exportação:** pessoas (já existia), **oportunidades** e **tarefas**. Os três saem em xlsx ou csv, com até 10 mil linhas por arquivo.
- **Permissão por usuário:**
  - o DONO (e o MASTER) sempre exporta;
  - o OPERADOR só exporta se o DONO ligar "pode exportar" para ele;
  - mesmo com a permissão, o OPERADOR exporta **só o que ele já vê**: os pipelines ocultos não saem, os campos ocultos não saem, e as tarefas de pessoas que ele não vê não saem.
- **Registro:** cada exportação fica registrada com quem exportou, quando, o tipo, o formato, o filtro, as colunas e a quantidade de linhas. Os dados exportados não são guardados. O DONO vê o registro da própria conta, e o MASTER vê o de qualquer conta.
- **Depois do cancelamento:** por **30 dias**, só o DONO consegue entrar, e só para exportar. Qualquer outra tela recebe `403 TENANT_CANCELADO`, e o OPERADOR não entra. Passados os 30 dias, ninguém entra.
- **Pacote completo:** o pacote do tenant inteiro (com conversas e arquivos) fica para depois.

## Erros

| Código | Quando | O que a UI faz |
| --- | --- | --- |
| `EXPORTACAO_NAO_PERMITIDA` (403) | Um OPERADOR sem a permissão tentou exportar. | Esconda o botão de exportar com base em `GET /crm/export/permissao`. Se o erro chegar mesmo assim, mostre "Peça ao dono da conta". |
| `VALIDATION_ERROR` (400) | Uma das situações abaixo. | Mostre a mensagem ao usuário. |
| `FEATURE_NOT_ENABLED` (403) | A exportação em CSV, sem a flag `crm.massa`; ou a exportação de tarefas, sem a flag `crm.atividades`. | Use o mesmo tratamento das outras flags. |
| `TENANT_CANCELADO` (403) | O tenant está na janela de 30 dias e a rota não é de exportação. | Veja a seção "Janela depois do cancelamento". |
| `FORBIDDEN` (403) | Um OPERADOR chamou as rotas de permissão ou de registro, que são só do DONO. | Não mostre essas telas para ele. |

O `VALIDATION_ERROR` (400) aparece quando:
- uma coluna pedida está indisponível; ela vem listada em `fields.colunas`;
- o filtro de oportunidades usa um campo que o usuário não vê (`status` ou `situacao` com a etapa oculta; o responsável não é um campo que se oculta, então `responsavelId` sempre vale); a chave vem em `fields`. Monte os filtros só com as colunas de `GET /crm/export/colunas`;
- o filtro passa de 10 mil linhas;
- o filtro é inválido.

## Rotas de exportação

Todas respondem com o **arquivo** (não com JSON), com `Content-Disposition: attachment; filename="<tipo>.<xlsx|csv>"`. Os nomes de arquivo são `leads`, `oportunidades` e `tarefas`.

| Rota | Corpo |
| --- | --- |
| `POST /crm/export` (pessoas, como antes) | `{ colunas?, formato?, filtro? }`: as colunas são chaves de `GET /crm/leads/fields` (sem mudança) |
| `POST /crm/export/oportunidades` | `{ colunas?: string[], formato?: "xlsx" \| "csv", filtro?: { pipelineId?, status?, situacao?: "aberto" \| "ganho" \| "perdido", responsavelId?, criadoDe?, criadoAte? } }` |
| `POST /crm/export/tarefas` | `{ colunas?, formato?, filtro?: { tipo?, situacao?: "pendente" \| "concluida", autorId?, agendadaDe?, agendadaAte? } }` |

- O padrão de `formato` é `xlsx`.
- Sem `colunas`, saem todas as que o usuário vê, na ordem padrão.
- O filtro de oportunidades aceita a chave de etapa em `status`; essa chave vem de `GET /crm/configuracoes/pipelines`.
- As datas são instantes ISO.
- Um campo desconhecido no filtro dá 400.
- Arquivadas e lixeira nunca saem, nem a oportunidade, nem a pessoa.

### Colunas (`GET /crm/export/colunas?tipo=oportunidades|tarefas`)

A rota devolve `[{ chave, label }]`, só com as colunas que **este usuário** pode exportar. Monte a escolha de colunas a partir dela.

| Oportunidades (`chave` → rótulo) | Tarefas (`chave` → rótulo) |
| --- | --- |
| `titulo` → Título | `tipo` → Tipo |
| `pessoaNome` → Pessoa | `titulo` → Título |
| `pessoaEmail` → E-mail | `notas` → Notas |
| `pessoaTelefone` → Telefone | `pessoaNome` → Pessoa |
| `pipeline` → Pipeline | `agendadaPara` → Agendada para |
| `etapa` → Etapa | `concluidaEm` → Concluída em |
| `situacao` → Situação (Aberta, Ganha, Perdida) | `autor` → Autor |
| `valor` → Valor | `criadaEm` → Criada em |
| `previsaoFechamento` → Previsão de fechamento | |
| `responsavel` → Responsável | |
| `motivoPerda` → Motivo da perda | |
| `criadaEm`, `ganhaEm`, `perdidaEm` | |

- Uma coluna ligada a um campo desligado na conta não aparece, nem para o DONO. Por exemplo, a previsão de fechamento e o motivo da perda, enquanto não forem ativados.
- `ganhaEm` depende de dois campos, a etapa e a data de conversão: se um deles estiver oculto, a coluna não aparece.
- A oportunidade ainda não tem campos personalizados. Quando tiver, eles entram nesta lista.

## Permissão (tela do DONO)

| Rota | Resposta |
| --- | --- |
| `GET /crm/export/permissao` (qualquer papel) | `{ podeExportar: boolean }`: use para mostrar ou esconder o botão de exportar |
| `GET /crm/export/permissoes` (DONO) | `[{ usuarioId, nome, email, podeExportar, concedidoEm, concedidoPor }]`: os OPERADORES ativos |
| `PUT /crm/export/permissoes/:usuarioId` (DONO), com `{ "podeExportar": true \| false }` | o item atualizado, ou 404 se o usuário não for OPERADOR ativo da conta |

- A mudança vale na hora.
- Revogar funciona mesmo para um OPERADOR que foi desativado; conceder, não (404).
- A sessão de suporte (impersonação) não consegue mudar a permissão.

## Registro (DONO)

`GET /crm/exportacoes?pagina=1&tamanho=100` devolve `{ itens: [{ id, usuarioId, usuarioNome, tipo: "pessoas" | "oportunidades" | "tarefas", formato, filtro, colunas, quantidade, criadoEm }], total, pagina, tamanho }`.

O MASTER usa a rota `GET /admin/tenants/:id/exportacoes`, que tem a mesma resposta.

No `filtro` registrado, o texto digitado na busca e os valores dos filtros de campo de pessoas aparecem como `"[omitido]"`: o registro guarda a forma do filtro, não os dados.

## Janela depois do cancelamento

- No login e no refresh, o token de um DONO de conta cancelada há menos de 30 dias sai com uma marca. Com ela, o `GET /auth/me` traz `user.janelaExportacao: { ate: "ISO" }`.
- Quando `janelaExportacao` vier preenchido, mostre **só** a tela de exportação, com o aviso: "Sua conta foi cancelada. Você pode baixar seus dados até {ate}."
- Nesse modo, só estas rotas funcionam; o resto responde `403 TENANT_CANCELADO`:
  - `GET /auth/me` e `POST /auth/logout`;
  - as três exportações, `GET /crm/export/colunas`, `GET /crm/export/permissao` e `GET /crm/exportacoes`;
  - as listas do filtro: `GET /crm/configuracoes/pipelines`, `GET /crm/leads/fields`, `GET /crm/atividades/tipos` e `GET /crm/usuarios`.
- O aceite de termos não é pedido nesse modo.
- O tempo real (sockets do inbox e do Kanban) recusa esse token com `TENANT_CANCELADO`: não abra socket nesse modo.
- Passado o `ate`, o mesmo token passa a receber `403 TENANT_CANCELADO` em todas as rotas. Leve o usuário ao login.
- Um OPERADOR de conta cancelada recebe `403 TENANT_CANCELADO` já no login, e o mesmo vale para o DONO depois dos 30 dias.
