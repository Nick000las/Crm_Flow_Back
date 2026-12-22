# Handoff para o front: M7.1 (financeiro: o núcleo)

Plano: docs/negocio/plano-sprint-negocio.md (M7). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto (1).md (Marco 7).

## O que mudou

- **Módulo novo `financeiro`:** é contratável, como o CRM e o atendimento. Aparece em `modulosContratados` no `/auth/me`. Sem ele, qualquer rota `/financeiro/*` responde `403 MODULE_NOT_ENABLED`.
- **Exige o CRM:** no painel do MASTER, contratar o financeiro sem o CRM dá `400` (`fields.modulosContratados`), e desligar o CRM com o financeiro ativo dá `409`. Mostre a mensagem que vier.
- **Só o DONO:** o OPERADOR recebe `403 FORBIDDEN` em todas as rotas. Esconda o menu "Financeiro" quando o papel não for DONO.
- **Dinheiro sempre em centavos inteiros:** todo campo de valor termina em `Centavos` (ex.: `valorCentavos: 12990` é R$ 129,90). Converta na tela, nos dois sentidos. Valor com vírgula ou como texto dá `400`.
- **Datas de negócio** (vencimento, data da baixa, data da transferência) são `AAAA-MM-DD`, o dia civil no fuso do tenant. Instantes (`criadoEm`, `excluidoEm`, `estornadaEm`) são ISO com hora.

## Atualização de 20/12 (M7.1b): decisões do dono

- **A categoria passa a ser obrigatória.**
  - `categoriaId` é obrigatório ao criar. Na edição, não aceita mais `null` (dá 400).
  - Cada categoria da lista ganha `exigeDetalhe`. É `true` nas categorias "Outro" ("Outras receitas" e "Outras despesas"). Escolher uma delas exige o texto livre `categoriaDetalhe` (até 120 caracteres): sem o texto, dá 400 em `categoriaDetalhe`. Nas outras categorias, mandar o texto também dá 400.
  - Mostre o campo de texto só quando a categoria escolhida tiver `exigeDetalhe: true`.
  - Na edição, trocar para uma categoria comum apaga o texto. Voltar para "Outro" exige o texto de novo. Mandar só o `categoriaDetalhe` troca o texto da categoria "Outro" atual.
  - Reenviar a mesma categoria sem texto não muda nada. Em "esta e as próximas", o texto novo só vai para as ocorrências que estão no "Outro"; as que estão noutra categoria ficam como estão.
  - As categorias "Outro" não podem ser arquivadas (409). Esconda o botão de arquivar quando `exigeDetalhe: true`.
  - O lançamento na resposta traz `categoria` (nunca `null`) e `categoriaDetalhe` (texto ou `null`). Mostre "Outras receitas: <texto>".
  - Lançamentos antigos sem categoria foram para o "Outro" da natureza, com o texto "Sem categoria".
- **Recorrência:** o primeiro vencimento pode ser no máximo 1 mês antes de hoje (no fuso do tenant). Antes disso, dá 400 em `vencimento`. O mesmo vale ao mover o vencimento de "esta e as próximas" numa recorrência. Avulso e parcelado continuam aceitando qualquer data passada. No formulário de recorrência, limite o seletor de data.
- **Atrasados:** o `GET /financeiro/fluxo` ganha `atrasados: { receber: { centavos, quantidade }, pagar: { centavos, quantidade } }`. É o que está em atraso hoje, fora dos períodos do gráfico, e vem `null` com `contaId`. Mostre como um cartão de alerta ao lado do gráfico, com um link para a aba de atrasados. A aba usa `GET /financeiro/lancamentos?status=atrasado` (e `natureza=` para separar a receber e a pagar).
- **Sessão de suporte:** o financeiro agora é pedido e concedido à parte. Sem a concessão, a sessão de suporte recebe `403 IMPERSONACAO_MODULO_NEGADO` em toda rota `/financeiro/*`. Com ela, só lê: escrita dá `403 IMPERSONACAO_SOMENTE_LEITURA`, mesmo no modo ação. Detalhes no handoff do M4 (seção de 20/12).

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

