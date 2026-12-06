# Atendimento

> Estado em 29/11/2026. Fonte: código do back (`src/modules/nucleo/atendimento/`, `src/workers/atendimento.worker.js`) e as migrations `0070_atendimento_base`, `0071_atendimento_arquivo_fk`, `0072_atendimento_webhook` `0073_atendimento_uso_ia` e `0074_atendimento_envio`.

## O que é

O Atendimento é o módulo das conversas com clientes pelo canal WhatsApp, pela API oficial da Meta. Até aqui (B4 a B7) o módulo está registrado com a key `atendimento`, tem as tabelas do canal (`0070` a `0072`), as três feature flags, a reconciliação do que o Assistente precisa do CRM, a mídia no armazenamento privado do core (B5) o webhook do WhatsApp (B6): as mensagens que os clientes mandam chegam, viram conversa e mensagem, e a mídia é baixada; e a medição do uso de IA (B7): cada chamada à IA é contada, com teto mensal por empresa e aviso ao dono. Na Sprint 1 (S1-A02) entrou o envio: texto, botões, lista e mídia saem pelo adaptador do canal (C9), com a mensagem gravada antes de ir à Meta, o id da Meta guardado e o status de entrega pelo webhook. A IA ainda não responde ninguém: falta o marco das respostas. Não há tela.

O atendimento não cria o bot. O usuário técnico do Assistente nasce só quando o MASTER liga `crm.assistente` (ver [Assistente](crm-assistente.md)).

## Features

### Módulo e flags

- Módulo `atendimento`, nome "Atendimento", registrado no catálogo de módulos.
- Três flags, todas desligadas por padrão. O MASTER liga o módulo e, por empresa, cada flag:
  - `atendimento.canal_whatsapp`: canal WhatsApp.
  - `atendimento.midia`: mídia da conversa (imagem, áudio, documento).
  - `atendimento.ia`: respostas da IA.
- `atendimento.canal_whatsapp` desligada: o que chega pelo webhook para o tenant é descartado (a Meta recebe 200, nada é gravado).
- `atendimento.midia` desligada: a mensagem com mídia é gravada sem baixar o arquivo.
- `atendimento.ia` liga o uso de IA da empresa: sem ela, a IA fica barrada (`ia_desligada`) e `GET /atendimento/uso-ia` responde 403 `FEATURE_NOT_ENABLED`. As respostas da IA ainda não existem.

### Tabelas (migration 0070)

Schema `modulo_atendimento`. Todas as tabelas têm `tenant_id`, RLS (`tenant_isolation`) e grant para `app_tenant`. Toda FK entre tabelas do módulo é composta por tenant.

- **Canal (`canais`)**: a conexão do tenant com um número de WhatsApp. Tem rótulo, número formatado, `phone_number_id` (único no banco inteiro, porque o webhook chega sem tenant e acha o tenant por ele), `waba_id`, token cifrado (a cifra entra no B6) e segredo de verificação do webhook (nullable; o B6 decide como guardá-lo). Estado `ativo`, `inativo` ou `erro`, padrão `inativo`. Tipo só `whatsapp`.
- **Contato do canal (`contatos_canal`)**: quem fala pelo canal, identificado pelo `wa_id` (um por canal). Guarda chave de telefone e nome de perfil, e pode apontar para a pessoa do CRM (`lead_id`) quando ela já foi identificada.
- **Conversa (`conversas`)**: liga canal, contato e, opcionalmente, pessoa e usuário atribuído. Status `aberta`, `pausada` ou `resolvida`. Modo de IA `shadow`, `autopilot` ou `desativado`, com padrão `shadow`. Guarda o fim da janela de 24 h da Meta e a data da última mensagem.
- **Mensagem (`mensagens`)**: direção (`entrada` ou `saida`), tipo (`texto`, `imagem`, `audio`, `video`, `documento`, `template`, `interativo` ou `outro`; `video` e `outro` vêm da `0072`, `interativo` da `0074`), o tipo como veio da Meta (`tipo_externo`, `0072`), quem enviou na saída (`manual`, `ia`, `automacao` ou `template_hsm`), conteúdo, transcrição de áudio, status de entrega (`enviado`, `entregue`, `lido` ou `falhou`) e código de erro. Na saída (`0074`): estado do envio (`envio_estado`: `pendente`, `enviando`, `enviado` ou `falhou`, só em mensagem de saída), o instante em que o envio começou, a mensagem como foi pedida (`conteudo_saida`, JSON no formato do C9) e o código cru da Meta (`erro_externo`). O `external_id` (id da mensagem na Meta) é único por canal e serve para não duplicar o webhook. A mídia não tem URL nesta tabela: `arquivo_id` aponta para `public.arquivos` do core (FK composta por tenant da `0071`; se a linha do arquivo sair, a mensagem fica e perde só a referência).
- **Template HSM (`templates_hsm`)**: nome e idioma únicos por tenant, corpo, categoria da Meta (`marketing`, `utility` ou `authentication`) e status de aprovação, com padrão `pendente`. Pode ser de um canal ou valer para o tenant (canal nulo).

### Pessoa do CRM

A pessoa do CRM é referência solta: o atendimento não importa nada do CRM. Excluir a pessoa zera só `lead_id` no contato e na conversa, e a linha continua. A regra exige PostgreSQL 15 ou superior, por causa da lista de colunas no `ON DELETE SET NULL`.

### Vínculo manual da conversa (S1-E06)

Quando a identificação não liga o contato a uma pessoa (duplicidade sem escolha, por exemplo), a equipe escolhe a pessoa no inbox.

