# Handoff para o front: M7.1 (financeiro: o núcleo)

Plano: docs/negocio/plano-sprint-negocio.md (M7). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto (1).md (Marco 7).

## O que mudou

- **Módulo novo `financeiro`:** é contratável, como o CRM e o atendimento. Aparece em `modulosContratados` no `/auth/me`. Sem ele, qualquer rota `/financeiro/*` responde `403 MODULE_NOT_ENABLED`.
- **Exige o CRM:** no painel do MASTER, contratar o financeiro sem o CRM dá `400` (`fields.modulosContratados`), e desligar o CRM com o financeiro ativo dá `409`. Mostre a mensagem que vier.
- **Só o DONO:** o OPERADOR recebe `403 FORBIDDEN` em todas as rotas. Esconda o menu "Financeiro" quando o papel não for DONO.
- **Dinheiro sempre em centavos inteiros:** todo campo de valor termina em `Centavos` (ex.: `valorCentavos: 12990` é R$ 129,90). Converta na tela, nos dois sentidos. Valor com vírgula ou como texto dá `400`.
- **Datas de negócio** (vencimento, data da baixa, data da transferência) são `AAAA-MM-DD`, o dia civil no fuso do tenant. Instantes (`criadoEm`, `excluidoEm`, `estornadaEm`) são ISO com hora.

## Datas

Toda data (vencimento, data da baixa, término da recorrência, período do fluxo) é `YYYY-MM-DD` e precisa estar entre **2000-01-01 e 2100-12-31**. Fora disso dá 400 com "Use uma data entre 2000 e 2100". As listas vêm ordenadas por vencimento e, no empate, por `id`, então a paginação é estável.

## Erros

| Código | Quando | O que a UI faz |
| --- | --- | --- |
| `VALIDATION_ERROR` (400) | Campo inválido. O campo vem em `fields`. Casos de negócio estão na lista abaixo. | Mostre a mensagem junto do campo. |
| `RESOURCE_CONFLICT` (409) | Nome repetido (categoria, conta); lançamento com baixa (editar valor ou vencimento, excluir); lançamento na lixeira; já quitado; já estornado; chave de pedido já usada com outro conteúdo (outro lançamento, outro valor, outra conta ou outra data). | Mostre a mensagem. Em "tem baixa", ofereça ir às baixas para estornar. |
| `RESOURCE_NOT_FOUND` (404) | Id inexistente ou de outro tenant. | Volte para a lista. |
| `FORBIDDEN` (403) | Quem chamou não é DONO. | Não mostre o financeiro. |
| `EXTERNAL_SERVICE_UNAVAILABLE` (503) | O armazenamento não guardou o comprovante. | "Tente de novo." |

O `400` de negócio aparece quando:
- a categoria está arquivada, não existe, ou é do tipo errado (receita só em "a receber"; despesa só em "a pagar");
- a pessoa não existe no CRM (`fields.pessoaId`);
- a conta está arquivada ou não existe (`fields.contaId`);
- a data da baixa ou da transferência é futura (`fields.data`);
- o valor da baixa passa do saldo em aberto (`fields.valorCentavos`): o excedente tem de ir em juros/multa;
- há desconto, mas valor + desconto não fecha exatamente o saldo (`fields.descontoCentavos`);
- o fluxo tem `ate` antes de `de`, ou período acima de 731 dias.

## Opções fixas (`GET /financeiro/opcoes`)

```json
{
  "naturezas": ["receber", "pagar"],
  "tiposDeCategoria": ["receita", "despesa"],
  "formasDePagamento": ["pix", "boleto", "transferencia", "cartao_credito", "cartao_debito", "dinheiro", "outro"],
  "frequencias": ["semanal", "quinzenal", "mensal", "anual"],
  "agrupamentos": ["dia", "semana", "mes"]
}
```

Os rótulos em português ficam com o front: "A receber", "A pagar", "Cartão de crédito" e assim por diante.

## Categorias