- `GET /financeiro/categorias?incluirArquivadas=true|false` → `[{ id, tipo, nome, padrao, exigeDetalhe, arquivada }]`. Por padrão vêm só as ativas.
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
  "categoriaId": "uuid (obrigatório)",
  "categoriaDetalhe": "texto, só na categoria Outro (exigeDetalhe)",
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
{ "escopo": "esta | proximas", "descricao": "…", "categoriaId": "…", "categoriaDetalhe": "…", "pessoaId": "…", "contraparte": "…", "observacao": "…", "valorCentavos": 5000, "vencimento": "2027-02-15" }
```

- Mande só o que mudou. `null` apaga a pessoa, a contraparte ou a observação. A categoria não pode ficar vazia (veja a atualização de 20/12).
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

## M7.2: conciliação do extrato (21/12/2026)

O DONO importa o extrato do banco (OFX ou CSV) de uma conta; cada movimento vira uma **linha pendente**, com sugestões de par. **Nada é conciliado sozinho:** o usuário confirma cada par. Só o DONO (OPERADOR recebe 403). Na sessão de suporte, vale a regra do financeiro: só leitura, e só com a concessão do DONO.

### Importar

`POST /financeiro/extratos?contaId=<uuid>`, `multipart/form-data` com o arquivo no campo `arquivo`. A conta vai **na query**, porque o corpo é o arquivo. A conta tem de estar ativa.

- Resposta 201: `{ "formato": "ofx" | "csv", "importadas": 12, "jaImportadas": 3, "descartadas": 0 }`.
- **Reenviar o mesmo arquivo, ou um período que se sobrepõe, não duplica:** o que já foi importado volta em `jaImportadas`. A chave é do movimento (o `FITID` do OFX, ou data + valor + descrição no CSV), por conta. Mostre "12 novas, 3 já importadas".
- `descartadas`: movimentos de valor zero.
- O formato é reconhecido pelo conteúdo. Até 5000 movimentos por arquivo.
- **OFX:** SGML ou XML, data, valor com sinal, descrição (`NAME` e `MEMO`) e `FITID`.
- **CSV:** o cabeçalho na primeira linha, com uma coluna de **data**, uma de **descrição** (aceita também histórico, memo, description) e uma de **valor** (amount), em qualquer ordem. Separador `;`, `,` ou tabulação; datas `dd/mm/aaaa` ou `aaaa-mm-dd`; valores como `1.234,56`, `-89,90` ou `1500.50`. **Valor negativo é saída.** Mostre esse layout na tela de importação.
- Erros 400 (campo `arquivo`, ou `contaId`): arquivo vazio, sem movimentos, sem as colunas, linha com data ou valor ilegível (a mensagem diz a linha), mais de 5000 movimentos, conta inexistente ou arquivada. A mensagem já vem pronta para mostrar.

### Listar as linhas

`GET /financeiro/extratos/linhas?contaId=&situacao=pendente|conciliada|ignorada|todas&page=&perPage=` (`situacao` padrão: `pendente`; ordenado por data).

```json
{
  "itens": [
    {
      "id": "…", "contaId": "…", "data": "2026-12-08", "descricao": "PIX RECEBIDO ACME",
      "valorCentavos": 25000, "situacao": "pendente", "baixaId": null,
      "arquivoNome": "extrato.ofx", "ignoradaEm": null, "criadoEm": "…",
      "sugestoes": {
        "lancamentos": [
          { "id": "…", "descricao": "Serviço ACME", "natureza": "receber",
            "vencimento": "2026-12-08", "saldoCentavos": 25000 }
        ],
        "baixas": [
          { "id": "…", "lancamentoId": "…", "descricao": "Serviço ACME",
            "data": "2026-12-08", "valorCentavos": 25000 }
        ]
      }
    }
  ],
  "total": 1, "page": 1, "perPage": 50,
  "resumo": { "pendentes": 1, "conciliadas": 0, "ignoradas": 0 }
}
```

- **`valorCentavos` tem sinal:** positivo é entrada (concilia com lançamento a **receber**), negativo é saída (a **pagar**).
- **`sugestoes`** vem só nas linhas pendentes, com até 3 de cada tipo, a mais próxima da data primeiro. A regra, decidida pelo dono: **valor exato** e data a **±3 dias**.
  - `lancamentos`: lançamentos em aberto (fora da lixeira) da mesma natureza, cujo **saldo em aberto** é igual ao valor da linha, e o vencimento está a até 3 dias da data da linha. Escolher um cria a baixa.
  - `baixas`: baixas que o usuário **já lançou à mão**, da mesma conta e do mesmo valor, com a data a até 3 dias, ainda sem linha. Escolher uma só liga, sem criar outra baixa.
  - Sem sugestão, as duas listas vêm vazias: deixe o usuário buscar o lançamento na tela de lançamentos e escolher, ou ignorar a linha.
- **`resumo`** conta as três situações da conta filtrada (ignora o filtro de `situacao`): use nas abas "Pendentes (n)", "Conciliadas", "Ignoradas".
- `situacao`: `pendente`, `conciliada` ou `ignorada`. Uma baixa estornada **devolve a linha às pendentes** sozinha.

### Conciliar

`POST /financeiro/extratos/linhas/:id/conciliar`, com **um** destes corpos:

```json
{ "lancamentoId": "…", "forma": "pix" }
{ "baixaId": "…" }
```

- **Com `lancamentoId`:** o sistema cria a baixa com o **valor, a data e a conta da linha** (sem juros nem desconto). `forma` é obrigatória (lista fixa de formas de pagamento): o extrato não diz a forma, então peça ao usuário (sugestão: pré-selecione a forma mais comum do tenant, mas deixe confirmar).
- **Com `baixaId`:** liga a linha a uma baixa existente.
- Resposta 200: `{ "linha": {…, "situacao": "conciliada", "baixaId": "…"}, "baixa": {…} }`. Repetir o mesmo pedido devolve a mesma baixa.
- Erros: 404 (linha, lançamento ou baixa que não existe); 409 `linha já conciliada`, `linha ignorada` (reabra antes), `lançamento na lixeira`, `lançamento já quitado`, `baixa já conciliada com outra linha`, `a linha mudou enquanto era conciliada` (recarregue a lista); 400 `natureza` (entrada com lançamento a pagar, ou o contrário), valor da linha **acima do saldo em aberto** (o excedente é juros: nesse caso baixe pela tela do lançamento e depois ligue a baixa), baixa estornada, de outra conta ou de valor diferente, forma ausente, data da linha no futuro, pedido com os dois ids ou nenhum.

### Desfazer, ignorar, reabrir

Todos `POST /financeiro/extratos/linhas/:id/<ação>`, sem corpo, devolvem `{ "linha": {…} }`:

| Ação | O que faz | 409 quando |
| --- | --- | --- |
| `desconciliar` | A linha volta às pendentes. **A baixa continua valendo:** para desfazê-la, estorne a baixa (e a linha já volta sozinha). Avise isso na confirmação. | a linha não está conciliada |
| `ignorar` | Tira a linha das pendentes (tarifa que você já lançou de outro jeito, movimento que não é do negócio). | a linha já está conciliada ou ignorada |
| `reabrir` | Devolve uma linha ignorada às pendentes. | a linha não está ignorada |

### Sugestão de tela

- Aba "Conciliação" em cada conta: botão "Importar extrato" (escolher o arquivo; mostrar o resumo do 201), abas por situação com o `resumo`, e a lista de pendentes.
- Cada linha pendente mostra data, descrição e valor (verde entrada, vermelho saída) e as sugestões como botões "Conciliar com <descrição> (venc. dd/mm)". Ao escolher um lançamento, abra a escolha da forma de pagamento e confirme. Ações secundárias: "Ignorar" e "Escolher outro lançamento".
- Depois de conciliar, atualize a linha e o `resumo`; recarregue a lista se vier "a linha mudou".

## M7.3: o pagamento dos clientes cai no financeiro da Matiz (21/12/2026)

**Quase nada muda na tela.** Quando o MASTER lança o pagamento manual de um cliente (`POST /admin/tenants/:id/pagamentos`, M1), o sistema lança sozinho, no tenant da plataforma (`plataforma-interna`), um lançamento **a receber já quitado**. A resposta da rota do MASTER **não muda**.

- **Pré-requisito (operação, não é tela):** o tenant da plataforma precisa ter os módulos **CRM e Financeiro** contratados (o financeiro exige o CRM). Sem o financeiro, o pagamento é registrado normalmente e nada é lançado; basta contratar e o job (de hora em hora) importa tudo o que faltou, inclusive o histórico.
- **O que o DONO da plataforma vê** no financeiro (as telas do M7.1, sem rota nova):
  - o lançamento: natureza `receber`, descrição `Assinatura — <nome do cliente>`, `contraparte` com o nome do cliente, vencimento e valor do pagamento, categoria **Venda de serviço**, `status: quitado`;
  - uma baixa do valor inteiro, na data do pagamento, na conta **Recebimentos de clientes**. A forma vem do pagamento (`cartao` vira `cartao_credito`, porque o pagamento manual não separa crédito de débito);
  - a conta é criada sozinha na primeira vez. O DONO pode **renomeá-la**: o sistema a acha pela chave, não pelo nome. Se já existia uma conta com esse nome, ela é adotada.
- **Pode editar?** Como qualquer lançamento com baixa: só os dados descritivos (categoria, observação…); valor e vencimento exigem estornar a baixa. Se o DONO excluir o lançamento, ele vai para a lixeira por 30 dias e **não volta sozinho**; depois da purga, o job o recria. Corrigir um pagamento errado hoje é fazer o ajuste no financeiro (não existe rota para editar ou apagar o pagamento do MASTER).
- **Nada a mostrar de novo no painel do MASTER**, a não ser, se quiser, um aviso "lançado no financeiro" (a API não devolve esse estado).

## M7.4: comissão e repasse (21/12/2026)

**Em uma frase:** a conta a receber diz quem recebe comissão; quando o cliente paga, o sistema cria sozinho uma conta a pagar para cada pessoa, pela regra que o DONO confirmou.

**Onde fica:** dentro do Financeiro, numa aba **Comissões** (regras, comissões geradas e cadastros). Não crie uma página geral de regras. Só o DONO usa: para OPERADOR, tudo aqui responde 403.

### Cadastros

| Rota | Corpo ou filtro | Resposta |
| --- | --- | --- |
| `GET /financeiro/profissionais` | `?incluirArquivados=true` | `[{ id, nome, usuarioId, especialidade: { id, nome } \| null, arquivado }]` |
| `POST /financeiro/profissionais` | `{ nome, usuarioId?, especialidadeId? }` | 201 |
| `PATCH /financeiro/profissionais/:id` | os mesmos campos, mais `arquivado`; `null` apaga o vínculo | 200 |
| `GET /financeiro/classificacoes` | `?tipo=especialidade\|convenio&incluirArquivadas=true` | `[{ id, tipo, nome, arquivada }]` |
| `POST /financeiro/classificacoes` | `{ tipo, nome }` | 201 |
| `PATCH /financeiro/classificacoes/:id` | `{ nome?, arquivada? }` | 200 |

- "Profissional" é qualquer pessoa que recebe comissão: com login (`usuarioId`) ou sem (dentista, parceiro). Um usuário só pode estar em um profissional.
- Nome ou usuário repetido: 409. Nada é apagado, só arquivado.

### Marcar quem recebe, na conta a receber

`POST` e `PATCH /financeiro/lancamentos` aceitam `comissao` (só com `natureza: "receber"`; em conta a pagar é 400):

```json
{
  "comissao": {
    "profissionais": [{ "id": "…", "parte": 60 }, { "id": "…", "parte": 40 }],
    "custoCentavos": 20000,
    "convenioId": null
  }
}
```

- Com uma pessoa, `parte` é opcional (vale 100). Com mais de uma, é obrigatória em todas e tem de somar 100 (até 2 casas). Até 20 pessoas.
- `custoCentavos` é o custo a abater (laboratório, material). Só conta se a regra pedir.
- **Parcelado:** ao criar, informe o custo da **venda inteira**; o sistema divide entre as parcelas. **Ao editar** uma parcela (ou "esta e as próximas"), o custo é o **de cada parcela**, como o valor.
- `comissao: null` no `PATCH` tira a comissão; não mandar o campo não muda nada. O `PATCH` troca o objeto inteiro.
- Com baixa ativa, mudar a comissão é 409, como já é com valor e vencimento.
- Na resposta do lançamento: `comissao: { profissionais: [{ id, nome, parte }], custoCentavos, convenio: { id, nome } | null } | null`.

### Quando o cliente paga

`POST /financeiro/lancamentos/:id/baixas` devolve a mais:

- `comissoes`: as comissões geradas (formato abaixo). Pode trazer um **excedente** (`excedente: true`, `pendente`): mostre o aviso na hora (ver "Excedente");
- `semRegra: [{ id, nome }]`: pessoas marcadas que nenhuma regra ativa alcança. **Mostre um aviso** ("Bia não tem regra de comissão: nada foi gerado para ela"). Criar a regra depois não gera a comissão desta baixa. Quando a mesma `chave` é repetida, `semRegra` vem vazio: mostre o aviso da primeira resposta.

Na conciliação (`POST …/linhas/:id/conciliar` com `lancamentoId`), os mesmos dois campos vêm em `baixa`. Mostre o mesmo aviso.

A comissão é uma **conta a pagar comum**, na categoria Comissões, com o nome da pessoa em `contraparte`: aparece na lista e no fluxo de caixa, e é paga com baixa normal. `GET /financeiro/lancamentos/:id` da conta a receber traz `comissoes`.

### Comissões geradas

`GET /financeiro/comissoes?estado=&profissionalId=&page=&perPage=` → `{ itens, total, page, perPage }`. Cada item:

```json
{
  "id": "…", "estado": "gerada", "excedente": false, "valorCentavos": 24000,
  "profissional": { "id": "…", "nome": "Ana" },
  "regra": { "id": "…", "nome": "Comissão — Ana", "versao": 2 },
  "baixaId": "…", "origem": { "lancamentoId": "…", "descricao": "Consulta" },
  "lancamentoId": "…", "vencimento": "2027-01-05",
  "observacao": null, "resolvidaEm": null, "criadaEm": "…"
}
```

`lancamentoId` é a conta a pagar (sempre nulo no excedente). `baixaId`, `origem`, `lancamentoId` e `vencimento` podem vir nulos depois que a lixeira apaga a conta de vez.

| `estado` | O que quer dizer | Na tela |
| --- | --- | --- |
| `gerada` | Conta a pagar criada (paga ou não: veja o lançamento) | normal |
| `cancelada` | O pagamento do cliente foi estornado antes de a comissão ser paga; a conta a pagar foi para a lixeira e não pode ser restaurada (409) | riscada |
| `pendente` | Com `excedente: false`: o pagamento do cliente foi estornado, mas a comissão já tinha pagamento (mesmo em parte). Com `excedente: true`: ver abaixo. O caixa não mudou | **destaque**, com contador na aba (`?estado=pendente&perPage=1` → `total`) |
| `resolvida` | O DONO disse que já acertou por fora | normal, com a observação |

**Excedente (`excedente: true`):** o cliente pagou uma parte, a comissão foi gerada, e depois ele quitou com um desconto que deixou a comissão devida menor. Só acontece quando a regra desconta o custo. O item é a **diferença** (`valorCentavos`), não uma comissão nova: **não some com as demais** nem mostre como valor a pagar. Exemplo: conta de R$ 1.000 com custo de R$ 400 e regra de 40%; R$ 500 pagos geram R$ 120; ao quitar com R$ 100 e R$ 400 de desconto, a comissão certa é R$ 80, e aparece um excedente de R$ 40.

- Aparece com a comissão já paga ou não. A conta a pagar **continua com o valor original** (R$ 120): o DONO decide o que fazer.
- Texto sugerido: "A comissão de Ana ficou R$ 40,00 acima do devido por causa do desconto", com link para `origem.lancamentoId`.
- Sai de `pendente` por `resolver`, ou sozinho (`cancelada`) se a baixa com desconto for estornada. Estornar outra baixa da mesma conta pode mudar o valor dele: recarregue a lista depois de um estorno.

Para a pendência de estorno sair de `pendente`: estornar o pagamento da própria comissão (ela vira `cancelada` sozinha), ou `POST /financeiro/comissoes/:id/resolver` com `{ observacao? }`. Resolver uma que não está pendente é 409. Resolver só tira o alerta: se a comissão foi paga em parte, o saldo da conta a pagar **continua em aberto**. Mostre isso na confirmação, com um link para a conta. Se depois o pagamento da comissão for estornado, ela vira `cancelada`.

### As regras

Usam as rotas `/regras` (referência em `handoff-front-m8.md`), sempre com `tipo: "financeiro.comissao"`. Lista: `GET /regras?tipo=financeiro.comissao`. Na sessão de suporte, sem a concessão do financeiro, elas não aparecem na lista nem em `/regras/tipos`, e abrir uma pelo id dá `403 IMPERSONACAO_MODULO_NEGADO`. Os `dados`:

```json
{
  "limites": { "profissionalId": "…", "especialidadeId": null, "convenioId": null, "categoriaId": null },
  "calculo": { "tipo": "percentual", "percentual": 40, "abaterCusto": true, "taxaCartao": { "credito": 3, "debito": 1.5 } },
  "vencimento": { "tipo": "dia_do_mes_seguinte", "dia": 5 }
}
```

- `calculo`: o de cima, com `abaterCusto` e `taxaCartao` opcionais, ou `{ "tipo": "fixo", "valorCentavos": 5000 }` (por venda).
- `vencimento`: `{ "tipo": "mesmo_dia" }`, `{ "tipo": "dias_depois", "dias": 1 a 365 }` ou `{ "tipo": "dia_do_mes_seguinte", "dia": 1 a 31 }` (mês curto: último dia).
- `limites` vazio vale para todos. Se mais de uma regra serve, vale uma só, nesta ordem: **pessoa, especialidade, convênio, categoria, geral**. Explique isso na tela.
- **Ativar:** `GET /regras/:id/previa` → mostre `texto` e `exemplo` → o DONO confirma → `POST /regras/:id/ativar` com o `previaHash`. Sem isso a regra não vale.
- `exemplo`: `{ valorCentavos, custoCentavos, forma, baseCentavos, comissaoCentavos }`.
- Já existe regra ativa com os mesmos limites: 409 `REGRA_CONFLITO` (a mensagem traz o nome da outra). Id de cadastro que não existe ou está arquivado: 400 em `dados.limites.<campo>`.
- Mudar ou arquivar a regra só vale para as próximas baixas.

### Pelo assistente

Na aba Comissões, use o mesmo componente do M8.2 com `alvo: "financeiro.comissao"`. Diferença para os lembretes: salvar **não** ativa.

1. `POST /assistente/propostas` até vir `situacao: "proposta"`.
2. Mostre a prévia; o nome vem em `sugeridos`, então deixe editar.
3. Ao salvar: `salvar.metodo salvar.caminho` com `{ ...dados, textoOriginal }`. Isso grava um **rascunho**.
4. Siga para `GET /regras/:id/previa` e a confirmação, como acima. Ofereça "Salvar e ativar" fazendo os três passos, desde que a prévia mostrada na confirmação seja a de `/previa`.

## O que fica para depois

- Comissão gerada na venda ganha, por meta ou por faixa: não existe; o assistente registra o pedido como demanda.
