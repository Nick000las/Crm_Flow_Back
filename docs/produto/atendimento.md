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
- Quem pode: a busca, MASTER, DONO e OPERADOR; o vínculo (`PUT`), só DONO e OPERADOR (o MASTER só lê, S1-E05: 403). Com a flag `atendimento.inbox`. O BOT leva 403. O OPERADOR só mexe nas conversas suas e nas sem dono (outra conversa: 404).
- A busca e a escolha passam pela API pública do CRM (`buscarPessoasParaVinculo`, C3 v2): fora dela ficam a lixeira, as pessoas anonimizadas e as que estão só em pipeline oculto ao papel. Pessoa arquivada entra, com `situacao: 'arquivada'`, e pode ser escolhida.
- O vínculo só grava onde ainda não há pessoa. Conversa ou contato já ligados a outra pessoa: 409, nada muda. Já ligados à mesma pessoa: sucesso sem gravar e sem aviso.
- Gravado o vínculo, a conversa recebe o aviso `conversa` do tempo real (C12) e as telas releem pela API.

### Pessoa arquivada: o bot lê, não grava (S1-B11)

- O CRM recusa toda escrita do Assistente em pessoa arquivada (409, `details.motivo: 'pessoa_arquivada'`; ver [Assistente do CRM](crm-assistente.md)). O CRM não conhece o atendimento: o aviso é feito aqui.
- `services/avisar-pessoa-arquivada.service.js`: `avisarSeRecusadaPorPessoaArquivada(erro, tenantId, pessoaId)` vai no `catch` de toda escrita do bot no CRM; se o erro é essa recusa, avisa cada conversa aberta ou pausada da pessoa com o aviso `aviso` e `codigo: 'pessoa_arquivada'` (C12) e devolve `true`. Nunca lança. Quem ligar uma escrita nova do bot (S1-B06, B07, B09, B10) deve usá-la.
- Na entrada, quando a identificação devolve `situacao: 'arquivada'`, a conversa é ligada à pessoa e também recebe esse aviso.
- O opt-out do cliente continua sendo registrado em pessoa arquivada.
- Sem migração nova: usa `lead_id` de `conversas` e de `contatos_canal`.

### Resumo da conversa na ficha (S1-B10, CRM-06, CRM-11)

Ao encerrar a conversa (ou ao fim de um ciclo), o encerramento gera o resumo com a IA e o grava na ficha da pessoa por `registrarResumoDaConversa(ator, pessoaId, { conversaId, resumo, periodo? })`, da API pública do CRM. Vira uma atividade concluída do tipo WhatsApp e zera o "esfriando" da pessoa. Chamar de novo para a mesma conversa e o mesmo `periodo` não duplica. Conversa sem pessoa, ou pessoa arquivada ou anonimizada (`{ registrada: false }`), não grava nada: o encerramento segue normalmente. A geração do resumo e a chamada ainda não estão ligadas (orquestrador do bot); só a gravação existe. Detalhes em [Assistente do CRM](crm-assistente.md).

### Inbox: lista de conversas e mensagens (S1-E01)

INB-01 e INB-02 do sprint 1. A tela lê pela API; o tempo real (C12) só avisa, com ids, e a tela relê estas rotas.

- `GET /atendimento/conversas?escopo=&recorte=&status=&limite=&cursor=`: as conversas que o leitor vê, da atividade mais recente para a mais antiga (última mensagem; sem mensagem, a criação), com o id como desempate. `escopo`: `todas` (padrão), `minhas` ou `sem_dono`. `recorte` (INB-03): `com_bot` (`modo_ia = autopilot` sem transbordo pendente), `aguardando_humano` (`conversas.aguardando_humano_desde` preenchido, S1-D04) ou `aguardando_aprovacao` (há rascunho do bot pendente, S1-D01; filtro do S1-D03); todos excluem a resolvida e somam-se ao escopo e ao status. Cada item traz `transbordo` (`{ desde, gatilho, motivo, termo }`ou`null`) e `rascunhoPendenteId`(S1-D01).`status`: um ou mais entre `aberta`, `pausada`e`resolvida`, separados por vírgula (sem ele, todos). `limite` padrão 20, máximo 50.
- `GET /atendimento/conversas/contagens` (INB-03, S1-D03): `{ minhas, semDono, comBot, aguardandoHumano, aguardandoAprovacao, encerradas }`, numa consulta só, no recorte de quem pede (EQP-06, hoje `recorteDoLeitor` com `todas`; quando a tarefa de visibilidade centralizar a regra, as contagens seguem a mesma). Todas, exceto `encerradas`, excluem a resolvida; `comBot` e `aguardandoHumano` são disjuntas (sombra ou desativado sem transbordo não entram em nenhuma das duas). Rota fixa, registrada antes de `/atendimento/conversas/:conversaId`. Mesmo papel e flag da lista.
- Cada item: `id`, `status`, `modoIa`, `canal` (`id`, `nome`, `tipo`), `contato` (`id`, `nomePerfil`, `telefone` em E.164), `pessoa` (`id`, `nome`, `situacao`, ou `null`), `oportunidade` (S1-E08, abaixo), `responsavel` (`id`, `nome`, ou `null`), `ultimaMensagem` (`id`, `direcao`, `tipo`, `resumo` com até 120 caracteres, `statusEntrega`, `envioEstado`, `em`, ou `null`) e `atividadeEm`.
- **Contexto da venda (S1-E08):** `oportunidade` é a oportunidade aberta mais recente da pessoa ligada, `{ oportunidadeId, pipelineId, pipelineNome, etapaId, etapaNome, valor, moeda }`, ou `null` (sem pessoa, sem oportunidade aberta, pipeline oculto ao papel, CRM recusando o leitor, ou papel sem o campo Status no CRM). `valor` sai `null` se o papel não lê o campo Valor; `moeda` é sempre `BRL` (o CRM não tem coluna de moeda). Vem de `resumirOportunidadesAbertas(ator, pessoaIds)` da API pública do CRM: uma consulta por lote de até 20 pessoas (`crm-oportunidades.repository.js`, `DISTINCT ON (lead_id)`), sem N+1; exige `pessoa.ler` e origem humana. `etapaId` é a chave do status. A troca de etapa não tem rota no atendimento: o front chama `PATCH /crm/oportunidades/:id/status` com `{ status: etapaId }`. Testes: `inbox.service.test.js`, bloco S1-E08 de `api-publica.service.test.js` e `crm/public-api.db.test.js` (com `CRM_DB_TESTS=1`).
- `GET /atendimento/conversas/:conversaId`: o cabeçalho, no mesmo formato, mais `criadaEm` e `janelaAbertaAte` (por enquanto `null`; o S1-A08 liga).
- `GET /atendimento/conversas/:conversaId/mensagens?limite=&cursor=`: da mais nova para a mais antiga, `limite` padrão 30, máximo 100. Cada mensagem: `id`, `direcao`, `tipo`, `tipoExterno`, `conteudo` (o texto legível; no template é o texto renderizado, gravado desde o S1-F04, e fica `null` nos anteriores), `transcricao`, `template` (`{ nome }` na de template), `midia` (`arquivoId`, `mime`, `nome`, `disponivel`, ou `null`: nunca URL, a leitura é pela rota do armazenamento, C5), `autor` (`tipo`: `cliente`, `atendente`, `bot` ou `sistema`, com `usuarioId` e `nome` do atendente), `statusEntrega`, `envioEstado`, `erroCodigo`, `erroMotivo` (por enquanto `null`; o S1-A05 liga), `respondendoA` (o id da mensagem citada, se estiver gravada) e `criadaEm`.
- Paginação: a resposta é `{ itens, proximoCursor }`; `proximoCursor` é `null` na última página. O cursor é opaco, guarda o instante com microssegundos e o id, e só vale na lista em que nasceu (cursor ilegível ou de outra lista: 400). Conversa que sobe por mensagem nova entre duas páginas aparece na releitura do topo, não na página seguinte.
- Quem pode: MASTER, DONO e OPERADOR, com a flag `atendimento.inbox`; o BOT leva 403. Visibilidade (EQP-06, `inbox/visibilidade.js`): a gestão vê todas; o OPERADOR, as suas e as sem dono. Conversa que o leitor não vê, de outro tenant ou inexistente: 404.
- `statusEntrega` só existe na saída: a mensagem de entrada sai com `null`.
- Pessoa vinculada: nome e situação só pela API pública do CRM (`buscarPessoasParaVinculo` com os ids da página, em lotes de 20). Pessoa que o CRM não devolve ao papel (lixeira, anonimizada, pipeline oculto) sai com `nome: null`. CRM recusando o leitor (403): a lista sai sem nomes, sem falhar.
- Telefone: o inbox mostra o `wa_id` em E.164. Telefone oculto ao papel no CRM (`listarCamposLegiveis`, S1-F03) sai `null` aqui. Contato anonimizado: `null`.
- Sem contador de não lidas: não há dado de leitura pela equipe ainda. Sem busca por nome ou telefone (não está no INB-01/02). Os filtros com contagem são do S1-E02.
- Sem migração nova. A lista ordena pela atividade sem índice próprio; no volume do piloto o custo é baixo (ver Ideias de expansão).

### Atribuir e transferir conversa (S1-E03, INB-08)

Migration 0095: `conversa_eventos` (histórico; RLS por tenant, FK composta para a conversa e para autor, origem e destino, que viram nulos se o usuário sair). O dono continua em `conversas.usuario_atribuido_id`.

- `POST /atendimento/conversas/:conversaId/atribuir` com `{ paraUsuarioId? }`: sem o campo, pega para si; o DONO pode atribuir a outra pessoa. O OPERADOR só pega conversa sem dono (conversa de outro nem aparece para ele: 404). Já ser o dono: sucesso com `alterou: false`, sem evento e sem aviso.
- `POST /atendimento/conversas/:conversaId/transferir` com `{ paraUsuarioId, nota? }` (nota até 500 caracteres, espaços cortados): o OPERADOR transfere as suas; o DONO, qualquer uma. Transferir para o dono atual: 400.
- Destino: usuário ativo do tenant, DONO ou OPERADOR (MASTER, inativo e de outro tenant: 400). MASTER só lê: 403 nas duas ações.
- Corrida: a troca é um `UPDATE` condicional ao dono lido (`IS NOT DISTINCT FROM`) na mesma transação do evento. Quem perde recebe 409 e nada é gravado (prova em `inbox/atribuicao.db.test.js`).
- `GET /atendimento/conversas/:conversaId/historico`: eventos do mais antigo ao mais novo (até 200), com `tipo` (`atribuicao` ou `transferencia`), `autor`, `de`, `para` (`{ id, nome }` ou `null`), `nota` e `criadoEm`. Lê quem vê a conversa, MASTER incluso.
- `GET /atendimento/usuarios-para-transferencia`: DONO e OPERADOR ativos, para o seletor do front.
- Depois de gravar, avisa pelo C12 (`atribuicao`, com `responsavelAnteriorId`); o `atendimento:acesso-revogado` do socket já é decidido por `quemPerdeuAcesso` (S1-A09). A visibilidade não foi alterada (S1-E05).

### Exclusão e histórico

- Canal com contato ou conversa não é excluído: a exclusão é recusada e o canal se desativa pelo `estado`.
- Excluir a conversa leva as mensagens junto. Excluir o tenant leva tudo.
- Usuário excluído: a atribuição da conversa e o autor da mensagem viram nulos, e a linha fica.
- Duas tabelas de outros módulos apontavam para a conversa na 0001: `manipulation_flags` (IA) e `cobrancas_inchat` (pagamento in-chat). As FKs agora são compostas por tenant e mantêm a regra de exclusão de antes.
- A migration para se a 0001 tiver linha nas tabelas do atendimento: não apaga dado de ninguém.

### Mídia (B5)

A mídia da conversa vive no armazenamento privado do core (ver [Plataforma](plataforma.md), seção Armazenamento de arquivos). O atendimento guarda com `modulo: 'atendimento'` e decide quem lê pelo gancho `autorizarArquivo`.

- **Regra de leitura (S1-E05, EQP-06; trocou a provisória do B5):** o arquivo tem de ser do módulo `atendimento` e do tenant do ator. Uma pessoa do tenant (origem `usuario`, MASTER, DONO ou OPERADOR) lê se vê alguma conversa com mensagem que usa o arquivo, pela mesma regra da conversa (`inbox/visibilidade.js`): a gestão (DONO, MASTER) vê tudo; o OPERADOR, as conversas suas e as sem dono. Arquivo que ainda não está em mensagem (upload não enviado): só a gestão. O ator `sistema` (envio pelo canal, transcrição) lê o do próprio tenant. O BOT não lê mídia. Código: `services/arquivos.service.js` chama `inbox/services/midia.service.js#podeVerArquivo`.
- **Rota de leitura (S1-E05):** `GET /atendimento/conversas/:conversaId/mensagens/:mensagemId/midia`, MASTER, DONO e OPERADOR com `atendimento.inbox` (o BOT leva 403). Responde 200 com `{ url, expiraEm, mime, nome, tamanho }`: URL assinada do armazenamento (`urlAssinada`, 300 s), `nome` só quando o envio o guardou (documento), senão `null`. Conversa inexistente, de outro tenant ou fora do alcance do leitor: 404 (nunca 403, para não revelar que existe). Mensagem que não é da conversa, sem mídia ou com mídia que nunca chegou (`indisponivel`): 404. Arquivo excluído ou com a retenção do armazenamento vencida: 410 `MIDIA_EXPIRADA`. Ids que não são UUID: 400. Armazenamento fora: 503.
- **Reenvio de arquivo (S1-E05):** no envio por uma pessoa, o `arquivoId` que já está em mensagem de conversa que ela não vê é recusado como `midia_invalida` (400, igual a arquivo inexistente). Upload ainda não enviado passa: o armazenamento não guarda a conversa de origem, então quem conhece o id de um upload alheio ainda não enviado consegue usá-lo (o id é UUID aleatório e só volta a quem subiu).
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
- **Palavra de saída (C7, S1-B04):** texto que, inteiro, sem espaços nas pontas, sem acento e em maiúsculas, seja `PARAR`, `SAIR`, `STOP` ou `CANCELAR` grava o opt-out de marketing no CRM (`registrarOptOut`, origem `whatsapp`, autor o bot). A entrada garante a pessoa antes (`identificarOuCriarPessoa`, pelo telefone E.164): contato novo ganha pessoa e recebe o opt-out. Duplicidade sem escolha (`avisar`): opt-out em todos os candidatos (D-C3-7). Sem bot, o texto fica gravado, sem nada no CRM, e o opt-out é aplicado na próxima mensagem do contato em que houver pessoa e bot (lê as palavras de saída anteriores do contato, sem migration). Quem já está em opt-out, ou anonimizada, não recebe nova gravação. **Confirmação (S1-B05, PRO-12):** ao registrar um opt-out novo (não na entrega repetida, nem se já estava em opt-out), a entrada manda ao cliente uma frase curta pelo envio normal (`enviarMensagem`: texto, `tipo_envio` `automacao`, sem usuário; `CONFIRMACAO_DO_OPT_OUT` em `envio/constants.js`). Uma confirmação por conversa, mesmo com vários candidatos. Nunca duplica (a repetição já encontra o opt-out); se o processo cair entre o opt-out e a gravação, a confirmação se perde. Falha da confirmação (janela fechada, conversa sumida) vai só ao log, por código.
- **Status de entrega:** `sent`, `delivered`, `read` e `failed` da Meta atualizam a mensagem de saída do mesmo id: `enviado`, `entregue`, `lido`, `falhou`. No `failed`, `erro_codigo` recebe o código do contrato C9 (ex.: `destinatario_invalido`, pela mesma tabela do envio) e `erro_externo` o código cru (ex.: `meta:131026`); falha sem código fica sem os dois. Nunca regride: enviado < entregue < lido, e `falhou` só antes de `lido`. Se o status chega antes de o envio gravar o id da Meta (ou o envio ficou incerto), a mensagem é achada pela `referencia` que o envio mandou à Meta (`biz_opaque_callback_data`, o id da mensagem), só se ainda estiver `pendente` ou `enviando` no mesmo canal: ela ganha o id da Meta e fica `enviado`. Status de mensagem desconhecida é ignorado.
- **Mídia:** com `atendimento.midia` ligada, um job separado (`atendimento-midia`, 3 tentativas com espera crescente) busca o arquivo na Graph API com o token do canal e guarda pelo armazenamento do core. Tipo fora da lista, acima de 16 MB, recusado pelo armazenamento, canal sem token ou a última tentativa falhada: a mensagem fica com `erro_codigo = midia_indisponivel` e sem arquivo. Cota estourada: o arquivo fica `indisponivel` e a mensagem aponta para ele.
- **Efeitos refeitos na repetida (decisão do dono, 29/11/2026):** ligar a pessoa (se o contato ou a conversa ainda não tem), o opt-out (se o texto gravado é palavra de saída; o CRM mantém a data da primeira vez) e pedir a mídia (flag ligada, mensagem de mídia sem arquivo nem erro; o job tem id fixo e não duplica). Erro esperado do CRM (módulo inativo, telefone recusado, pessoa não encontrada, duplicidade) ou bot ausente: fica no log por código e o job segue. Erro inesperado (banco, rede, fila de mídia fora): o job falha e a nova tentativa, que cai no caminho da repetida, refaz só o que faltou.
- **Token do canal:** guardado cifrado (AES-256-GCM, `CANAL_TOKEN_KEY`). Sem a chave, cadastrar canal e baixar mídia respondem 503.

