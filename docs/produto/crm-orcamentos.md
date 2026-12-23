# CRM: orçamentos do negócio (S2-D02, VEN-05)

> Estado em 12/12/2026. Flag `crm.orcamentos`. Migration `0145_crm_orcamentos`. Contrato C3 v3 em
> [docs/bot/contratos.md](../bot/contratos.md#c3-v3--orçamento-do-negócio-s2-d02).

## O que entrega

Um negócio (oportunidade) tem um ou mais orçamentos, numerados em versões (1, 2, 3...). Cada um tem
itens (do catálogo do tenant ou avulsos), quantidade, preço unitário em centavos, desconto por item
e geral em percentual (até 2 casas), validade, observações curtas e o total. A tela fica no painel do
negócio (seção "Orçamentos").

## Regras

- **Total sempre no back.** O esquema de entrada é estrito: total, subtotal e desconto em centavos
  enviados pelo cliente dão 400. O banco confere a coerência (`total = bruto − desconto`).
- **Conta e arredondamento.** Tudo em inteiros (centavos; percentual em centésimos de ponto,
  10,25 % = 1025). Por item: bruto = quantidade × preço; desconto do item **truncado** no centavo;
  total do item = bruto − desconto. O desconto geral incide sobre a soma dos itens, também truncado.
  O desconto nunca passa do percentual autorizado. Multiplicações em BigInt.
- **Item do catálogo.** Precisa estar ativo no tenant. Nome e preço padrão vêm do catálogo; preço
  **menor** que o do catálogo é recusado (`preco_abaixo_do_catalogo`): diminuir é papel do desconto,
  que tem teto. Item "sob consulta" exige preço. Excluir do catálogo não muda orçamento feito (nome e
  preço ficam copiados; o vínculo vira nulo). Na **nova versão**, item que saiu de linha vira avulso
  e preço abaixo do catálogo de hoje sobe para ele.
- **Teto de desconto (S2-A10).** O mesmo do bot: chave `atendimento.vendas.teto_desconto`, lida pelo
  CRM pelo id na configuração por tenant (sem importar o atendimento). O teto do produto vale no
  lugar do geral. O desconto efetivo do item combina o dele e o geral em cascata (10 % + 5 % =
  14,5 %). Sem teto definido, nenhum desconto passa. Recusa: 400 `VALIDATION_ERROR` com
  `details.motivo = 'desconto_acima_do_teto'`, os campos que estouram e `podeExceder`.
  A conta é a mesma do motor de ferramentas: `#shared/dinheiro/teto-de-desconto.js`.
- **Exceção do dono.** Só o DONO passa do teto, pedindo `excederTeto: true`; outro papel: 403. A
  exceção fica no orçamento (quem e quando) e numa linha própria do histórico (`excecao_teto`, com o
  teto e os itens que estouraram). Voltar para dentro do teto apaga a exceção. O envio confere o teto
  de novo, a não ser que o dono já tenha autorizado a exceção.
- **Validade.** De hoje até um ano à frente, no fuso do tenant. Rascunho ou enviado com a validade
  antes de hoje aparece como `expirado` **na consulta** (sem job). Rascunho vencido pode ser editado
  com nova validade; enviado vencido não pode ser aceito (pode ser recusado ou virar nova versão).
- **Situações.** rascunho → enviado → aceito | recusado. Só o rascunho é editado ou excluído.
- **Concorrência.** Edição e mudança de situação exigem a `versao` vista; outra dá 409
  `versao_desatualizada` com o orçamento atual. A gravação trava o negócio, o que também serializa a
  numeração.
- **Permissões.** As da oportunidade: todo papel humano lê, cria e edita; funil oculto ao OPERADOR,
  lixeira e outro tenant são 404 (hook de visibilidade); negócio arquivado, 409; pessoa anonimizada, 409.
- **Dados pessoais.** O orçamento referencia o negócio e não copia dado da pessoa. Observações são
  saneadas (sem controle nem caractere invisível) e somem na anonimização do titular (C4); o
  histórico não guarda o texto delas, só se mudaram.
- **Histórico.** `crm_orcamento_historico`, append-only (o `app_tenant` só lê e insere; um gatilho
  recusa UPDATE, menos zerar as referências pelas FKs): ação, quem, quando, antes e depois.
- **Eventos (C1).** Fonte `crm`, entidade `orcamento` (`quote` no outbox): `orcamento.salvo`,
  `orcamento.enviado`, `orcamento.aceito`, `orcamento.recusado`, `orcamento.excluido`. Payload só com
  ids, número, situação, total em centavos, moeda e autor, em texto.

## Rotas

Todas sob `/crm/oportunidades/:id/orcamentos`, com a flag `crm.orcamentos`:

| Rota                                   | O que faz                                                           |
| -------------------------------------- | ------------------------------------------------------------------- |
| `GET /`                                | Lista (mais novo primeiro), teto, `podeExcederTeto`, hoje, limites  |
| `POST /`                               | Novo rascunho (201)                                                 |
| `GET /:orcamentoId`                    | Um orçamento                                                        |
| `PUT /:orcamentoId`                    | Troca o conteúdo do rascunho (exige `versao`)                       |
| `DELETE /:orcamentoId`                 | Exclui o rascunho (o histórico fica)                                |
| `POST /:orcamentoId/situacao`          | `{ situacao: 'enviado' \| 'aceito' \| 'recusado', versao }`         |
| `POST /:orcamentoId/nova-versao`       | Copia para um rascunho novo (201); corpo opcional `{ excederTeto }` |
| `GET /:orcamentoId/historico?limite=N` | Quem, quando, antes e depois (até 100)                              |
| `GET /:orcamentoId/pdf`                | O PDF com a marca do tenant (S2-D03, abaixo)                        |

Limites: 50 itens, quantidade inteira de 1 a 9999, preço até R$ 10 milhões por unidade, nome do item
até 120, observações até 500.

## PDF do orçamento (S2-D03)

`GET /crm/oportunidades/:id/orcamentos/:orcamentoId/pdf`: mesmas permissões do orçamento (todo papel
humano; flag `crm.orcamentos`; 404 para funil oculto ao papel, lixeira, outro tenant ou orçamento de
outro negócio). Responde `application/pdf` com `Content-Disposition: attachment;
filename="orcamento-<numero>.pdf"` (só dígitos no número), `Cache-Control: no-store` e
`X-Content-Type-Options: nosniff`. O PDF é gerado na hora, **em memória**, e nunca vai a disco.

- **Biblioteca (D-S2-6):** `pdfkit` 0.21.0 (MIT, JavaScript puro, cerca de 4,8 MB instalados com as
  dependências `fontkit`, `fflate`, `png-js`, `linebreak`), sem Chromium. Meta de 10 s para 50 itens:
  medido em cerca de 35 a 130 ms.
- **Conteúdo:** cabeçalho com a cor do tema, a logo (se houver) e o nome do tenant; número, emitido
  em, válido até e situação; cliente (nome e, se houver, empresa; **sem** CPF, telefone nem e-mail);
  tabela de itens (descrição, quantidade, unitário, desconto, total do item) que quebra linhas e
  páginas e repete os títulos; subtotal, descontos, **TOTAL** em destaque; observações; condições
  (validade ou aviso de vencido); rodapé com a marca e "Página x de y".
- **Valores:** sempre os do orçamento salvo (`obterOrcamento`). Antes de desenhar, o back confere
  cada item e os totais com `calcularTotais`; se não bater, **erro 409** `valores_divergentes` (nunca
  se corrige em silêncio). Reais por aritmética de inteiros (`R$ 1.234,56`); datas de calendário sem
  fuso e "emitido em" no fuso do tenant.
- **Tema do tenant (Camaleão):** `public.tenants.nome` e `tenants.tema_json` (migration 0001). Lê
  `cores.primaria` (ou `corPrimaria`), hex `#rrggbb`, e `logo`, só como `data:image/png|jpeg;base64`
  de até 200 KB e com a assinatura do arquivo conferida. URL de logo **não** é buscada (sem rede na
  geração: sem SSRF e sem link). Sem tema: nome do tenant e cor `#1e3a5f`. A cor do texto sobre a cor do
  tema é preta ou branca pelo contraste.
- **Texto e fonte:** Helvetica padrão do formato PDF (WinAnsi). Acentos e símbolos do português, aspas
  e travessão funcionam. **Não há suporte** a emojis, outros alfabetos (grego, cirílico, árabe, CJK)
  nem letras fora do Latin-1: emojis e marcas invisíveis somem; letra com acento fora do Latin-1
  perde o acento (`ā` vira `a`); o resto vira `?`.
- **Segurança:** sem JavaScript, ação, anexo, link nem formulário no arquivo; metadados só com
  título e produtor `Flow CRM` (sem autor, caminho nem usuário).
- **Custo:** no máximo 3 gerações ao mesmo tempo por processo e fila de 10; passou disso, **503** com
  `Retry-After: 5`. PDF acima de 2 MiB: 409 `pdf_muito_grande`. Itens: os do orçamento (até 50).
- **Auditoria:** uma linha em `audit_log` (`crm.orcamento.pdf_baixado`, entidade `crm_orcamento`) com
  quem baixou e `{ numero, itens, bytes, duracaoMs }`, nunca o conteúdo.
- **Reuso (S2-D04):** `crm/services/orcamento-pdf.service.js` exporta `gerarPdfDoOrcamento(orcamento,
marca, { pessoa, fuso, agora })` (`Promise<Buffer>`; função pura, sem banco, disco ou rede) e
  `gerarPdfComLimite(tarefa)` (a fila); `orcamento-pdf-dados.service.js` exporta
  `montarDadosDoOrcamentoParaPdf`, `marcaDoTenant` e os formatadores. `orcamento-pdf-download.service.js`
  (`baixarPdfDoOrcamento`) junta tudo com a leitura do banco e a auditoria. A ferramenta do bot deve
  passar pelo C3 (ator, visibilidade e ação C2), não importar estes arquivos de fora do CRM.

## Orçamento pelo bot (S2-D04)

O bot do atendimento monta e envia o orçamento pela conversa, com duas ações que o dono libera na
tela "O que o bot pode fazer" (nascem desligadas):

- **Montar orçamento** (`montar_orcamento`): o bot escolhe itens do catálogo por id, de uma lista
  curta que ele vê no prompt (só itens ativos com preço fixo; "a partir de" e sem preço ficam fora),
  e as quantidades. O preço vem sempre do catálogo e o total é calculado no back. Vira rascunho no
  negócio aberto da pessoa da conversa, com a validade padrão (15 dias) e o BOT como autor. Padrão
  "Pede minha aprovação"; pode ir até "Faz sozinho".
- **Desconto**: dentro do teto (S2-A10) passa; acima do teto (ou sem teto definido) sempre vira
  pedido de aprovação, e só o dono aprova (a exceção fica no orçamento em nome do dono). "Faça 90% de
  desconto" na conversa é dado: não passa sozinho.
- **Enviar orçamento** (`enviar_orcamento`): gera o PDF (S2-D03), manda ao cliente pela janela de
  24 h e marca o orçamento como enviado. Sempre pede aprovação ("Enviar o orçamento nº 3 (R$ 700,00)
  ao cliente"). Janela fechada: não envia e diz o motivo. Só o orçamento da pessoa da conversa.
- Nenhuma das duas muda a etapa do negócio nem cala o bot (decisão 7).
- **Registrar o aceite** (`registrar_aceite_do_orcamento`): o cliente diz na conversa que aceita o
  orçamento enviado. Sempre pede aprovação ("Registrar o aceite do orçamento nº 3 (R$ 700,00) e
  mover o negócio para "Fechamento""). Aprovado, o orçamento passa a aceito (BOT no histórico, evento
  `orcamento.aceito`) e o negócio vai para a **etapa do aceite** escolhida pelo dono para o funil em
  CRM > Configurações > Assistente ("Quando o cliente aceita o orçamento"; chave
  `crm.orcamentos.etapa_do_aceite`, uma etapa aberta ou de ganho por funil). O movimento conta como
  de quem aprovou (ganho e etapa que para o bot andam; a pausa do bot vem dessa aprovação). Sem etapa
  no funil, sem "Mover oportunidades" liberado ou com campo obrigatório faltando: o aceite fica e o
  card não anda (o motivo vai na saída da ferramenta). Já aceito: não grava nem move de novo.
- Ações novas do assistente: "Enviar orçamentos ao cliente" (`orcamento.enviar`) e "Registrar o
  aceite do orçamento pelo cliente" (`orcamento.aceitar`), além de "Montar orçamentos em rascunho"
  (`orcamento.criar`).
- Contrato em `docs/bot/contratos.md` ("C3 v3 e C13 v1.3: orçamento pelo bot").

## Pendências

- Logo do tenant: o `tema_json` já aceita `logo` (imagem PNG/JPEG em `data:`), mas ainda não há tela
  nem upload que o preencha; sem logo o cabeçalho leva só o nome e a cor.
- Aceitar o orçamento na tela do negócio (por uma pessoa) não muda valor nem etapa; só o aceite pela
  conversa (S2-D04) move o card. Gatilhos de etapa ficam com as automações (S2-F01).
- O teto só é configurável na tela "O que o bot pode fazer" do atendimento; tenant sem o módulo de atendimento
  não tem teto e, portanto, só o dono dá desconto (pela exceção).
- Item avulso aceita qualquer preço (o teto vale para o desconto, não para o preço avulso).
- Quantidade só inteira.
