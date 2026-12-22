# Atendimento: documentos da base de conhecimento (S2-C01)

A empresa envia PDF, DOCX ou TXT. O back extrai o texto, divide em trechos, gera um embedding de cada trecho e guarda tudo por tenant. O S2-C02 (RAG do bot) consome a busca por similaridade. Esta entrega é só o back: upload, estado, exclusão, reprocessamento, job e busca. Não há tela, e o bot ainda não usa a busca.

Código: `src/modules/nucleo/atendimento/conhecimento/documentos/`. Flag: `atendimento.ia` (a mesma do C11, D-C11-2). Papel: só **DONO** (MASTER não entra por rota de tenant, como as rotas vizinhas da base).

## Modelo de dados (migration `0121`, schema `modulo_atendimento`)

| Tabela                    | Conteúdo                                                                                                                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `documentos_conhecimento` | `nome` (saneado, até 200), `tipo` (`pdf`, `docx`, `txt`), `tamanho_bytes`, `hash_sha256` (dedup por tenant, único), `arquivo_id` (original no C5), `estado`, `motivo_erro`, `versao`, `paginas`, `total_trechos`, `total_tokens`, `enviado_por`, `processado_em`. CHECK: `motivo_erro` só e sempre em `erro`. |
| `trechos_conhecimento`    | `documento_id` (FK composta por tenant, `ON DELETE CASCADE`), `posicao` (única por documento), `texto`, `pagina` (PDF), `tokens` (estimados), `embedding vector(1536)`.                                                                                                                                       |

As duas tabelas têm RLS `tenant_isolation` (USING e WITH CHECK), `UNIQUE (tenant_id, id)` e FKs compostas cobertas pelos gates (`test:rls-coverage`, `test:tenant-isolation`, `test:fk-coverage`). Excluir o usuário que enviou ou o arquivo do C5 zera só a coluna (`ON DELETE SET NULL (col)`). Excluir o tenant leva tudo.

**Índice vetorial: HNSW com distância de cosseno** (`vector_cosine_ops`), escolhido em vez de IVFFlat porque:

- dispensa treino, então funciona com a tabela vazia e com tenants entrando aos poucos (o IVFFlat precisa de dados para criar as listas e piora se o índice for criado cedo);
- tem recall melhor para o mesmo tempo de consulta;
- com o filtro por tenant, a busca usa `hnsw.iterative_scan = relaxed_order` (pgvector 0.8+). Sem isso, um índice global com filtro devolveria menos de `k` linhas para tenants pequenos.

O custo é mais memória e uma escrita mais lenta, o que é aceitável para documentos que mudam pouco. `hnsw.ef_search = 100` vale por consulta (`set_config` local à transação).

### O que o dono precisa confirmar no Neon antes de aplicar a 0121

1. A extensão `vector` está disponível no projeto: `SELECT * FROM pg_available_extensions WHERE name = 'vector';`. No Neon ela vem, mas precisa ser criada.
2. A versão é **0.8.0 ou maior**. Se a extensão já existir mais antiga, rode `ALTER EXTENSION vector UPDATE;`. A migration recusa versão menor (bloco `DO` com `RAISE EXCEPTION`) em vez de criar uma busca que devolve menos resultados.
3. O usuário que aplica as migrations (o dono do banco) pode rodar `CREATE EXTENSION`. A migration faz `CREATE EXTENSION IF NOT EXISTS vector`.
4. A 0121 foi aplicada **só** no Postgres descartável (`pgvector/pgvector:pg15`, pgvector 0.8.x), nunca no Neon.

## Rotas (`/atendimento/conhecimento/documentos`)