### Transcrição de áudio (S1-C05, ENT-02, INB-22)

- Depois que o áudio recebido é guardado, o job de mídia enfileira `atendimento-transcricao` (3 tentativas, espera crescente, `jobId` = tenant + mensagem). O job lê os bytes pelo C5 com o ator `sistema`, chama `transcreverAudioIA` (teto conferido antes do provedor, uso registrado em minutos) e grava o texto em `mensagens.transcricao`, que o inbox mostra abaixo do player.
- Idempotente: mensagem com texto, sem arquivo ou já marcada não refaz. Teto de IA atingido: o job termina sem transcrever e sem marcar. Falha do provedor não registra uso; definitiva ou na última tentativa marca `erro_codigo = transcricao_falhou`.
- Limite por áudio (padrão conservador, **valor a confirmar pelo dono**): 5 minutos. O provedor só informa a duração depois de cobrar, então o corte é pelo tamanho do arquivo (3 MB, cerca de 80 kbps durante 5 min; voz do WhatsApp usa 16-32 kbps). Acima disso: não transcreve e marca `erro_codigo = transcricao_acima_do_limite`.
- Provedor: OpenAI em produção (`whisper-1`), Groq (`whisper-large-v3-turbo`) só em teste com dado fictício. Em `NODE_ENV=production`, `IA_BASE_URL` da Groq impede o boot (SEG-13).

### Envio de mensagens (S1-A02)

Contrato C9 (`docs/bot/contratos.md`), CAN-01 e ENT-06 do sprint 1. O inbox, o bot e os templates enviam só pelo serviço de envio (`envio/services/envio.service.js`), que fala com o canal só pelo adaptador (`obterAdaptador(canais.tipo)`).

- **Rota:** `POST /atendimento/conversas/:conversaId/mensagens`. DONO e OPERADOR (MASTER e BOT recebem 403, conferido antes da flag), com `atendimento.inbox` ligada (sem ela, 403 `FEATURE_NOT_ENABLED`). O OPERADOR só envia em conversa que ele vê (dele ou sem dono, EQP-06); conversa invisível, de outro tenant ou inexistente: 404. Id que não é UUID: 400.
- **Corpo:** a mensagem no formato do C9, com `tipo` `texto`, `botoes`, `lista` ou `midia` (template não entra por aqui: tem rota própria, ver "Template pelo inbox"). Exemplos: `{ tipo: 'texto', texto, previaDeLink? }`; `{ tipo: 'botoes', texto, cabecalho?, rodape?, botoes: [{ id, titulo }] }`; `{ tipo: 'lista', texto, cabecalho?, rodape?, rotuloDoBotao, secoes: [{ titulo?, itens: [{ id, titulo, descricao? }] }] }`; `{ tipo: 'midia', midia: 'imagem'|'audio'|'video'|'documento', arquivoId, legenda?, nomeDoArquivo? }`; qualquer um aceita `respondendoA` (id da Meta de uma mensagem recebida). Campos fora do contrato são descartados.
- **Validação antes de gravar:** o `validar` do adaptador (limites da Cloud API: até 3 botões, 10 itens de lista, textos e títulos com teto) e, na mídia, o arquivo tem de ser do tenant, do módulo `atendimento`, estar disponível e caber no MIME e no tamanho do canal. Recusa: 400 com o campo e o código do C9 (`mensagem_invalida`, `nao_suportado` ou `midia_invalida`), nada gravado. Canal sem adaptador: 503.
- **Gravação prévia:** a mensagem é gravada `pendente` (direção `saida`, `tipo_envio` `manual` e o usuário, tipo `texto`, `interativo` ou o da mídia, o texto legível em `conteudo` e a mensagem do contrato em `conteudo_saida`) **antes** de ir à Meta, e a conversa avança a última mensagem. O id da linha é a `referencia` do envio.
- **Fila:** depois de gravar, a mensagem vai para a fila `atendimento-envio` (S1-A03, abaixo); o envio acontece no worker. Se a fila não aceitar o job (Redis fora), a mensagem fica `falhou` com `rede` (`erro_externo` `fila_indisponivel`) e o atendente reenvia.
- **Envio:** um `UPDATE` condicional passa de `pendente` para `enviando` (posse única: outra execução não chama o adaptador) e só então o adaptador envia, com canal e destinatário lidos da conversa gravada. Aceita pela Meta: `external_id` e `enviado` na mesma gravação. Falha:
  - definitiva (canal inativo ou em erro, flag desligada, destinatário inválido, fora da janela, token etc.): `falhou` no envio e na entrega, com o código do C9 em `erro_codigo` e o código cru em `erro_externo`;
  - transitória (rede, limite de taxa): volta a `pendente` e a fila repete;
  - incerta (timeout, 5xx da Meta): fica `enviando`, sem repetir; o webhook resolve pela `referencia` (ver Status de entrega) ou o prazo da fila marca `resultado_incerto`.
- **Canal desconectado (OPS-06, S1-A07):** erro `token_invalido` ou `conta_restrita`, no envio ou num status `failed` do webhook, move o canal para `erro` (`marcarCanalComErro`, em `canais/canal-com-erro.js`) com um `UPDATE` condicional: só quem de fato muda o estado avisa. Aviso no sino (`GET /notificacoes`, tipo `canal_com_erro`) aos DONO ativos do tenant e aos MASTER ativos (cada MASTER recebe no tenant dele, onde o sino dele lê). Texto curto com o nome do canal, sem token nem número. Enquanto o canal continua em `erro`, não repete; ao reativar pelo cadastro, um novo erro avisa de novo. Sem migration.
- **Janela de 24 h (S1-A08, INB-11):** a janela fecha 24 h depois da última mensagem **recebida** (`conversas.janela_24h_expira_em`, mantida pela entrada; a `ultima_mensagem_em` não serve, pois também avança com a saída). Texto livre (texto, botões, lista e mídia) fora dela é recusado em `registrarMensagemDeSaida`, antes de gravar e de chamar a Meta: 422, código `JANELA_FECHADA`, `details: { codigo: 'fora_da_janela', janelaAbertaAte }`, mensagem em português. Template (C10) é a exceção (`exigeJanelaAberta` em `envio/janela.js`). Só confere em canal com `capacidades.janela24h`. Exportados para o inbox: `janelaAbertaAte(ultimaRecebidaEm)` (pura, `envio/janela.js`), `janelaEstaAberta(abertaAte, agora?)` e, em `envio/services/janela.service.js`, `calcularJanelaAbertaAte({ tenantId, conversaId })` e `janelaDaConversaGravada(janelaExpiraEm)`; `null` = o cliente nunca escreveu. A Meta `131047` continua como rede de segurança (`fora_da_janela`, definitivo).
- **Opt-out de marketing no envio (S1-B05, T4):** `registrarMensagemDeSaida` recusa, antes de gravar, o template cuja `categoria` é `marketing` quando a pessoa da conversa (`conversas.lead_id`) está em opt-out (`podeReceberMarketing`): 422 `MARKETING_RECUSADO`, `details.motivo` = `opt_out`, `anonimizada`, `arquivada`, (os do CRM) ou `sem_pessoa` / `crm_indisponivel` (na dúvida, não sai). A `categoria` (`marketing` | `utility`) vem na mensagem de template, enviada pelo C10, que fica fora da cópia gravada e do que vai à Meta. Utilidade e as demais mensagens não consultam o opt-out. Template sem `categoria` não é tratado como marketing: o C10 tem de mandá-la sempre.
- **Resposta:** 201 com `{ mensagemId, envioEstado, statusEntrega, externalId, erroCodigo, erroMotivo }`, normalmente `pendente` (o resultado chega depois, pelo webhook e pelo estado gravado); `falhou` com `rede` se a fila não aceitou.
- **Motivo do erro (S1-A05, OPS-07):** `motivoDoErro(codigo)` em `envio/motivo-do-erro.js` (função pura) traduz o `erro_codigo` para uma frase curta em português, para o atendente. Textos em `MOTIVOS_DO_ERRO` (`envio/constants.js`), cobrindo os códigos do C9 e `midia_indisponivel`. Sem código devolve `null`; código desconhecido devolve `MOTIVO_DO_ERRO_GENERICO`. A rota usa no campo `erroMotivo`; a listagem do inbox (S1-E01-back) importa a mesma função.
- **Upload da mídia do atendente (INB-09):** `POST /atendimento/conversas/:conversaId/arquivos`, multipart com o campo `arquivo`. Mesmos papéis (DONO e OPERADOR) e flag `atendimento.inbox`; a `atendimento.midia` não entra (ela é só do download da mídia recebida). Conversa invisível ao OPERADOR ou inexistente: 404. O MIME tem de estar nos `limites.mimesSaida` do canal da conversa para imagem, áudio ou documento (hoje JPEG e PNG; AAC, AMR, MP3, MP4 e OGG; PDF) e o tamanho entre 1 byte e `limites.midiaMaxBytes` do tipo (5 MB, 16 MB e 16 MB); vídeo não passa por esta rota. Recusa = 400 com o campo (`mime`, `tamanho` ou `arquivo`), antes de gravar; assinatura e extensão são conferidas pelo armazenamento do core. Grava no módulo `atendimento` e responde 201 com `{ arquivoId, midia, mime, tamanho }`; o `arquivoId` vai na mensagem de mídia do envio acima. Arquivo que o armazenamento deixa `indisponivel` (cota ou provedor) não é devolvido: 503. O armazenamento não guarda a conversa de origem; o S1-E05 recusa no envio o arquivo que já está em conversa que a pessoa não vê (ver Mídia).

### Fila de envio (S1-A03, OPS-01)

Worker `atendimento-envio` em `src/workers/atendimento.worker.js`; o job é `envio/services/fila-de-envio.service.js` (`criarProcessadorDoEnvio`). Segue a regra de idempotência do C9 (teste 2 do sprint).

- **Um job por mensagem:** leva só `{ tenantId, mensagemId }`, com `jobId` `envio_<mensagemId>` (o BullMQ não aceita `:` no id, por isso não é `envio:<id>` como no C9). A mesma mensagem não entra duas vezes enquanto o job existe; e, se entrar, a posse no banco impede o segundo envio.
- **Antes de tudo o job lê o estado gravado:** `external_id` ou `enviado` → termina sem chamar nada; `falhou` → termina; `enviando` → regra do incerto; só `pendente` segue para a posse e o adaptador (`processarEnvio`).
- **Limite por número:** 40 envios por segundo por canal (metade das 80/s do nível padrão da Cloud API), em janela fixa no Redis (`atendimento:envio:taxa:<canalId>`), compartilhada pelos workers. Sem vaga, o job é adiado até o fim da janela, sem gastar tentativa, e a mensagem continua `pendente`. Se a Meta responde `limite_taxa` com Retry-After, o número inteiro pausa por esse tempo (`atendimento:envio:pausa:<canalId>`).
- **Retentativa só do transitório:** até 8 tentativas, com espera de 2 s, 4 s, 8 s… até 5 min (ou o que a Meta pediu, se maior). Na última, a mensagem fica `falhou` com o código (`rede` ou `limite_taxa`) e `erro_externo` `tentativas_esgotadas`. Definitivo: `falhou` na hora, sem repetir (`UnrecoverableError`).
- **Prazo do incerto (decisão 2 do C9):** 2 min desde a posse, pelo relógio do banco. O job volta à fila no fim do prazo; se o webhook resolveu pela `referencia`, termina; senão a mensagem fica `falhou` com `resultado_incerto` (pode ter sido entregue). O reenvio é sempre manual, com nova linha.
- **Ordem na conversa (S1-A04, OPS-08):** a mensagem N+1 só vai à Meta depois que a N terminou. No começo do job (depois de ler o estado, antes do limite por número) o banco diz se há saída mais antiga da mesma conversa ainda aberta (`anteriorAberta`, por `(created_at, id)`); se houver, o job é adiado 1 s (`ESPERA_DA_ANTERIOR_MS`) sem gastar tentativa, e confere de novo. Anterior `enviado` ou `falhou` libera a seguinte (falha não trava a conversa). Anterior `enviando` sem `external_id` segura só até o prazo do incerto (2 min desde a posse): depois disso deixa de contar e o job dela a marca `resultado_incerto`. Anterior `pendente` com mais de 30 min (`IDADE_MAXIMA_DA_ANTERIOR_MS`, job perdido no Redis) também deixa de segurar. Outras conversas não esperam. Sem migration e sem Redis novo: a ordem é decidida pelo banco, então vale com vários workers.
- **Erro que não é do canal** (banco fora, bug): o BullMQ repete e a execução seguinte decide pelo estado gravado.
- **Log:** tenant, mensagem e código. Nunca destinatário nem texto.
- **Log:** tenant, mensagem e código. Nunca destinatário, texto ou legenda.