- `GET /atendimento/conversas/:conversaId/pessoas-para-vinculo` com `busca` (texto, mínimo 2 caracteres) **ou** `ids` (até 20, separados por vírgula). `limite` padrão 10, máximo 20. Devolve as pessoas no formato do contrato C3 v2 (`pessoaId`, `nome`, `telefone`, `email`, `situacao`, `criadaEm`). Campo que o papel não lê sai `null`.
- `PUT /atendimento/conversas/:conversaId/pessoa` com `{ pessoaId }` liga a conversa e o contato à pessoa.
- Quem pode: MASTER, DONO e OPERADOR, com a flag `atendimento.inbox`. O BOT leva 403. O OPERADOR só mexe nas conversas suas e nas sem dono (outra conversa: 404).
- A busca e a escolha passam pela API pública do CRM (`buscarPessoasParaVinculo`, C3 v2): fora dela ficam a lixeira, as pessoas anonimizadas e as que estão só em pipeline oculto ao papel. Pessoa arquivada entra, com `situacao: 'arquivada'`, e pode ser escolhida.
- O vínculo só grava onde ainda não há pessoa. Conversa ou contato já ligados a outra pessoa: 409, nada muda. Já ligados à mesma pessoa: sucesso sem gravar e sem aviso.
- Gravado o vínculo, a conversa recebe o aviso `conversa` do tempo real (C12) e as telas releem pela API.
- Sem migração nova: usa `lead_id` de `conversas` e de `contatos_canal`.

### Exclusão e histórico

- Canal com contato ou conversa não é excluído: a exclusão é recusada e o canal se desativa pelo `estado`.
- Excluir a conversa leva as mensagens junto. Excluir o tenant leva tudo.
- Usuário excluído: a atribuição da conversa e o autor da mensagem viram nulos, e a linha fica.
- Duas tabelas de outros módulos apontavam para a conversa na 0001: `manipulation_flags` (IA) e `cobrancas_inchat` (pagamento in-chat). As FKs agora são compostas por tenant e mantêm a regra de exclusão de antes.
- A migration para se a 0001 tiver linha nas tabelas do atendimento: não apaga dado de ninguém.

### Mídia (B5)

A mídia da conversa vive no armazenamento privado do core (ver [Plataforma](plataforma.md), seção Armazenamento de arquivos). O atendimento guarda com `modulo: 'atendimento'` e decide quem lê pelo gancho `autorizarArquivo`.

- **Regra provisória, até as telas existirem (B9):** libera só quando o arquivo é do módulo `atendimento`, é do tenant do ator e o ator é uma pessoa do tenant (origem `usuario`, papel MASTER, DONO ou OPERADOR). O BOT não lê mídia. Atribuição e visibilidade da conversa ainda não entram na regra.
- Nenhuma rota nova: a URL assinada sai pela função do core, que as rotas do atendimento vão chamar.
- O `worker:atendimento` roda, a cada 15 min, o reprocesso das exclusões de arquivo que o provedor recusou.

### Webhook do WhatsApp (B6)

Contrato C8 (`docs/bot/contratos.md`). Um app da Meta para a plataforma inteira: o segredo do app (`WHATSAPP_APP_SECRET`) e o token de verificação (`WHATSAPP_VERIFY_TOKEN`) ficam no ambiente. O tenant sai só do `phone_number_id`, pela tabela de canais; o corpo do webhook nunca decide o tenant sozinho. A coluna `canais.verify_token` fica sem uso.

- **Rota:** `GET` e `POST /webhooks/atendimento/whatsapp`, sem login. Todo `/webhooks` tem limite de 1200 pedidos por minuto por IP (Redis; com o Redis fora, o limite some até ele voltar), corpo de até 1 MB e `Cache-Control: no-store`. O log guarda só o caminho, sem a query.
- **Verificação (GET):** `hub.mode = subscribe` e `hub.verify_token` igual ao do ambiente devolvem o `hub.challenge` em texto. Qualquer outra coisa, ou o ambiente sem token: 403.
- **Notificação (POST):** a assinatura `X-Hub-Signature-256` é conferida sobre os bytes exatos do corpo. Ausente ou inválida: 401 e nada processado. Sem `WHATSAPP_APP_SECRET`: 503. JSON quebrado: 400. `object` diferente de `whatsapp_business_account`: 200 e ignora. Válida: cada `changes[]` de `field = messages` vira um job na fila `atendimento-entrada` e a resposta 200 sai logo. Redis fora: 503, e a Meta reenvia.
- **Processamento (worker):** acha o canal pelo `phone_number_id`. Número desconhecido, canal não `ativo`, módulo inativo ou `atendimento.canal_whatsapp` desligada: descarta, com log só de ids e do motivo. Senão, para cada mensagem:
  - grava ou atualiza o contato pelo `wa_id`, com o nome do perfil (a chave de telefone fica nula; a normalização é do CRM);
  - a mensagem entra na conversa não resolvida (aberta ou pausada) do contato; sem uma, abre outra `aberta`. Uma conversa não resolvida por contato, garantida no banco;
  - a conversa guarda a última mensagem e o fim da janela de 24 h (horário da mensagem + 24 h), sem voltar no tempo se a mensagem chegar fora de ordem. O horário da mensagem é o `timestamp` da Meta, limitado ao horário do processamento;
  - mensagem com o mesmo id da Meta no canal não grava nada de novo (nem contato, nem conversa, nem horários), mas refaz os efeitos que faltam (idempotência);
  - tipos: texto grava o texto; imagem, áudio, vídeo e documento gravam a legenda (se houver) e pedem a mídia; figurinha, localização, contato, reação, botões, interativo e o resto gravam `outro`, sem conteúdo, com o tipo da Meta.