- `GET /financeiro/categorias?incluirArquivadas=true|false` → `[{ id, tipo, nome, padrao, arquivada }]`. Por padrão vêm só as ativas.
- `POST /financeiro/categorias` `{ tipo, nome }` → 201. Nome repetido no mesmo tipo dá 409 (sem diferença de maiúsculas nem espaços).
- `PATCH /financeiro/categorias/:id` `{ nome?, arquivada? }`. Arquivar tira a categoria das listas de escolha; os lançamentos antigos continuam com ela. Desarquivar é `arquivada: false`.
- O tenant nasce com 12 categorias padrão (`padrao: true`), que também podem ser renomeadas e arquivadas.

## Contas

- `GET /financeiro/contas` → `[{ id, nome, saldoInicialCentavos, saldoAtualCentavos, arquivada }]`. O saldo atual soma o saldo inicial, as baixas (valor + juros; "a receber" soma, "a pagar" subtrai) e as transferências. Tudo o que foi estornado fica fora.
- `POST /financeiro/contas` `{ nome, saldoInicialCentavos? }` → 201 com a conta. O saldo inicial pode ser negativo.
- `PATCH /financeiro/contas/:id` `{ nome?, saldoInicialCentavos?, arquivada? }`. Conta arquivada não recebe baixa nem transferência nova.

## Lançamentos

### Criar: `POST /financeiro/lancamentos` → 201 com uma **lista**

```json
{
  "natureza": "receber",
  "descricao": "Consulta",
  "valorCentavos": 30000,
  "vencimento": "2027-01-31",
  "categoriaId": "uuid | null",
  "pessoaId": "uuid | null",
  "contraparte": "texto livre | null",
  "observacao": "texto | null",
  "repeticao": { "tipo": "parcelamento", "parcelas": 3, "frequencia": "mensal" }
}
```

- **Avulso:** sem `repeticao`. Volta uma lista com 1 item.
- **Parcelamento:** `{ tipo: "parcelamento", parcelas: 2..120, frequencia }`. O `valorCentavos` é o **total**, e a sobra de centavos vai na primeira parcela (10.000 em 3x fica 3.334 + 3.333 + 3.333). Volta uma parcela por item.
- **Recorrência:** `{ tipo: "recorrencia", frequencia, termino?: "AAAA-MM-DD" }`. O `valorCentavos` é o valor de **cada** ocorrência. O back cria as próximas 12, e um job cria as seguintes. Sem `termino`, a recorrência não acaba.
- Na frequência mensal ou anual, o mês mais curto cai no último dia (31/01 → 28/02 → 31/03).
- O campo de pessoa é uma busca de pessoas do CRM: use a busca que o CRM já tem. `contraparte` é o texto livre para quem não é pessoa do CRM.

### O lançamento na resposta

```json
{
  "id": "…", "natureza": "receber", "descricao": "…", "valorCentavos": 30000,
  "vencimento": "2027-01-31", "categoria": { "id": "…", "nome": "Venda de serviço" },
  "pessoa": { "id": "…", "titulo": "Maria Souza" },
  "contraparte": null, "observacao": null,
  "serie": { "id": "…", "tipo": "parcelamento", "frequencia": "mensal", "ordem": 1, "totalParcelas": 3 },
  "abatidoCentavos": 0, "saldoCentavos": 30000,
  "status": "aberto", "atrasado": false,
  "excluidoEm": null, "criadoEm": "…"
}
```

- `status` pode ser `aberto` (nada baixado), `parcial` ou `quitado`. `atrasado` é `true` quando ainda há saldo e o vencimento já passou (no fuso do tenant). Mostre "Atrasado" como selo.
- `serie` é `null` no lançamento avulso. Na recorrência, `totalParcelas` é `null`. Mostre "Parcela 2/3", ou "Recorrente (mensal)".
- `pessoa.titulo` vem `null` quando a pessoa não está mais visível (anonimizada, ou na lixeira do CRM): mostre "Pessoa indisponível".
- `abatidoCentavos` é o que as baixas ativas já abateram (valor + desconto).

