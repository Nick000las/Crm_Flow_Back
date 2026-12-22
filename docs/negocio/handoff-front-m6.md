# Handoff para o front: M6 (e-mail e lembretes)

Plano: docs/negocio/plano-sprint-negocio.md (M6). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto (1).md (Marco 6).

O M6 está dividido em quatro partes:
- **M6.1:** e-mails da plataforma.
- **M6.2:** lembretes por e-mail.
- **M6.3:** lembretes por WhatsApp.
- **M6.4:** e-mail do lead, recebido e enviado.

## M6.1: e-mails da plataforma

### O que mudou

- Os e-mails da Matiz agora saem de fato:
  - aviso da página de status;
  - fim do trial;
  - mudança de status da conta.
- Os avisos de cobrança ficam para o M9.
- Nenhum desses avisos tem tela no produto, com duas exceções:
  - as três páginas públicas da inscrição na página de status (abaixo);
  - o campo de fim do trial no painel do MASTER.

### Página de status: inscrição com confirmação

A inscrição agora tem confirmação dupla. Quem se inscreve recebe um e-mail com o botão "Confirmar inscrição", e só quem confirmou recebe os avisos. Todo aviso traz o link de descadastro.

| Rota | Corpo e resposta |
| --- | --- |
| `POST /public/status/inscricoes` | `{ "email": "…" }` → **202** `{ recebido: true }` para e-mail novo ou já inscrito, como antes. Novidades: <br>- **503 `EMAIL_UNAVAILABLE`** quando o servidor não tem a chave dos links. Mostre "A inscrição está indisponível no momento". <br>- **429 `RATE_LIMITED`** depois de 5 pedidos por hora do mesmo IP. Mostre a `message` do erro. |
| `POST /public/status/inscricoes/confirmar` (**nova**) | `{ "token": "…" }` → 200 `{ confirmado: true }` se a inscrição está confirmada (agora ou antes), ou 200 `{ confirmado: false }` se o link é inválido, venceu ou a inscrição foi cancelada |
| `POST /public/status/inscricoes/cancelar` | `{ "token": "…" }` → 200 `{ cancelado: true }`, sempre. O token mudou de formato: agora vem do link do e-mail. |

O e-mail leva para três páginas do front, que precisam existir com estes caminhos:

| Caminho no front | O que a página faz |
| --- | --- |
| `/status/confirmar?token=…` | Lê o `token` da URL e chama `POST /public/status/inscricoes/confirmar`. <br>- Com `confirmado: true`, mostra "Inscrição confirmada. Você vai receber os avisos de incidentes e manutenções." <br>- Com `confirmado: false`, mostra "Este link não vale mais. Inscreva-se de novo na página de status.", com um link para a página. |
| `/status/descadastro?token=…` | Lê o `token` da URL, chama `POST /public/status/inscricoes/cancelar` e mostra "Pronto, você não vai mais receber estes avisos." |
| `/status/incidentes/:id` | A página do incidente, que usa `GET /public/status/incidentes/:id` (já existia no M4). |

- O descadastro responde sempre 200, então essa tela é sempre a de sucesso.
- O link de confirmação vale **7 dias**. Depois disso, a pessoa se inscreve de novo.
- Depois do formulário de inscrição, mostre: "Enviamos um e-mail para confirmar a inscrição."

### Painel do MASTER: fim do trial

- O tenant tem um campo novo, `trialAte` (ISO, ou `null`), em `GET /admin/tenants` e em `GET /admin/tenants/:id`.
- Todo tenant nasce com 14 dias de trial. Os que já estavam em trial ganharam 14 dias a partir de 12/12.
- Nova rota: `PUT /admin/tenants/:id/trial` com `{ "trialAte": "AAAA-MM-DD", "motivo": "…" }`. O motivo tem de 10 a 500 caracteres, como na troca de status.
  - A resposta é o tenant, com `trialAte` igual ao **fim daquele dia no fuso do tenant**. Por exemplo, `2030-01-20` em São Paulo vira `"2030-01-21T02:59:59.999Z"`.
  - Mostre a data no fuso do tenant.
  - Possíveis erros: 400 (data inválida ou motivo curto), 403 (quem chamou não é MASTER) e 404 (tenant não existe).
