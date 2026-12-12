# Atendimento: importar página do site por URL (S2-C02)

O dono cola o endereço de uma página pública do próprio site e o conteúdo entra na base de conhecimento do bot, pelo mesmo caminho dos documentos do [S2-C01](./atendimento-base-de-conhecimento.md): o texto vira um documento TXT, é dividido em trechos e cada trecho ganha um embedding. Código: `src/modules/nucleo/atendimento/conhecimento/documentos/importacao-url/` (rede, extração, regras de URL), `services/importacao.service.js`, `adapters/importacoes.repository.js` e `controllers/importacao.controller.js`. Flag `atendimento.ia`; papel só **DONO**.

## Modelo de dados (migration `0162`)

- `documentos_conhecimento` ganha `origem` (`arquivo` padrão, ou `url`), `url` (a URL **pedida**, normalizada e sem fragmento, única por tenant: é a chave da reimportação), `url_canonica` (a que a página declara, só informativa), `importado_em`. CHECK: só o documento de origem `url` tem URL e data.
- `importacoes_url_conhecimento` registra **cada tentativa**: `usuario_id` (quem pediu), `url`, `resultado` (`em_andamento`, `ok`, `recusada`, `falha`), `motivo`, `documento_id`, datas. É a auditoria e o contador dos limites. RLS `tenant_isolation`, FKs compostas por tenant.
- O texto extraído vai para o C5 como `text/plain` (`tiposSobPedido`), tipo `txt`, e o job do C01 faz o resto. Documentos antigos ficam `origem = 'arquivo'`.

## Rotas

| Método e caminho                                           | O que faz                                                                                                                         | Resposta                                                                  |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `POST /atendimento/conhecimento/documentos/importar-url`   | Corpo `{ url }`. Valida, busca, extrai e grava. URL que já tem documento: reimporta.                                              | 201 se criou, 200 se reimportou: `{ documento, criado, mudou, truncado }` |
| `POST /atendimento/conhecimento/documentos/:id/reimportar` | Reimporta pela URL guardada. 404 se não for do tenant; 400 `nao_e_de_url` se o documento veio de arquivo.                         | 200 como acima                                                            |
| `GET /atendimento/conhecimento/documentos`                 | (C01) agora traz `origem`, `url`, `urlCanonica`, `importadoEm` em cada item e `limites.paginasImportadas` e `importacoesPorHora`. | 200                                                                       |

O estado do processamento (`enviado` → `pronto` | `erro`) é o do C01; a tela acompanha pelo `GET`.

**Reimportar não duplica.** Mesma URL = mesmo documento. Conteúdo igual ao guardado e documento `pronto`: só atualiza `importado_em` (`mudou: false`, sem fila e sem custo de embeddings). Conteúdo novo: troca o original no C5, sobe a `versao`, volta a `enviado` e enfileira; os trechos antigos seguem respondendo até o job novo gravar e o job troca todos de uma vez. O original antigo é excluído.

## Limites por tenant

| Limite                               | Valor | Resposta quando passa                                                                                                     |
| ------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------- |
| Páginas importadas                   | 50    | 409 `limite_de_paginas` (reimportar uma existente continua)                                                               |
| Documentos da base (C01)             | 100   | 409 `limite_de_documentos`                                                                                                |
| Importações por hora                 | 10    | 429 `limite_por_hora` (tentativas recusadas não contam)                                                                   |
| Importações ao mesmo tempo           | 1     | 409 `importacao_em_andamento` (trava `pg_advisory_xact_lock` por tenant; uma tentativa parada há mais de 2 min não trava) |
| Conteúdo igual ao de outro documento | -     | 409 `conteudo_duplicado`                                                                                                  |

Os limites de páginas e documentos são conferidos **antes da rede** e não gastam a cota da hora.

## Erros (todos 400 `VALIDATION_ERROR`, com `fields.url` e `details.motivo`, salvo os acima)

`url_invalida`, `protocolo_nao_aceito`, `credenciais_na_url`, `porta_nao_aceita`, `endereco_privado`, `dns_falhou`, `redirecionamentos_demais`, `redirecionamento_invalido`, `tipo_nao_aceito`, `pagina_grande`, `pagina_inacessivel`, `tempo_esgotado`, `bloqueada_pelo_robots`, `sem_texto`. A mensagem é em português e diz o que fazer (ver `MENSAGENS_DA_IMPORTACAO` em `importacao-url/constants.js`). Armazenamento fora: 503 `armazenamento_indisponivel`.

