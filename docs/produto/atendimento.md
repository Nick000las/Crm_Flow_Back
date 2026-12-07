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

### Inbox: lista de conversas e mensagens (S1-E01)

INB-01 e INB-02 do sprint 1. A tela lê pela API; o tempo real (C12) só avisa, com ids, e a tela relê estas rotas.

- `GET /atendimento/conversas?escopo=&status=&limite=&cursor=`: as conversas que o leitor vê, da atividade mais recente para a mais antiga (última mensagem; sem mensagem, a criação), com o id como desempate. `escopo`: `todas` (padrão), `minhas` ou `sem_dono`. `status`: um ou mais entre `aberta`, `pausada` e `resolvida`, separados por vírgula (sem ele, todos). `limite` padrão 20, máximo 50.
- Cada item: `id`, `status`, `modoIa`, `canal` (`id`, `nome`, `tipo`), `contato` (`id`, `nomePerfil`, `telefone` em E.164), `pessoa` (`id`, `nome`, `situacao`, ou `null`), `responsavel` (`id`, `nome`, ou `null`), `ultimaMensagem` (`id`, `direcao`, `tipo`, `resumo` com até 120 caracteres, `statusEntrega`, `envioEstado`, `em`, ou `null`) e `atividadeEm`.
- `GET /atendimento/conversas/:conversaId`: o cabeçalho, no mesmo formato, mais `criadaEm` e `janelaAbertaAte` (por enquanto `null`; o S1-A08 liga).
- `GET /atendimento/conversas/:conversaId/mensagens?limite=&cursor=`: da mais nova para a mais antiga, `limite` padrão 30, máximo 100. Cada mensagem: `id`, `direcao`, `tipo`, `tipoExterno`, `conteudo` (o texto legível; template não tem), `transcricao`, `template` (`{ nome }` na de template), `midia` (`arquivoId`, `mime`, `nome`, `disponivel`, ou `null`: nunca URL, a leitura é pela rota do armazenamento, C5), `autor` (`tipo`: `cliente`, `atendente`, `bot` ou `sistema`, com `usuarioId` e `nome` do atendente), `statusEntrega`, `envioEstado`, `erroCodigo`, `erroMotivo` (por enquanto `null`; o S1-A05 liga), `respondendoA` (o id da mensagem citada, se estiver gravada) e `criadaEm`.
- Paginação: a resposta é `{ itens, proximoCursor }`; `proximoCursor` é `null` na última página. O cursor é opaco, guarda o instante com microssegundos e o id, e só vale na lista em que nasceu (cursor ilegível ou de outra lista: 400). Conversa que sobe por mensagem nova entre duas páginas aparece na releitura do topo, não na página seguinte.
- Quem pode: MASTER, DONO e OPERADOR, com a flag `atendimento.inbox`; o BOT leva 403. Visibilidade (EQP-06, `inbox/visibilidade.js`): a gestão vê todas; o OPERADOR, as suas e as sem dono. Conversa que o leitor não vê, de outro tenant ou inexistente: 404.
- `statusEntrega` só existe na saída: a mensagem de entrada sai com `null`.
- Pessoa vinculada: nome e situação só pela API pública do CRM (`buscarPessoasParaVinculo` com os ids da página, em lotes de 20). Pessoa que o CRM não devolve ao papel (lixeira, anonimizada, pipeline oculto) sai com `nome: null`. CRM recusando o leitor (403): a lista sai sem nomes, sem falhar.
- Telefone: o CRM não mascara telefone por papel, então o inbox mostra o `wa_id` em E.164. Quando a API do CRM expuser os campos legíveis (`listarCamposLegiveis`, S1-F03), telefone oculto ao papel no CRM também sai `null` aqui. Contato anonimizado: `null`.
- Sem contador de não lidas: não há dado de leitura pela equipe ainda. Sem busca por nome ou telefone (não está no INB-01/02). Os filtros com contagem são do S1-E02.
- Sem migração nova. A lista ordena pela atividade sem índice próprio; no volume do piloto o custo é baixo (ver Ideias de expansão).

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
- **Corpo:** a mensagem no formato do C9, com `tipo` `texto`, `botoes`, `lista` ou `midia` (template não entra por aqui: é do fluxo do C10). Exemplos: `{ tipo: 'texto', texto, previaDeLink? }`; `{ tipo: 'botoes', texto, cabecalho?, rodape?, botoes: [{ id, titulo }] }`; `{ tipo: 'lista', texto, cabecalho?, rodape?, rotuloDoBotao, secoes: [{ titulo?, itens: [{ id, titulo, descricao? }] }] }`; `{ tipo: 'midia', midia: 'imagem'|'audio'|'video'|'documento', arquivoId, legenda?, nomeDoArquivo? }`; qualquer um aceita `respondendoA` (id da Meta de uma mensagem recebida). Campos fora do contrato são descartados.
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
- **Upload da mídia do atendente (INB-09):** `POST /atendimento/conversas/:conversaId/arquivos`, multipart com o campo `arquivo`. Mesmos papéis (DONO e OPERADOR) e flag `atendimento.inbox`; a `atendimento.midia` não entra (ela é só do download da mídia recebida). Conversa invisível ao OPERADOR ou inexistente: 404. O MIME tem de estar nos `limites.mimesSaida` do canal da conversa para imagem, áudio ou documento (hoje JPEG e PNG; AAC, AMR, MP3, MP4 e OGG; PDF) e o tamanho entre 1 byte e `limites.midiaMaxBytes` do tipo (5 MB, 16 MB e 16 MB); vídeo não passa por esta rota. Recusa = 400 com o campo (`mime`, `tamanho` ou `arquivo`), antes de gravar; assinatura e extensão são conferidas pelo armazenamento do core. Grava no módulo `atendimento` e responde 201 com `{ arquivoId, midia, mime, tamanho }`; o `arquivoId` vai na mensagem de mídia do envio acima. Arquivo que o armazenamento deixa `indisponivel` (cota ou provedor) não é devolvido: 503. O armazenamento não guarda a conversa de origem, então a conferência "o arquivo é desta conversa" fica com o S1-E05.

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
- **Pendente (Bloco D, ainda não existe):** `rascunho` (criado, aprovado, editado, descartado ou vencido, com `rascunhoId`) e `transbordo` (conversa passou a aguardar humano ou voltou ao bot). Quando o bot gravar rascunho e transbordo, chamar `avisarSemFalhar` depois do commit, no mesmo padrão.
- **Log:** só ids e código; falha vira `[atendimento] aviso não entregue`. Testes: `avisar-conversa.service.test.js` e os blocos "avisos" de `envio.service.test.js`, `fila-de-envio.service.test.js`, `entrada.service.test.js` e `transcricao.service.test.js`, com `avisarConversa` dublado.