- O histórico (`GET /admin/tenants/:id/alteracoes`) ganha linhas com `campo: "trial_ate"`. Nelas, `de` e `para` são datas ISO, e `de` pode ser `null`. Mostre-as no fuso do tenant.
- O fim do trial **não muda o status sozinho**: só manda o aviso. Quem muda o status continua sendo o MASTER.

### E-mails que o DONO recebe (sem tela)

Todos vão para todos os DONOs ativos da conta.

| Quando | Assunto |
| --- | --- |
| 3 dias antes do fim do trial, a partir das 8h do fuso do tenant | "Seu período de teste da Matiz termina em 3 dias" |
| No dia do fim do trial | "Seu período de teste da Matiz termina hoje" |
| A conta foi suspensa | "Sua conta {nome} foi suspensa" |
| A conta foi cancelada | "Sua conta {nome} foi cancelada", com a data até quando o DONO pode exportar os dados (a janela de 30 dias do M5) |
| A conta saiu de suspensa ou cancelada e foi reativada | "Sua conta {nome} foi reativada" |

- Passar para `past_due` não manda e-mail.
- O motivo que o MASTER escreve na troca de status não aparece no e-mail.

## M6.2: lembretes de tarefa por e-mail

### O que mudou

O DONO configura regras por tipo de tarefa. Quando uma tarefa com data se aproxima, o contato da tarefa recebe um e-mail:
- o e-mail sai do domínio da Matiz, com o **nome do tenant** no remetente e o **"e-mail para respostas"** do tenant como Reply-To;
- todo lembrete traz um link de descadastro.

O front precisa de quatro coisas:
- a tela de configuração dos lembretes;
- o opt-out de e-mail no formulário da pessoa;
- o histórico de envios na tarefa;
- a página pública de descadastro.

### Configuração (só DONO)

Todas as rotas abaixo exigem login. A leitura é livre para todos os papéis. A escrita é só para o DONO: o OPERADOR recebe **403**, e o suporte em impersonação recebe **403 `IMPERSONACAO_ACAO_BLOQUEADA`**.

| Rota | Corpo e resposta |
| --- | --- |
| `GET /crm/configuracoes/lembretes` | → `{ emailResposta, regras: Regra[], opcoes: { canais, antecedencias, variaveis } }` |
| `PUT /crm/configuracoes/lembretes` | `{ "emailResposta": "contato@empresa.com" }` ou `{ "emailResposta": null }` → `{ emailResposta }` |
| `POST /crm/configuracoes/lembretes/regras` | `{ tipoAtividade, canal: "email", antecedenciaMinutos, assunto, texto, ativo? }` → **201** `Regra` |
| `PUT /crm/configuracoes/lembretes/regras/:id` | Qualquer campo de `{ tipoAtividade, antecedenciaMinutos, assunto, texto, ativo }` → `Regra`. O canal não muda. |
| `DELETE /crm/configuracoes/lembretes/regras/:id` | → `{ removido: true }`. O histórico dos envios continua. |

`Regra` = `{ id, tipoAtividade, canal, antecedenciaMinutos, assunto, texto, ativo, criadoEm, atualizadoEm }`.

- **`tipoAtividade`:** a `key` de um tipo de tarefa da lista `GET /crm/atividades/tipos`. Tipo inexistente ou desativado → 400.
- **`antecedenciaMinutos`:** só `15`, `60`, `120`, `1440` ou `2880`. Use `opcoes.antecedencias`, que traz o rótulo ("15 minutos", "1 hora", "2 horas", "1 dia", "2 dias").
- **`assunto`:** até 200 caracteres, sem quebra de linha.
- **`texto`:** até 5000 caracteres.
- **Variáveis:** `{nome}`, `{data}`, `{hora}` e `{empresa_tenant}` (em `opcoes.variaveis`). Mostre-as como botões que inserem o texto:
  - `{nome}` é o primeiro nome do contato;
  - `{data}` e `{hora}` vêm no fuso do tenant.
- **Limite:** até **3 regras por tipo de tarefa**. A 4ª → **400**, no campo `tipoAtividade`.
- **E-mail para respostas:**
  - criar ou ativar uma regra sem ele configurado → **400**, no campo `ativo`. Mostre "Configure o e-mail para respostas antes de ativar".
  - É possível apagá-lo (`null`) com regras ativas. Nesse caso os envios falham com o motivo `sem_email_resposta`, e o sino avisa. Na tela, deixe isso claro antes de salvar.