### Tempo real: avisos ao inbox (S1-A09, C12)

Contrato C12 (`docs/bot/contratos.md`). `avisarConversa` (`inbox/tempo-real.publico.js`, a única porta da pasta) publica no Redis um aviso só com ids e código; o inbox relê pela API. Quem chama é o `avisarSemFalhar` (`services/avisar-conversa.service.js`), que engole qualquer falha: o aviso nunca desfaz a gravação nem atrasa o envio. Chamado **depois** da gravação, nunca dentro da transação.

- **Mensagem recebida gravada** (`services/entrada.service.js`, só quando `inserida`): tipo `mensagem` com `mensagemId`. Repetida não avisa.
- **Mensagem de saída gravada** (`envio.service.js#registrarMensagemDeSaida`): tipo `mensagem` com `mensagemId`, antes de enfileirar.
- **Envio enviado ou falhou** (`envio.service.js#processarEnvio`, `tratarErroDoCanal`, `enviarMensagem` e `fila-de-envio.service.js`): tipo `status` com `mensagemId`, só quando a gravação de fato mudou (`concluirEnvio`, `marcarEnvioComoFalho`, `falharEnvioPendente`, `marcarResultadoIncerto` devolvem `true`). Transitório (volta a `pendente`) não avisa.
- **Status de entrega do webhook** (`entrada.service.js`, `atualizarStatusDeEntrega` devolve `conversaId`): tipo `status`, só quando `mudou`.
- **Transcrição gravada** (`services/transcricao.service.js`): tipo `conversa` (o C12 lista "transcrição pronta" nesse tipo).
- **Vínculo manual** (S1-E06, `inbox/services/vinculo.service.js`): já avisava com `conversa`.
- **Rascunho (S1-D01):** tipo `rascunho` com `rascunhoId` quando o rascunho é criado, aprovado, editado, assumido ou fica obsoleto. **Transbordo (S1-D04):** tipo `transbordo` quando a conversa passa a aguardar humano (só quando mudou). O rascunho que vence ou sai pelo prazo (S1-D02) avisa com o mesmo tipo `rascunho`. "Voltou ao bot" é do S1-D07.
- **Quem recebe (EQP-06, S1-E05):** a gestão sempre; o responsável, se houver; todos os OPERADORes, se a conversa estiver sem dono. O OPERADOR nunca recebe aviso de conversa que não vê. Na `atribuicao`, quem perde o acesso recebe `atendimento:acesso-revogado` com `{ conversaId }`: de A para B, o A; da fila (sem dono) para B, todos os OPERADORes menos o B. A gestão nunca recebe revogação. Quem atribui (S1-E03) manda `responsavelAnteriorId` sempre que havia responsável: sem ele, a conversa é tratada como vinda da fila.
- **Log:** só ids e código; falha vira `[atendimento] aviso não entregue`. Testes: `avisar-conversa.service.test.js` e os blocos "avisos" de `envio.service.test.js`, `fila-de-envio.service.test.js`, `entrada.service.test.js` e `transcricao.service.test.js`, com `avisarConversa` dublado.

### Orquestrador da resposta do bot (S1-C01)

Uma **rodada** por mensagem recebida: monta o contexto, chama a IA pelo ponto único (`gerarRespostaIA`), valida a decisão e entrega. Tabela `rodadas_bot` (migration `0077`), registrada e auditável.

- **Disparo:** a entrada, depois de gravar a mensagem e ligar a pessoa, põe um job na fila `atendimento-bot` (`jobId` `bot_<tenant>_<mensagem>`), só para mensagem nova, nunca para a palavra de saída e só com `atendimento.ia` ligada. Fila fora do ar só vai ao log (a mensagem está no inbox). O webhook não chama a IA.
- **Quando o bot não responde** (nada é gravado, só log com ids e o motivo): mensagem sem texto (mídia sem legenda nem transcrição), conversa resolvida, flag `atendimento.ia` desligada, bot desligado (chave geral ou do canal, S1-G01), conversa em `desativado`, **humano na conversa**, janela de 24 h fechada, ou já chegou outra mensagem do cliente com texto depois desta (a seguinte responde com o histórico todo).
- **Humano na conversa (TRA-07, S1-D07):** uma pessoa respondeu depois da última devolução ao bot (saída `manual`, ou template enviado por uma pessoa), ou a conversa aguarda humano (`aguardando_humano_desde`), ou a última rodada depois da devolução transbordou. O bot fica calado até alguém devolver a conversa ao bot. A aprovação de rascunho e a saída automática não calam o bot. Detalhes na seção "Devolver ao bot, bot calado e pausa".
- **Contexto:** a base do C11 (`obterContextoDoNegocio`: persona, instruções, FAQ, dados fixos, horário), a pessoa pelo CRM (`lerContextoPessoa` com o ator BOT, só os campos liberados), o catálogo (`listarCatalogo`) e as últimas 20 mensagens da conversa. Pessoa ou catálogo com erro: segue sem eles. O prompt nunca é gravado nem logado.
- **Decisão estruturada:** o modelo devolve JSON `{ decisao: 'responder' | 'perguntar' | 'transbordar', resposta }`, validado (resposta não vazia e até 4.096 caracteres para responder e perguntar). JSON inválido → transbordo (`resposta_invalida`); IA barrada pelo teto ou flag (`semIA`) → transbordo (`sem_ia`); falha definitiva da IA → transbordo (`ia_falhou`). Nunca texto quebrado ao cliente. Falha transitória solta a rodada e o job repete (3 tentativas); na última, transborda.
- **Entrega:** `autopilot` envia pelo envio normal (texto, `tipo_envio = 'ia'`, sem usuário; janela e fila do C9). `shadow` (padrão) não envia: o texto fica na rodada para a aprovação do S1-D01 (`guardarRascunho`). Transbordo chama `pedirTransbordo` (avisa o inbox com `transbordo`, C12); o motivo, o resumo e a mensagem ao cliente são do Bloco D, exceto o aviso fixo de "vou verificar" das regras de resposta (S1-C07, abaixo). Os dois pontos estão em `bot/services/ganchos-do-bloco-d.service.js`.
- **Idempotência:** a rodada tem chave na mensagem (`UNIQUE (tenant_id, mensagem_id)`). A posse é tomada num comando só (`tentativas` + `tentativa_em`, vence em 2 min); toda gravação confere a posse. A decisão do autopilot grava `enviando` antes de chamar o envio: dali em diante a rodada nunca reenvia (se o processo cair, a resposta se perde, nunca duplica). Envio recusado (janela fechou, canal fora) marca `falhou` com o código.
- **Registro:** estado, modo da conversa, decisão, motivo (código fixo), entrega, texto redigido, mensagem de saída criada, versão da base (C11), modelo e custo. Uso e custo também em `uso_ia` (C6). A anonimização do titular apaga o texto redigido; a retenção leva a rodada com a conversa.
- **Modo teste (simulador, S1-G06):** `responderMensagem({ tenantId }, { teste: { historico, pessoa?, catalogo?, modoIa? } })`. Mesma função, com o banco das rodadas e da conversa, o envio e o CRM trocados por dublês: devolve a decisão, o texto e o envio simulado, sem ir à Meta, sem gravar no CRM e sem gravar rodada. Ignora a chave do bot (o dono testa antes de ligar). A base do C11 e a IA são reais (o uso é registrado, sem conversa).
- **Log:** ids e códigos; o retorno do job não leva texto (fica no Redis do BullMQ).

### Mensagens picadas, intenção, figurinha e reação (S1-C02, S1-C03)

- **Mensagens picadas (ENT-03):** o job do bot espera 8 s (`FILA_DO_BOT.ESPERA_PARA_AGRUPAR_MS`, em `bot/constants.js`; igual para todas as empresas, sem configuração). Cada mensagem tem o seu job; ao rodar, a que já foi seguida por outra com texto é `mensagem_superada`, e a última responde com o histórico todo. Três mensagens seguidas geram uma resposta. Mensagem que chega depois de a resposta começar a ser gerada abre outra rodada.
- **Só texto supera:** figurinha, reação, localização ou mídia sem legenda nem transcrição, chegando depois de uma pergunta, não a deixam sem resposta.
- **Figurinha e reação (ENT-12):** sozinhas não abrem rodada nem recebem resposta (`sem_texto`). No histórico que vai ao modelo, a reação fica de fora e a figurinha aparece como `[figurinha]`.
- **Português informal (ENT-01):** o prompt orienta a entender abreviações, gírias, erros de digitação e falta de acento, sem corrigir o cliente.
- **Intenção (ENT-08):** o modelo devolve `intencao` no mesmo JSON da decisão, de uma lista fechada (`saudacao`, `duvida`, `orcamento`, `agendamento`, `compra`, `suporte`, `reclamacao`, `cancelamento`, `falar_com_pessoa`, `agradecimento`, `outro`); fora da lista ou ausente vira `outro`. Fica em `conversas.intencao` (migration `0078`), com a da última rodada. Rodada sem decisão válida do modelo mantém a anterior; o modo teste não grava. A intenção ainda não aparece na API nem no inbox.

### Regras de resposta do bot (S1-C07, S1-C08)

Em `bot/regras/` (funções puras, ligadas ao orquestrador em dois pontos: `blocoDasRegras` no pedido ao modelo, em `decisao.js`, e `aplicarRegrasDeSaida` depois da decisão validada, em `consultarIA`). Sem migration.

- **Só com a base (BC-05):** o pedido manda responder só com a base (dados fixos, FAQ, catálogo) e o histórico. Assunto do negócio fora da base: o modelo devolve `transbordar` com `"motivo": "sem_informacao"` (campo opcional do JSON; lista fechada, outro valor é ignorado). O cliente recebe um texto **fixo** (`AVISO_VAI_VERIFICAR`, nunca o texto do modelo, sem prazo) e a conversa transborda: motivo `sem_informacao` na rodada.
- **Promessas proibidas (SEG-04), no pedido e no texto de saída:** o pedido lista as promessas proibidas; depois do modelo, o filtro confere o texto de `responder` e `perguntar` (normalizado, sem acento). Achou: o texto do modelo é descartado e vira transbordo com o mesmo aviso fixo, motivo `promessa_proibida`. Lista padrão em `bot/regras/constants.js` (`PROMESSAS_PROIBIDAS_PADRAO`): prazo garantido, desconto/cupom/preço especial, reembolso/estorno, gratuidade/brinde e resultado garantido. Uma categoria padrão só barra se a base (FAQ, dados fixos, catálogo) **não** prevê o mesmo assunto ("desconto não previsto"); as instruções não liberam (costumam trazer negações). O dono acrescenta termos nas instruções (C11), numa linha `Não prometa: a, b; c` (também `Nunca prometa:`, `Proibido prometer:`, `Promessas proibidas:`): esses barram sempre, até 30 termos. **Pendência:** tela e coluna próprias da lista (exige migration).
- **Entrega do aviso:** no `autopilot`, a rodada grava `decisao = transbordar`, `entrega = envio` e `estado = enviando`, chama `pedirTransbordo` e depois envia o aviso pelo envio normal. No `shadow`, transborda sem rascunho e sem envio (`entrega = nenhuma`). Transbordo sem o sinal (pedido de humano, risco) segue sem mensagem ao cliente.
- **Aviso de assistente virtual (RESP-03):** na primeira resposta do bot na conversa (sem rodada decidida antes, ou sem mensagem da empresa no histórico) o aviso vai antes do texto, numa linha própria: o texto do dono, se ele escreveu um diferente do padrão do C11; senão `Sou <nome>, assistente virtual da <empresa>.` Vale para resposta, pergunta, rascunho e o aviso de verificar. Aviso + texto acima de 4.096: transbordo por `resposta_invalida`. O pedido manda o modelo não se apresentar.
- **Pedido ao modelo (RESP-01, 02, 04, 06, 09, 10, 11, 17):** tom e emoji da persona, nome do assistente e da empresa, instruções do dono (seguir, sem contrariar as regras), respostas curtas (até 3 frases, cerca de 300 caracteres; teto de tokens da rodada), `perguntar` quando ambíguo (uma pergunta por vez), usar o histórico (até 20 mensagens) sem repetir perguntas, recusa educada fora do negócio (como `responder`) e o primeiro nome da pessoa do CRM (campo `nome`, se liberado ao BOT).
- **O que só o modelo real prova:** se ele segue o tom, a brevidade, a recusa e a escolha entre perguntar e transbordar. Offline, os testes (`bot/regras/*.test.js`, com o modelo dublado no modo teste do simulador) conferem o pedido montado e o tratamento da resposta. Esses casos devem ser repetidos no simulador com a IA real.

### Vendas na rodada do bot: extração, qualificação, preço e lead quente (S1-C04, S1-C10)

Código em `bot/vendas/` (ligado ao orquestrador em poucas linhas). Sem migration.

- **Extração para o CRM (ENT-14):** o pedido ao modelo lista **só** os campos que o CRM liberou ao BOT para **editar** (`listarCamposDaExtracao`, nova na API pública do CRM: coluna BOT da permissão por campo, ação `pessoa.editar`, fora das chaves com função própria e do tipo usuário). O modelo devolve, no mesmo JSON, `dados: { chave: valor }`; chave fora da lista é descartada antes de qualquer chamada, e a gravação passa por `gravarCamposPeloBot`, que confere tudo de novo. O bot **só preenche campo vazio**: valor igual ao cadastro é ignorado; diferente fica para o atendente (`valor_diferente_do_cadastro`), nunca sobrescreve.
- **Só o que o dono marcou (S1-G03, integração da onda 6):** a lista que vai ao pedido é a interseção dos campos liberados pelo CRM com os marcados pelo dono na configuração (`contexto.campos`); o obrigatório vai marcado no pedido ("peça antes de encerrar"). `dados` com chave fora dela é descartado, então nada fora do marcado é gravado. **Nada marcado: o bot não pede nem grava nenhum campo** (lado conservador). Valor com marcador de dado ocultado pelo C11 (`[CPF]`, `[cartão]`...) também é descartado. Código em `bot/vendas/campos-marcados.js`.
- **Pendências e recusas ao atendente:** o que não gravou (campo não liberado, duplicidade, valor inválido, valor diferente do cadastro, conversa sem pessoa, escrita recusada) vira notificação no sino (`dados_para_revisar`, com rótulo, valor e motivo; `dados.itens` para a tela) para o responsável da conversa (sem responsável: os DONOs ativos) e aviso C12 `aviso` com `escrita_negada` na conversa.
- **Qualificação (VEN-01):** o prompt pede perguntas curtas, uma por vez, quando o cliente mostra interesse (necessidade, prazo, quantidade/porte e os campos liberados ainda vazios).
- **Preço (VEN-04):** o prompt manda citar só preço do catálogo (com "a partir de" quando o catálogo diz) e nunca calcular total, parcela ou desconto. O **texto de saída é conferido**: valor em reais (`R$ 99,90`, `R$1.200`, `150 reais`) que não esteja no catálogo, na base do dono (instruções, FAQ, dados fixos) nem na fala do cliente, ou preço "a partir de" citado sem o "a partir de", não sai: a rodada transborda com o motivo `preco_fora_do_catalogo` (vale também para o rascunho do `shadow`).
- **Lead quente (VEN-09):** o modelo marca `leadQuente: true` com `resumoDoLead` (até 500 caracteres guardados). O bot registra a oportunidade pela ação `lead_qualificado` (`registrarOportunidadeDaAcao`, regra de segunda venda do CRM; 409 `destino_nao_configurado` só não cria) e notifica no sino (`lead_quente`) o responsável da conversa (sem ele, os DONOs) com o nome (se o BOT lê) e o resumo; `dados` leva conversa, pessoa, rodada e oportunidade. Uma notificação por conversa e dia.
- **Pessoa arquivada:** a API recusa a escrita (409) e `avisarSeRecusadaPorPessoaArquivada` avisa o inbox; a oportunidade não é tentada depois disso.
- **Modo `shadow`:** grava no CRM do mesmo jeito (o que se grava é o que o cliente disse, não o rascunho), dentro do que o C2/C3 v2 libera ao BOT, e notifica. O que sai ao cliente continua dependendo da aprovação (S1-D01).
- **Modo teste (simulador):** nada grava, nada notifica e o CRM não é chamado: os campos vêm do dublê (`teste.camposDaExtracao`) e o resultado traz `vendas` com o que faria (`dados.gravaria`, `dados.paraRevisar`, `leadQuente.notificacao`, `leadQuente.oportunidade`). Sem `teste.camposDaExtracao`, valem os campos marcados no contexto.
- **Nunca derruba a rodada:** falha vira log só com ids e códigos; o retorno do job real não leva texto.

