# Runbook: pendências humanas da Sprint 2

Checklist para o dono ou o operador. O código já está pronto; estes passos são feitos por pessoa, na Meta, no painel e no celular.

## 1. Template da Meta do lembrete (`lembrete_de_agendamento`)

Fora da janela de 24 horas (o cliente não escreveu nas últimas 24 h), o WhatsApp só aceita template aprovado. Sem ele, o lembrete não sai.

- [ ] Cadastrar no Gerenciador do WhatsApp (Meta), com estes dados:
  - Nome: `lembrete_de_agendamento`
  - Categoria: Utilidade (nunca Marketing)
  - Idioma: `pt_BR`
  - Corpo: `Olá, {{1}}! Lembrete do seu agendamento de {{2}}: {{3}} às {{4}}. Você confirma a sua presença?`
  - Botões de resposta rápida, nesta ordem: `Confirmo` e `Quero remarcar`
- [ ] Variáveis, na ordem de `{{1}}` a `{{4}}` (o back preenche cada uma com o valor do cadastro):
  1. `nome`: primeiro nome do cliente (sem nome, vai `cliente`)
  2. `servico`: nome do serviço (sem serviço, vai `atendimento`)
  3. `data`: no formato `qua, 04/03/2026`
  4. `hora`: `HH:MM`
- [ ] Aguardar a aprovação da Meta (de minutos a dias).
- [ ] Preencher em **Atendimento › Configurações › Lembretes › Template da Meta (fora da janela de 24 horas)**: nome, idioma e as variáveis na mesma ordem. Marcar "O template tem os botões" só se os botões foram cadastrados. O botão "Usar o modelo sugerido" preenche os campos com este texto.

Fonte: `src/modules/nucleo/atendimento/lembretes/templates-sugeridos.js` e `regras.js` (`valoresDoTemplate`, `mensagemDeTemplate`).

**Sem template:**

- Dentro da janela de 24 h, o lembrete sai como texto com os dois botões, sem template.
- Fora da janela e sem template, o lembrete fica `nao_enviado` com motivo `janela_fechada`. Não é erro e não é perdido: a rodada confere de novo a cada 15 minutos, até a reserva começar. Se o cliente escrever antes, sai como texto.
- Na tela, a equipe vê o motivo "janela fechada".

## 2. Ligar o lembrete por tenant

- [ ] Confirmar que a agenda está ativa (flag `agenda.base`). Sem ela, não há reserva para lembrar.
- [ ] Em **Atendimento › Configurações › Lembretes**, escolher **24 horas antes** ou **2 horas antes**. O padrão é **Desligado**: nenhum lembrete sai enquanto isso não for feito.
- [ ] Testar com uma reserva de teste antes de deixar em uso geral.

Pontos a saber:

- O lembrete só sai dentro do horário de atendimento do tenant (sem horário cadastrado, 08:00 às 20:00). Nunca de madrugada.
- Reserva cancelada ou remarcada antes do envio cancela o lembrete.
- Reserva a menos de 30 minutos do início não recebe lembrete.
- A confirmação ao agendar é outro ajuste (`Enviar a confirmação ao agendar`) e também nasce desligado.

Fonte: `constants.js` do lembrete (`ANTECEDENCIA_PADRAO`, `MARGEM_ANTES_DA_RESERVA_MIN`) e `regras.js` (`configuracaoPadrao`).

## 3. Comportamentos do bot (Configurações › Bot › Comportamento nas conversas)

Os quatro comportamentos nascem **desligados**. Ligue um de cada vez.

| Comportamento                      | O que faz                                                                                                                                                                                            | Risco                                                                                                                                                           | Como conferir                                                                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Cliente irritado vai para a equipe | Frases fortes ("que absurdo", "péssimo atendimento") ou impaciência repetida passam a conversa para uma pessoa (motivo `irritacao_do_cliente`). Palavrão sozinho ou num elogio não conta.            | Transbordo indevido: a conversa sai do bot sem necessidade e a equipe recebe mais fila.                                                                         | Simulador: mandar "que absurdo, já falei isso" e ver o transbordo. Depois, mandar "porra, adorei!" e ver que não transborda. |
| Responder citando a pergunta       | Quando o cliente manda várias mensagens seguidas, o bot cita a pergunta que está respondendo.                                                                                                        | Baixo. Só muda a aparência da resposta.                                                                                                                         | Simulador: mandar duas mensagens seguidas e ver a citação.                                                                   |
| Dividir resposta longa             | Respostas longas saem em 2 ou 3 mensagens curtas, com pausa. Listas e preços não são cortados.                                                                                                       | Mais balões por resposta, o que pode incomodar; o limite de mensagens do bot continua valendo.                                                                  | Simulador: pedir uma resposta longa (ex.: horários e preços) e conferir o corte.                                             |
| Perguntar "ainda está aí?"         | Se o cliente para no meio de uma rotina, o bot manda uma mensagem só, dentro das 24 h. Vale entre 10 e 360 minutos (padrão 30). Uma por conversa a cada 24 h. Texto em branco usa a mensagem padrão. | Cliente incomodado com cobrança de resposta, ou mensagem fora de hora. Não sai para quem pediu para sair (opt-out), tem contato bloqueado ou está com a equipe. | Simulador: parar no meio de uma rotina e ver a mensagem prevista.                                                            |