### Opt-out de e-mail na pessoa

- A pessoa ganhou o campo `optOutEmailEm` (data ou `null`), só leitura, em `GET /crm/leads/:id` e nas listas.
- Para marcar ou desmarcar, envie `optOutEmail: true` ou `optOutEmail: false` em `POST /crm/leads` ou `PUT /crm/leads/:id`. O back grava a data.
- É **separado** do opt-out de marketing (`optOutMarketing` e `optOutMarketingEm`), que continua igual. Mostre os dois como opções diferentes: "Não receber e-mails" e "Não receber marketing".
- O campo segue as permissões de campo: se `optOutEmailEm` está restrito ao papel, enviar `optOutEmail` → 403.
- Na mesclagem de pessoas, se qualquer uma das duas tinha opt-out (de e-mail ou de marketing), a que fica passa a ter, com a data mais antiga. Isso vale mesmo que o usuário escolha o lado sem opt-out, então não ofereça essa escolha para esses dois campos.

### Histórico de envios da tarefa

`GET /crm/leads/:id/atividades/:atividadeId/lembretes` → `Envio[]`, do mais novo para o mais antigo.

- Exige a feature de atividades.
- Responde 404 para quem não vê a pessoa (pipeline oculto ao OPERADOR).

`Envio` = `{ id, regraId, canal, antecedenciaMinutos, agendadaPara, destinatario, estado, motivo, enviadoEm, criadoEm }`.

- `regraId` vira `null` se a regra foi excluída.

| `estado` | `motivo` | Texto sugerido |
| --- | --- | --- |
| `enviado` | — | "Lembrete enviado para {destinatario} em {enviadoEm}" |
| `enviando` | — | "Enviando…" |
| `ignorado` | `opt_out_email` | "Não enviado: o contato pediu para não receber e-mails" |
| `ignorado` | `superada` | "Não enviado: há outro lembrete mais próximo da data" |
| `falhou` | `sem_email` | "Não enviado: o contato não tem e-mail" |
| `falhou` | `sem_email_resposta` | "Não enviado: configure o e-mail para respostas" |
| `falhou` | `erro_smtp` | "Não foi possível entregar o e-mail" |

### Quando o lembrete sai

- O job roda a cada minuto e envia quando faltam `antecedenciaMinutos` ou menos para a data da tarefa.
- A tarefa criada já dentro da antecedência envia na hora. Se a janela de mais de uma regra estiver aberta ao mesmo tempo, só a de menor antecedência envia; as outras aparecem como `superada`.
- A tarefa remarcada lembra de novo na data nova.
- Não envia:
  - tarefa concluída, excluída ou com a data já passada;
  - pessoa na lixeira ou anonimizada.
- A pessoa arquivada recebe.

### Sino

- Na falha (inclusive `sem_email`), o autor da tarefa recebe uma notificação com `tipo: "crm.lembrete_falhou"`, título "Lembrete não enviado: {título da tarefa}" e `dados: { rota, leadId, atividadeId, envioId, motivo }`.
- Se a tarefa não tem autor ativo, a notificação vai para os DONOs ativos.
- O clique leva para `dados.rota` (`/crm/leads/{leadId}`). Abra a tarefa `dados.atividadeId`.
- O opt-out não gera notificação.

### Página pública de descadastro

O link do e-mail leva ao front em `/lembretes/descadastro?token=…`.

- A página lê o `token` e chama `POST /public/crm/lembretes/descadastro` com `{ "token": "…" }`, sem login.
- A resposta é sempre **200 `{ descadastrado: true }`**, mesmo com token inválido.
- Mostre "Pronto, você não vai mais receber lembretes por e-mail." A resposta não traz o nome da empresa.
- O link não expira.
- O descadastro só marca o opt-out de e-mail. O de marketing não muda.

## M6.3: lembretes de tarefa por WhatsApp

### O que mudou

A regra de lembrete ganhou um segundo canal, `whatsapp`. O contato da tarefa recebe uma mensagem de **template aprovado pela Meta**, que o DONO escolhe na regra. O atendimento abre a conversa da pessoa (ou reaproveita a que já está aberta) e a resposta cai na caixa de entrada como qualquer conversa nova.

O front precisa de:
- o seletor de canal na regra (`email` ou `whatsapp`);
- para WhatsApp: o seletor de template e o mapeamento das variáveis;
- os novos motivos no histórico de envios da tarefa.

