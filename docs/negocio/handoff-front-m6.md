# Handoff para o front: M6 (e-mail e lembretes)

Plano: docs/negocio/plano-sprint-negocio.md (M6). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto (1).md (Marco 6).

O M6 está dividido em três partes:
- **M6.1:** e-mails da plataforma.
- **M6.2:** lembretes por e-mail.

Este documento cobre as duas primeiras partes.
- **M6.3:** lembretes por WhatsApp.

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