### Listar: `GET /financeiro/lancamentos`

Filtros na query, todos opcionais:
- `natureza`;
- `status`: `aberto`, `parcial`, `quitado` ou `atrasado`;
- `vencimentoDe` e `vencimentoAte`;
- `categoriaId` e `pessoaId`;
- `busca`: procura na descrição e na contraparte;
- `lixeira=true`: só os excluídos, do mais recente para o mais antigo;
- `page` e `perPage` (até 100).

A resposta é `{ itens, total, page, perPage }`. Fora da lixeira, a ordem é pelo vencimento.

### Detalhar: `GET /financeiro/lancamentos/:id`

Volta o lançamento mais `baixas: [...]` (as ativas e as estornadas), como em "Baixa" abaixo. O lançamento na lixeira também abre, com `excluidoEm` preenchido.

### Editar: `PATCH /financeiro/lancamentos/:id` → `{ atualizados, lancamento }`

```json
{ "escopo": "esta | proximas", "descricao": "…", "categoriaId": null, "pessoaId": "…", "contraparte": "…", "observacao": "…", "valorCentavos": 5000, "vencimento": "2027-02-15" }
```

- Mande só o que mudou. `null` apaga a categoria, a pessoa, a contraparte ou a observação.
- **Com baixa ativa**, só descrição, categoria, pessoa, contraparte e observação mudam. Mandar `valorCentavos` ou `vencimento` dá **409**: estorne as baixas antes.
- **Série:** quando o lançamento tem `serie`, pergunte "Só esta" ou "Esta e as próximas" (`escopo`, padrão `esta`). Em "esta e as próximas", as ocorrências seguintes **sem baixa** mudam junto, e as que têm baixa ficam como estão. Se o vencimento mudar, as seguintes andam junto, no mesmo ritmo da frequência. Na recorrência, as próximas que o job criar já saem com a mudança. `atualizados` diz quantas ocorrências mudaram.

### Excluir, lixeira e restaurar

- `DELETE /financeiro/lancamentos/:id?escopo=esta|proximas` → `{ excluidos }`. Só exclui sem baixa ativa (senão, 409). Vai para a lixeira.
- Em "esta e as próximas", vão as seguintes sem baixa. Na recorrência, a série é encerrada e o job não cria mais nenhuma.
- `POST /financeiro/lancamentos/:id/restaurar` → o lançamento. A lixeira é apagada de vez depois de **30 dias**: avise isso na tela da lixeira.

## Baixa

`POST /financeiro/lancamentos/:id/baixas`:

```json
{
  "chave": "uuid gerado pelo front",
  "contaId": "uuid",
  "forma": "pix",
  "valorCentavos": 4000,
  "jurosCentavos": 0,
  "descontoCentavos": 0,
  "data": "AAAA-MM-DD"
}
```

- **`chave` (obrigatória):** gere um UUID quando o formulário de baixa abrir e reenvie o mesmo em cada tentativa (clique duplo, rede caindo). A primeira resposta é **201**. A mesma chave de novo responde **200** com a mesma baixa e não grava outra. A mesma chave com outro conteúdo (outro valor, outra conta, outra data) dá **409**: gere uma chave nova quando o usuário mudar o formulário. Sem `data` no pedido, o reenvio vale mesmo depois da meia-noite.
- **`data`** é opcional; sem ela, vale hoje no fuso do tenant. Pode ser uma data passada, nunca futura.
- **Valor** abate o saldo. **Juros/multa** é o que se pagou a mais e não abate o saldo. **Desconto** abate sem dinheiro entrar e só vale quitando: valor + desconto tem de ser igual ao saldo em aberto. Dica de UI: um botão "Quitar com desconto" que preenche o desconto como saldo − valor.
- Baixa parcial: mande um valor menor que o saldo. O status fica `parcial`.
- Resposta (também o item de `baixas` no detalhe): `{ id, lancamentoId, contaId, forma, valorCentavos, jurosCentavos, descontoCentavos, data, temComprovante, estornadaEm, estornadaPor, motivoEstorno, criadoPor, criadoEm }`.