### Configuração (só DONO)

As rotas são as mesmas do M6.2. O `GET /crm/configuracoes/lembretes` traz mais dois campos em `opcoes`:
- `opcoes.canais` agora tem `email` e `whatsapp`;
- `opcoes.templates`: os templates que servem ao lembrete (aprovados, de categoria aceita e de canal ativo): `{ id, canalId, nome, categoria, corpo, posicoes: number[], posicoesComCampo: number[] }`. `corpo` traz o texto com `{{1}}`, `{{2}}`…;
- `opcoes.valoresDeVariavel`: `["nome", "data", "hora", "empresa_tenant"]`.

`POST /crm/configuracoes/lembretes/regras`, canal WhatsApp:

```json
{ "tipoAtividade": "reuniao", "canal": "whatsapp", "antecedenciaMinutos": 60,
  "templateId": "…", "variaveis": { "1": "nome", "2": "data" }, "ativo": true }
```

- **`variaveis`:** posição da variável do template → o que a regra coloca nela. As chaves são as posições (`"1"`, `"2"`…) e os valores vêm de `opcoes.valoresDeVariavel`. `nome` é o primeiro nome; `data` e `hora` vêm no fuso do tenant; `empresa_tenant` é o nome do tenant.
- **Posição sem ligação:** se o template já liga a posição a um campo da pessoa (ela está em `posicoesComCampo`), não precisa mapear. Se não está, o mapeamento é obrigatório.
- **400**, no campo `templateId`: template inexistente, não aprovado, de categoria não aceita ou de canal inativo.
- **400**, no campo `variaveis`: posição sem valor possível, ou posição que o template não tem.
- A regra de WhatsApp **não** exige o e-mail para respostas, e não leva `assunto` nem `texto`.
- O limite de **3 regras por tipo de tarefa** conta os dois canais juntos.
- `PUT …/regras/:id`: aceita também `templateId` e `variaveis`. Regra de e-mail não aceita esses campos, e regra de WhatsApp não aceita `assunto` nem `texto` (400). Ao mexer no template, no mapeamento ou ao reativar a regra, o back confere o template de novo.

`Regra` ganhou `templateId` (`null` no e-mail) e `variaveis` (`{}` no e-mail).

### Histórico de envios da tarefa

O formato é o do M6.2. Novos motivos:

| `estado` | `motivo` | Texto sugerido |
| --- | --- | --- |
| `ignorado` | `opt_out_marketing` | "Não enviado: o contato pediu para não receber mensagens de marketing" |
| `falhou` | `sem_telefone` | "Não enviado: o contato não tem um telefone válido" |
| `falhou` | `template_indisponivel` | "Não enviado: o template não está mais disponível" |
| `falhou` | `canal_indisponivel` | "Não enviado: o canal de WhatsApp não está ativo" |
| `falhou` | `sem_valor` | "Não enviado: faltou um valor para preencher o template" |
| `falhou` | `contato_de_outra_pessoa` | "Não enviado: o número já está ligado a outra pessoa no WhatsApp" |
| `falhou` | `erro_whatsapp` | "Não foi possível entregar o lembrete pelo WhatsApp" |

- `destinatario` é o telefone da pessoa.
- `enviado` quer dizer que o atendimento aceitou a mensagem. Se a fila ou a Meta recusarem depois, o job muda o envio para `falhou` com `erro_whatsapp` (conferência de até 1 hora) e toca o sino. A tela deve ler o estado de novo ao abrir, e não fixar o `enviado`.
- Com dois canais na mesma tarefa, vale a regra de antes: só a menor antecedência envia, de qualquer canal; as outras ficam `superada`.

### Sino

Os mesmos avisos do M6.2: autor da tarefa, ou DONOs sem autor. As falhas novas acima tocam o sino. O opt-out de marketing não toca.

### Opt-outs

O WhatsApp só respeita o opt-out de **marketing**. O de e-mail não bloqueia o WhatsApp, e o de marketing não bloqueia o e-mail. Deixe isso claro nos textos dos dois campos da pessoa.

---

## M6.4: e-mail do lead (receber e enviar)

### O que mudou

Cada empresa ganha um endereço de e-mail na plataforma. O que o cliente escreve para esse endereço, ou responde a um e-mail ou lembrete da plataforma, cai no lead. A equipe também escreve ao lead pela tela, só texto.

