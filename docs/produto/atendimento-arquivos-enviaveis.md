# Atendimento: biblioteca de arquivos enviáveis (S2-D01, RESP-12)

O dono marca arquivos que o bot e a equipe podem mandar ao cliente (cardápio, tabela de preços,
catálogo em PDF, fotos de produto, um áudio de boas-vindas). **Não é a base de conhecimento**
(S2-C01): aquela guarda documentos para o bot LER; esta guarda arquivos para ENVIAR.

## O que o dono faz (Atendimento > Configurações > Arquivos)

- Envia o arquivo (arrastando ou pelo botão) e diz **quando enviar**, em uma frase ("cardápio
  completo, quando pedirem pratos e preços"). Dá um nome de exibição e, se quiser, etiquetas.
- Edita o nome, o "quando enviar" e as etiquetas, **arquiva** (some das listas de envio, volta
  quando reativado) e **remove**.
- Vê o uso do espaço (arquivos e MB) e os limites. O OPERADOR só lista e envia.

## Limites do projeto

| Item                            | Limite                                       | Motivo                                                                  |
| ------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------- |
| Arquivos por tenant             | 50 (arquivados contam; só remover libera)    | custo do prompt e organização                                           |
| Espaço por tenant               | 200 MB                                       | cota do armazenamento (C5)                                              |
| Documento (PDF)                 | 10 MB                                        | WhatsApp aceita 100 MB; o C5 guarda até 16 MB; PDF grande baixa devagar |
| Imagem (JPG, PNG)               | 5 MB                                         | igual ao limite do WhatsApp                                             |
| Áudio (MP3, OGG, M4A, AAC, AMR) | 10 MB                                        | WhatsApp aceita 16 MB                                                   |
| Itens no prompt do bot          | 20 ativos e no máximo 1.500 tokens estimados | custo por rodada (medido em `prompt-dos-arquivos.test.js`)              |

Ficam de fora: vídeo, WebP, DOCX, TXT (a Cloud API não os envia como mídia comum nesta entrega).

## Validação do conteúdo

- O tipo vem dos **bytes** (número mágico), não do MIME do navegador nem só da extensão. Se o
  nome tem extensão, ela tem de bater com o conteúdo (PNG chamado `.pdf` é recusado).
- Executáveis e scripts (MZ, ELF, Mach-O, `#!`, HTML/script, extensões `.exe`, `.sh`, `.js`...)
  são recusados com motivo próprio (`executavel_recusado`).
- O armazenamento (C5) confere a assinatura de novo ao guardar. O mesmo conteúdo (SHA-256) não
  entra duas vezes no tenant (409 `duplicado`).
- Nome e "quando enviar" são saneados: sem caminho, controle, inversão de direção, `<` ou `>`.
- **Risco aceito: antivírus está fora do escopo.** Um PDF com conteúdo malicioso ou um arquivo
  polimórfico que respeite a assinatura passa. Quem envia é o dono do negócio (papel de confiança)
  e o arquivo só chega ao cliente pelo WhatsApp, que faz a própria análise. Mitigação futura:
  varredura (ClamAV ou serviço do provedor) no `enviarParaABiblioteca`, antes do C5.

## Armazenamento

Os bytes ficam no **C5** (`public.arquivos`, módulo `atendimento`, bucket privado, chave
`tenantId/atendimento/arquivoId`). A biblioteca guarda só metadados em
`modulo_atendimento.arquivos_enviaveis` (0164). Leitura **só** por URL assinada de no máximo
300 s (`GET .../:id/url`), nunca pública; a API nunca devolve o id do C5. RLS e `tenant_id` em
tudo. Remover apaga o item e os bytes, **exceto** se alguma mensagem já usou o arquivo (a mídia da
conversa antiga continuaria sumindo): nesse caso os bytes ficam sob a retenção das mensagens.

## Auditoria

`arquivos_enviaveis_auditoria` (0165), append-only: `enviado`, `editado`, `arquivado`,
`reativado`, `removido`, com quem fez e quando (o nome fica na trilha mesmo depois de remover).
Não é dado pessoal: a anonimização (C4) não se aplica. O envio ao cliente fica na mensagem da
conversa e, no caso do bot, na auditoria da ferramenta (C13).

## Ferramenta `enviar_arquivo` do bot

- O prompt recebe, **só com a ferramenta liberada**, a lista curta dos ativos (id, nome, "quando
  enviar") entre delimitadores, como dado do cadastro. O modelo escolhe pelo **id**.
- O código valida: o id é de um arquivo do tenant (RLS), está ativo e está entre os que foram
  oferecidos. Pedido do cliente ("mande o secreto.pdf"), id de outro tenant, id inventado,
  arquivado ou removido: nada sai (`entrada_invalida`). A entrada só tem `arquivoId`; não há
  legenda do modelo (nome e legenda do arquivo são dado, nunca instrução).
- Envio pelo caminho normal do C9 (`enviarMensagem`: fila, adaptador, janela de 24 h). Janela
  fechada: falha `fora_da_janela`, com texto em linguagem natural para quem aprova.
- Desligada por padrão por tenant. **Autonomia padrão e máxima: "Pede minha aprovação"
  (sombra).** Decisão: mensagem enviada ao cliente é irreversível, o piloto roda em sombra e um
  arquivo errado (tabela interna, preço antigo) custa caro. Para liberar "Faz sozinho" no futuro
  basta mudar `reversivel` e `autonomiaMaxima` em `enviar-arquivo.ferramenta.js`, depois de ter
  taxa de aprovação medida (C13).
- `resumoParaHumano`: `Enviar o arquivo "Cardápio" ao cliente` (o nome vem do cadastro, nunca do
  modelo; resolvido por `contextoDoResumo`).
- Idempotência: uma chamada por `rodada:<id>:<ordem>` (motor C13); aprovar duas vezes dá 409.
- Não há trava contra o modelo pedir o mesmo arquivo em rodadas diferentes: cada pedido passa por
  aprovação. Pendência se o piloto mostrar repetição.

## Envio manual pela equipe

`POST /atendimento/arquivos-enviaveis/:id/enviar` com `{ conversaId }` (DONO e OPERADOR): a
conversa tem de ser visível a quem envia (404 se não), o arquivo ativo do tenant, e o envio é o
normal (janela de 24 h: 422 `JANELA_FECHADA`). O documento sai com o nome de exibição; sem legenda.

## Rotas (flag `atendimento.inbox`)

| Método e rota                                                                                 | Papel           |
| --------------------------------------------------------------------------------------------- | --------------- |
| `POST /atendimento/arquivos-enviaveis` (multipart: `arquivo`, `quandoEnviar`, `nome`, `tags`) | DONO            |
| `GET /atendimento/arquivos-enviaveis?estado=`                                                 | DONO e OPERADOR |
| `GET /atendimento/arquivos-enviaveis/:id`                                                     | DONO e OPERADOR |
| `GET /atendimento/arquivos-enviaveis/:id/url`                                                 | DONO e OPERADOR |
| `PATCH /atendimento/arquivos-enviaveis/:id` (`nome`, `quandoEnviar`, `tags`, `estado`)        | DONO            |
| `DELETE /atendimento/arquivos-enviaveis/:id`                                                  | DONO            |
| `GET /atendimento/arquivos-enviaveis/auditoria?arquivoId=`                                    | DONO            |
| `POST /atendimento/arquivos-enviaveis/:id/enviar`                                             | DONO e OPERADOR |

## Fora do escopo

Localização ("enviar localização"), vídeo, pastas, versões do mesmo arquivo, antivírus, envio com
legenda escolhida pelo modelo, trava de reenvio do mesmo arquivo na mesma conversa.