### Lida e "digitando…" (S1-A06)

Contrato C9, decisão 3 e RESP-08 do sprint 1. O "lida" e o "digitando" são da Meta sobre a **última mensagem recebida** da conversa (`external_id` de `direcao = 'entrada'`); a Meta manda o "digitando" junto com o "lida", então o adaptador faz os dois numa chamada (`indicarDigitando`) e o "lida" sozinho sai por `marcarComoLida`.

- **Ao responder:** `processarEnvio` (o passo da fila, S1-A03) chama `avisarAntesDeEnviar` antes de `enviar`: marca como lida e mostra "digitando…". Nunca lança: falha do banco, da Meta ou tempo acima de 3 s (`TEMPO_LIMITE_DO_AVISO_MS`) só vai ao log e o envio segue. Cliente sem mensagem recebida: não chama a Meta.
- **Modo sombra:** envio de IA (`tipo_envio = 'ia'`) numa conversa em `shadow` não mostra nada. Pelo fluxo, a IA só envia depois da aprovação (S1-D01, ainda não existe); a mensagem manual de um humano segue normal.
- **Ao abrir:** `POST /atendimento/conversas/:conversaId/lida`, DONO e OPERADOR, flag `atendimento.inbox`, com a regra de visibilidade do inbox (`podeVerConversa`: OPERADOR só vê as suas e as sem dono; fora disso, 404). Responde 200 com `{ marcada, motivo? }` (`motivo`: `sem_mensagem_recebida`, `ja_marcada` ou `falhou_no_canal`). Falha do canal não vira erro HTTP. O serviço é `marcarConversaComoLida({ tenantId, conversaId, ator })`, com `ator = { usuarioId, papel }`.
- **Sem repetir a mesma mensagem:** o último `external_id` marcado por conversa fica no cache (`atendimento:lida:<tenant>:<conversa>`, 24 h, Redis com `REDIS_URL`). Ao abrir, a mesma mensagem não vai de novo à Meta. Sem migration: se o cache se perde, a leitura é repetida, o que é inofensivo (a Meta trata como idempotente).
- **Limite conhecido:** ao abrir e depois responder, a Meta recebe duas chamadas para a mesma mensagem recebida (a primeira marca como lida, a segunda mostra o "digitando", que vai junto com o "lida"). O "digitando" só existe na resposta, então a segunda chamada é inevitável.
- **Gancho do S1-A07:** `token_invalido` e `conta_restrita` (o adaptador os relança) hoje só vão ao log, com o código; o alerta no sino entra com o S1-A07.
- **Log:** tenant, canal e código. Nunca destinatário nem id da mensagem.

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