Ordem recomendada:

1. [ ] Ligar **um** comportamento em **Configurações › Bot** e salvar.
2. [ ] Testar no **Simulador** e em **Testes do bot**. O simulador não envia nada ao cliente: ele mostra o que sairia (a citação, a divisão, a mensagem do "ainda está aí?").
3. [ ] Só depois de passar no simulador, ligar no canal real.
4. [ ] Acompanhar a inbox por um ou dois dias. Se houver transbordo ou mensagem indesejada, desligar de volta e revisar.
5. [ ] Repetir para o próximo comportamento.

Fonte: `src/modules/nucleo/atendimento/bot/comportamento/` (`configuracao.js`, `constants.js`, `entrega.js`) e `src/modules/atendimento/lib/comportamento-do-bot-textos.js` (textos da tela).

## 4. Conferir no celular real

- [ ] **Gravador de áudio.** Gravar 2 a 3 segundos na conversa e enviar. Conferir no celular do cliente se o áudio toca.
  - O navegador grava em OGG/Opus (Firefox) ou MP4/AAC (Safari e Chrome 126 ou mais novo).
  - Chrome antigo grava WebM/Opus, que a Meta não aceita. Desde a Sprint 3 essa gravação é convertida para OGG no navegador antes de virar anexo (ver a seção Sprint 3: gravação de áudio, abaixo).
  - Se o navegador não gravar nem OGG nem MP4, o gravador não inicia e mostra "formato não suportado". Nesse caso, atualizar o navegador ou usar Safari ou Chrome recente.
- [ ] **Inbox responsivo.** No celular, abrir a lista de conversas, uma conversa, o compositor e o gravador. Conferir se os botões são tocáveis e se o teclado não esconde o campo de texto.

Fonte: `src/modules/atendimento/inbox/gravacao-constants.js` (`MIMES_DE_GRAVACAO`) e `src/modules/atendimento/inbox/lib/gravacao-textos.js`.

## Sprint 3: link público e lista de espera

- [ ] **Chave do link de agendamento:** o servidor precisa de `AGENDA_LINK_TOKEN_KEY` ou, na falta dela, `FORMS_TOKEN_KEY`. Sem nenhuma das duas, o dono recebe o erro 503 ao ligar o link. Confira no ambiente de produção.
- [ ] **Ligar o link:** Agenda, Cadastro da agenda, aba Link de agendamento. Nasce desligado.
- [ ] **Template da lista de espera na Meta:** nome `vaga_na_lista_de_espera`, categoria Utilidade, idioma `pt_BR`, sem botões. Variáveis nesta ordem: `nome`, `servico`, `data`, `hora`. Corpo: "Olá, {{1}}! Abriu um horário de {{2}} em {{3}} às {{4}}, como você pediu na nossa lista de espera. Se quiser, responda esta mensagem para agendar. O horário só fica reservado depois da nossa confirmação." Depois de aprovado, informar o nome em Agenda, Lista de espera, Avisos.
- [ ] **Liberar o bot:** a ação "Pôr na lista de espera" em "O que o bot pode fazer" (o padrão é pedir aprovação).
- [ ] **Saber:** quem nunca conversou pelo WhatsApp não recebe confirmação, lembrete nem aviso de vaga. O texto de privacidade da página ainda fala em confirmação e lembrete pelo WhatsApp e vale revisar.

## Sprint 3: qualidade do número

- [ ] **Assinar o webhook de qualidade:** no app da Meta, WhatsApp, Configuração, Webhooks, assinar o campo `phone_number_quality_update` (vale para cada WABA inscrita no app). Sem isso, a mudança só é percebida pela varredura do worker.
- [ ] **Conferir o worker:** ele precisa estar no ar com a chave que decifra o token dos canais (`WHATSAPP_GRAPH_URL` só se não for a Graph padrão); é ele que relê a qualidade e retoma os envios.
- [ ] **Saber:** se a Meta não informar nota (`NA`), um número pausado continua pausado. O dono pode retomar em Atendimento, Canais.

## Sprint 3: gravação de áudio (S3-F09)

- [ ] **Testar envio real à Meta.** Em uma conversa com a janela de 24 h aberta, gravar 2 a 3 segundos e enviar, uma vez em cada navegador: Firefox (OGG/Opus), Safari ou Chrome 126+ (MP4/AAC) e Chrome antigo (WebM convertido para OGG). Conferir no celular do cliente se o áudio toca em cada um.
- [ ] **Só vale com o envio real.** O teste no navegador mostra a gravação, mas não prova que a Meta aceita o arquivo. Se algum não tocar no celular, registrar o navegador e o formato antes de seguir.

Fonte: `src/modules/atendimento/inbox/gravacao-constants.js` (`MIME_A_CONVERTER`) e `src/modules/atendimento/inbox/lib/webm-para-ogg.js`, no front (`Crm_Flow_Front`).