- **Pessoa do CRM (S1-B01):** contato sem pessoa pede ao CRM `identificarOuCriarPessoa` com o canal `whatsapp`, o telefone em E.164 (`+` e o `wa_id`; `+55` é Brasil) e o nome de perfil da Meta, se houver. Achou uma pessoa: liga ao contato e à conversa. Não achou: o CRM cria com origem WhatsApp (sem exigir a ação `pessoa.criar` do bot, D-C3-1) e a conversa fica ligada a ela, então toda conversa nova tem pessoa. Várias pessoas com o telefone: vale a regra de duplicidade do CRM; sem escolha (`avisar`), segue sem ligar até o vínculo manual. Sem bot (flag `crm.assistente` desligada), sem CRM, CRM inativo ou telefone recusado: segue sem ligar.
- **Palavra de saída (C7):** texto que, inteiro, sem espaços nas pontas, sem acento e em maiúsculas, seja `PARAR`, `SAIR`, `STOP` ou `CANCELAR`, de contato com pessoa, grava o opt-out de marketing no CRM (`registrarOptOut`, origem `whatsapp`, autor o bot). Sem pessoa ligada: nada. A confirmação ao cliente fica para a Sprint 1.
- **Status de entrega:** `sent`, `delivered`, `read` e `failed` da Meta atualizam a mensagem de saída do mesmo id: `enviado`, `entregue`, `lido`, `falhou`. No `failed`, `erro_codigo` recebe o código do contrato C9 (ex.: `destinatario_invalido`, pela mesma tabela do envio) e `erro_externo` o código cru (ex.: `meta:131026`); falha sem código fica sem os dois. Nunca regride: enviado < entregue < lido, e `falhou` só antes de `lido`. Se o status chega antes de o envio gravar o id da Meta (ou o envio ficou incerto), a mensagem é achada pela `referencia` que o envio mandou à Meta (`biz_opaque_callback_data`, o id da mensagem), só se ainda estiver `pendente` ou `enviando` no mesmo canal: ela ganha o id da Meta e fica `enviado`. Status de mensagem desconhecida é ignorado.
- **Mídia:** com `atendimento.midia` ligada, um job separado (`atendimento-midia`, 3 tentativas com espera crescente) busca o arquivo na Graph API com o token do canal e guarda pelo armazenamento do core. Tipo fora da lista, acima de 16 MB, recusado pelo armazenamento, canal sem token ou a última tentativa falhada: a mensagem fica com `erro_codigo = midia_indisponivel` e sem arquivo. Cota estourada: o arquivo fica `indisponivel` e a mensagem aponta para ele.
- **Efeitos refeitos na repetida (decisão do dono, 29/11/2026):** ligar a pessoa (se o contato ou a conversa ainda não tem), o opt-out (se o texto gravado é palavra de saída; o CRM mantém a data da primeira vez) e pedir a mídia (flag ligada, mensagem de mídia sem arquivo nem erro; o job tem id fixo e não duplica). Erro esperado do CRM (módulo inativo, telefone recusado, pessoa não encontrada, duplicidade) ou bot ausente: fica no log por código e o job segue. Erro inesperado (banco, rede, fila de mídia fora): o job falha e a nova tentativa, que cai no caminho da repetida, refaz só o que faltou.
- **Token do canal:** guardado cifrado (AES-256-GCM, `CANAL_TOKEN_KEY`). Sem a chave, cadastrar canal e baixar mídia respondem 503.

### Envio de mensagens (S1-A02)

Contrato C9 (`docs/bot/contratos.md`), CAN-01 e ENT-06 do sprint 1. O inbox, o bot e os templates enviam só pelo serviço de envio (`envio/services/envio.service.js`), que fala com o canal só pelo adaptador (`obterAdaptador(canais.tipo)`).

- **Rota:** `POST /atendimento/conversas/:conversaId/mensagens`. DONO e OPERADOR (MASTER e BOT recebem 403, conferido antes da flag), com `atendimento.inbox` ligada (sem ela, 403 `FEATURE_NOT_ENABLED`). O OPERADOR só envia em conversa que ele vê (dele ou sem dono, EQP-06); conversa invisível, de outro tenant ou inexistente: 404. Id que não é UUID: 400.
- **Corpo:** a mensagem no formato do C9, com `tipo` `texto`, `botoes`, `lista` ou `midia` (template não entra por aqui: é do fluxo do C10). Exemplos: `{ tipo: 'texto', texto, previaDeLink? }`; `{ tipo: 'botoes', texto, cabecalho?, rodape?, botoes: [{ id, titulo }] }`; `{ tipo: 'lista', texto, cabecalho?, rodape?, rotuloDoBotao, secoes: [{ titulo?, itens: [{ id, titulo, descricao? }] }] }`; `{ tipo: 'midia', midia: 'imagem'|'audio'|'video'|'documento', arquivoId, legenda?, nomeDoArquivo? }`; qualquer um aceita `respondendoA` (id da Meta de uma mensagem recebida). Campos fora do contrato são descartados.
- **Validação antes de gravar:** o `validar` do adaptador (limites da Cloud API: até 3 botões, 10 itens de lista, textos e títulos com teto) e, na mídia, o arquivo tem de ser do tenant, do módulo `atendimento`, estar disponível e caber no MIME e no tamanho do canal. Recusa: 400 com o campo e o código do C9 (`mensagem_invalida`, `nao_suportado` ou `midia_invalida`), nada gravado. Canal sem adaptador: 503.
- **Gravação prévia:** a mensagem é gravada `pendente` (direção `saida`, `tipo_envio` `manual` e o usuário, tipo `texto`, `interativo` ou o da mídia, o texto legível em `conteudo` e a mensagem do contrato em `conteudo_saida`) **antes** de ir à Meta, e a conversa avança a última mensagem. O id da linha é a `referencia` do envio.
- **Envio:** um `UPDATE` condicional passa de `pendente` para `enviando` (posse única: outra execução não chama o adaptador) e só então o adaptador envia, com canal e destinatário lidos da conversa gravada. Aceita pela Meta: `external_id` e `enviado` na mesma gravação. Falha:
  - definitiva (canal inativo ou em erro, flag desligada, destinatário inválido, fora da janela, token etc.): `falhou` no envio e na entrega, com o código do C9 em `erro_codigo` e o código cru em `erro_externo`;
  - transitória (rede, limite de taxa): volta a `pendente` (a fila do S1-A03 vai repetir; até lá, fica parada);
  - incerta (timeout, 5xx da Meta): fica `enviando`, sem repetir; o webhook resolve pela `referencia` (ver Status de entrega) e o prazo fica com o S1-A03.