O `worker:atendimento` (serviço `worker-atendimento` no `compose.yaml`) consome as filas `atendimento-entrada` (o que o webhook recebeu), `atendimento-midia` (download da mídia), `atendimento-envio` (envio das mensagens de saída, S1-A03) e `atendimento-transcricao` (texto dos áudios) e, a cada 15 min, tenta de novo apagar no provedor os arquivos com exclusão pendente. Log só com ids e códigos de erro.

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
| Envio: texto, botões, lista e mídia                      | pronto (migration 0074); pela fila de envio com retentativa e limite (S1-A03)       | inbox (S1-E01)        | `atendimento.inbox` e `atendimento.canal_whatsapp` | Sprint 1   |
| Lida ao abrir e "digitando…" ao responder                | pronto (sem migration); rota `/lida` e aviso antes de cada envio                    | inbox (S1-E01)        | `atendimento.inbox` e `atendimento.canal_whatsapp` | S1-A06     |
| Palavra de saída (opt-out pelo canal)                    | pronto; confirma ao cliente (S1-B05)                                                | não se aplica         | `atendimento.canal_whatsapp`                       | B6         |
| Download da mídia recebida                               | pronto                                                                              | não se aplica         | `atendimento.midia`                                | B6         |
| Cadastro de canais                                       | pronto (`/atendimento/canais`); DONO e MASTER                                       | não se aplica         | `atendimento.canal_whatsapp`                       | B6         |
| Armazenamento de mídia e FK de `arquivo_id`              | pronto (core, migration 0071); regra de leitura provisória                          | não se aplica         | `atendimento.midia`                                | B5         |
| Medição de uso de IA, teto mensal e avisos               | pronto (migration 0073); rota da empresa e rotas do MASTER                          | sem tela              | `atendimento.ia`                                   | B7         |
| Retenção das conversas (apaga o vencido, com mídia)      | pronto; job diário no worker                                                        | não se aplica         | sem flag própria                                   | B8         |
| Anonimização do titular (conteúdo, mídia e contato)      | pronto; gancho chamado pelo job do core                                             | não se aplica         | sem flag própria                                   | B8         |
| Base de conhecimento: FAQ e dados fixos (BC-01, BC-11)   | pronto (`/atendimento/conhecimento`); só DONO; grava e invalida o cache do contexto | tela em Configurações | `atendimento.ia`                                   | S1-C06     |
| IA (respostas, modo sombra e autopilot)                  | não existe                                                                          | não se aplica         | `atendimento.ia`                                   | Sprint 1   |
| Avisos ao inbox (mensagem, status e transcrição, S1-A09) | pronto (sem migração); rascunho e transbordo entram no Bloco D                      | não se aplica         | `atendimento.inbox`                                | S1-A09     |
| Vínculo manual da conversa à pessoa (S1-E06)             | pronto (rotas do inbox; sem migração)                                               | plano do front S1-E06 | `atendimento.inbox`                                | Sprint 1   |
| Inbox: lista de conversas e mensagens (S1-E01)           | pronto (rotas do inbox, cursor; sem migração)                                       | plano do front S1-E01 | `atendimento.inbox`                                | Sprint 1   |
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
- Palavra de saída grava opt-out da pessoa do contato (criada pela entrada se preciso; todos os candidatos na duplicidade `avisar`); sem bot, fica pendente até haver pessoa e bot. A confirmação ao cliente sai logo depois do opt-out novo (S1-B05).
- Canal inativo, módulo inativo, flag desligada ou número desconhecido: descarta com 200 à Meta.
- Mídia em job separado, 3 tentativas; falha final, acima do teto ou recusa do armazenamento: `midia_indisponivel`.
- Cadastro de canais só por DONO e MASTER e só com `atendimento.canal_whatsapp`, com o token cifrado por `CANAL_TOKEN_KEY`. Ativar exige token; apagar o token de canal ativo é recusado; `phoneNumberId` é único no banco inteiro (409). Sem exclusão de canal.