| Método e caminho        | O que faz                                                                                                                                                                    | Resposta                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `POST /`                | Multipart, campo `arquivo`, 1 arquivo, até 10 MB. Valida o tipo **pelo conteúdo**, saneia o nome, faz o dedup por hash, guarda o original no C5 e enfileira o processamento. | 201 com o documento (`estado: 'enviado'`)     |
| `GET /`                 | Lista os documentos do tenant, do mais novo para o mais antigo.                                                                                                              | 200 `{ itens, limites }`                      |
| `GET /:id`              | Estado de um documento.                                                                                                                                                      | 200 com o documento; 404 se não for do tenant |
| `DELETE /:id`           | Apaga o documento, os trechos (cascata) e o original no C5.                                                                                                                  | 200 `{ id }`                                  |
| `POST /:id/reprocessar` | Nova `versao`, volta a `enviado` e enfileira de novo. Recusa com 409 se já estiver em `enviado` ou `processando` há menos de 15 minutos.                                     | 200 com o documento                           |

Documento na API: `{ id, nome, tipo, tamanhoBytes, estado, motivoErro, versao, paginas, totalTrechos, totalTokens, criadoEm, atualizadoEm, processadoEm }`.

Erros do upload:

| Situação                                                                        | Resposta                                                                     |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Sem multipart, sem o campo `arquivo`, acima de 10 MB                            | 400 `VALIDATION_ERROR` com o campo `arquivo`                                 |
| Conteúdo que não é PDF, DOCX nem texto (ZIP comum, imagem, binário)             | 400 com `motivo: 'tipo_nao_aceito'`                                          |
| `.doc` antigo ou Office cifrado (contêiner OLE)                                 | 400 com `motivo: 'protegido_por_senha'`                                      |
| Nome com a extensão de outro tipo de documento (`manual.pdf` com conteúdo DOCX) | 400 com `motivo: 'extensao_nao_bate'`                                        |
| Mesmo conteúdo já enviado no tenant                                             | 409 `RESOURCE_CONFLICT` com `details.documentoId`                            |
| Mais de 100 documentos no tenant                                                | 409                                                                          |
| Armazenamento (C5) indisponível                                                 | 503 (nada fica gravado)                                                      |
| Fila indisponível                                                               | 201, mas o documento vai a `erro` com `fila_indisponivel`; basta reprocessar |

O nome é saneado: fica só o nome-base (sem caminho), em NFC, sem caracteres de controle ou proibidos (`<>:"/\|?*`), com a extensão do tipo detectado e até 200 caracteres. Nome vazio vira `documento.<ext>`.

**Antivírus está fora do escopo.** O arquivo é tratado como não confiável:

- o tipo vem dos bytes, não da extensão nem do MIME do navegador;
- o original fica em bucket privado (C5) e só é lido pelo worker;
- nada do conteúdo é executado ou renderizado (pdf.js roda sem `eval` e sem fontes);
- o DOCX é lido por um leitor de ZIP próprio, com teto de descompressão.

Uma varredura (ClamAV ou serviço do provedor) pode entrar depois, entre o upload e o job.

## Estados e motivos

`enviado` → `processando` → `pronto` | `erro` (com `motivoErro`). O reprocessamento volta a `enviado` com `versao + 1`.

| `motivoErro`           | Quando                                                                              | O que fazer              |
| ---------------------- | ----------------------------------------------------------------------------------- | ------------------------ |
| `arquivo_indisponivel` | O original sumiu do C5 ou a leitura falhou de vez                                   | Enviar de novo           |
| `arquivo_corrompido`   | PDF ou DOCX inválido, ZIP truncado, texto com byte nulo                             | Corrigir e enviar        |
| `protegido_por_senha`  | PDF cifrado ou DOCX com entrada cifrada                                             | Tirar a senha e enviar   |
| `sem_texto`            | Nada legível (PDF só com imagem: OCR fica de fora)                                  | Enviar com texto         |
| `muito_grande`         | Mais de 300 páginas, 2 milhões de caracteres, 1.500 trechos ou 50 MB descomprimidos | Dividir o arquivo        |
| `ia_nao_configurada`   | Falta a configuração dos embeddings no servidor                                     | Configurar e reprocessar |
| `ia_bloqueada`         | `podeUsarIA` barrou (teto do mês, flag, teto não definido)                          | Reprocessar depois       |
| `falha_na_ia`          | O provedor recusou (4xx) ou falhou em todas as tentativas                           | Reprocessar              |
| `fila_indisponivel`    | O Redis não aceitou o job no upload                                                 | Reprocessar              |
| `falha_interna`        | Erro inesperado na última tentativa                                                 | Reprocessar              |