- **Resposta:** 201 com `{ mensagemId, envioEstado, statusEntrega, externalId, erroCodigo }` (e `tentarAposMs` na falha transitória, quando o canal indica), também quando o canal recusou: a mensagem existe, com o motivo.
- **Log:** tenant, mensagem e código. Nunca destinatário, texto ou legenda.

### Cadastro de canais (B6)

Rotas `GET`, `POST` e `PUT /atendimento/canais`. Só DONO e MASTER (OPERADOR recebe 403, conferido antes da flag) e só com `atendimento.canal_whatsapp` ligada (sem ela, 403 `FEATURE_NOT_ENABLED`). Sem login, 401. Não há exclusão: o canal se desativa pelo `estado`.

- **`GET`:** os canais do tenant, do mais antigo ao mais novo.
- **`POST`:** cria (201). Corpo: `nome` (1 a 100), `phoneNumberId` (só dígitos, 5 a 30), `numeroExibicao` (até 30, opcional), `wabaId` (só dígitos, até 30, opcional), `token` (20 a 1000 caracteres, opcional) e `estado` (`ativo` ou `inativo`, padrão `inativo`). Campo desconhecido: 400.
- **`PUT /:id`:** os mesmos campos, parcial (ao menos um). `phoneNumberId` pode mudar. `numeroExibicao`, `wabaId` e `token` aceitam `null` para limpar. `estado: 'erro'` é recusado (só o sistema grava); um canal em `erro` segue em `erro` até alguém mandar `ativo` ou `inativo`.
- **Resposta:** `{ id, tipo, nome, numeroExibicao, phoneNumberId, wabaId, estado, tokenConfigurado, criadoEm, atualizadoEm }`. O token, cifrado ou não, nunca sai; `tokenConfigurado` diz se existe.
- **Regras:**
  - ativar (`estado: 'ativo'`) exige token já gravado ou enviado no mesmo corpo; senão 400 em `fields.estado`;
  - apagar o token (`token: null`) de canal ativo, ou que ficaria ativo, é recusado com 400 em `fields.token` ("Desative o canal antes de remover o token."); desativar e apagar no mesmo pedido funciona;
  - `phoneNumberId` é único no banco inteiro: número já cadastrado, em qualquer empresa, dá 409 "Este número já está cadastrado.", sem dizer de quem é;
  - canal de outro tenant ou inexistente: 404; id que não é UUID: 400;
  - o token é cifrado (AES-256-GCM) com `CANAL_TOKEN_KEY` antes de gravar; sem a chave, enviar token responde 503.

### Uso de IA (B7)

Contrato C6 (`docs/bot/contratos.md`). Toda chamada à IA passa por **um ponto só**, `gerarRespostaIA` (`services/ia.service.js`), que confere se pode usar, chama o provedor e registra o uso. Nenhum outro código fala com o provedor (um teste confere).

