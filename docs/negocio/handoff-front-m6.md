# Handoff para o front: M6 (e-mail e lembretes)

Plano: docs/negocio/plano-sprint-negocio.md (M6). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto (1).md (Marco 6).

O M6 está dividido em três partes:
- **M6.1:** e-mails da plataforma. Este documento cobre esta parte.
- **M6.2:** lembretes por e-mail.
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