## Fica de fora

| Item                                                            | Motivo                                                                                                    | Quando volta |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------ |
| Confirmação ao cliente da palavra de saída                      | Exige envio de mensagem                                                                                   | Sprint 1     |
| Rascunho e transbordo do bot no aviso em tempo real             | Bloco D (ainda não existem)                                                                               | Bloco D      |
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
- **Payloads de teste**: `src/modules/nucleo/atendimento/__fixtures__/` (texto, imagem, figurinha e os três status, no formato da Meta, com dados fictícios; `assinar` e `valueDaFixture` em `index.js`).
- **Migration**: `prisma/migrations/0070_atendimento_base/migration.sql`. Troca as tabelas `conversas`, `mensagens` e `templates_hsm` da 0001. A `0071_atendimento_arquivo_fk` põe a FK de `mensagens.arquivo_id`. A `0072_atendimento_webhook` traz `video`, `outro`, `tipo_externo` e o índice único da conversa não resolvida por contato. A `0073_atendimento_uso_ia` traz `uso_ia`, `config_ia` e `aviso_ia`, as três com RLS. A `0074_atendimento_envio` traz o tipo `interativo` e, em `mensagens`, `envio_estado`, `envio_iniciado_em`, `conteudo_saida` e `erro_externo`, com o índice dos envios em aberto.
- **Mídia**: `src/modules/nucleo/atendimento/services/arquivos.service.js` (gancho `autorizarArquivo`); armazenamento em `src/core/armazenamento/`.
- **Anonimização (C4)**: `services/anonimizacao.service.js` (gancho `anonimizarTitular`, registrado no `index.js`) e `adapters/anonimizacao.repository.js` (alcance e SQL, numa transação). O mecanismo é `src/core/anonimizacao/`; o aceite com banco está em `src/core/anonimizacao/anonimizacao.db.test.js`.
- **Worker**: `src/workers/atendimento.worker.js`; script `worker:atendimento` no `package.json`; serviço `worker-atendimento` no `compose.yaml`.
- **Avisos ao inbox (S1-A09, C12)**: `inbox/tempo-real.publico.js` (única porta), `inbox/services/avisos.service.js` (`avisarConversa`), `services/avisar-conversa.service.js` (`avisarSemFalhar`, chamado após cada gravação). Testes: `services/avisar-conversa.service.test.js`.
- **Vínculo manual (S1-E06)**: `inbox/registro.js` (chamado pelo `registerRoutes`), `inbox/controllers/vinculo.controller.js` (rotas e papel), `inbox/services/vinculo.service.js` (visibilidade da conversa, conferência da pessoa pelo CRM, conflito e aviso), `inbox/adapters/vinculo.repository.js` (leitura da conversa e gravação do vínculo) e `inbox/schemas/vinculo.schema.js`. A busca e a conferência da pessoa são `buscarPessoasParaVinculo` em `src/modules/nucleo/crm/services/api-publica.service.js` (consulta em `crm/adapters/crm-api-publica.repository.js`). Testes: `inbox/services/vinculo.service.test.js`, `inbox/controllers/vinculo.routes.test.js` e o bloco S1-E06 em `crm/services/api-publica.service.test.js`.
- **Inbox: leitura (S1-E01)**: `inbox/controllers/inbox.controller.js` (rotas, papel e flag), `inbox/schemas/inbox.schema.js` (query), `inbox/services/inbox.service.js` (recorte por papel e escopo, visibilidade, página, pessoa pelo CRM, telefone, autor e mídia), `inbox/cursor.js` (cursor opaco, funções puras), `inbox/adapters/inbox.repository.js` (SQL da lista, do cabeçalho e das mensagens) e as constantes em `inbox/constants.js`. A checagem da conversa nas mensagens reusa `buscarResponsavelDaConversa` do tempo real. Testes: `inbox/cursor.test.js`, `inbox/services/inbox.service.test.js`, `inbox/controllers/inbox.routes.test.js` e `inbox/inbox.db.test.js` (RLS, ordem e cursor, com `CRM_DB_TESTS=1`).
- **Testes**: `src/modules/nucleo/atendimento/atendimento.test.js`, `controllers/webhook.routes.test.js` e `services/*.test.js` (unitários) e `atendimento.db.test.js` (banco, com `CRM_DB_TESTS=1`).