O front precisa de:
- a área de e-mails no lead: lista, anexos e a janela de escrever e responder;
- a triagem, só para o DONO: e-mails que não foram ligados a um lead;
- o endereço da empresa, nas configurações;
- no painel do MASTER, o limite diário de e-mails por empresa;
- os dois avisos novos no sino e a categoria "E-mails" no histórico do lead.

Tudo depende da flag `crm.email` (sem ela, 403 `FEATURE_NOT_ENABLED`): esconda a área.

### Configuração

`GET /crm/configuracoes/email` (DONO, OPERADOR e MASTER):

```json
{ "endereco": "clinica-sao-joao@respostas.exemplo.com", "recebimentoDisponivel": true,
  "envioDisponivel": true, "limiteDiario": 200, "enviadosHoje": 12 }
```

- `recebimentoDisponivel: false`: o servidor não está configurado; `endereco` vem `null`. Mostre "E-mail indisponível no momento".
- `envioDisponivel: false`: esconda ou desabilite o botão de escrever.

`PUT /crm/configuracoes/email` (só DONO), com `{ "endereco": "sorriso" }`: só a parte antes do @. Devolve o mesmo objeto do GET.
- De 3 a 30 letras sem acento, números ou hífen, sem começar ou terminar com hífen. Fora disso, ou nome reservado (`suporte`, `contato`, `financeiro`…), é 400 em `endereco`.
- 409 em `endereco`: já é de outra empresa, ou a empresa já usou 10 endereços.
- O endereço antigo **continua recebendo**. Diga isso na tela. Voltar a um antigo é permitido.

`PUT /crm/configuracoes/lembretes`: o "e-mail para respostas" não pode ser do domínio da plataforma (400 em `emailResposta`).

### E-mails do lead

`GET /crm/leads/:id/emails?pagina=1&tamanho=20` (máximo 100), do mais novo ao mais antigo:

```json
{ "itens": [ … ], "total": 3, "pagina": 1, "tamanho": 20,
  "destinatario": "joao@cliente.com", "optOutEmail": false }
```

- `destinatario`: o e-mail do lead, para onde a tela escreve. `null`: desabilite o envio.
- `optOutEmail: true`: o contato saiu dos lembretes. O envio ainda é permitido; mostre um aviso antes.

Cada item:

| Campo | O que é |
| --- | --- |
| `id`, `criadoEm` | |
| `direcao` | `entrada` (do cliente) ou `saida` (da empresa) |
| `estado` | `recebido`, `enviando`, `enviado` ou `falhou` |
| `motivo` | na falha: `erro_smtp` ("Não foi possível enviar") ou `interrompido` ("O envio foi interrompido e pode ter saído; confira antes de reenviar") |
| `remetente`, `remetenteNome`, `destinatario`, `assunto` | podem ser `null` (pessoa anonimizada, e-mail sem assunto) |
| `resposta` | o texto sem o e-mail citado embaixo: mostre este |
| `texto` | o texto inteiro, para um "ver tudo" |
| `outroRemetente` | veio de um endereço diferente do cadastrado no lead: mostre o endereço |
| `automatica` | resposta de férias ou de robô: mostre discreto |
| `autor` | `{ id, nome }` de quem enviou, ou `null` |
| `emRespostaA` | o `id` do e-mail respondido, ou `null` |
| `anexos` | `{ id, nome, mime, tamanho, disponivel, motivo }` |

- O conteúdo é sempre **texto puro**: renderize como texto, nunca como HTML.
- `enviado` quer dizer que o provedor aceitou. Endereço inexistente que volta depois não muda o estado.
- A cópia que a equipe manda do próprio e-mail, com o endereço da empresa em cópia, aparece como `saida`.

403 `FORBIDDEN`: o papel não vê o campo e-mail do lead. 404: o lead não existe ou a pessoa não o vê.

### Escrever e responder

`POST /crm/leads/:id/emails` (DONO e OPERADOR):

```json
{ "chave": "uuid", "assunto": "Sua consulta", "texto": "…", "emRespostaA": "uuid, opcional" }
```