- **Provedor:** um só, compatível com a API da OpenAI (`POST {IA_BASE_URL}/chat/completions`, chave em `IA_API_KEY`, modelo em `IA_MODELO`). Produção: `gpt-4o-mini` na OpenAI. Testes: modelos da Groq no plano gratuito. `IA_BASE_URL` exige https (http só em localhost, para provedor local). Faltando uma das três variáveis, usar a IA responde 503 (a decisão de `podeUsarIA` não muda). Timeout de 30 s; rede, timeout, 429 e 5xx são erros transitórios, 4xx é definitivo.
- **Registro:** uma linha por chamada em `uso_ia` (migration `0073`): empresa, módulo, conversa (opcional; se a conversa for excluída, a linha fica sem ela), modelo, tokens de entrada, de saída e de cache, custo em centavos de real, versão da tabela de preços e instante. **Nunca** se grava nem se loga o prompt, as mensagens enviadas à IA ou a resposta: o log leva só ids, modelo, tokens e códigos.
- **Custo:** calculado na hora pela tabela de preços do código, versionada (`PRECOS_IA`, versão `2026-11-29`, preços conferidos nas páginas oficiais em 29/11/2026), em USD por 1 milhão de tokens:
  - `gpt-4o-mini`: entrada 0,15; entrada em cache 0,075; saída 0,60 (https://developers.openai.com/api/docs/pricing).
  - Groq gratuito, custo 0 (os tokens são contados): `openai/gpt-oss-20b`, `openai/gpt-oss-120b`, `llama-3.3-70b-versatile` e `llama-3.1-8b-instant`.
  - Câmbio fixo, versionado junto: R$ 6,00 por US$.
  - Os tokens de cache já estão dentro dos de entrada (como a OpenAI informa). Custo = (entrada − cache) × preço de entrada + cache × preço de cache + saída × preço de saída.
  - Modelo fora da tabela: a chamada é recusada (erro 503), sem chamar o provedor e sem registrar.
- **Fração de centavo:** o custo é guardado com 4 casas (`NUMERIC(14,4)`), então a soma do mês é exata; só a exibição arredonda.
- **Mês:** no fuso da empresa (`tenants.fuso_horario`): uma chamada às 23h30 de 31/10 em São Paulo conta em outubro.
- **Teto mensal por empresa:** definido pelo MASTER no painel. **Sem teto, a IA fica bloqueada** (`teto_nao_definido`); teto 0 também bloqueia (`teto_mensal`). A chamada que cruza o teto passa; a seguinte é barrada. A IA volta quando o mês vira (o gasto começa do zero) ou quando o MASTER sobe o teto acima do gasto do mês.
- **`podeUsarIA(tenantId)`:** `{ permitido: true }` ou `{ permitido: false, motivo }`, com motivo `ia_desligada` (módulo `atendimento` inativo ou flag `atendimento.ia` desligada), `teto_nao_definido` ou `teto_mensal`. Barrado, `gerarRespostaIA` devolve `{ semIA: true, motivo }` sem chamar o provedor: quem chama cai para o transbordo ou a mensagem fixa.
- **Falha do provedor:** o erro sobe e **nenhuma linha** é gravada. Resposta 200 sem `usage`: grava a linha com 0 e loga o aviso `usage_ausente`.
- **Avisos ao DONO (sino):** aos 80% e aos 100% do teto, **uma vez por mês e nível** (controle em `aviso_ia`, por empresa, mês e nível). Se uma chamada pula direto para 100%, só o aviso de 100% sai; o de 80% não vem depois. Barrar por `teto_mensal` também dispara o de 100% (uma vez). Teto 0 ou ausente não avisa. O aviso nunca derruba quem chama: falha vira log e a reserva é solta para tentar de novo. Textos aprovados:
  - 80%: título "Uso de IA em 80% do limite do mês"; corpo "O assistente já usou 80% do limite de IA deste mês. Ao chegar a 100%, ele passa a funcionar sem IA até o mês virar ou a plataforma ajustar o limite."
  - 100%: título "Limite de IA do mês atingido"; corpo "O assistente atingiu o limite de IA deste mês e passou a funcionar sem IA. Ele volta no início do próximo mês ou quando a plataforma ajustar o limite."
- **Rotas:**
  - `GET /atendimento/uso-ia?mes=AAAA-MM` (DONO e MASTER, módulo e flag `atendimento.ia`; mês padrão: o atual no fuso da empresa): `{ mes, totalCentavos, tetoCentavos, percentual, porModelo: [{ modelo, chamadas, tokensEntrada, tokensSaida, tokensCache, totalCentavos }], permitido, motivo? }`. `percentual` é cortado em 2 casas (nunca arredondado para cima) e é `null` sem teto ou com teto 0. Mês inválido: 400.
  - `GET /admin/atendimento/uso-ia?mes=` (só MASTER): todas as empresas com o módulo, do maior uso para o menor: `[{ tenantId, nome, totalCentavos, tetoCentavos, percentual, permitido, motivo? }]`. Sem `mes`, o mês atual de cada empresa.
  - `PUT /admin/tenants/:tenantId/atendimento/teto-ia` (só MASTER) com `{ tetoCentavos }`, inteiro maior ou igual a 0, ou `null` (sem teto, IA bloqueada): grava com o MASTER que alterou e devolve o uso do mês. Empresa inexistente: 404.

### Reconciliação

O `reconciliar` do módulo confere se o tenant tem o que o Assistente precisa: módulo `crm` ativo, flag `crm.assistente` ligada e usuário bot existente. Não escreve nada e não falha por falta: devolve o relatório, com as pendências por código (sem dado pessoal). Pendências relatadas: `crm_modulo_inativo`, `crm_assistente_desligado` e `usuario_bot_ausente`.

### Anonimização do titular (B8)

Contrato C4 (`docs/bot/contratos.md`). Quando o CRM anonimiza uma pessoa, o atendimento apaga o que guarda dela. O CRM grava a pendência na mesma transação, e o job do core chama o gancho `anonimizarTitular` do atendimento até dar certo (ver [Plataforma](plataforma.md), seção Anonimização em todos os módulos).

- **Alcance:** os contatos ligados à pessoa (`lead_id`), o contato sem pessoa de uma conversa ligada a ela, e as conversas ligadas a ela ou a um desses contatos. Vale para cada pessoa da cadeia mesclada que o CRM anonimizou. Contato ligado a outra pessoa nunca entra.
- **O que sai:** o conteúdo, a mensagem de saída guardada para o envio (`conteudo_saida`) e a transcrição das mensagens, a mídia (pelo armazenamento do core, que apaga o objeto no provedor; `arquivo_id` fica nulo), e do contato o nome do perfil e a chave de telefone. O `wa_id` do contato vira o marcador neutro `anonimizado:<id do contato>`.
- **Conversa aberta ou pausada:** vira `resolvida` na mesma transação, para não ficar na fila com um contato que não existe mais (decisão do dono, B8). As datas da conversa (criação e última mensagem) ficam.
- **O que fica:** as conversas, as mensagens sem conteúdo, o tipo, a direção, as datas, o canal, quem atendeu, o status de entrega e o uso de IA. As contagens por canal e por conversa continuam as mesmas.
- **Mídia que ainda ia chegar:** a mensagem de entrada com mídia fica `midia_indisponivel`. Um download em andamento não liga mais o arquivo à mensagem e o arquivo novo é excluído.
- **Mesmo número de novo:** a mensagem nova não acha o contato anonimizado. Nasce outro contato, com outra conversa, e o CRM não reidentifica a pessoa, porque o telefone dela foi apagado.
- **Idempotente:** a segunda execução devolve tudo zerado, sem erro. Roda mesmo com o módulo desligado na empresa, porque dado antigo também é dado pessoal.
- **Resultado:** só contagens (`conversas`, `conversasResolvidas`, `mensagens`, `midias`, `contatos`), que vão para a auditoria do core. Nada de dado pessoal em log ou pendência.
- **Provedor fora:** o arquivo fica com exclusão pendente e o reprocesso do worker (a cada 15 min) termina; a mensagem já não aponta para ele e a leitura não abre.

### Worker

O `worker:atendimento` (serviço `worker-atendimento` no `compose.yaml`) consome as filas `atendimento-entrada` (o que o webhook recebeu) e `atendimento-midia` (download da mídia) e, a cada 15 min, tenta de novo apagar no provedor os arquivos com exclusão pendente. Log só com ids e códigos de erro.

### Retenção

Conversa velha é apagada sozinha (S0-12, B8). O prazo é o `retencao_conversa_meses` da empresa; vazio vale 18 meses.

- **O que vence:** a conversa cuja última mensagem (ou a criação, se nunca teve mensagem) passou do prazo. Conversa com mensagem recente fica, mesmo criada há anos.
- **O que sai:** a conversa, as mensagens e a mídia (no armazenamento privado e na tabela de arquivos). O contato que fica sem nenhuma conversa também sai; o que ainda tem conversa viva fica.
- **O que fica:** o uso de IA (só perde a ligação com a conversa) e as conversas das outras empresas.
- **Quando roda:** o `worker:atendimento` roda a retenção ao subir e uma vez por dia, em todas as empresas que contrataram o módulo, ativo ou não: dado vencido sai de qualquer jeito. Em lotes de 100 conversas, uma rodada por vez.
- **Mídia:** sai do provedor antes da conversa. Se o provedor recusar, o arquivo fica com exclusão pendente e o reprocesso do worker (a cada 15 min) termina; a conversa sai do mesmo jeito.
- **Falha:** empresa que falha não para as outras; a rodada seguinte tenta de novo. O log leva só ids e contagens.

## Estado

| Feature                                                  | Back                                                                                | Front                 | Flag                                               | Origem     |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------- | -------------------------------------------------- | ---------- |
| Módulo `atendimento` e catálogo de flags                 | pronto (esqueleto)                                                                  | não se aplica         | sempre registrado; flags desligadas                | B4         |
| Tabelas de canal, contato, conversa, mensagem e template | pronto (migration 0070)                                                             | não se aplica         | sem flag própria                                   | B4         |
| Reconciliação de dependências do CRM                     | pronto; só relata                                                                   | não se aplica         | sem flag própria                                   | B4         |
| Worker `worker-atendimento`                              | filas de entrada e de mídia; reprocesso de exclusões                                | não se aplica         | sem flag própria                                   | B4–B6      |
| Webhook da Meta e recebimento de mensagens               | pronto (migration 0072)                                                             | não se aplica         | `atendimento.canal_whatsapp`                       | B6         |
| Status de entrega das mensagens de saída                 | pronto; código do C9 e código cru da Meta                                           | não se aplica         | `atendimento.canal_whatsapp`                       | B6, S1-A02 |
| Envio: texto, botões, lista e mídia                      | pronto (migration 0074); envio direto, sem fila ainda                               | inbox (S1-E01)        | `atendimento.inbox` e `atendimento.canal_whatsapp` | Sprint 1   |
| Palavra de saída (opt-out pelo canal)                    | pronto; sem confirmação ao cliente                                                  | não se aplica         | `atendimento.canal_whatsapp`                       | B6         |
| Download da mídia recebida                               | pronto                                                                              | não se aplica         | `atendimento.midia`                                | B6         |
| Cadastro de canais                                       | pronto (`/atendimento/canais`); DONO e MASTER                                       | não se aplica         | `atendimento.canal_whatsapp`                       | B6         |
| Armazenamento de mídia e FK de `arquivo_id`              | pronto (core, migration 0071); regra de leitura provisória                          | não se aplica         | `atendimento.midia`                                | B5         |
| Medição de uso de IA, teto mensal e avisos               | pronto (migration 0073); rota da empresa e rotas do MASTER                          | sem tela              | `atendimento.ia`                                   | B7         |
| Retenção das conversas (apaga o vencido, com mídia)      | pronto; job diário no worker                                                        | não se aplica         | sem flag própria                                   | B8         |
| Anonimização do titular (conteúdo, mídia e contato)      | pronto; gancho chamado pelo job do core                                             | não se aplica         | sem flag própria                                   | B8         |
| Base de conhecimento: FAQ e dados fixos (BC-01, BC-11)   | pronto (`/atendimento/conhecimento`); só DONO; grava e invalida o cache do contexto | tela em Configurações | `atendimento.ia`                                   | S1-C06     |
| IA (respostas, modo sombra e autopilot)                  | não existe                                                                          | não se aplica         | `atendimento.ia`                                   | Sprint 1   |
| Vínculo manual da conversa à pessoa (S1-E06)             | pronto (rotas do inbox; sem migração)                                               | plano do front S1-E06 | `atendimento.inbox`                                | Sprint 1   |
| Telas do atendimento                                     | não existem                                                                         | plano do front no B9  | ver flags acima                                    | B9         |

## Regras e limites

**Quem pode**

- Envio pelo inbox: DONO e OPERADOR, com `atendimento.inbox`; o OPERADOR só nas conversas que vê. O webhook não tem login: quem chama se prova pela assinatura da Meta.
- Uso de IA da empresa: DONO e MASTER, com a flag `atendimento.ia`. O teto é só do MASTER (rotas sob `/admin`); DONO e OPERADOR recebem 403.
- Mídia: só pessoa do tenant lê (regra provisória do B5); o BOT não lê.

**Números e valores fechados**

- Um `phone_number_id` por canal, no banco inteiro.
- Um contato por canal e `wa_id`. Um `external_id` por canal, em qualquer mensagem.
- Estado do canal: `ativo`, `inativo` (padrão) ou `erro`.
- Modo de IA da conversa: `shadow` (padrão), `autopilot` ou `desativado`.
- Faixa de migrations do módulo: `0070` a `0089`.
- Uma conversa não resolvida (aberta ou pausada) por contato.
- Webhook: 1200 pedidos por minuto por IP, corpo até 1 MB. Fila de entrada: 5 tentativas; fila de mídia: 3 tentativas, espera crescente. Graph API: 15 s de limite por chamada.
- Palavras de saída: `PARAR`, `SAIR`, `STOP`, `CANCELAR` (o texto inteiro).
- IA: timeout de 30 s por chamada; teto mensal inteiro em centavos de real (até 2.147.483.647); custo com 4 casas; avisos aos 80% e 100%, um por mês e nível; câmbio R$ 6,00 por US$ e tabela de preços versão `2026-11-29`.

**Decisões do dono (29/11/2026)**

- Uso de IA (B7): produção em `gpt-4o-mini` (OpenAI), testes em modelos gratuitos da Groq; provedor único compatível com a API da OpenAI (`IA_BASE_URL`, `IA_API_KEY`, `IA_MODELO`); tabela de preços versionada em constante, com câmbio fixo de R$ 6,00 por US$; custo em fração de centavo; teto mensal por empresa definido pelo MASTER, e sem teto a IA fica bloqueada; avisos ao DONO aos 80% e 100%, uma vez por mês; mês no fuso da empresa.

- Módulo com key `atendimento`, nome "Atendimento".
- Flags `atendimento.canal_whatsapp`, `atendimento.midia` e `atendimento.ia`, todas desligadas por padrão.
- O atendimento não cria o bot; o bot nasce só com `crm.assistente`.
- A pessoa do CRM é referência solta, com `ON DELETE SET NULL` só na coluna `lead_id`.
- Canal com histórico não é excluído: desativa-se por estado.
- Um app da Meta para a plataforma: segredo e token de verificação no ambiente; o tenant sai do `phone_number_id`. `canais.verify_token` sem uso.
- `/webhooks` fora de `/public`: 1200/min por IP, corpo até 1 MB.
- A mensagem entra na conversa não resolvida do contato; sem uma, abre outra. Janela de 24 h a partir da mensagem recebida.
- Tipos novos `video` e `outro`, com `tipo_externo`.
- Palavra de saída grava opt-out só de contato ligado a pessoa; a confirmação ao cliente fica para a Sprint 1.
- Canal inativo, módulo inativo, flag desligada ou número desconhecido: descarta com 200 à Meta.
- Mídia em job separado, 3 tentativas; falha final, acima do teto ou recusa do armazenamento: `midia_indisponivel`.
- Cadastro de canais só por DONO e MASTER e só com `atendimento.canal_whatsapp`, com o token cifrado por `CANAL_TOKEN_KEY`. Ativar exige token; apagar o token de canal ativo é recusado; `phoneNumberId` é único no banco inteiro (409). Sem exclusão de canal.

## Fica de fora

| Item                                                            | Motivo                                                                                                    | Quando volta |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------ |
| Confirmação ao cliente da palavra de saída                      | Exige envio de mensagem                                                                                   | Sprint 1     |
| Fila de envio com retentativa, prazo do envio incerto e ordem   | S1-A03 e S1-A04; hoje o envio é direto e a falha transitória fica `pendente`                              | Sprint 1     |
| Janela de 24 h antes de enviar e aviso em tempo real do envio   | S1-A08 e S1-A09                                                                                           | Sprint 1     |
| Normalização da chave de telefone do contato (`chave_telefone`) | A regra é do CRM; hoje o CRM é consultado pelo telefone                                                   | Sem data     |
| Pessoa de contato com número estrangeiro                        | O CRM recusa telefone fora do formato brasileiro; o contato fica sem pessoa (decisão do dono, 29/11/2026) | Sprint 1     |
| Excluir canal sem histórico                                     | Não pedido na Sprint 0; canal com histórico já não é excluído, só desativado                              | Sem data     |
| IA: respostas, modo sombra e autopilot                          | Marco próprio (a medição de uso já existe)                                                                | Sprint 1     |
| Embeddings (Gemini) e RAG                                       | `registrarUsoIA` já aceita outro `modulo` e `modelo`, mas não há adapter de embeddings                    | Marco do RAG |
| Carteira recarregável de IA                                     | Hoje só o teto mensal; quando existir, o aviso de 100% oferecerá a recarga                                | Sem data     |
| Tela do uso de IA (empresa e MASTER)                            | Só as rotas                                                                                               | B9           |
| Telas (inbox, canal, templates)                                 | O plano do front sai no B9                                                                                | B9           |
| Envio e sincronização de templates HSM com a Meta               | Sem marco definido                                                                                        | Sem data     |
| Instagram                                                       | Decisão do roadmap do bot                                                                                 | Sprint 2     |

## Ideias de expansão e refinamento

> Sugestões para decidir, não decisões.

Nenhuma ideia registrada ainda.

## Mapa técnico

- **Módulo**: `src/modules/nucleo/atendimento/index.js` (objeto `atendimentoModule`), registrado em `src/api/modules.js`.
- **Constantes**: `src/modules/nucleo/atendimento/constants.js`. Os valores espelham os CHECKs da migration; mudar um é mudar o outro.
- **Reconciliação**: `src/modules/nucleo/atendimento/services/reconcile.service.js`, com `moduloAtivo`, `featureAtiva` e `buscarUsuarioBot` do core.
- **Webhook**: rota em `controllers/webhook.controller.js` (`registerWebhooks`); assinatura, verificação e fila em `services/webhook.service.js`; processamento em `services/entrada.service.js` (`processarEntrada`); mídia em `services/midia.service.js` (`baixarMidia`); token do canal em `services/canal-token.service.js` (`cifrarTokenDoCanal`, `decifrarTokenDoCanal`). Adapters: `canais.repository.js`, `entrada.repository.js`, `midia.repository.js`, `filas.repository.js` e `graph-api.provider.js`. O escopo `/webhooks` (corpo cru, limite, cabeçalhos) é do `src/api/app.js`; a cifra, de `src/core/crypto/cifra.js`.
- **Cadastro de canais**: `controllers/canais.controller.js` (rotas, no `registerRoutes`), `schemas/canais.schema.js` (Zod), `services/canais.service.js` (regras e 409) e `adapters/canais-cadastro.repository.js` (SQL, sempre no tenant). Testes: `controllers/canais.routes.test.js`, `services/canais.service.test.js` e `canais.db.test.js`; o aceite do webhook (C8) com banco está em `webhook.db.test.js`.
- **Envio (S1-A02)**: `envio/registro.js` (ligado no `index.js`), `envio/controllers/envio.controller.js` (rota), `envio/schemas/envio.schema.js` (envelope), `envio/services/envio.service.js` (`registrarMensagemDeSaida`, `processarEnvio`, `enviarMensagem`), `envio/mensagem.js` (funções puras: tipo gravado, texto legível, cópia só com os campos do C9), `envio/adapters/envio.repository.js` (SQL: gravação prévia, posse, conclusão e falha) e `envio/constants.js`. O adaptador do canal está em `canais/` (C9). Testes: `envio/mensagem.test.js`, `envio/services/envio.service.test.js`, `envio/services/envio.whatsapp.test.js` (com o adaptador real e a Graph falsa), `envio/controllers/envio.routes.test.js` e `envio.db.test.js` (com `CRM_DB_TESTS=1`).
- **Uso de IA**: `services/ia.service.js` (`gerarRespostaIA`, o ponto único), `services/uso-ia.service.js` (`registrarUsoIA`, `obterUsoMensal`, `podeUsarIA`, teto e avisos), `services/uso-ia.calculo.js` (custo, percentual e mês, funções puras), `adapters/ia-openai-compat.provider.js` (o único que chama o provedor, com `fetch`), `adapters/uso-ia.repository.js` (SQL), `schemas/uso-ia.schema.js` e `controllers/uso-ia.controller.js` (a rota da empresa no `registerRoutes` e as do MASTER no `registerAdminRoutes`). Tabela de preços e textos dos avisos em `constants.js`. Testes: `services/uso-ia.calculo.test.js`, `services/ia.service.test.js`, `adapters/ia-openai-compat.provider.test.js`, `controllers/uso-ia.routes.test.js` e `uso-ia.db.test.js` (os quatro testes de aceite do C6, com `CRM_DB_TESTS=1`).
- **Base de conhecimento (S1-C06)**: `conhecimento/controllers/edicao.controller.js` (rotas só DONO, flag `atendimento.ia`: `GET /atendimento/conhecimento` devolve FAQ com inativas, dados fixos e limites; `POST/PUT/DELETE` em `/faq[/:id]` e `/dados-fixos[/:id]`), `conhecimento/schemas/edicao.schema.js` (formato), `conhecimento/services/edicao.service.js` (limites do C11 com 400 e o campo, 404 para id de outro tenant, e `invalidarContextoDoNegocio` depois de toda gravação, para a edição valer na próxima resposta) e `conhecimento/adapters/edicao.repository.js` (SQL). A FAQ inativa não conta no limite de 100 nem entra no contexto; o item novo vai para o fim da ordem. Testes: `edicao.service.test.js` (prova gravar → cache invalidado → `obterContextoDoNegocio` com o valor novo) e `edicao.routes.test.js`.
- **Payloads de teste**: `src/modules/nucleo/atendimento/__fixtures__/` (texto, imagem, figurinha e os três status, no formato da Meta, com dados fictícios; `assinar` e `valueDaFixture` em `index.js`).
- **Migration**: `prisma/migrations/0070_atendimento_base/migration.sql`. Troca as tabelas `conversas`, `mensagens` e `templates_hsm` da 0001. A `0071_atendimento_arquivo_fk` põe a FK de `mensagens.arquivo_id`. A `0072_atendimento_webhook` traz `video`, `outro`, `tipo_externo` e o índice único da conversa não resolvida por contato. A `0073_atendimento_uso_ia` traz `uso_ia`, `config_ia` e `aviso_ia`, as três com RLS. A `0074_atendimento_envio` traz o tipo `interativo` e, em `mensagens`, `envio_estado`, `envio_iniciado_em`, `conteudo_saida` e `erro_externo`, com o índice dos envios em aberto.
- **Mídia**: `src/modules/nucleo/atendimento/services/arquivos.service.js` (gancho `autorizarArquivo`); armazenamento em `src/core/armazenamento/`.
- **Anonimização (C4)**: `services/anonimizacao.service.js` (gancho `anonimizarTitular`, registrado no `index.js`) e `adapters/anonimizacao.repository.js` (alcance e SQL, numa transação). O mecanismo é `src/core/anonimizacao/`; o aceite com banco está em `src/core/anonimizacao/anonimizacao.db.test.js`.
- **Worker**: `src/workers/atendimento.worker.js`; script `worker:atendimento` no `package.json`; serviço `worker-atendimento` no `compose.yaml`.
- **Vínculo manual (S1-E06)**: `inbox/registro.js` (chamado pelo `registerRoutes`), `inbox/controllers/vinculo.controller.js` (rotas e papel), `inbox/services/vinculo.service.js` (visibilidade da conversa, conferência da pessoa pelo CRM, conflito e aviso), `inbox/adapters/vinculo.repository.js` (leitura da conversa e gravação do vínculo) e `inbox/schemas/vinculo.schema.js`. A busca e a conferência da pessoa são `buscarPessoasParaVinculo` em `src/modules/nucleo/crm/services/api-publica.service.js` (consulta em `crm/adapters/crm-api-publica.repository.js`). Testes: `inbox/services/vinculo.service.test.js`, `inbox/controllers/vinculo.routes.test.js` e o bloco S1-E06 em `crm/services/api-publica.service.test.js`.
- **Testes**: `src/modules/nucleo/atendimento/atendimento.test.js`, `controllers/webhook.routes.test.js` e `services/*.test.js` (unitários) e `atendimento.db.test.js` (banco, com `CRM_DB_TESTS=1`).