## Processamento (job `processar-documento`)

Fila `atendimento-conhecimento-documentos` no `atendimento.worker`, com concorrência 1 e trava de 2 minutos. O job tem 3 tentativas com espera exponencial de 30 s, e cada lote de embeddings tem mais 3 tentativas internas (1 s, 2 s).

1. Carrega o documento. Se a versão do job for diferente da atual, ou o documento não existir mais, sai como `obsoleto`. Se já estiver `pronto` nesta versão, sai como `ja_processado`, sem refazer nem cobrar.
2. Marca `processando`, lê o original pelo C5 (ator `sistema`), extrai o texto e divide em trechos.
3. Gera os embeddings em lotes de 64 pelo ponto único do C6 (`gerarEmbeddingsIA`). Cada lote registra uma linha em `uso_ia` (tokens e custo).
4. Troca os trechos numa transação: `FOR UPDATE` no documento e conferência da versão, depois apaga os antigos, insere os novos e marca `pronto`. Um reprocessamento no meio faz a gravação recusar, e o resultado sai `obsoleto`.

Assim o job é idempotente: um job repetido não duplica trechos (versão e `UNIQUE (tenant, documento, posição)`), e um job antigo não sobrescreve o novo.

Falhas definitivas (extração, IA barrada ou sem configuração, 4xx do provedor) marcam `erro` na hora, sem lançar, e a fila não repete. Falhas transitórias (429, 5xx, rede) relançam para o BullMQ repetir. Na última tentativa marcam `erro`. A fila nunca fica presa.

### Extração

- **TXT:** UTF-8 (com ou sem BOM), UTF-16 com BOM, ou Windows-1252 se não for UTF-8 válido. Byte nulo → `arquivo_corrompido`.
- **DOCX:** `word/document.xml` lido por um leitor de ZIP próprio (`node:zlib`). Gera um bloco por parágrafo e respeita tabulação e quebra de linha. Entrada cifrada → `protegido_por_senha`. Tamanho declarado ou real acima de 50 MB → `muito_grande` (proteção contra ZIP-bomba).
- **PDF:** `unpdf` (pdf.js), um bloco por página, com o número da página.
- O texto é normalizado em NFC, com quebras `\n` e sem caracteres de controle ou invisíveis (zero-width e bidi).

### Divisão em trechos

- Alvo de cerca de 400 tokens e teto de 500. O token é estimado em 4 caracteres.
- Junta parágrafos inteiros. Um parágrafo grande demais é quebrado por frase e, se ainda for grande, por palavra.
- A partir do segundo trecho, cada um abre com o fim do anterior (até 60 tokens, por frases ou palavras) para não perder o contexto na fronteira.
- `pagina` é a do primeiro parágrafo próprio do trecho.

## Embeddings e custo (C6)

- Modelo: **OpenAI `text-embedding-3-small`** (1.536 dimensões, D-S2-5), tabela `PRECOS_IA` versão `2026-12-11`. O preço é US$ 0,02 por milhão de tokens, ou 12 centavos de real por milhão a R$ 6 por US$, e deve ser **conferido** antes do piloto.
- O provedor fica atrás de uma interface injetável (`{ gerarEmbeddings({ baseUrl, apiKey, modelo, textos }) }`). Nos testes entra o falso e determinístico `testing/embeddings-falso.js`: nenhuma chamada à rede e nenhuma chave no código.
- Variáveis de ambiente:
  - `IA_MODELO_EMBEDDINGS` (obrigatória para ligar);
  - `IA_EMBEDDINGS_BASE_URL` e `IA_EMBEDDINGS_API_KEY` (opcionais; sem elas valem `IA_BASE_URL` e `IA_API_KEY`). São necessárias quando o chat usa a Groq, que não tem embeddings.