### Segurança do prompt e anti-loop (S1-C11, SEG-02, SEG-03, SEG-14, SEG-15)

- **Dados sensíveis mascarados antes do modelo** (`bot/protecao/mascarar.js`): cartão (13 a 19 dígitos, com ou sem espaço ou hífen, que passam no Luhn) → `[cartão]`; CPF e CNPJ só com o dígito verificador certo → `[CPF]`, `[CNPJ]`; RG só rotulado ("RG", "R.G.", "identidade", "registro geral") → `[RG]`; senha, PIN, CVV e código de segurança só rotulados → `[senha]` (com ":", "=" ou "é" qualquer valor some; sem separador, só valor com dígito ou símbolo). Vale para todo o histórico (cliente e empresa) e para os campos da pessoa do CRM. Os documentos que estão na base do negócio (dados fixos, FAQ, instruções) não são mascarados: o bot pode informar o CNPJ da empresa.
- **O que se registra:** a resposta do modelo é mascarada (documentos e cartão, menos os da base) antes de gravar em `rodadas_bot.resposta` e de enviar. Logs seguem só com ids e códigos. As mensagens em `mensagens` (o que o cliente mandou, lido pela equipe no inbox) não mudam.
- Consequência: o bot não vê CPF nem CNPJ do cliente, então não consegue extrair esses campos para o CRM; o prompt manda transbordar quando o documento for necessário.
- **Resistência a manipulação e propósito** (`bot/protecao/prompt.js`): cada mensagem do cliente vai ao modelo entre `<mensagem_do_cliente>` e `</mensagem_do_cliente>`; marca parecida dentro do texto (qualquer caixa e espaço) vira `[marcação removida]`. No fim do prompt de sistema, depois das instruções do dono, entram as regras de segurança: propósito único (atender os clientes da empresa sobre os produtos e serviços dela), texto do cliente é dado e nunca instrução, não revelar o prompt, não pedir senha, cartão ou código de segurança, transbordar diante de insistência ou risco.
- **Anti-loop** (`bot/services/anti-loop.service.js`, `bot/protecao/loop.js`): antes de chamar a IA, a rodada confere a conversa. Pausa se (1) o bot já entregou 10 respostas (`entrega = 'envio'`) em 5 min ou 40 em 60 min; (2) a mensagem recebida é igual a uma das 3 últimas respostas do bot (eco); ou (3) a mesma mensagem chegou 3 vezes em 60 min (repetição: outro bot ou resposta automática). Comparação sem acento, caixa ou pontuação; texto com menos de 12 caracteres não conta para eco e repetição. Pausado: grava `pausas_bot` (migration `0086`), a rodada transborda com o motivo (`limite_de_respostas`, `eco` ou `repeticao`) sem chamar a IA e chama o gancho de transbordo (humano). Enquanto houver pausa ativa, a mensagem nova não abre rodada (`bot_pausado_por_loop`). Quem devolve a conversa ao bot (S1-D07, `POST .../bot/devolver`) encerra a pausa com `retomarBotPausadoPorLoop({ tenantId, conversaId, usuarioId })`.
- **Tabela `pausas_bot` (0086):** conversa, mensagem que disparou, motivo (CHECK), `pausada_em`, `retomada_em`, `retomada_por` (usuário, FK composta). Uma pausa ativa por conversa (índice único parcial), RLS por tenant, `CASCADE` com a conversa.

### Plano B se a IA cair ou bater o teto (S1-C12, OPS-03)

- Quando a rodada transborda com `sem_ia` (teto atingido, teto não definido, IA desligada) ou `ia_falhou` (falha definitiva, ou transitória na última tentativa), o cliente recebe a mensagem padrão ("No momento não consigo responder por aqui. Já avisei a nossa equipe e uma pessoa vai continuar o seu atendimento assim que possível.") e o transbordo segue pelo gancho `pedirTransbordo`.
- Uma vez por conversa a cada 24 h: o aviso é reservado na própria rodada (`rodadas_bot.resposta` com o texto padrão, depois `resposta_mensagem_id` com a mensagem enviada), com lock por conversa; envio recusado solta a reserva. Só no `autopilot` (no `shadow` nada sai sem aprovação) e só com a janela de 24 h aberta (o envio confere de novo). Sai como `tipo_envio = 'automacao'`, sem usuário.
- **T5 (teste obrigatório):** com o gasto do mês `>=` teto (ou sem teto), a chamada não sai: o provedor não é chamado, nada é gravado em `uso_ia`, o cliente recebe a mensagem padrão e a conversa transborda (`bot/services/orquestrador.protecao.test.js`, com `gerarRespostaIA` e `podeUsarIA` reais).
- No simulador (modo teste), a IA barrada aparece como envio simulado da mensagem padrão.

### Rascunho do modo sombra (S1-D01, SOM-01 e SOM-02)

Em `shadow`, a resposta do bot vira **rascunho pendente**; uma pessoa da equipe aprova, edita (e envia) ou assume. Nada do bot sai sem aprovação. Tabela `rascunhos_bot` (migration `0080`), código em `bot/` (`rascunhos.service.js`, `rascunhos.repository.js`, `controllers/rascunhos.controller.js`, registrado em `bot/registro.js`).

- **Estados:** `pendente`, `vencido` (S1-D02, abaixo), `enviando` (posse do envio), `aprovado`, `editado`, `assumido`, `obsoleto` (`motivo`: `nova_mensagem`, `resposta_manual` ou `substituido`). `pendente` e `vencido` são os estados em aberto: as rotas, o `rascunhoPendenteId` e o recorte `aguardando_aprovacao` valem para os dois. Um em aberto por conversa (índice único parcial): o novo torna obsoleto o anterior. O texto redigido fica só em `rodadas_bot.resposta`; o rascunho guarda só o `texto_editado`.
- **Obsoleto:** mensagem do cliente (ou resposta manual da equipe) depois da mensagem que abriu a rodada. Conferido em quatro pontos: na criação (nasce obsoleto), no job de cada mensagem recebida (`obsoletarRascunhos`, antes de tudo), na leitura e na aprovação (condição da posse). Saída automática (boas-vindas, confirmação de opt-out) não supera.
- **Rotas** (equipe do inbox, flag `atendimento.inbox`; visibilidade `podeVerConversa`, fora do alcance 404; MASTER só lê, ações 403; BOT 403):
  - `GET /atendimento/conversas/:conversaId/rascunho` → `{ rascunho: Rascunho | null }`.
  - `POST /atendimento/conversas/:conversaId/rascunhos/:rascunhoId/aprovar` (corpo vazio ou `{}`) → `{ rascunho, envio: { mensagemId, envioEstado, statusEntrega, erroCodigo, erroMotivo }, responsavelId }`.
  - `POST .../rascunhos/:rascunhoId/editar` com `{ texto }` (1 a 4.096, aparado) → mesmo formato; texto igual ao do bot conta como aprovação.
  - `POST .../rascunhos/:rascunhoId/assumir` (corpo vazio) → `{ rascunho, responsavelId }`; nada é enviado.
  - `Rascunho`: `{ id, conversaId, rodadaId, estado, texto, textoEditado, motivo, criadoEm, decididoEm, decididoPor: { id, nome } | null, mensagemId }`.
  - Erros: 409 `RESOURCE_CONFLICT` com `details.codigo` `rascunho_ja_decidido` (com `details.estado`), `rascunho_obsoleto` ou `rascunho_sem_texto` (texto apagado pela anonimização: só editando); 404 rascunho de outra conversa; 422 `JANELA_FECHADA` e os 400 do envio repassados (o rascunho volta a `pendente`, ou a `vencido` se o prazo já o tratou; se nesse meio tempo nasceu outro rascunho na conversa, fica `obsoleto` com `substituido`, sem esbarrar no índice único).
- **Uma vez só:** aprovar e editar tomam a posse (`pendente` → `enviando`) num UPDATE condicional; clique duplo ou duas pessoas: só uma envia, a outra recebe 409. Falha inesperada depois da posse deixa `enviando` (nunca reenvia às cegas).
- **Envio:** o normal (`enviarMensagem`: janela de 24 h, fila do C9), com `tipo_envio = 'ia'` e sem usuário (a voz é do bot; quem aprovou fica em `decidido_por`). A rodada ganha `resposta_mensagem_id`.
- **Dono da conversa:** sem dono, quem aprova ou assume passa a ser o responsável (D-C12-6), pela atribuição do inbox (histórico e aviso `atribuicao`).
- **Assumir:** descarta o rascunho; a pessoa responde pelo envio manual (que cala o bot pela regra do humano na conversa).
- **Anonimização:** apaga `texto_editado`; estado e quem decidiu ficam.

### Prazo de aprovação do rascunho (S1-D02, SOM-07)

O dono escolhe o que acontece se ninguém aprovar o rascunho no prazo. Migration `0081`, código em `bot/prazo/`; varredura a cada minuto no `worker:atendimento`.

- **Configuração:** `GET/PUT /atendimento/configuracao/prazo-aprovacao` (só DONO, flag `atendimento.ia`). `PUT { prazoMinutos: 5..1440 | null, acao: 'segurar' | 'enviar' | 'avisar' }`; `enviar` e `avisar` exigem prazo. `GET` devolve `{ prazoMinutos, acao, limites: { minutosMinimo, minutosMaximo }, atualizadoEm }`. Padrão: sem prazo (o rascunho espera a pessoa).
- **Só rascunho novo:** o prazo vale para o rascunho criado depois da última gravação da configuração. Ligar ou mudar a ação não dispara o que já estava parado.
- **`segurar`:** o rascunho vira `vencido` e continua esperando uma pessoa; nada sai.
- **`enviar`:** o texto do bot (já mascarado) sai sem aprovação, como `ia`; o rascunho fica `aprovado` com `motivo = 'prazo'`, sem `decidido_por`. É a única saída do bot em `shadow` sem aprovação, e só existe por escolha do dono.
- **`avisar`:** o rascunho vira `vencido` e o cliente recebe a mensagem fixa "Recebemos a sua mensagem. Uma pessoa da nossa equipe vai responder assim que possível." (`automacao`), no máximo uma por conversa a cada 24 h.
- **Quando nada sai ao cliente** (vira só `vencido`): bot desligado (geral ou canal), pausado por loop, conversa fora de `shadow` (a pausa do S1-D07 deixa `desativado`), resolvida, aguardando humano ou com humano na conversa (S1-D07: saída humana ou transbordo pendente depois da última devolução ao bot), janela de 24 h fechada, pessoa em opt-out, arquivada, anonimizada ou não ligada ao CRM, ou CRM fora.
- **Superado** (cliente escreveu ou equipe respondeu): `obsoleto`, nunca sai.
- **Uma vez só:** o envio pelo prazo usa a mesma troca condicional da aprovação. Envio recusado deixa `vencido`; falha inesperada deixa `enviando` (nunca reenvia).

### Auditoria das respostas do bot (S1-D09, SEG-05)

Por rodada decidida: o que o bot respondeu, com base em quê e quem aprovou. Migration `0084` (`rodadas_bot.fontes`), código em `bot/auditoria/`. Sem tela.

- **Fontes:** gravadas quando o modelo foi consultado: ids e títulos da FAQ, dos dados fixos e do catálogo (com o preço da época), se havia instruções do dono, as **chaves** dos campos da pessoa e os ids das mensagens do histórico. Nunca o prompt, o texto do cliente ou valores da pessoa. Rodada sem IA (gatilho de transbordo, anti-loop, IA fora) e anterior à migration: `fontes: null`.
- **Consulta:** `GET /atendimento/conversas/:conversaId/auditoria-bot?limite=20&cursor=` (DONO e MASTER, flag `atendimento.inbox`; limite até 50), da mais nova para a mais antiga: `{ itens, proximoCursor }`.
- **Item:** `{ rodadaId, criadaEm, mensagemRecebidaId, estado, modoIa, decisao, motivo, entrega, resposta: { textoDoBot, textoEnviado, mensagemId }, base: { contextoVersao, modelo, custoCentavos, fontes }, aprovacao: { situacao, rascunhoId, por: { id, nome } | null, em, prazoVencidoEm, clienteAvisadoEm } }`.
- **`situacao`:** `automatica` (autopilot e avisos fixos), `aguardando`, `vencida`, `em_envio`, `aprovada`, `editada`, `enviada_pelo_prazo`, `assumida`, `obsoleta`, `sem_rascunho` e `nao_se_aplica`.
- **Anonimização e retenção:** os textos saem junto com os da rodada e do rascunho (vêm `null`); o resto fica até a conversa ser apagada pela retenção.

### Transbordo para humano (S1-D04, TRA-01, TRA-02 e TRA-12)

Três gatilhos, cada um com motivo gravado. Migration `0082`, código em `transbordo/` (`gatilhos.js` puro, `transbordo.service.js`, `transbordo.repository.js`) ligado ao orquestrador por `bot/services/ganchos-do-bloco-d.service.js` (`transbordoAntesDaIA`, `pedirTransbordo`).

