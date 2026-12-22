# Matiz — sprint de negócio: marcos, escopo e pontos em aberto

Dec 10, 2026 · @Nickolas

## Visão geral

A sprint de negócio tem sete marcos; os três primeiros (cobrança, legal, onboarding) bloqueiam a primeira venda e os demais a sustentam. Cada marco abaixo traz o que entra, a referência de mercado, os pontos em aberto e o critério de pronto. A pesquisa de base está no [doc de pesquisa](https://claude.ai/artifact/JT5Wvo5XvTxo2xNPVgo4bA) e a síntese com as decisões no [doc de síntese](https://claude.ai/artifact/2RDtxQgfEqhWFVUsv5LVcC).

| # | Marco | O que destrava | Depende de |
| --- | --- | --- | --- |
| 1 | Cobrança e status do tenant | cobrar e suspender os primeiros clientes | máquina de estados, painel interno |
| 2 | Legal | o cliente aceita termos antes de pagar | revisão de advogado |
| 3 | Onboarding e suporte | primeiro valor do cliente novo | meta de resposta definida |
| 4 | Operação (nesta sprint desde 11/12, sem o backup) | confiança e proteção da Matiz | frequência de backup |
| 5 | Exportação | cláusula de saída do contrato | permissão de exportação |
| 6 | E-mail e lembretes | avisos da plataforma e lembretes do tenant, por mensagem ou e-mail | domínio de envio, método do e-mail do tenant |
| 7 | Financeiro base | financeiro do cliente e da própria Matiz | núcleo de lançamentos, marco 1 |
| 8 | Tradutor de regras e assistente de configuração | o cliente descreve a regra em português e o sistema a transforma em configuração | camada S2-A18, núcleo do marco 7 |
| 9 | Módulo SaaS: cobrança e assinaturas | a Matiz cobra os próprios clientes pelo módulo, que pode ser oferecido a outras empresas depois | marco 1, núcleo do marco 7, camada S2-A18, régua do marco 6 |

As integrações com o Asaas e a revisão jurídica entram dentro dos marcos 1 e 2, não como marcos à parte.

**Decidido em 10/12:** a Operação (marco 4) fica fora desta sprint e será desenhada depois, com o sócio. **Revisto em 11/12:** a Operação volta para esta sprint, sem o backup (impersonação com aprovação do DONO, log de acessos e página de status). O marco 2 (Legal) já pode ser escrito, com revisão posterior. Ainda não há CNPJ, então não existe conta no Asaas: o código fica pronto e a ativação é só cadastrar a conta e preencher as variáveis de ambiente (chave da API, segredo do webhook, ambiente sandbox ou produção).

## Marco 1 — Cobrança e status do tenant

O marco entrega o painel interno que cobra e suspende os primeiros clientes sem integração, e deixa o modelo pronto para o Asaas entrar depois.

**Entra**

- Máquina de estados do tenant: trial, ativo, inadimplente, suspenso, cancelado. Vale para o modo manual e para o automático; só muda quem dispara a troca.
- Painel interno para trocar o status do tenant, inclusive em caso judicial.
- Pagamento manual: uma linha por pagamento (tenant, valor, data, observação), só para acompanhar o faturamento.
- Campo de origem da cobrança no tenant (`manual` ou `asaas`).
- Suspensão que bloqueia o uso e preserva os dados.
- A fase 2, com o Asaas (assinatura, webhook de pagamento, Pix Automático, régua de atraso), passa para o marco 9. O código de conexão com o Asaas já existe e fica inativo até haver CNPJ e conta.

**Referência**

- Régua de atraso e prazos de contrato da [Digisac](https://digisac.com.br/termos-de-uso): fatura 10 dias antes, suspensão após 5 dias de atraso, exclusão após 30 dias, aviso de reajuste de 30 dias.
- Regras do Pix Automático no guia do Banco Central: instrução de 2 a 10 dias antes, novas tentativas em até 7 dias, cancelamento pelo pagador a qualquer hora, recebedor com CNPJ.

**Em aberto**

- A Matiz tem CNPJ para abrir a conta no Asaas?
- A troca de status guarda quem, quando e o motivo?
- Valores da régua de atraso (aviso, suspensão, exclusão).

**Pronto quando:** o operador troca o status de um tenant pelo painel, lança um pagamento manual e o tenant suspenso fica bloqueado sem perder dados.

- [x] Pronto (10/12/2026). Backend entregue e testado; a evidência está em `docs/negocio/plano-sprint-negocio.md` (fechamento do M1). A tela do painel depende do front (`docs/negocio/handoff-front-m1.md`). O Asaas e a régua ficam no marco 9.

## Marco 2 — Legal

O marco entrega o conjunto mínimo de documentos que o cliente aceita antes de pagar, revisado por advogado. Isto não é parecer jurídico.

**Entra**

- Termos de uso com régua de atraso, aviso de reajuste, retenção após o cancelamento e exportação de dados.
- Política de privacidade.
- DPA: a Matiz é operadora e o cliente é controlador dos dados dos contatos dele (LGPD, art. 39).
- Lista de subprocessadores (Asaas, provedor de IA, de mensagens, de e-mail e hospedagem), com a transferência internacional tratada por cláusulas-padrão da ANPD quando houver.
- Termos de IA em documento separado, se o bot e o copiloto forem vendidos como recurso.
- Cláusula sobre banimento do número de WhatsApp.
- Aceite dos termos registrado no cadastro do tenant, com data.

**Referência**

- DPA público e subprocessadores: Pipedrive e RD Station.
- Termos de IA à parte e política de reembolso: Kommo.
- Falha comum a evitar: a Digisac não define controlador e operador nos termos lidos, nem a retenção depois do cancelamento.

**Em aberto**

- Quem redige e quem revisa?
- Quais subprocessadores a Matiz usa hoje e onde ficam os dados de cada um?
- Os documentos precisam existir já para os primeiros clientes manuais, ou só para o automático?

**Pronto quando:** os documentos estão publicados, o aceite fica gravado por tenant e o advogado revisou a versão final.

- [x] Aceite gravado por tenant (e por usuário na privacidade), com versão, data, IP e user-agent; bloqueio até aceitar. Back pronto em 11/12/2026 (plano: docs/negocio/plano-sprint-negocio.md, M2).
- [ ] Documentos publicados: faltam os textos.
- [ ] Revisão do advogado na versão final.

## Marco 3 — Onboarding e suporte

O marco entrega um caminho curto do cadastro ao primeiro valor e um suporte com meta de resposta que a equipe consegue cumprir.

**Entra**

- Sem taxa de implantação.
- Marco de “primeiro valor” medido por tenant. Sugestão: WhatsApp conectado, funil configurado e primeiro lead respondido.
- Onboarding assistido pelos dois sócios nos primeiros clientes.
- Suporte por WhatsApp ou chat em horário comercial, com meta de primeira resposta publicada.
- Checklist de início dentro do produto, com o progresso até o primeiro valor.

**Referência**

- Sem taxa de implantação: Kommo, RD Station Conversas e Agendor. A HubSpot cobra onboarding nos planos altos.
- Meta numérica publicada: só a [Digisac](https://digisac.com.br/termos-de-uso), com 120 minutos por ticket.
- Migração de cadastro como argumento de venda: Clinicorp.
- Dor recorrente nas reclamações públicas: demora até o primeiro valor e no suporte.

**Em aberto**

- Meta de primeira resposta e horário que vocês cumprem.
- Quem atende o suporte enquanto o Sprint 2 não termina.
- O marco de primeiro valor sugerido serve?

**Pronto quando:** um tenant novo chega ao primeiro valor com o checklist, e o suporte tem canal, horário e meta escritos.

- [x] Checklist de início no produto, com score e o marco de primeiro valor (WhatsApp conectado, funil configurado e lead respondido). Back pronto em 11/12/2026 (plano: docs/negocio/plano-sprint-negocio.md, M3); falta a tela no front.
- [ ] Um tenant novo chega ao primeiro valor com o checklist (depende do front).
- [ ] Suporte com canal, horário e meta escritos.

## Marco 4 — Operação

O marco entrega o mínimo de controle e transparência para o cliente confiar os dados à Matiz.

**Entra**

- [x] Painel interno de gestão dos tenants (já previsto no marco 1), com registro de quem abriu qual tenant e quando, se houver impersonação. Back pronto em 11/12/2026: o MASTER pede, o DONO aprova (pode reduzir modo e duração), a sessão expira sozinha, o DONO revoga e vê a trilha (plano: docs/negocio/plano-sprint-negocio.md, M4); falta a tela no front.
- [ ] Registro de acessos e exportações de dados por tenant. Acessos: back pronto em 11/12/2026 (login, falha, MFA, refresh, logout e bloqueio, com IP e dispositivo, 6 meses, só o MASTER). Exportações: o registro entra no marco 5.
- [ ] Backup automático do tenant, com a frequência escrita no contrato. Fora desta sprint (decisão de 11/12).
- [x] Página de status pública. Back pronto em 11/12/2026: checagem a cada minuto, incidentes e manutenções do MASTER, histórico de 90 dias, feed Atom e inscrição (o aviso por e-mail sai no marco 6); falta a tela no front.
- SLA de disponibilidade só depois de ter como medir.
- Certificação (ISO 27001, SOC 2) só quando cliente grande pedir.

**Referência**

- Log de logins, exportações e mudanças de backup: Kommo.
- Backup sob demanda e periódico: Kommo; como serviço pago à parte: Digisac.
- Página de status pública: Octadesk.
- SLA numérico que exclui falha da Meta: Digisac, com 98,5% na API oficial.
- Certificação com relatório de auditoria: Pipedrive e Bitrix24.
- Sem referência pública para painel interno de suporte e impersonação; é decisão de arquitetura de vocês.

**Em aberto**

- Frequência de backup que vocês sustentam no Neon.
- O suporte precisa abrir a conta do cliente, ou basta ver dados no painel?

**Pronto quando:** cada acesso e exportação fica registrado, o backup roda na frequência prometida e existe uma página de status pública.

## Marco 5 — Exportação

O marco entrega o mínimo de mercado (CSV por tipo de registro) e deixa o pacote completo do tenant como diferencial opcional.

**Entra**

- [x] Exportação por tipo de registro (contatos, empresas, negócios, tarefas) em CSV ou Excel. Back pronto em 12/12/2026: pessoas, oportunidades e tarefas em xlsx ou csv, até 10 mil linhas, com escolha de colunas e filtros; empresas não existem como entidade e os cards do Kanban ficaram fora, por decisão (plano: docs/negocio/plano-sprint-negocio.md, M5); falta a tela no front.
- [x] Permissão de exportação separada do administrador completo. Back pronto em 12/12/2026: o DONO concede "pode exportar" a cada OPERADOR, que exporta só o que já vê.
- [x] Registro de quem exportou e quando. Back pronto em 12/12/2026: quem, quando, tipo, formato, filtro, colunas e quantidade, sem os dados; o DONO lê o da conta e o MASTER o de qualquer conta.
- [x] Prazo de retenção após o cancelamento escrito no contrato, com janela para baixar os dados. Back pronto em 12/12/2026: 30 dias depois do cancelamento, só o DONO entra, e só para exportar. Falta escrever o prazo no contrato (texto do Marco 2).
- Opcional, depois: pacote completo do tenant com cadastros, funis, conversas, notas e arquivos.

**Referência**

- Permissão de exportação separada: RD Station CRM.
- Exportação por tipo, com atividades e arquivos à parte: Pipedrive.
- Limite de 500 leads por arquivo: Kommo; backup completo agendado só no plano Empresarial.
- Retenção após o encerramento: Digisac apaga no encerramento ou 30 dias após o atraso; HubSpot dá 25 dias, segundo resumo de terceiros.
- Nenhum player lido exporta tudo, com histórico e anexos, em um passo.

**Em aberto**

- A Matiz exporta hoje o histórico completo do tenant ou só os cadastros?
- Prazo de retenção que vocês querem prometer.
- O pacote completo entra já nesta sprint ou depois?

**Pronto quando:** o admin do tenant baixa cada tipo de registro, o log mostra a exportação e o contrato diz por quanto tempo os dados ficam disponíveis depois do cancelamento.

## Marco 6 — E-mail e lembretes

O marco separa dois remetentes: os e-mails da plataforma saem pelo e-mail da Matiz, e os lembretes do tenant para os clientes dele saem pelo e-mail do tenant, com o canal escolhido por lembrete.

**Decidido pelo Nickolas**

- E-mails da plataforma (avisos de cobrança, fim de trial, sistema) saem pelo e-mail da Matiz.
- Lembretes do tenant saem pelo e-mail do próprio tenant.
- O tenant escolhe o canal de cada lembrete: só mensagem ou só e-mail.
- No início, um método mais simples que o OAuth, para validar antes da avaliação de segurança do Google.
- Caminho de envio do e-mail do tenant: começar pelo caminho C (envio em nome do tenant, com o e-mail dele em Reply-To). Os caminhos A e D entram depois, se o cliente pedir.

**Entra**

- Domínio de envio da Matiz com SPF, DKIM e DMARC, e provedor de e-mail transacional.
- Endereço de entrada por tenant, para receber respostas e cópias (Cc/Cco) e anexá-las ao lead.
- Configuração do lembrete com canal (mensagem, e-mail ou os dois, sugestão minha), antecedência e modelo.
- Envio pelo e-mail do tenant por um dos métodos da tabela abaixo.
- Opção de não receber e-mail por contato.
- Fase seguinte: IMAP/SMTP para captura automática da caixa. OAuth fica para quando houver cliente pedindo.

**Como enviar “pelo e-mail do tenant”: quatro caminhos**

| Caminho | Como funciona | O que exige | Ponto de atenção |
| --- | --- | --- | --- |
| A. SMTP com a conta do tenant | a Matiz envia pelo servidor SMTP do e-mail dele, com senha de app; o e-mail fica nos Enviados dele | guardar a credencial criptografada | limites diários do provedor (Gmail, Outlook); não verifiquei se o Google aceita senha de app em todos os casos |
| B. Domínio próprio do tenant | o envio sai de `contato@dominiodele` pelo provedor transacional | tenant com domínio próprio e ajuste de DNS (SPF e DKIM) | não serve para quem usa `@gmail.com`, ao que tudo indica |
| C. Em nome do tenant | sai do domínio da Matiz com o nome do tenant no remetente e o e-mail dele em Reply-To | nada além do domínio da Matiz | não é o e-mail dele de verdade; é o caminho mais simples |
| D. Gmail OAuth só de envio | a Matiz envia pelo Gmail com permissão apenas de envio | verificação do app no Google | a FAQ do Google trata `gmail.send` como escopo sensível, e a avaliação anual é pedida a escopos restritos; confirmar isso antes de contar com ele |

**Referência**

- IMAP/SMTP com sincronização de Caixa de entrada e Enviados a cada 15 a 30 minutos, mais Cc/Cco: [Kommo](https://support.kommo.com/docs/mail.md).
- Sincronização por OAuth e Cco inteligente, com limites do provedor: [Pipedrive](https://support.pipedrive.com/pt/article/email-sync.md).
- Um endereço por usuário, com Cco para os demais: Zendesk Sell.
- E-mail em massa como produto separado: RD Station Marketing.

**Em aberto**

- O tenant pode escolher “os dois” no lembrete, ou só um canal?
- Se a mensagem falhar, o lembrete cai para e-mail automaticamente?
- Qual domínio e qual provedor transacional a Matiz usa?
- Confirmar se Cco, IMAP e `gmail.send` escapam da avaliação de segurança do Google.

**Pronto quando:** um tenant configura um lembrete, escolhe o canal e o contato recebe pelo canal escolhido; a resposta por e-mail cai no lead; os avisos da plataforma saem pelo domínio da Matiz.

- [x] Lembrete por e-mail e por WhatsApp (um canal por regra, sem queda de um para o outro): back pronto em 19/12 (e-mail) e 21/12/2026 (WhatsApp); plano em docs/negocio/plano-sprint-negocio.md (M6.2 e M6.3). 
- [x] Resposta por e-mail cai no lead, endereço de entrada por tenant e envio pela plataforma: back pronto em 22/12/2026 (M6.4). Falta contratar e configurar o Resend no domínio matiz.site e testar com e-mails reais antes de ligar.

## Marco 7 — Financeiro base

O marco entrega um núcleo financeiro genérico, igual para qualquer negócio, com as regras de cada vertical como configuração por tenant, usado também pela própria Matiz.

**Decidido pelo Nickolas**

- Financeiro genérico o bastante para qualquer negócio, com a mesma lógica do CRM: núcleo comum e adaptação por regra de negócio.
- A Matiz entra no módulo como tenant dela mesma, usado como um cliente usaria, para gerir os tenants (assinaturas, recebimentos) e ver crescimento. As métricas detalhadas ficam num sistema próprio na aba Master, visível só para usuários Master.

**Entra**

- Núcleo: lançamentos a pagar e a receber, categorias, forma de pagamento, baixa e fluxo de caixa.
- Cobrança do cliente pelo Asaas, com baixa automática, quando a integração do marco 1 estiver pronta.
- A Matiz como tenant dela mesma: as linhas manuais do marco 1 viram lançamentos a receber, e cada pagamento de assinatura gera um lançamento nesse tenant.
- Regras de vertical como configuração versionada por tenant (camada S2-A18), em três eixos: quem (profissional, especialidade, convênio), quanto (percentual ou fixo, abatimento de custo, divisão entre participantes) e quando (na execução, na liquidação ou após o pagamento, com taxa de cartão descontada).
- Duas camadas separadas: a cobrança da assinatura (quanto cada tenant deve à Matiz) fica no painel interno; o financeiro genérico é o módulo do cliente.
- Conciliação bancária por importação de extrato (OFX ou CSV): o sistema sugere o par de cada linha do extrato com um lançamento (por valor, data e descrição), o cliente confirma ou ajusta, e o que sobra sem par aparece como pendência. As cobranças pelo Asaas seguem com baixa automática. A conexão automática com o banco (Open Finance) fica para depois.

**Referência**

- Financeiro geral, conciliação bancária e fluxo de caixa: Conta Azul.
- Cobrança por Pix, boleto e cartão, split e nota fiscal: Asaas.
- Regras de comissão e repasse por profissional, convênio e momento: Clínica nas Nuvens e Codental.
- Não pesquisei como empresas de software cuidam do próprio financeiro; a Matiz como tenant é minha avaliação.

**Em aberto**

- Aba Master: quais métricas entram primeiro (MRR, novos, cancelamentos, inadimplência, receita por vertical)?
- Nota fiscal de serviço: fica no Asaas (decidido); falta confirmar se o cliente também emite pelo módulo ou só a Matiz.

**Pronto quando:** um tenant lança contas a pagar e a receber, dá baixa e vê o fluxo de caixa, uma regra de comissão configurada gera o lançamento certo, e a Matiz lança o próprio faturamento nesse módulo.

- [x] Núcleo entregue (M7.1, 19/12/2026): um tenant lança contas a pagar e a receber (avulsas, parceladas ou recorrentes), dá baixa (parcial, com juros, com desconto, com comprovante, com estorno), transfere entre contas e vê o fluxo de caixa realizado e previsto no fuso dele. Só o DONO usa, e o módulo exige o CRM. A conciliação (M7.2, 21/12/2026) importa o extrato em OFX ou CSV, sugere o par (valor exato, ±3 dias) e o usuário confirma. A Matiz como tenant (M7.3, 21/12/2026): o pagamento manual de um cliente vira, sozinho, um lançamento a receber quitado no financeiro do tenant interno. Detalhes e evidência em `docs/negocio/plano-sprint-negocio.md` (M7).
- [x] Comissão entregue no back (M7.4, 21/12/2026): o DONO cria a regra (percentual ou valor fixo, com custo e taxa do cartão opcionais, por pessoa, especialidade, convênio ou categoria), marca na conta quem recebe, e cada pagamento do cliente gera a conta a pagar da comissão. Estorno cancela a não paga e avisa quando já foi paga. Se um desconto na quitação deixa a comissão maior que a devida, a diferença vira uma pendência para o DONO. Falta o front.

## Marco 8 — Tradutor de regras e assistente de configuração

O marco entrega a capacidade transversal que transforma uma descrição em linguagem natural numa regra estruturada, validada e versionada. O financeiro (repasse e comissão) é o primeiro uso; alertas, gatilhos e outros módulos passam a usá-la quando existirem. A base é um registro de tipos de regra, para que cada feature nova só se registre, sem mexer no tradutor.

**Entra**

- Registro de tipos de regra: cada módulo registra o seu, com esquema validado, exemplo, calculadora determinística e texto de prévia. Entram agora o esqueleto do registro e três tipos, dos mais difíceis para os mais simples: repasse e comissão (marco 7), alerta e lembrete do tenant. Gatilhos do C15 por texto entram em seguida.
- Tradutor: a descrição vai a um modelo com saída estruturada contra os esquemas registrados, e o resultado passa por validação. O modelo só preenche a regra; quem calcula é o código.
- Lacunas: quando falta um dado (quem recebe, sobre qual base, quando), o assistente pergunta e não assume.
- Prévia obrigatória: a regra reescrita em português claro, com um exemplo numérico de valores fictícios. Regra que mexe com dinheiro só ativa depois da confirmação do cliente.
- Versão e restauração pela camada S2-A18, guardando o texto original e quem criou (cliente ou assistente).
- Edição estruturada: formulário para ajustar a regra sem voltar à conversa.
- Pedido sem tipo registrado: o assistente diz que ainda não configura aquilo e registra o pedido, que vira demanda para o roadmap.
- Assistente de onboarding: conversa guiada por vertical que percorre os tipos registrados e propõe um conjunto inicial de regras. Entra a estrutura do roteiro, lido do registro; o conteúdo cresce junto com os módulos.
- Consumo de IA medido no C6 e casos de teste de regressão por tipo de regra, no padrão do S2-A16.
- Alertas: um conjunto ligado por padrão por vertical (vencimento, lead parado, resposta demorada), e o cliente cria alertas novos por texto. Cada alerta tem prioridade, canal, destinatário (limitado pela permissão) e limite de repetição, tudo configurável. Urgente sai na hora; normal vai para o sino e entra no resumo diário; informativo entra só no resumo diário.
- Prioridade padrão dos alertas (proposta minha, o cliente pode mudar qualquer uma): urgente para canal desconectado, mensagem que falhou e pagamento da assinatura que falhou; normal para lead parado, tarefa atrasada e conta a receber vencida; informativo para vencimentos próximos e relatórios.
- Lembrete do tenant: quando enviar, por qual canal (mensagem, e-mail ou os dois, conforme o marco 6) e para quem.

**Referência**

- Internas: S2-A18 (configuração versionada), C13 (registro de ferramentas, mesmo padrão de registro), S2-A02 (rotinas em linguagem natural), C6 (medição de IA), S2-A16 (casos de teste).
- Mercado (pesquisa de 10/12): HubSpot, Zapier, Salesforce e monday.com geram automação a partir de texto, com esquema restrito, pergunta de dados faltantes e criação desligada ou com confirmação. Não encontrei player que faça isso para regra de dinheiro, então a prévia numérica é aposta da Matiz. Detalhes e fontes no doc de pesquisa.

**Em aberto**

- Interface: chat dentro do painel, campo de texto num formulário, ou os dois?
- Custo por regra criada: incluído no plano ou medido e cobrado pelo C6?
- Quem pode criar e confirmar regra que mexe com dinheiro: só o dono ou também um papel financeiro?
- Regra alterada vale só dali em diante ou pode recalcular lançamentos passados?
- Proposta da pesquisa: tela "o que o assistente configura hoje", gerada a partir do registro de tipos, como HubSpot e monday publicam seus limites. Entra?
- Confirmar as prioridades padrão dos alertas propostas acima e quais alertas já vêm ligados em cada vertical. Alerta de estoque fica fora até existir módulo com saldo por produto.

**Pronto quando:** um cliente descreve uma regra de repasse em português, recebe a regra com um exemplo numérico, confirma, o cálculo real sai igual ao exemplo e dá para restaurar a versão anterior.

- [x] M8.1 entregue (21/12/2026): o registro de tipos de regra (cada módulo registra os seus, validado na partida) e a regra versionada do tenant (rascunho, prévia com exemplo numérico, ativação, versões imutáveis, restaurar, limites 100 e 50). Regra que mexe com dinheiro só ativa com a confirmação da prévia e vale dali em diante; restaurar uma de dinheiro vira rascunho. Só o DONO. Ainda sem tipo real (o repasse/comissão é o M7.4) e sem IA (M8.2); alertas e lembretes no M8.3. Detalhes em `docs/negocio/plano-sprint-negocio.md` (M8).
- [x] M8.2 entregue no back (21/12/2026): o assistente dentro da tela de lembretes, sem página nova. O DONO descreve em português; o assistente pergunta o que falta, sugere assunto e texto, mostra a prévia (e o antes, ao alterar) e a tela salva pela rota de sempre. O que ele não configura vira demanda para o MASTER. Usa o teto de IA do atendimento. Falta provar com um modelo de IA real e o front.
- [x] A regra de repasse em português (M7.4, 21/12/2026): o cliente descreve a comissão, vê a prévia com exemplo numérico, confirma, o cálculo real sai igual ao exemplo e dá para restaurar a versão anterior. Provado com respostas de IA simuladas. Alertas e lembretes do tenant seguem para o M8.3.

## Marco 9 — Módulo SaaS: cobrança e assinaturas

O marco entrega um módulo de cobrança e assinaturas que a Matiz usa 100% para cobrar os próprios clientes, dentro do tenant da Matiz, com API e eventos limpos para poder ser oferecido a outras empresas depois. Não há intenção de venda inicial. Os compradores possíveis são devs que montam o próprio SaaS e SaaS que já usam o CRM da Matiz. Por enquanto só o Asaas.

**Decidido por você**

- O módulo é um marco separado. O marco 1 continua como está implementado, e a fase 2 do Asaas passa para este marco.
- Depende do marco 1 (máquina de estados), do núcleo do marco 7 (lançamentos) e da camada S2-A18. O marco 8 anda em paralelo.
- Só o Asaas, sem adaptador para outros gateways, e sem venda inicial.
- Master e módulo ficam separados: o módulo enxerga só o tenant da Matiz (clientes, planos, assinaturas, cobranças, métricas); o Master troca o status do tenant e faz ajuste manual. A ponte é por eventos do C1.
- A Matiz se adapta à regra de negócio do cliente: as políticas de cobrança são configuração do tenant, não código.

**Entra**

- Cliente, plano e assinatura: catálogo de planos com versionamento e limites, add-ons e cupom. Quando a plataforma cria um tenant, um evento cria o cliente correspondente no tenant da Matiz.
- Ciclo da assinatura: trial, ativação, upgrade e downgrade com rateio, pausa, cancelamento no fim do período pago e renovação.
- Cobrança pelo Asaas (a fase 2 que saiu do marco 1): assinatura, webhook de pagamento, Pix, boleto, cartão, Pix Automático e nova tentativa de cartão. O código de conexão já existe; ativa quando houver CNPJ, conta e as variáveis de ambiente (chave, segredo do webhook, sandbox ou produção).
- Cada cobrança vira um lançamento a receber do marco 7, com baixa automática quando o Asaas confirma. O pagamento manual do marco 1 passa a ser um lançamento do módulo.
- Régua de atraso ligada ao vencimento, usando o canal e os templates do marco 6.
- Eventos assinados e idempotentes pelo C1 (assinatura criada, paga, inadimplente, cancelada). O consumidor da plataforma aplica a máquina de estados do marco 1 e suspende o tenant; o módulo nunca suspende nada sozinho.
- Fatura, nota de crédito e nota fiscal de serviço emitida pelo Asaas quando a cobrança é paga.
- API REST documentada, ambiente de teste, e painel com ação manual (dar desconto, adiar, reembolsar) e log de auditoria.
- Métricas: MRR, ARR, churn de clientes e de receita, NRR, ARPA, LTV, e inadimplência por faixa de atraso separando o que foi recuperado pela régua. A aba de métricas do painel Master passa a ser uma tela do módulo.
- O cliente manual migra com assinatura nova a partir do próximo vencimento, sem importar histórico (movido do marco 1).

**Regras configuráveis por tenant**

Todas ficam na camada versionada S2-A18, sem código por cliente. O tradutor do marco 8 pode criar essas regras por texto. A lista sai da pesquisa de mercado; falta confirmar quais valem na primeira versão.

- Carência em dias antes de marcar a assinatura como inadimplente.
- Número e intervalo das novas tentativas de cartão.
- Ação ao fim da régua: só avisar, marcar ou suspender.
- Rateio na troca de plano: ligado ou desligado, e o critério.
- Efeito de upgrade e downgrade: imediato ou no fim do ciclo.
- Cancelamento: imediato ou no fim do período pago.
- Trial: duração e se exige cartão.
- Desconto por contrato e por período.
- Ciclo de cobrança e dia de vencimento.
- Formas de pagamento permitidas por plano.
- Canal e texto de cada passo da régua.
- Quando emitir a nota fiscal.

**Fica fora**

- Cobrança por uso medido. Se um comprador pedir, a medição de IA do C6 é o ponto de partida.
- Split, multimoeda, imposto internacional, Merchant of Record e outros gateways.
- CAC e payback, que dependem de dados de marketing.

**Referência**

- [Pesquisa de mercado: módulo de cobrança e assinaturas para SaaS](https://claude.ai/artifact/HPqUtu5SmXJKTcF16WuiZB)
- Marco 1 (máquina de estados e painel interno) e marco 7 (lançamentos).

**Em aberto**

- Valores padrão da carência e da régua de atraso (aviso, suspensão, exclusão).
- Quem confirma uma regra de cobrança que mexe com dinheiro, e se regra nova vale só dali em diante ou recalcula o passado (as duas perguntas já estão abertas no marco 8).
- Se o comprador do módulo também emite nota pelo módulo ou só a Matiz.
- Confirmar as regras do Pix Automático (prazos e número de tentativas) no regulamento do Banco Central antes de codar.
- Preço e forma de venda, quando houver um comprador real.

**Pronto quando:** a Matiz cobra os próprios clientes pelo módulo, o atraso vira evento e a plataforma suspende pelo marco 1, o MRR e a inadimplência aparecem na tela do módulo, e mudar a carência de um tenant altera o comportamento sem mexer em código.

## Pontos em aberto

Estas são as perguntas que travam os marcos; marque as que forem respondidas.

**Marco 1 — Cobrança**

- [ ] A Matiz tem CNPJ para abrir a conta no Asaas e usar o Pix Automático?
- [x] A troca de status guarda quem, quando e o motivo? — Sim (10/12): autor, data, de/para e motivo obrigatório de 10 a 500 caracteres, num histórico só do MASTER que sobrevive à exclusão do tenant.
- [x] Ajustes do M1 (10/12): trocar para o mesmo status dá erro; pagamento manual com o mesmo vencimento e valor pede confirmação; a data do pagamento não pode ser futura (antes ou depois do vencimento vale); os pagamentos ficam arquivados depois da exclusão do tenant, para análise futura.
- [ ] Valores da régua de atraso: aviso, suspensão, exclusão.

**Marco 2 — Legal**

- [ ] Quem redige e quem revisa os documentos?
- [ ] Quais subprocessadores a Matiz usa e onde ficam os dados?
- [x] Os documentos valem já para os primeiros clientes manuais? — Decidido (11/12): sim, eles aceitam no próximo acesso.

**Marcos 3 e 4 — Onboarding, suporte e operação**

- [ ] Meta de primeira resposta e horário de atendimento; quem atende no Sprint 2.
- [x] Marco de primeiro valor sugerido serve? — Decidido (11/12): sim; são os três obrigatórios do checklist (lead respondido vale humano ou bot; funil conta só se o usuário editou).
- [ ] Frequência de backup no Neon.
- [x] O suporte precisa abrir a conta do cliente? — Decidido (11/12): sim, só o MASTER, com aprovação do DONO a cada pedido (modo leitura ou ação, até 24 h, revogável); no modo ação age como "Suporte Matiz", com uma lista de ações bloqueadas.

**Marco 5 — Exportação**

- [x] A Matiz exporta hoje o histórico completo do tenant? — Não (fato do código, 12/12): exporta pessoas, oportunidades e tarefas; conversas, notas e arquivos ficam no pacote completo, que é para depois.
- [x] Prazo de retenção após o cancelamento; pacote completo agora ou depois. — Decidido (12/12): 30 dias depois do cancelamento, só o DONO entra e só para exportar; o pacote completo fica para depois.

**Marco 6 — E-mail e lembretes**

- [x] Lembrete com os dois canais ao mesmo tempo, ou um só? Decidido em 12/12: um canal por lembrete.
- [x] Fallback para e-mail quando a mensagem falhar. Decidido em 12/12: sem fallback; a falha é registrada e mostrada.
- [x] Domínio e provedor transacional da Matiz. Decidido em 12/12: SMTP genérico por variável de ambiente (`EMAIL_REMETENTE`). O e-mail da plataforma (status, trial, conta) foi entregue no M6.1 em 13/12/2026; configurar o domínio (SPF, DKIM, DMARC) fica fora do código.

**Marco 7 — Financeiro**

- [ ] Nota fiscal de serviço: a nota fica no Asaas; falta confirmar se o cliente também emite pelo módulo ou só a Matiz.

**Para eu pesquisar, se você quiser**

- [ ] Se Cco, IMAP/SMTP e `gmail.send` escapam da avaliação de segurança do Google, e o custo real dela.
- [ ] Como empresas de software cuidam do próprio financeiro.
- [ ] Se o Asaas aceita Pix Automático e split para cada tipo de conta.

**Marco 8 — Tradutor de regras**

- [x] Interface do assistente: chat, formulário ou os dois. — Decidido (21/12): dentro das telas que já existem, sem página nova.
- [ ] Custo por regra criada: incluído no plano ou medido.
- [x] Quem confirma regra que mexe com dinheiro. — Decidido (21/12): só o DONO, vendo a prévia.
- [x] Regra nova vale só dali em diante ou recalcula o passado. — Decidido (21/12): só dali em diante.

**Marco 9 — Módulo SaaS**

- [x] Valores padrão da carência e da régua de atraso. — Decidido (10/12): carência de 3 dias; aviso no vencimento, no 3º e no 7º dia; suspensão no 15º dia; "exclusão" é cancelar a assinatura, nunca apagar dados. Falta alinhar o rascunho legal (5/15/60) no Marco 2.
- [x] Quais regras configuráveis valem na primeira versão (lista acima). — Decidido (10/12): carência, tentativas de cartão, ação ao fim da régua, rateio, efeito de upgrade e downgrade, e cancelamento. Trial, ciclo, vencimento e formas de pagamento ficam no plano; desconto por contrato, canal e texto da régua, e quando emitir a nota ficam para depois.
- [x] Nota fiscal: só a Matiz emite ou o comprador também. — Decidido (10/12): só a Matiz, por enquanto.
- [ ] Confirmar as regras do Pix Automático no regulamento do Banco Central.