- **`chave`:** gere um UUID ao abrir a janela e mantenha o mesmo se tentar de novo por queda de rede: a mesma chave não envia duas vezes. Para reenviar um e-mail que falhou, gere outra.
- Assunto até 200 caracteres, sem quebra de linha; texto até 20.000.
- Ao responder, mande `emRespostaA` e sugira o assunto "Re: …".
- **201** com o item (200 se a chave já tinha sido usada). **Leia o `estado`:** falha do envio também é 201, com `falhou`.

| Erro | Quando |
| --- | --- |
| 400 em `id` | lead sem e-mail |
| 400 em `emRespostaA` | o e-mail respondido não é deste lead |
| 429 `EMAIL_LIMITE_DIARIO` | acabou o limite do dia da empresa |
| 503 `EMAIL_UNAVAILABLE` | servidor sem e-mail configurado |
| 403 `TENANT_SUSPENSO` ou `TENANT_CANCELADO` | empresa bloqueada |
| 403 `IMPERSONACAO_ACAO_BLOQUEADA` | sessão de suporte (vale também para a triagem inteira e a troca do endereço: esconda) |

### Anexos

`GET /crm/emails/anexos/:anexoId` devolve `{ url, expiraEm }`, um link que vale poucos minutos: peça na hora do clique e não guarde.

Com `disponivel: false`, mostre o nome e o motivo:

| `motivo` | Texto sugerido |
| --- | --- |
| `null` | no lead: "Baixando…"; na triagem: "Disponível depois de ligar a um lead" |
| `tipo_nao_aceito`, `assinatura_nao_bate`, `sem_conteudo` | "Tipo de arquivo não aceito" |
| `acima_do_teto` | "Maior que 16 MB" |
| `limite_de_anexos` | "O e-mail passou de 10 anexos" |
| `falha_ao_baixar` | "Não foi possível baixar" |
| `falha_ao_listar` (sem `nome`) | "Pode haver anexos que não conseguimos ler" |
| `cota_estourada`, `sem_provedor` | "Sem espaço para guardar" |

Tipos aceitos: PDF, JPEG, PNG, WebP, e áudio e vídeo comuns. Word e Excel ainda não.

### Triagem (só DONO)

- `GET /crm/emails/triagem?pagina&tamanho`: `{ itens, total, pagina, tamanho }`, com os mesmos itens. O `motivo` diz por que está ali:
  - `remetente_desconhecido`: "Não é de nenhum lead";
  - `mais_de_um_lead`: "Mais de um lead tem este e-mail";
  - `nao_autenticado`: "Não deu para confirmar o remetente". Destaque: pode ser golpe.
- `POST /crm/emails/triagem/:id/vincular` com `{ "leadId" }`: passa ao lead e devolve o item. 404 se o e-mail já saiu da triagem ou o lead não está ativo.
- `DELETE /crm/emails/triagem/:id`: descarta, sem volta. Peça confirmação.
- Os anexos só são baixados depois de ligar o e-mail a um lead, para um desconhecido não encher o armazenamento. Leva alguns segundos: leia a lista do lead de novo.
- O que ninguém resolver é apagado em **30 dias**. Avise na tela.
- Não há botão de criar lead a partir do e-mail: crie o lead e depois ligue.

### Sino e histórico

| `tipo` | Para quem | `dados.rota` |
| --- | --- | --- |
| `crm.email_recebido` | o responsável e quem escreveu o e-mail respondido, se ativos e com acesso ao e-mail do lead; senão, os DONOs | `/crm/leads/<id>` |
| `crm.email_triagem` | os DONOs, no máximo um por dia | `/crm/emails/triagem` |

O histórico do lead ganhou os tipos `email_recebido` e `email_enviado`, com `detalhes.emailId`, e a categoria de filtro `emails`. O assunto não vem no histórico nem no sino, porque nem todo papel vê e-mail.

### Painel do MASTER

`PUT /admin/tenants/:id/limite-emails` com `{ "limite": 500, "motivo": "…" }`: de 0 (bloqueia) a 100.000, com motivo de 10 a 500 caracteres. Entra em `GET /admin/tenants/:id/alteracoes` com `campo: "limite_emails_dia"`. O tenant agora traz `limiteEmailsDia`.

### O que o usuário precisa saber (texto de ajuda)

- O DONO recebe uma cópia de cada resposta no "e-mail para respostas". Se ele responder **por essa cópia**, a mensagem vai direto ao cliente e **não** fica no lead. Para registrar, responda pela plataforma ou ponha o endereço da empresa em cópia.