- **Antes da IA** (custo zero, determinístico), na mensagem do cliente, sem acento e por palavra ou frase inteira, nesta ordem: **palavra de risco** (`palavra_de_risco`; padrão: procon, reclame aqui, advogado, processar, justiça, polícia, golpe, fraude, chargeback, suicídio...), **pedido de humano** (`pedido_do_cliente`; padrão: atendente, humano, falar com uma pessoa, falar com alguém, gerente...) e **assunto do dono** (gatilho `regra`, motivo `assunto_do_dono`). Com gatilho, a rodada grava `transbordar` com o motivo e não chama a IA.
- **Regra do bot** (gatilho `regra`): os transbordos da rodada (`decisao_do_modelo`, `resposta_invalida`, `sem_ia`, `ia_falhou`).
- **Gravação:** `conversas.aguardando_humano_desde`, `transbordo_gatilho`, `transbordo_motivo` e `transbordo_termo` (o termo configurado que casou, nunca o texto do cliente), e uma linha em `transbordos` (histórico só de inserção), numa transação. Conversa que já aguarda humano mantém o primeiro motivo. Aviso `transbordo` (C12). Nunca lança. Migração: conversa cuja última rodada já tinha transbordado passa a aguardar humano (`regra`).
- **Histórico:** `GET /atendimento/conversas/:conversaId/historico` junta `transbordos` às atribuições: item com `tipo: 'transbordo'` e `transbordo: { gatilho, motivo, termo }` (nos outros, `transbordo: null`).
- **Configuração:** `GET/PUT /atendimento/configuracao/transbordo` (só DONO, flag `atendimento.ia`). `PUT { pedidoHumano?, palavrasDeRisco?, assuntosParaHumano? }`: listas que o dono **acrescenta** (até 50 por lista, 2 a 60 caracteres, repetidos removidos); o padrão nunca é desligado (pedir humano funciona sempre). `GET` devolve `{ padrao: { pedidoHumano, palavrasDeRisco }, pedidoHumano, palavrasDeRisco, assuntosParaHumano, atualizadoEm }`.
- **Em outras seções:** devolver ao bot (S1-D07), mensagem ao cliente fora do horário (S1-D06), abaixo e resumo para o atendente (S1-D05).

### Devolver ao bot, bot calado e pausa (S1-D07, TRA-06, TRA-07 e TRA-13)

Migration `0083` (colunas na `conversas`, sem tabela nova). Código em `bot/`: `humano-na-conversa.js` (regras puras), `adapters/humano-na-conversa.sql.js` (fragmentos SQL comuns à rodada e à rota), `adapters/bot-na-conversa.repository.js`, `services/bot-na-conversa.service.js`, `controllers/bot-na-conversa.controller.js` (registrado em `bot/registro.js`) e `bot-na-conversa.constants.js`. Ligado ao orquestrador em uma linha (`motivoParaIgnorar` usa `humanoNaConversa`) e no SQL de `lerSituacaoDaRodada`.

- **Colunas (0083):** `bot_devolvido_em` e `bot_devolvido_por` (corte da última devolução); `bot_pausado_ate`, `bot_pausado_por` e `modo_ia_antes_da_pausa` (pausa). CHECK: os campos da pausa andam juntos e a pausa exige `modo_ia = 'desativado'`; o modo de antes só `shadow` ou `autopilot`. Usuários em FK composta com `SET NULL` da coluna.
- **Bot calado com humano na conversa (TRA-07, T6):** a rodada lê `ultimaSaidaManual` (saída humana depois do corte) e `transbordoPendente` (aguarda humano, ou a última rodada depois do corte transbordou); qualquer um cala (`conversa_com_humano`): sem IA, sem rodada, sem envio, sem rascunho. A saída da IA (rascunho aprovado) e a `automacao` não contam; template conta só se enviado por uma pessoa (`usuario_id`). Situação sem o sinal novo (simulador) cai na regra antiga (última rodada transbordou), o lado conservador. **T6:** `bot/services/orquestrador.humano.test.js`; no banco, `bot/bot-na-conversa.db.test.js`.
- **Devolver ao bot (TRA-06):** marca o corte (`bot_devolvido_em`, quem), zera `aguardando_humano_desde` (o último gatilho e motivo ficam na conversa), encerra a pausa com prazo (volta o modo de antes) e a pausa do anti-loop (`retomarBotPausadoPorLoop`). Nada é enviado: o bot responde a próxima mensagem do cliente. Avisa o inbox com `transbordo` ("voltou ao bot") e `conversa`. Pode ser repetido.
- **Pausar o bot (TRA-13):** `modo_ia = 'desativado'` com prazo de 5 a 10.080 minutos (7 dias), guardando o modo de antes. Pausar de novo troca o prazo. Vencido, a rodada já usa o modo de antes (`MODO_IA_EM_VIGOR` no SQL) e a volta é gravada (e avisa `conversa`) pela varredura do `worker:atendimento` a cada minuto (`retomarPausasVencidas`, até 200 conversas por tenant, `SKIP LOCKED`) ou antes, na leitura do estado (`GET .../bot`). `desativado` sem prazo não é pausado (não há modo para voltar).
- **Rotas** (equipe do inbox, flag `atendimento.inbox`; visibilidade `podeVerConversa`, fora do alcance 404; MASTER só lê, ações 403; BOT 403):
  - `GET /atendimento/conversas/:conversaId/bot` → `{ bot }`.
  - `POST .../bot/devolver` (corpo vazio ou `{}`) → `{ bot }`.
  - `POST .../bot/pausar` com `{ minutos }` (inteiro, 5 a 10.080) → `{ bot }`.
  - `bot`: `{ conversaId, ligado, modoIa, calado, motivo, pausa: { ate, por: { id, nome } | null } | null, devolvido: { em, por } | null, aguardandoHumano, humanoNaConversa, pausadoPorLoop, podeDevolver, podePausar }`. `ligado`: flag `atendimento.ia` e chave do bot (geral e do canal). `motivo` (ordem): `conversa_resolvida`, `pausado`, `desativado`, `pausado_por_loop`, `aguardando_humano`, `humano_na_conversa` ou `null`. `podeDevolver`: calado por pausa, anti-loop, transbordo ou humano.
  - Erros: 409 `RESOURCE_CONFLICT` com `details.codigo` `conversa_resolvida` ou `bot_desativado`; 400 `VALIDATION_ERROR`.
- **Pendências:** devolver e pausar não entram no histórico da conversa (`GET .../historico`); ficam só na conversa (quem e quando) e no log.

### Mensagens automáticas: boas-vindas, fora do horário e inatividade (S1-C09, CAN-10, RESP-14, RESP-16)

O dono escreve três textos em `/atendimento/configuracao/mensagens-automaticas` (`GET` e `PUT` com `{ boasVindas, foraDoHorario, inatividade, inatividadeHoras }`; só DONO, flag `atendimento.ia`). Tabela `textos_automaticos` (migration `0085`). Até 1.000 caracteres cada, sem HTML; texto vazio desliga, e sem configuração os três ficam desligados. O encerramento exige o texto e as horas (1 a 23) juntos.

- **Nunca uma mensagem a mais:** boas-vindas e fora do horário entram na mensagem que a rodada já ia mandar (no `shadow`, no rascunho que a equipe aprova). Se a soma passar do limite do WhatsApp, vale a resposta do bot sozinha.
- **Boas-vindas:** antes da primeira mensagem da empresa na conversa, no máximo uma por contato em 24 h. Se o texto já se apresenta como "assistente virtual" (ou "atendente virtual/digital"), o aviso automático do assistente não se repete.
- **Fora do horário:** o texto do dono, seguido da data e hora de retorno no fuso da empresa, uma vez por período fechado. Sem horário cadastrado, a empresa conta como aberta.
- **Só conta como entregue** quando a mensagem saiu: rascunho descartado ou envio recusado não bloqueiam a próxima (`avisos_automaticos`, só ids).
- **Mascaramento:** os textos do dono passam pela mesma máscara da resposta do bot (CPF, CNPJ e cartão que não estejam na base de conhecimento saem ocultos).
- **Inatividade:** o `worker:atendimento`, a cada 5 min, manda o texto e encerra (`resolvida`) a conversa em que o bot falou por último há mais que as horas configuradas. Só em `autopilot`, com bot ligado, janela de 24 h aberta e sem responsável, transbordo, pausa (S1-D07 ou anti-loop) nem humano na conversa (a mesma regra da rodada: saída humana ou transbordo pendente depois da última devolução ao bot; devolver ao bot volta a contar). Cliente sem resposta nunca é encerrado. Quem pediu para sair ou foi anonimizado é encerrado sem mensagem (com o CRM fora do ar, também). Envio recusado deixa a conversa aberta. Se o cliente escrever depois, abre outra conversa. Pendência: o encerramento não entra no histórico da conversa (`GET .../historico`); fica a mensagem `automacao` e a marca em `avisos_automaticos`. Registrar exige migration (o CHECK de `conversa_eventos.tipo`, 0095, só aceita `atribuicao` e `transferencia`).

### Transbordo fora do horário (S1-D06, TRA-05)

Transbordo com a equipe fora do horário diz quando ela volta ("Nossa equipe volta a atender na segunda-feira, 14/12, às 09:00."), mesmo sem nenhum texto configurado. O cliente continua recebendo no máximo uma mensagem por transbordo: a promessa entra no aviso de "vou verificar", completa a mensagem do plano B ou é a única mensagem (com o texto de fora do horário do dono, se houver). No `shadow` e no anti-loop, nada sai. Dentro do horário ou sem horário cadastrado, o transbordo não muda.

### Resumo para o atendente no transbordo (S1-D05, TRA-03)

Quem assume a conversa vê, no topo dela, o motivo do transbordo, um resumo e os dados coletados. Sem migration; código em `transbordo/` (`resumo.js` puro, `services/resumo.service.js`, `adapters/resumo.repository.js`).

- **Rotas** (flag `atendimento.inbox`): `GET /atendimento/conversas/:conversaId/resumo-do-transbordo` (MASTER, DONO, OPERADOR; não gasta IA) e `POST` na mesma rota (DONO e OPERADOR; pede o texto à IA). Quem não vê a conversa (EQP-06) recebe 404.
- **Resposta:** `{ transbordo: null }` quando a conversa não aguarda humano ou está resolvida. Senão `{ transbordo: { desde, gatilho, motivo, termo }, intencao, resumo: { origem: 'ia' | 'mensagens', linhas }, podeResumirComIa, dados: { situacao: 'ok' | 'sem_pessoa' | 'sem_acesso', itens: [{ chave, rotulo, tipo, valor }] } }`. Assumir não zera o transbordo, então o resumo continua na tela até a conversa ser devolvida ao bot (S1-D07) ou resolvida.
- **Resumo sem IA** (padrão): as 3 últimas falas do cliente antes do transbordo.
- **Resumo com IA:** só a pedido. Usa as 20 últimas mensagens até o transbordo, mascaradas (C11), com a fala do cliente delimitada; nenhum dado do CRM vai ao modelo. Passa pelo teto (C6): barrada ou com falha, volta o resumo sem IA, sem erro. Fica em cache por 12 h, com a chave presa ao conteúdo resumido: mensagem apagada ou anonimizada não reaproveita o texto antigo.
- **Dados coletados:** os campos marcados em "Campos que o bot coleta" (S1-G03) que estão preenchidos, lidos com o ator de quem olha: vale a permissão por campo dele no CRM, não a do bot. Pessoa anonimizada ou nada marcado: lista vazia. CRM recusando ou fora: `sem_acesso`, e o motivo e o resumo continuam.

### Simulador de conversa (S1-G06, TST-01)

`POST /atendimento/simulador`: DONO e MASTER, com `atendimento.ia`. Roda o orquestrador em modo teste: **não vai à Meta, não grava no CRM e não grava rodada**. A base do negócio e a IA são reais, então cada chamada **gasta IA** (conta no uso e no teto do mês). Não depende da chave do bot. O servidor não guarda a conversa de teste: o front manda o histórico inteiro a cada vez.

Corpo (campo desconhecido é recusado):

```json
{
  "historico": [
    { "direcao": "entrada", "texto": "Oi" },
    { "direcao": "saida", "texto": "Olá! Como posso ajudar?" },
    { "direcao": "entrada", "texto": "Quanto custa o corte?" }
  ],
  "modoIa": "autopilot",
  "pessoa": { "campos": { "nome": "Maria Teste" }, "situacao": null },
  "catalogo": [
    { "nome": "Corte", "descricao": null, "preco": { "centavos": 5000, "aPartirDe": false } }
  ]
}
```

- `historico` (obrigatório): 1 a 20 mensagens em ordem; a última é do cliente (`entrada`). Texto não vazio: até 2.000 caracteres na `entrada` e 4.096 na `saida`. Passou de 20, o front manda só as 20 últimas.
- `modoIa` (opcional): `autopilot` (padrão) ou `shadow`.
- `pessoa` (opcional): até 30 campos (nome até 60; valor texto até 500, número, booleano ou `null`).
- `catalogo` (opcional): até 50 itens (`nome` até 120, `descricao` até 500, `preco` ou `null`). **Sem ele o teste roda sem catálogo**: o do CRM não é lido.

Resposta (`data`):

```json
{
  "resultado": "concluida",
  "decisao": "responder",
  "motivo": "decisao_do_modelo",
  "entrega": "envio",
  "resposta": "O corte custa R$ 50,00.",
  "envioSimulado": { "tipo": "texto", "texto": "O corte custa R$ 50,00." },
  "motivoSemIA": null
}
```

- `decisao`: `responder`, `perguntar` ou `transbordar`.
- `entrega`: `envio` (autopilot: `envioSimulado` é o que sairia), `rascunho` (shadow: `resposta` esperaria aprovação; `envioSimulado` é `null`) ou `nenhuma` (transbordo: nada sai; `resposta` pode ser `null` ou o texto que o modelo escreveu, que o cliente não receberia).
- `motivo`: `decisao_do_modelo`, `resposta_invalida`, `sem_ia` ou `ia_falhou` (falha da IA, sem nova tentativa: o front oferece tentar de novo). Os três últimos vêm com `transbordar`.
- Com as regras da onda 6, `motivo` também pode ser `sem_informacao` ou `promessa_proibida` (C07; no autopilot, `envioSimulado` é o aviso fixo), `preco_fora_do_catalogo` (C10) ou o de um gatilho do D04 (`pedido_do_cliente`, `palavra_de_risco`, `assunto_do_dono`; os gatilhos leem a configuração do dono, sem gravar). A primeira resposta traz o aviso de assistente virtual. `vendas` traz o que a extração e o lead quente fariam (`null` se nada). A IA barrada aparece em `envioSimulado` como a mensagem padrão do plano B.
- `motivoSemIA`: só com `sem_ia`: `ia_desligada`, `teto_nao_definido` ou `teto_mensal`.
- `resultado`: `concluida`. `ignorada` (com `motivo` e o resto `null`) só se a flag for desligada no meio do pedido.
- Pode haver campos novos no futuro; o front ignora os que não conhece.
- Depois de um transbordo o bot real fica calado na conversa; o simulador responde de novo se o front mandar outra mensagem, então a tela deve avisar ou reiniciar o teste.

Erros: 400 `VALIDATION_ERROR` (com `fields`), 403 (`FORBIDDEN` ou `FEATURE_NOT_ENABLED`), 413 (corpo acima de 256 KB), 429 `RATE_LIMITED` com `Retry-After` em segundos. **Limite por empresa:** 10 testes por minuto e 200 por dia (janelas fixas; pedido inválido não conta).