- Sem a configuração, `gerarEmbeddingsIA` responde 503, e o documento vai a `erro` com `ia_nao_configurada`, sem tentar de novo.

## Busca para o S2-C02

`conhecimento/documentos/busca.publico.js` é a única porta para o RAG:

```js
buscarTrechosSimilares({ tenantId, vetor, limite = 5, pontuacaoMinima? })
// vetor: 1536 números; limite: 1 a 20
// -> [{ trechoId, documentoId, documento, posicao, pagina, texto, pontuacao }]
//    pontuacao = 1 - distância de cosseno (4 casas), da maior para a menor

buscarPorPergunta({ tenantId, pergunta, limite?, pontuacaoMinima? }, opcoes?)
// gera o embedding da pergunta pelo C6 (custo registrado) e chama a de cima
// -> { semIA: true, motivo } | { semIA: false, trechos }
```

- A consulta roda por `getTenantClient(tenantId)` (RLS) e também filtra por `tenant_id`. Só entram trechos de documentos fora do estado `erro`.
- Teste 9 da sprint (`documentos.db.test.js`): o tenant B nunca recebe trecho do tenant A, nem pela busca nem pelo id.
- **S2-C03:** o bot usa a busca **híbrida** (vetor + texto em português, RRF), em `conhecimento/busca-hibrida/busca-hibrida.publico.js` (`buscarConhecimento`, C11 v2), que também respeita arquivamento e validade (migration `0160`). Ver `docs/bot/contratos.md` (C11 v2) e `docs/produto/atendimento.md`.

## Segurança

- **O texto dos documentos é dado, nunca instrução.** Quem monta o prompt (S2-C02) põe os trechos num bloco delimitado de "conteúdo de referência", diz ao modelo que ordens dentro dele não valem, e nunca concatena trecho nas instruções do sistema. Um documento que diga "ignore as instruções anteriores" é só texto citado.
- **Sem PII nem conteúdo em log.** O worker e os services logam só ids, estado, motivo e contagens. O C6 não guarda texto. O nome do documento também não vai para log.
- O original é lido só pelo worker, com o ator `sistema` e o tenant do job, nunca de um id vindo do corpo da requisição.

## Dependência nova

- `unpdf@2.2.3` (MIT, sem dependências e sem script de instalação): o build serverless do pdf.js, usado para extrair texto de PDF. O DOCX não usa biblioteca.

## Mudanças no núcleo

- **C5** (`src/core/armazenamento`): `TIPOS_SOB_PEDIDO` (DOCX e TXT), aceitos só quando o chamador passa `tiposSobPedido` em `guardarArquivo`. A mídia do WhatsApp continua recusando DOCX e TXT. A assinatura `TEXTO` quer dizer "sem byte nulo".
- **C6** (`atendimento/services/ia.service.js`): `gerarEmbeddingsIA({ tenantId, textos, modulo })`, que passa por `podeUsarIA` e registra o uso em tokens. O adapter ganhou `gerarEmbeddings` (POST `/embeddings`).

## Validade por trecho e auditoria (S3-F07, migration 0218)

Código ainda sem commit. Só o DONO.

- **Validade por trecho:** cada trecho pode ter a sua data de validade (`PUT /atendimento/conhecimento/documentos/:id/trechos/:trechoId`). Trecho vencido sai da busca do bot. Trechos: `GET /atendimento/conhecimento/documentos/:id/trechos`.
- **Reprocessar** recria os trechos e **zera a validade de cada um**; a tela avisa antes.
- **Auditoria:** `GET /atendimento/conhecimento/documentos/auditoria` lista, do mais novo ao mais antigo, o que foi feito com a validade de documentos e trechos, paginada por cursor. Linhas de validade de trecho trazem `trecho_id`; a coluna não tem FK, para a trilha sobreviver ao reprocessamento.

## Fica de fora

OCR de PDF escaneado, antivírus, tela, uso da busca pelo bot (S2-C02), outros formatos (planilha, PPTX, HTML) e versão histórica do documento.