### Estorno: `POST /financeiro/baixas/:id/estornar` `{ motivo }`

O motivo é obrigatório, até 500 caracteres. A baixa fica no histórico, marcada como estornada, e o saldo do lançamento e da conta volta. Estornar de novo dá 409. Mostre a baixa estornada riscada, com o motivo e quem estornou.

### Comprovante (um por baixa)

- `PUT /financeiro/baixas/:id/comprovante`, multipart com o campo `arquivo`. Aceita PDF, JPEG, PNG ou WebP, até 16 MB. A resposta é `{ arquivoId }`. Mandar outro **troca** o anterior, que é apagado. Baixa estornada não recebe comprovante (409).
- `GET /financeiro/baixas/:id/comprovante` → `{ url, expiraEm }`. A URL vale **5 minutos**: peça na hora de abrir, não guarde. Sem comprovante, 404. Use `temComprovante` da baixa para mostrar o ícone.

## Transferência entre contas

- `POST /financeiro/transferencias` `{ chave, contaOrigemId, contaDestinoId, valorCentavos, data?, descricao? }`. Responde 201, ou 200 com a mesma chave (idempotente, como a baixa; a mesma chave com outro conteúdo dá 409). As duas contas têm de estar ativas e ser diferentes. Data futura dá 400.
- `GET /financeiro/transferencias?contaId=&de=&ate=&page=&perPage=` → `{ itens, total, page, perPage }`. Cada item: `{ id, contaOrigemId, contaDestinoId, valorCentavos, data, descricao, estornadaEm, estornadaPor, motivoEstorno, criadoPor, criadoEm }`.
- `POST /financeiro/transferencias/:id/estornar` `{ motivo }`.
- A transferência não é receita nem despesa: no fluxo geral, ela não aparece.

## Fluxo de caixa: `GET /financeiro/fluxo?de=&ate=&agrupar=dia|semana|mes&contaId=`

- Sem `de` e `ate`, o período é o mês atual no fuso do tenant. Só com `de`, vai até o fim do mês de `de`. O período máximo é de 731 dias. `agrupar` é `dia` por padrão, e a semana começa na segunda.
- Resposta:

```json
{
  "de": "2026-11-01", "ate": "2027-01-31", "agrupar": "mes", "contaId": null,
  "saldoInicialCentavos": 10000,
  "periodos": [
    {
      "inicio": "2026-11-01", "fim": "2026-11-30",
      "realizado": { "entradasCentavos": 5000, "saidasCentavos": 0, "transferenciasEntradaCentavos": 0, "transferenciasSaidaCentavos": 0 },
      "previsto": { "entradasCentavos": 0, "saidasCentavos": 2000 },
      "saldoRealizadoCentavos": 15000,
      "saldoProjetadoCentavos": 13000
    }
  ]
}
```

- **Realizado:** as baixas ativas, pela data da baixa. Entradas e saídas contam valor + juros.
- **Previsto:** o saldo em aberto dos lançamentos, pelo vencimento. Os atrasados entram no período em que venceram.
- **`saldoInicialCentavos`:** os saldos iniciais das contas mais tudo o que foi realizado antes de `de`.
- **`saldoRealizadoCentavos`:** o saldo acumulado só com o que aconteceu. **`saldoProjetadoCentavos`:** o acumulado somando também o previsto.
- **Com `contaId`:** só aquela conta. As transferências de entrada e de saída aparecem, e `previsto` vem `null`, porque lançamento em aberto ainda não tem conta. Nesse caso esconda a linha de previsto.
- Sugestão de tela: barras de entradas e saídas por período e duas linhas, uma para o saldo realizado e outra para o projetado.

## O que fica para os próximos sub-marcos

- **M7.2:** a conciliação por extrato (OFX e CSV).
- **M7.3:** a Matiz como tenant do próprio financeiro.
- **M7.4:** as regras de comissão.