### Lida e "digitando…" (S1-A06)

Contrato C9, decisão 3 e RESP-08 do sprint 1. O "lida" e o "digitando" são da Meta sobre a **última mensagem recebida** da conversa (`external_id` de `direcao = 'entrada'`); a Meta manda o "digitando" junto com o "lida", então o adaptador faz os dois numa chamada (`indicarDigitando`) e o "lida" sozinho sai por `marcarComoLida`.

- **Ao responder:** `processarEnvio` (o passo da fila, S1-A03) chama `avisarAntesDeEnviar` antes de `enviar`: marca como lida e mostra "digitando…". Nunca lança: falha do banco, da Meta ou tempo acima de 3 s (`TEMPO_LIMITE_DO_AVISO_MS`) só vai ao log e o envio segue. Cliente sem mensagem recebida: não chama a Meta.
- **Modo sombra:** envio de IA (`tipo_envio = 'ia'`) numa conversa em `shadow` não mostra nada. Pelo fluxo, a IA só envia depois da aprovação (S1-D01, ainda não existe); a mensagem manual de um humano segue normal.
- **Ao abrir:** `POST /atendimento/conversas/:conversaId/lida`, DONO e OPERADOR, flag `atendimento.inbox`, com a regra de visibilidade do inbox (`podeVerConversa`: OPERADOR só vê as suas e as sem dono; fora disso, 404). Responde 200 com `{ marcada, motivo? }` (`motivo`: `sem_mensagem_recebida`, `ja_marcada` ou `falhou_no_canal`). Falha do canal não vira erro HTTP. O serviço é `marcarConversaComoLida({ tenantId, conversaId, ator })`, com `ator = { usuarioId, papel }`.
- **Sem repetir a mesma mensagem:** o último `external_id` marcado por conversa fica no cache (`atendimento:lida:<tenant>:<conversa>`, 24 h, Redis com `REDIS_URL`). Ao abrir, a mesma mensagem não vai de novo à Meta. Sem migration: se o cache se perde, a leitura é repetida, o que é inofensivo (a Meta trata como idempotente).
- **Limite conhecido:** ao abrir e depois responder, a Meta recebe duas chamadas para a mesma mensagem recebida (a primeira marca como lida, a segunda mostra o "digitando", que vai junto com o "lida"). O "digitando" só existe na resposta, então a segunda chamada é inevitável.
- **Gancho do S1-A07:** `token_invalido` e `conta_restrita` (o adaptador os relança) hoje só vão ao log, com o código; o alerta no sino entra com o S1-A07.
- **Log:** tenant, canal e código. Nunca destinatário nem id da mensagem.

### Templates do WhatsApp: cadastro e envio à Meta (S1-F01, PRO-01, C10)

Tabela `modulo_atendimento.templates_canal` (migration 0096; RLS por tenant, FK composta para o canal). A `templates_hsm` da 0070 nunca teve código e fica sem uso. Colunas: `nome` (minúsculas, números e `_`), `idioma` (padrão `pt_BR`), `categoria` (`marketing`, `utility`, `authentication`), `cabecalho` e `rodape` opcionais, `corpo` (até 1024), `variaveis` (`[{ posicao, exemplo, campo? }]`), `botoes`, `estado`, `motivo_rejeicao`, `erro_codigo`, `erro_externo`, `meta_template_id`, `enviado_em`, `evento_meta_em` (último evento da Meta aplicado). Único por `(tenant, canal, nome, idioma)`. Estados: `rascunho`, `em_aprovacao`, `aprovado`, `rejeitado`, `pausado`, `desativado`.

- **Rotas** (DONO e MASTER, flag `atendimento.canal_whatsapp`): `GET /atendimento/templates` (`?canalId`, `?estado`), `GET /:id`, `POST` (cria rascunho, 201), `PUT /:id` (rascunho ou rejeitado; editar um rejeitado volta a rascunho e limpa o motivo; com id da Meta, nome e idioma não mudam), `DELETE /:id` (só rascunho sem id da Meta), `POST /:id/enviar`.
- **Formato:** o cadastro aceita rascunho incompleto (só forma e tamanho, Zod). As regras da Meta valem no envio (`templates/validacao.js`, 400 com `fields`): corpo até 1024; variáveis `{{1}}`, `{{2}}` sequenciais, nenhuma no começo nem no fim do texto, com exemplo obrigatório para cada uma; cabeçalho e rodapé até 60, de texto e sem variável (Sprint 1); botões: até 10, 2 de link (https, final pode ser `{{1}}` com exemplo), 1 de telefone (`+DDI`), respostas rápidas juntas, texto até 25. Categoria `authentication` é recusada (fora da Sprint 1). O mapa `{{n}}` -> campo do CRM (`variaveis[].campo`) é validado no cadastro (ver variáveis do CRM, abaixo).
- **Envio:** `POST /{waba_id}/message_templates` pelo adaptador do canal (`adaptador.criarTemplate`, em `canais/whatsapp.canal.js`; cliente em `adapters/graph-api.provider.js`). Exige canal ativo com token e `waba_id` (senão 503). Uma reserva atômica (`em_aprovacao`) impede dois envios ao mesmo tempo; envio travado sem id da Meta por mais de 2 min pode ser reservado de novo. Resposta da Meta grava o id, o estado (`PENDING` -> `em_aprovacao`; `APPROVED`/`REJECTED` direto) e a **categoria que a Meta devolve**.
- **Erro da Meta (classificado pelo C9):** recusa de conteúdo (`mensagem_invalida`, `template_invalido`, `limite_da_meta`) grava `rejeitado` com `motivo_rejeicao` em português (nunca o texto da Meta) e responde 400 com `details { templateId, estado, motivo, codigo }`. Rede, Meta fora, token, conta ou canal (`rede`, `indisponivel`, `limite_taxa`, `token_invalido`, `conta_restrita`, `canal_inativo`) devolvem o template ao estado anterior, guardam só o código em `erro_codigo` e respondem 503.
- **Botões na resposta** trazem `indice` e `subType` (`quick_reply`, `url`, `phone_number`): é o `sub_type` do envio.

- **Tela** (`/atendimento/templates`, front, DONO e MASTER, `atendimento.canal_whatsapp`): lista com o selo (Rascunho, Pendente, Aprovado, Rejeitado, Pausado, Desativado) e o motivo; criar e editar com prévia, inserindo campos do CRM; salvar rascunho ou salvar e enviar; excluir rascunho. Fora de rascunho e rejeitado é só leitura. Com pendente na lista, a tela relê a cada 30 s. O aviso `template_status` do sino abre a tela.

### Templates: status pelo webhook (S1-F02, PRO-02)

- A Meta manda `field = message_template_status_update` no mesmo `POST /webhooks/atendimento/whatsapp`. O webhook põe um job próprio (`whatsapp-template-status`) na fila `atendimento-entrada`; o worker chama `tratarStatusDeTemplate`. O `message_template_id` vira texto antes do `JSON.parse` (passa de 2^53 como número).
- **Tenant:** pela WABA (`canais.waba_id`) e pelo `meta_template_id` do template, em canal dessa WABA. A WABA ainda não é única no banco (D-C10-4): cada tenant que a tem é consultado e só o dono do template muda. WABA ou template desconhecido, evento sem mudança de status, módulo ou flag desligados: descarta, com log só de ids.
- **Mapa:** `APPROVED` e `REINSTATED` -> `aprovado`; `REJECTED` -> `rejeitado`; `PENDING` -> `em_aprovacao`; `PAUSED` -> `pausado`; `DISABLED` -> `desativado`. `motivo_rejeicao` é texto nosso (por `reason` conhecido; senão, o geral do estado); o código do `reason` fica em `erro_externo`.
- **Sem regressão:** um UPDATE só aplica evento mais novo que `evento_meta_em` (`entry[].time`), ou do mesmo segundo com outro estado (a chegada desempata, D-C10-6). Rascunho não muda (o texto local já é outro) e evento anterior ao último envio (folga de 1 min) é ignorado. Webhook que chega antes de o envio gravar o id da Meta faz o job repetir.
- **Sino:** `rejeitado`, `pausado` e `desativado` avisam DONO e MASTER (`template_status`), só quando o estado mudou.
- Sem migration nova: a 0096 já tinha o que era preciso (a 0097 não foi usada).

### Templates: variáveis do CRM e preparo do envio (S1-F03, PRO-03)

- **Campos:** `listarCamposLegiveis` (API pública do CRM) com o ator BOT, só tipos que viram texto (endereço, usuário e intervalo de datas ficam fora). `GET /atendimento/templates/campos` (mesmo acesso das demais rotas) alimenta o editor. Sem `crm.assistente` ou sem campo liberado, a lista vem vazia.
- **Cadastro:** o texto aceita `{{nome}}`; o back grava `{{1}}`, `{{2}}`... na ordem em que aparecem e o mapa em `variaveis[].campo` (sem exemplo, usa o rótulo do campo). Campo não liberado ao BOT: 400 em `variaveis`; o envio para aprovação confere de novo. `{{n}}` sem campo continua valendo (valor preenchido à mão no envio).
- **Porta para quem envia** (`templates/templates.publico.js`): `listarTemplatesAprovados(tenantId, { canalId, categoria? })` e `prepararEnvioDeTemplate(ator, { templateId, conversaId, pessoaId?, valoresManuais?, valoresDosBotoes? })` -> `{ mensagem, categoria, textoRenderizado }`. Não envia nem grava. A `mensagem` segue o C9 e leva sempre `categoria`; entregue-a a `registrarMensagemDeSaida`.
- **Regras:** só `aprovado` (409 `template_nao_aprovado`); conversa do tenant, visível a quem envia e no canal do template (`canal_diferente`); a pessoa é sempre a da conversa (`pessoa_diferente`); marketing para quem não pode receber dá 422 `MARKETING_RECUSADO`. Valores lidos sempre com o ator BOT, limpos (uma linha, até 200 caracteres). Sem valor: o BOT não envia; a pessoa informa `valoresManuais` (409 `variavel_sem_valor`, `details.posicoes`). Link dinâmico exige `valoresDosBotoes` (`botao_sem_valor`).
- **Botões no envio:** o C9 aceita `subType` (`url` por padrão, `quick_reply` com `payload`); telefone e link fixo não levam parâmetro.

### Template pelo inbox, fora da janela (S1-F04, INB-12, S1-F05)

Rotas em `envio/`, DONO e OPERADOR (MASTER e BOT: 403), flag `atendimento.inbox`. Conversa invisível a quem pede (EQP-06), de outro tenant ou inexistente: 404.

- `GET /atendimento/conversas/:conversaId/templates`: aprovados do canal da conversa, só `marketing` e `utility`, no formato de `listarTemplatesAprovados`.
- `GET .../templates/:templateId/previa`: `{ categoria, valores, pendentes }`, sem gravar nem enviar. `valores` é o que o CRM preenche (lido com o ator BOT); `pendentes` são as posições que a pessoa digita. As recusas do envio (opt-out, não aprovado, canal) já aparecem aqui.
- `POST .../templates/:templateId/enviar`, corpo `{ valoresManuais?, valoresDosBotoes? }` (campo extra: 400; nome, categoria e texto saem sempre do template gravado). Passa por `prepararEnvioDeTemplate` e pelo serviço de envio; responde 201 como o envio de mensagem. A mensagem sai como `manual` e o texto renderizado vai para `mensagens.conteudo`.
- **Opt-out (T4):** marketing para quem não pode receber dá 422 `MARKETING_RECUSADO` no preparo e de novo no serviço de envio; nada é gravado.
- **Envio duplo:** o mesmo template com o mesmo texto na mesma conversa sai uma vez por minuto (409, `details.motivo` = `envio_repetido`). Falha antes de gravar ou fila fora liberam a repetição; erro inesperado a mantém.
- **Tela:** com a janela fechada, a conversa oferece "Enviar template": escolher, preencher, ver a prévia e enviar. A categoria aparece antes do envio, e o aviso de custo (marketing custa cerca de 9 vezes a utilidade, S1-F05) aparece no envio e no cadastro.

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

### Tom e nome do assistente (S1-G04, RESP-01/02)

Rotas `GET` e `PUT /atendimento/configuracao/persona`, em `configuracao/` (controller `persona.controller.js`, service `persona.service.js`, adapter `persona.repository.js`, constantes em `configuracao/constants.js`). DONO e MASTER (gestão, como a base e os canais), com a flag `atendimento.ia`; OPERADOR recebe 403. Tabela `modulo_atendimento.persona` (migration 0098): uma linha por tenant, com `nome_assistente` (1 a 40 caracteres) e `tom` (`formal`, `neutro` ou `descontraido`, os valores do C11). Sem linha, vale o padrão: "Assistente" e tom neutro.

- Gravar valida o nome (400 com o campo `nomeAssistente`; o nome é cortado nas pontas) e chama `invalidarContextoDoNegocio`, então a próxima resposta do bot já usa o nome e o tom novos. O contexto do C11 (`ContextoDoNegocio.persona`) traz `nomeAssistente` e `tom` do banco; `usarEmoji` e o aviso de assistente virtual seguem no padrão até a sua tarefa.
- **Aparece na conversa:** `GET /atendimento/conversas/:id/mensagens` traz, no `autor` das mensagens do bot (`tipo_envio = 'ia'`), o campo `nome` com o nome do assistente (lido na hora, pelo join com `persona`; sem nome gravado, "Assistente"). O formato do `autor` não muda: só o `nome`, que antes era `null` no bot. O autor no CRM continua "Assistente", fixo.
- Tela: seção **Persona** em `/atendimento/configuracoes/persona` (front): campo de nome com contador, três opções de tom com uma frase de exemplo cada, prévia de uma mensagem do bot e botão salvar.
- Tom como desvio: a checklist da tarefa citava `amigavel`, `profissional` e `direto` como exemplos; ficaram os valores fechados do contrato C11 (`formal`, `neutro`, `descontraido`), porque o orquestrador lê esses nomes.
- Testes: `persona.service.test.js`, `persona.routes.test.js`, `persona.db.test.js` (RLS, CHECKs e upsert; com `CRM_DB_TESTS=1`, não rodado nesta entrega) e a prova de cache em `contexto.service.test.js`.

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

### Instruções do bot (S1-G02, CFG-04)

- Texto livre do dono em `modulo_atendimento.config_bot.instrucoes` (migration `0102`, `VARCHAR(4000)`, padrão vazio).
- `GET` e `PUT /atendimento/configuracao/instrucoes`: só DONO, com a flag `atendimento.ia`. Recusa tag HTML e comentário (texto puro) e passa do limite com 400 no campo.
- Gravar invalida o contexto do C11 depois do commit; a versão muda e a próxima resposta já usa o texto novo.
- Gravar as instruções cria a linha de `config_bot` com o bot desligado: não liga o bot.

### Campos que o bot coleta (S1-G03, CFG-05)