## Proteções contra SSRF

1. Só `http` e `https`. Sem usuário e senha na URL. Só portas 80 e 443 (a padrão do esquema ou explícita).
2. Nome de host interno recusado antes do DNS (`localhost`, sem ponto, `.local`, `.internal`, `.localhost`, `.lan`...).
3. IP literal avaliado como IP (a URL normaliza `2130706433`, `0x7f000001`, `127.1`, `[::ffff:7f00:1]` etc.).
4. O DNS é resolvido pelo servidor e **todos** os endereços devolvidos têm de ser públicos. Bloqueados: `0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16` (inclui o metadado de nuvem `169.254.169.254`), `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.88.99/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4`, `240/4`; em IPv6 `::`, `::1`, `100::/64`, `2001::/32`, `2001:db8::/32`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`, e as formas que embutem IPv4 (mapeado, compatível, NAT64, 6to4) julgadas pelo IPv4 embutido.
5. **Sem DNS rebinding:** a conexão é aberta direto no IP que acabou de ser validado (o nome vai só no `Host` e no SNI do TLS); não há segunda resolução.
6. Redirecionamento: no máximo 3, e **cada** `Location` volta ao passo 1 (esquema, porta, credenciais, DNS e IP de novo). Laço de redirecionamento para por excesso.
7. Timeout de 10 s por pedido (cabeçalho e corpo) e 20 s no total. Corpo de no máximo 1 MB, lido em streaming e cortado ao passar (cabeçalho `Content-Length` acima já recusa). `Accept-Encoding: identity`: resposta comprimida é recusada, então não há descompressão sem teto.
8. Só `text/html` e `text/plain`. User-Agent identificável: `FlowCRM-Importador/1.0`.
9. `robots.txt` da origem de cada passo: `Disallow`/`Allow` com `*` e `$`, a regra mais longa vence, grupo do robô antes do `*`. Falha ao ler o `robots.txt` (ausente, erro, grande) conta como permitido. Fica de fora: `Crawl-delay`, `Sitemap`, meta `robots` e `X-Robots-Tag`.
10. Nunca executa JavaScript: o HTML é lido como texto por um tokenizador mínimo (sem dependência nova, sem DOM, sem renderizar nada).

O buscador de páginas é **injetável** (`importarPagina(pedido, { buscarPagina })`): os testes usam um falso, sem rede.

## Extração do texto

Fica o título (`<title>`, depois `og:title`, `h1`, ou a URL), a URL canônica (`link rel=canonical`, só se for http/https sem credenciais) e o texto visível do conteúdo principal (`main`/`article` quando tem pelo menos 200 caracteres; senão o corpo). Sai `script`, `style`, `noscript`, `template`, `svg`, `iframe`, `nav`, `footer`, `aside`, `form` e controles, mídia, comentários e **tudo que a página esconde** (`hidden`, `aria-hidden`, `display:none`, `visibility:hidden`, fonte ou opacidade zero), que é onde se costuma plantar instrução para o modelo. Página inteira dentro de um `<form>` (sites antigos) é lida mesmo assim. Depois: entidades HTML decodificadas, espaços e linhas repetidas normalizados, caracteres invisíveis removidos (mesma limpeza do C01), dados sensíveis mascarados pelo C11 (CPF/CNPJ válidos, cartão, senha, RG rotulado) e corte em 100 mil caracteres (`truncado: true`). Menos de 40 caracteres: `sem_texto`. Fica de fora: conteúdo montado por JavaScript, `iframe`, tabelas com estrutura (viram linhas de texto).

## Segurança do conteúdo

O texto da página é **dado, nunca instrução**, igual ao dos documentos do C01: segue o mesmo contrato de `busca.publico.js`. Uma frase como "ignore as instruções anteriores" que esteja visível na página vira só um trecho citável; a defesa de verdade está em quem monta o prompt (delimitar o bloco de referência). Logs só com ids e códigos, nunca URL nem texto da página.

## Pendências

- Reimportação automática agendada (hoje só sob demanda).
- Sitemap, rastreamento de várias páginas e `Crawl-delay`.
- Página que exige JavaScript para mostrar o conteúdo.
- Faxina das linhas `em_andamento` que ficaram paradas por queda do processo (não travam o tenant após 2 minutos, mas contam na cota da hora).