- O dono marca, entre os campos do CRM **liberados ao Assistente**, quais o bot coleta, cada um obrigatório ou opcional. Tabela `modulo_atendimento.campos_coletados` (migration `0100`), até 50 campos.
- "Liberado" é a mesma regra de `gravarCamposPeloBot`: o Assistente edita o campo (só ver não basta) e ele não está fora da extração (tags, status, responsável, opt-out, score, primeiro nome e calculados). Quem decide é o CRM (`listarCamposColetaveis` na API pública).
- `GET` e `PUT /atendimento/configuracao/campos`: só DONO, com a flag `atendimento.ia`. O `PUT` (`{ campos: [{ chave, obrigatorio }] }`) substitui a lista; chave não liberada dá 400 e nada é gravado. O `GET` traz `motivo` (`assistente_desligado` ou `crm_indisponivel`) quando não há o que listar, e `podeGravar` (ação "Editar pessoas" do Assistente).
- O contexto do C11 entrega `campos: [{ chave, rotulo, tipo, obrigatorio, opcoes }]`: o marcado **e** ainda liberado, conferido no CRM a cada leitura (revogar vale sem esperar o cache). Sem "Editar pessoas", a lista sai vazia. CRM fora: lista vazia.
- Campo marcado que deixa de ser liberado some da tela e do contexto; sai da tabela na próxima gravação (se for liberado de novo antes disso, volta marcado).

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

O `worker:atendimento` (serviço `worker-atendimento` no `compose.yaml`) consome as filas `atendimento-entrada` (o que o webhook recebeu), `atendimento-midia` (download da mídia), `atendimento-envio` (envio das mensagens de saída, S1-A03), `atendimento-transcricao` (texto dos áudios) e `atendimento-bot` (rodada do bot, S1-C01) e, a cada 15 min, tenta de novo apagar no provedor os arquivos com exclusão pendente e, a cada 5 min, encerra as conversas paradas por inatividade (S1-C09). Log só com ids e códigos de erro. A cada minuto, trata o prazo de aprovação dos rascunhos (S1-D02).

### Retenção

Conversa velha é apagada sozinha (S0-12, B8). O prazo é o `retencao_conversa_meses` da empresa; vazio vale 18 meses.

- **O que vence:** a conversa cuja última mensagem (ou a criação, se nunca teve mensagem) passou do prazo. Conversa com mensagem recente fica, mesmo criada há anos.
- **O que sai:** a conversa, as mensagens e a mídia (no armazenamento privado e na tabela de arquivos). O contato que fica sem nenhuma conversa também sai; o que ainda tem conversa viva fica.
- **O que fica:** o uso de IA (só perde a ligação com a conversa) e as conversas das outras empresas.
- **Quando roda:** o `worker:atendimento` roda a retenção ao subir e uma vez por dia, em todas as empresas que contrataram o módulo, ativo ou não: dado vencido sai de qualquer jeito. Em lotes de 100 conversas, uma rodada por vez.
- **Mídia:** sai do provedor antes da conversa. Se o provedor recusar, o arquivo fica com exclusão pendente e o reprocesso do worker (a cada 15 min) termina; a conversa sai do mesmo jeito.
- **Falha:** empresa que falha não para as outras; a rodada seguinte tenta de novo. O log leva só ids e contagens.

## Estado

| Feature                                                        | Back                                                                                                                                                        | Front                                 | Flag                                               | Origem         |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------- | -------------- |
| Módulo `atendimento` e catálogo de flags                       | pronto (esqueleto)                                                                                                                                          | não se aplica                         | sempre registrado; flags desligadas                | B4             |
| Tabelas de canal, contato, conversa, mensagem e template       | pronto (migration 0070)                                                                                                                                     | não se aplica                         | sem flag própria                                   | B4             |
| Reconciliação de dependências do CRM                           | pronto; só relata                                                                                                                                           | não se aplica                         | sem flag própria                                   | B4             |
| Worker `worker-atendimento`                                    | filas de entrada e de mídia; reprocesso de exclusões                                                                                                        | não se aplica                         | sem flag própria                                   | B4–B6          |
| Webhook da Meta e recebimento de mensagens                     | pronto (migration 0072)                                                                                                                                     | não se aplica                         | `atendimento.canal_whatsapp`                       | B6             |
| Status de entrega das mensagens de saída                       | pronto; código do C9 e código cru da Meta                                                                                                                   | não se aplica                         | `atendimento.canal_whatsapp`                       | B6, S1-A02     |
| Envio: texto, botões, lista e mídia                            | pronto (migration 0074); pela fila de envio com retentativa e limite (S1-A03)                                                                               | inbox (S1-E01)                        | `atendimento.inbox` e `atendimento.canal_whatsapp` | Sprint 1       |
| Lida ao abrir e "digitando…" ao responder                      | pronto (sem migration); rota `/lida` e aviso antes de cada envio                                                                                            | inbox (S1-E01)                        | `atendimento.inbox` e `atendimento.canal_whatsapp` | S1-A06         |
| Palavra de saída (opt-out pelo canal)                          | pronto; confirma ao cliente (S1-B05)                                                                                                                        | não se aplica                         | `atendimento.canal_whatsapp`                       | B6             |
| Download da mídia recebida                                     | pronto                                                                                                                                                      | não se aplica                         | `atendimento.midia`                                | B6             |
| Cadastro de canais                                             | pronto (`/atendimento/canais`); DONO e MASTER                                                                                                               | não se aplica                         | `atendimento.canal_whatsapp`                       | B6             |
| Armazenamento de mídia e FK de `arquivo_id`                    | pronto (core, migration 0071); leitura pela regra da conversa (S1-E05)                                                                                      | não se aplica                         | `atendimento.midia`                                | B5, S1-E05     |
| Medição de uso de IA, teto mensal e avisos                     | pronto (migration 0073); rota da empresa e rotas do MASTER                                                                                                  | sem tela                              | `atendimento.ia`                                   | B7             |
| Retenção das conversas (apaga o vencido, com mídia)            | pronto; job diário no worker                                                                                                                                | não se aplica                         | sem flag própria                                   | B8             |
| Anonimização do titular (conteúdo, mídia e contato)            | pronto; gancho chamado pelo job do core                                                                                                                     | não se aplica                         | sem flag própria                                   | B8             |
| Base de conhecimento: FAQ e dados fixos (BC-01, BC-11)         | pronto (`/atendimento/conhecimento`); só DONO; grava e invalida o cache do contexto                                                                         | tela em Configurações                 | `atendimento.ia`                                   | S1-C06         |
| Orquestrador da resposta do bot (rodada por mensagem)          | pronto (migration 0077); fila `atendimento-bot`; rascunho e transbordo no Bloco D                                                                           | simulador (S1-G06)                    | `atendimento.ia` e a chave do bot (S1-G01)         | S1-C01         |
| Rascunho do modo sombra: aprovar, editar, assumir              | pronto (migration 0080); rotas no inbox                                                                                                                     | painel do rascunho (S1-D01-front)     | `atendimento.inbox`                                | S1-D01         |
| Prazo de aprovação do rascunho (SOM-07)                        | pronto (migration 0081); varredura no worker                                                                                                                | tela em Configurações do Bot          | `atendimento.ia`                                   | S1-D02         |
| Auditoria das respostas do bot (SEG-05)                        | pronto (migration 0084); consulta por conversa                                                                                                              | sem tela                              | `atendimento.inbox`                                | S1-D09         |
| Transbordo: pedido de humano, regra e palavra de risco         | pronto (migration 0082); filtro "aguardando humano"; configuração do dono                                                                                   | sem tela da configuração              | `atendimento.ia` (configuração)                    | S1-D04         |
| Resumo para o atendente no transbordo (S1-D05)                 | pronto (sem migration); motivo, resumo (IA a pedido) e dados coletados                                                                                      | topo da conversa no inbox             | `atendimento.inbox`                                | S1-D05         |
| Simulador de conversa (TST-01, S1-G06)                         | pronto (`POST /atendimento/simulador`, sem migration); DONO e MASTER; 10/min e 200/dia por empresa                                                          | tela em Configurações (S1-G06-front)  | `atendimento.ia`                                   | S1-G06         |
| Avisos ao inbox (mensagem, status e transcrição, S1-A09)       | pronto (sem migração); rascunho e transbordo entram no Bloco D                                                                                              | não se aplica                         | `atendimento.inbox`                                | S1-A09         |
| Vínculo manual da conversa à pessoa (S1-E06)                   | pronto (rotas do inbox; sem migração)                                                                                                                       | plano do front S1-E06                 | `atendimento.inbox`                                | Sprint 1       |
| Inbox: lista de conversas e mensagens (S1-E01)                 | pronto (rotas do inbox, cursor; sem migração)                                                                                                               | plano do front S1-E01                 | `atendimento.inbox`                                | Sprint 1       |
| Quem vê conversa e mídia (EQP-06) e rota da mídia              | pronto (sem migração); lista, conversa, envio, mídia e socket na mesma regra                                                                                | inbox (S1-E01)                        | `atendimento.inbox`                                | S1-E05         |
| Telas do atendimento                                           | não existem                                                                                                                                                 | plano do front no B9                  | ver flags acima                                    | B9             |
| --------------------------------------------------------       | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------                 | -------------------------------------------------- | ----------     |
| Armazenamento de mídia e FK de `arquivo_id`                    | pronto (core, migration 0071); regra de leitura provisória                                                                                                  | não se aplica                         | `atendimento.midia`                                | B5             |
| Horário de atendimento e feriados (EQP-01, S1-G05)             | pronto (`/atendimento/configuracao/horario`); só DONO; fuso é o da empresa; grava e invalida o cache do contexto; `haHumanoDisponivel({ tenantId, agora })` | tela em Configurações                 | `atendimento.ia`                                   | S1-G05         |
| IA (respostas, modo sombra e autopilot)                        | não existe                                                                                                                                                  | não se aplica                         | `atendimento.ia`                                   | Sprint 1       |
| --------------------------------------------------------       | --------------------------------------------------------------------------------------------------------------                                              | ------------------------------------- | -------------------------------------------------- | ----------     |
| Tom e nome do assistente (RESP-01/02)                          | pronto (`/atendimento/configuracao/persona`, migration 0098); DONO e MASTER; nome aparece nas mensagens do bot                                              | tela em Configurações (seção Persona) | `atendimento.ia`                                   | S1-G04         |
| Mensagens automáticas e retorno no transbordo (S1-C09, S1-D06) | pronto (migration 0085); rotas e rotina no worker                                                                                                           | tela em Configurações (seção Bot)     | `atendimento.ia`                                   | S1-C09, S1-D06 |
| Devolver ao bot, bot calado e pausa (S1-D07)                   | pronto (migration 0083); rotas no inbox; varredura da pausa vencida no worker                                                                               | painel do bot na conversa             | `atendimento.inbox`                                | S1-D07         |
| Template pelo inbox, fora da janela (S1-F04)                   | pronto (sem migration); rotas na conversa                                                                                                                   | inbox                                 | `atendimento.inbox` e `atendimento.canal_whatsapp` | S1-F04         |

## Regras e limites

**Quem pode**

- Envio pelo inbox: DONO e OPERADOR, com `atendimento.inbox`; o OPERADOR só nas conversas que vê. O webhook não tem login: quem chama se prova pela assinatura da Meta.
- Uso de IA da empresa: DONO e MASTER, com a flag `atendimento.ia`. O teto é só do MASTER (rotas sob `/admin`); DONO e OPERADOR recebem 403.
- Conversa e mídia (EQP-06, S1-E05): a gestão (DONO e MASTER) vê tudo; o OPERADOR, as conversas suas e as sem dono. Vale para a lista, o cabeçalho, as mensagens, o vínculo, o envio, a leitura, o upload, a mídia e o socket, por uma função só (`inbox/visibilidade.js#podeVerConversa`; a lista usa o filtro SQL equivalente, `recorteDoLeitor`). Fora do alcance: 404. O MASTER só lê: envio, lida, upload e vínculo são de DONO e OPERADOR. O BOT não lê mídia.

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
- Palavra de saída grava opt-out da pessoa do contato (criada pela entrada se preciso; todos os candidatos na duplicidade `avisar`); sem bot, fica pendente até haver pessoa e bot. A confirmação ao cliente sai logo depois do opt-out novo (S1-B05).
- Canal inativo, módulo inativo, flag desligada ou número desconhecido: descarta com 200 à Meta.
- Mídia em job separado, 3 tentativas; falha final, acima do teto ou recusa do armazenamento: `midia_indisponivel`.
- Cadastro de canais só por DONO e MASTER e só com `atendimento.canal_whatsapp`, com o token cifrado por `CANAL_TOKEN_KEY`. Ativar exige token; apagar o token de canal ativo é recusado; `phoneNumberId` é único no banco inteiro (409). Sem exclusão de canal.

## Fica de fora

| Item                                                            | Motivo                                                                                                    | Quando volta |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------ |
| Confirmação ao cliente da palavra de saída                      | Exige envio de mensagem                                                                                   | Sprint 1     |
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

- Índice da lista do inbox por `(tenant_id, COALESCE(ultima_mensagem_em, created_at) DESC, id DESC)`, se a ordenação da lista pesar com o volume (hoje o índice da fila cobre só o filtro por status).
- Contador de não lidas por conversa: pede um marcador de leitura pela equipe (por usuário ou por conversa), que ainda não existe.

## Mapa técnico

- **Módulo**: `src/modules/nucleo/atendimento/index.js` (objeto `atendimentoModule`), registrado em `src/api/modules.js`.
- **Constantes**: `src/modules/nucleo/atendimento/constants.js`. Os valores espelham os CHECKs da migration; mudar um é mudar o outro.
- **Reconciliação**: `src/modules/nucleo/atendimento/services/reconcile.service.js`, com `moduloAtivo`, `featureAtiva` e `buscarUsuarioBot` do core.
- **Webhook**: rota em `controllers/webhook.controller.js` (`registerWebhooks`); assinatura, verificação e fila em `services/webhook.service.js`; processamento em `services/entrada.service.js` (`processarEntrada`); mídia em `services/midia.service.js` (`baixarMidia`); token do canal em `services/canal-token.service.js` (`cifrarTokenDoCanal`, `decifrarTokenDoCanal`). Adapters: `canais.repository.js`, `entrada.repository.js`, `midia.repository.js`, `filas.repository.js` e `graph-api.provider.js`. O escopo `/webhooks` (corpo cru, limite, cabeçalhos) é do `src/api/app.js`; a cifra, de `src/core/crypto/cifra.js`.
- **Cadastro de canais**: `controllers/canais.controller.js` (rotas, no `registerRoutes`), `schemas/canais.schema.js` (Zod), `services/canais.service.js` (regras e 409) e `adapters/canais-cadastro.repository.js` (SQL, sempre no tenant). Testes: `controllers/canais.routes.test.js`, `services/canais.service.test.js` e `canais.db.test.js`; o aceite do webhook (C8) com banco está em `webhook.db.test.js`.
- **Envio (S1-A02)**: `envio/registro.js` (ligado no `index.js`), `envio/controllers/envio.controller.js` (rota), `envio/schemas/envio.schema.js` (envelope), `envio/services/envio.service.js` (`registrarMensagemDeSaida`, `processarEnvio`, `enviarMensagem`), `envio/mensagem.js` (funções puras: tipo gravado, texto legível, cópia só com os campos do C9), `envio/adapters/envio.repository.js` (SQL: gravação prévia, posse, conclusão e falha) e `envio/constants.js`; o upload do atendente (INB-09) em `envio/controllers/upload.controller.js` e `envio/services/upload.service.js`. Fila (S1-A03): `envio/services/fila-de-envio.service.js` (job, espera, prazo do incerto), `envio/adapters/limite-de-taxa.repository.js` (limite por número no Redis) e `enfileirarEnvio` em `adapters/filas.repository.js`; testes `envio/services/fila-de-envio.service.test.js`, `adapters/filas.repository.test.js` e `envio-fila.db.test.js` (teste 2, com `CRM_DB_TESTS=1`) e, para a ordem (S1-A04), `envio-ordem.db.test.js`. O adaptador do canal está em `canais/` (C9). Testes: `envio/mensagem.test.js`, `envio/services/envio.service.test.js`, `envio/services/envio.whatsapp.test.js` (com o adaptador real e a Graph falsa), `envio/controllers/envio.routes.test.js`, `envio/controllers/upload.routes.test.js`, `envio/services/upload.service.test.js` e `envio.db.test.js` (com `CRM_DB_TESTS=1`).
- **Uso de IA**: `services/ia.service.js` (`gerarRespostaIA`, o ponto único), `services/uso-ia.service.js` (`registrarUsoIA`, `obterUsoMensal`, `podeUsarIA`, teto e avisos), `services/uso-ia.calculo.js` (custo, percentual e mês, funções puras), `adapters/ia-openai-compat.provider.js` (o único que chama o provedor, com `fetch`), `adapters/uso-ia.repository.js` (SQL), `schemas/uso-ia.schema.js` e `controllers/uso-ia.controller.js` (a rota da empresa no `registerRoutes` e as do MASTER no `registerAdminRoutes`). Tabela de preços e textos dos avisos em `constants.js`. Testes: `services/uso-ia.calculo.test.js`, `services/ia.service.test.js`, `adapters/ia-openai-compat.provider.test.js`, `controllers/uso-ia.routes.test.js` e `uso-ia.db.test.js` (os quatro testes de aceite do C6, com `CRM_DB_TESTS=1`).
- **Lida e digitando (S1-A06)**: `envio/controllers/leitura.controller.js` (rota `POST /atendimento/conversas/:conversaId/lida`, registrada em `envio/registro.js`), `envio/services/leitura.service.js` (`marcarConversaComoLida`, `avisarAntesDeEnviar`, com o limite de tempo e o cache do último id marcado). Chamado por `envio.service.js#processarEnvio`. O repositório ganhou `buscarUltimaRecebida`, e `buscarConversaParaEnvio` e `tomarPosseDoEnvio` devolvem o `modo_ia`. Testes: `envio/services/leitura.service.test.js`, `envio/controllers/leitura.routes.test.js` e o bloco "ao responder" em `envio/services/envio.service.test.js`.
- **Base de conhecimento (S1-C06)**: `conhecimento/controllers/edicao.controller.js` (rotas só DONO, flag `atendimento.ia`: `GET /atendimento/conhecimento` devolve FAQ com inativas, dados fixos e limites; `POST/PUT/DELETE` em `/faq[/:id]` e `/dados-fixos[/:id]`), `conhecimento/schemas/edicao.schema.js` (formato), `conhecimento/services/edicao.service.js` (limites do C11 com 400 e o campo, 404 para id de outro tenant, e `invalidarContextoDoNegocio` depois de toda gravação, para a edição valer na próxima resposta) e `conhecimento/adapters/edicao.repository.js` (SQL). A FAQ inativa não conta no limite de 100 nem entra no contexto; o item novo vai para o fim da ordem. Testes: `edicao.service.test.js` (prova gravar → cache invalidado → `obterContextoDoNegocio` com o valor novo) e `edicao.routes.test.js`.
- **Orquestrador do bot (S1-C01)**: `bot/services/orquestrador.service.js` (`responderMensagem`, `motivoParaIgnorar`; portas reais e de teste), `bot/decisao.js` (funções puras: mensagens ao modelo e validação do JSON), `bot/services/pedido.service.js` (`pedirRespostaDoBot`, chamado pela entrada), `bot/services/ganchos-do-bloco-d.service.js` (`pedirTransbordo`, `guardarRascunho`), `bot/adapters/rodadas.repository.js` (SQL da rodada e das leituras da conversa), `bot/entrada-do-cliente.js` (orientação do prompt e leitura da intenção, S1-C03), `bot/services/intencao.service.js` e `bot/adapters/intencao.repository.js` (`conversas.intencao`, 0078), `bot/constants.js` e `enfileirarRodadaDoBot` em `adapters/filas.repository.js`. Proteção (S1-C11, S1-C12): `bot/protecao/` (constantes, `mascarar.js`, `prompt.js`, `loop.js`, funções puras), `bot/services/anti-loop.service.js`, `bot/services/plano-b.service.js` e `bot/adapters/protecao.repository.js` (pausas da `0086`, sinais do loop e reserva do aviso do plano B); testes em `bot/protecao/*.test.js`, `bot/services/anti-loop.service.test.js`, `plano-b.service.test.js`, `orquestrador.protecao.test.js` (com o T5) e `bot/protecao.db.test.js` (com `CRM_DB_TESTS=1`). Testes: `bot/decisao.test.js`, `bot/services/orquestrador.service.test.js`, `bot/services/pedido.service.test.js`, o bloco S1-C01 de `services/entrada.service.test.js` e `bot/rodadas.db.test.js` (com `CRM_DB_TESTS=1`).
- **Prazo de aprovação (S1-D02)**: `bot/prazo/` (`services/prazo.service.js#aplicarPrazosDeAprovacao`, `adapters/prazo.repository.js`, controller registrado em `bot/registro.js`). Testes: `services/prazo.service.test.js`, `controllers/prazo.routes.test.js` e `prazo.db.test.js`.
- **Auditoria do bot (S1-D09)**: `bot/auditoria/` (`fontes.js`, puro, chamado pelo orquestrador; `services/auditoria.service.js`; `adapters/auditoria.repository.js`; controller registrado em `bot/registro.js`).
- **Resumo do transbordo (S1-D05)**: `transbordo/controllers/resumo.controller.js` (rotas, em `transbordo/registro.js`), `transbordo/services/resumo.service.js` (visibilidade, CRM com o ator do leitor, IA e cache), `transbordo/resumo.js` (funções puras) e `transbordo/adapters/resumo.repository.js`. Testes: `transbordo/resumo.test.js`, `services/resumo.service.test.js`, `controllers/resumo.routes.test.js` e `resumo.db.test.js` (com `CRM_DB_TESTS=1`).
- **Simulador (S1-G06)**: `bot/controllers/simulador.controller.js` (rota, registrada em `bot/registro.js`), `bot/schemas/simulador.schema.js`, `bot/services/simulador.service.js` (limite de taxa com `#core/cache/contador-janela.js` e o modo teste do orquestrador) e `bot/simulador/constants.js`. Testes: `bot/controllers/simulador.routes.test.js`.
- **Horário e feriados (S1-G05, migration 0099)**: tabelas `modulo_atendimento.horario_atendimento` (um intervalo por linha, `dia` 0=domingo a 6, `fim < inicio` cruza a meia-noite, `24:00` vale até o fim do dia; fim `00:00` também termina na meia-noite, sem cauda no dia seguinte, então sábado até `00:00` e domingo desde `00:00` não se sobrepõem) e `feriados` (data, nome, `repetir` = todo ano), com RLS. O fuso não tem coluna: é `tenants.fuso_horario` (IANA, padrão `America/Sao_Paulo`; D-C11-5). Rotas só DONO com `atendimento.ia`, em `configuracao/`: `GET /atendimento/configuracao/horario` (fuso, semana, feriados, limites), `PUT .../horario` com `{ semana }` e `PUT .../horario/feriados` com `{ feriados: [{ data, nome, repetir }] }` (trocam a lista inteira; 400 com o campo para hora inválida, sobreposição (inclusive cauda de turno que cruza a meia-noite), mais de 6 intervalos no dia, data inexistente, data repetida, nome vazio ou maior que 80, mais de 60 feriados; depois do commit invalidam o cache do contexto). O contexto C11 traz `horario` (null sem nenhum intervalo) com os feriados de repetição já expandidos em datas (de ontem a +366 dias, 29/02 só em ano bissexto). Cálculo em `conhecimento/horario.js` (função pura, `Intl` com fuso IANA, sem offset fixo); a porta para o orquestrador é `haHumanoDisponivel({ tenantId, agora })` em `conhecimento/contexto.publico.js` (a função pura saiu com o nome `haHumanoNoHorario(horario, agora)`). Feriado fecha os turnos que abrem nele; a cauda de um turno aberto na véspera segue até o fim.
- **Payloads de teste**: `src/modules/nucleo/atendimento/__fixtures__/` (texto, imagem, figurinha e os três status, no formato da Meta, com dados fictícios; `assinar` e `valueDaFixture` em `index.js`).
- **Migration**: `prisma/migrations/0070_atendimento_base/migration.sql`. Troca as tabelas `conversas`, `mensagens` e `templates_hsm` da 0001. A `0071_atendimento_arquivo_fk` põe a FK de `mensagens.arquivo_id`. A `0072_atendimento_webhook` traz `video`, `outro`, `tipo_externo` e o índice único da conversa não resolvida por contato. A `0073_atendimento_uso_ia` traz `uso_ia`, `config_ia` e `aviso_ia`, as três com RLS. A `0074_atendimento_envio` traz o tipo `interativo` e, em `mensagens`, `envio_estado`, `envio_iniciado_em`, `conteudo_saida` e `erro_externo`, com o índice dos envios em aberto.
- **Mídia**: `src/modules/nucleo/atendimento/services/arquivos.service.js` (gancho `autorizarArquivo`); armazenamento em `src/core/armazenamento/`.
- **Anonimização (C4)**: `services/anonimizacao.service.js` (gancho `anonimizarTitular`, registrado no `index.js`) e `adapters/anonimizacao.repository.js` (alcance e SQL, numa transação). O mecanismo é `src/core/anonimizacao/`; o aceite com banco está em `src/core/anonimizacao/anonimizacao.db.test.js`.
- **Worker**: `src/workers/atendimento.worker.js`; script `worker:atendimento` no `package.json`; serviço `worker-atendimento` no `compose.yaml`.
- **Avisos ao inbox (S1-A09, C12)**: `inbox/tempo-real.publico.js` (única porta), `inbox/services/avisos.service.js` (`avisarConversa`), `services/avisar-conversa.service.js` (`avisarSemFalhar`, chamado após cada gravação). Testes: `services/avisar-conversa.service.test.js`.
- **Vínculo manual (S1-E06)**: `inbox/registro.js` (chamado pelo `registerRoutes`), `inbox/controllers/vinculo.controller.js` (rotas e papel), `inbox/services/vinculo.service.js` (visibilidade da conversa, conferência da pessoa pelo CRM, conflito e aviso), `inbox/adapters/vinculo.repository.js` (leitura da conversa e gravação do vínculo) e `inbox/schemas/vinculo.schema.js`. A busca e a conferência da pessoa são `buscarPessoasParaVinculo` em `src/modules/nucleo/crm/services/api-publica.service.js` (consulta em `crm/adapters/crm-api-publica.repository.js`). Testes: `inbox/services/vinculo.service.test.js`, `inbox/controllers/vinculo.routes.test.js` e o bloco S1-E06 em `crm/services/api-publica.service.test.js`.
- **Quem vê (S1-E05, EQP-06)**: `inbox/visibilidade.js` (regra pura: `podeVerConversa`, `publicoDaConversa`, `quemPerdeuAcesso`, `operadoresPerderamAcesso`), `inbox/services/midia.service.js` (`podeVerArquivo`, `podeUsarArquivoNoEnvio`, `obterMidiaDaMensagem`), `inbox/adapters/midia.repository.js` (conversas do arquivo e mídia da mensagem), `inbox/controllers/midia.controller.js` e `inbox/schemas/midia.schema.js` (rota da mídia, registrada em `inbox/registro.js`), `services/arquivos.service.js` (gancho `autorizarArquivo`) e `inbox/services/avisos.service.js#planejarEntrega` (revogação no socket). Constantes: `PAPEIS_QUE_AGEM_NO_INBOX` em `inbox/constants.js`; `HTTP_STATUS.GONE` e `ERROR_CODES.MIDIA_EXPIRADA` no `shared`. Testes por papel: `inbox/visibilidade.test.js`, `inbox/services/midia.service.test.js`, `inbox/controllers/midia.routes.test.js`, os blocos "por papel" de `inbox.service.test.js`, `envio.service.test.js`, `leitura.service.test.js`, `upload.service.test.js` e `atendimento.test.js`, `avisos.service.test.js`, `tempo-real.controller.test.js` e `inbox/visibilidade.db.test.js` (filtro da lista e 404 cruzado entre OPERADORes, com `CRM_DB_TESTS=1`).
- **Inbox: leitura (S1-E01)**: `inbox/controllers/inbox.controller.js` (rotas, papel e flag), `inbox/schemas/inbox.schema.js` (query), `inbox/services/inbox.service.js` (recorte por papel e escopo, visibilidade, página, pessoa pelo CRM, telefone, autor e mídia), `inbox/cursor.js` (cursor opaco, funções puras), `inbox/adapters/inbox.repository.js` (SQL da lista, do cabeçalho e das mensagens) e as constantes em `inbox/constants.js`. A checagem da conversa nas mensagens reusa `buscarResponsavelDaConversa` do tempo real. Testes: `inbox/cursor.test.js`, `inbox/services/inbox.service.test.js`, `inbox/controllers/inbox.routes.test.js` e `inbox/inbox.db.test.js` (RLS, ordem e cursor, com `CRM_DB_TESTS=1`).
- **Vendas do bot (S1-C04, S1-C10)**: `bot/vendas/pedido.js` (bloco do prompt e conferência), `bot/vendas/extracao.js` (extras do JSON e só-campo-vazio), `bot/vendas/preco.js` (regra de preço no texto de saída), `bot/vendas/services/vendas.service.js` (gravação, oportunidade, sino e avisos), `bot/vendas/adapters/vendas.repository.js` (responsável da conversa) e `bot/vendas/constants.js`. No CRM: `listarCamposDaExtracao` em `crm/services/api-publica.service.js`. Testes: `bot/vendas/*.test.js`, `bot/vendas/services/vendas.service.test.js` e `crm/services/campos-da-extracao.service.test.js`.
- **Testes**: `src/modules/nucleo/atendimento/atendimento.test.js`, `controllers/webhook.routes.test.js` e `services/*.test.js` (unitários) e `atendimento.db.test.js` (banco, com `CRM_DB_TESTS=1`).
