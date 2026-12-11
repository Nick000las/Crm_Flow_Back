# Handoff para o front: M1 (status do tenant, bloqueio e pagamento manual)

Plano: docs/negocio/plano-sprint-negocio.md (M1). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto.md (Marco 1).

## O que mudou

- **Bloqueio:** os status `suspenso` e `cancelado` agora bloqueiam a conta. O usuário de um tenant bloqueado não entra: login, código de MFA, ativação de senha e refresh respondem **403** com `TENANT_SUSPENSO` ou `TENANT_CANCELADO`.
- **Sessão aberta:** uma sessão já aberta continua até o access token expirar (até 15 min) e cai no próximo refresh. Essa espera foi decisão do dono.
- **Status sem bloqueio:** `trial`, `active` e `past_due` entram normalmente. Os nomes continuam em inglês no contrato; o front traduz.
- **MASTER:** o MASTER nunca é bloqueado.
- **Motivo obrigatório:** trocar o status de um tenant pelo painel agora exige um motivo de 10 a 500 caracteres. Cada troca fica num histórico (quem, quando, de, para e motivo) que só o MASTER vê, e que continua existindo depois da exclusão do tenant.
- **Origem da cobrança:** é um campo novo do tenant (`manual` | `asaas`), trocado pelo painel com motivo e gravado no mesmo histórico.
- **Pagamento manual:** o MASTER lança pagamentos manuais (valor, data do pagamento, vencimento, forma e observação interna). O DONO do tenant vê os pagamentos da conta, sem a observação. O OPERADOR não vê.
- **Mensagens com o tenant bloqueado:** as mensagens de WhatsApp que chegam continuam gravadas e aparecem ao reativar. Enquanto isso, o bot não responde e nada é enviado.
- **Mensagem presa na fila:** uma mensagem que estava na fila de envio no momento da suspensão não sai. Ela fica `falhou` com `erroCodigo: "tenant_bloqueado"`. No inbox, mostre "Não enviada: conta suspensa". Depois da reativação, o atendente reenvia se quiser.

## Formato de erro (o de sempre)

```json
{ "statusCode": 403, "error": { "code": "TENANT_SUSPENSO", "message": "O acesso desta conta está suspenso" } }
```

| Código | Quando | O que a UI faz |
| --- | --- | --- |
| `TENANT_SUSPENSO` (403) | `POST /auth/login` (convite sem senha), `POST /auth/login/password`, `POST /auth/mfa/verify`, `POST /auth/mfa/resend`, `POST /auth/activation/password`, `POST /auth/refresh`, `GET /auth/session` (bootstrap) e `GET /me` | Tela "Conta suspensa", com o contato do suporte. Não é erro de senha: não limpe o e-mail nem conte como tentativa. |
| `TENANT_CANCELADO` (403) | os mesmos pontos | Tela "Conta cancelada". |

Observações:

- A senha é conferida antes do status: com a senha errada, o erro continua `AUTH_INVALID_CREDENTIALS` (401).
- Com a senha certa e o tenant bloqueado, o código de MFA nem é enviado.
- `GET /auth/session` (bootstrap) só trata o **401** como "sem sessão". O 403 desses códigos chega ao front como erro e deve abrir a tela de bloqueio. O cookie de refresh não é apagado: depois da reativação, o mesmo cookie volta a funcionar.
- Uma sessão já aberta recebe o 403 no próximo refresh (até 15 min depois da suspensão). O interceptor que renova o token deve tratar esses dois códigos como "conta bloqueada" e não tentar de novo.

## `/auth/me`, `/me` e `/auth/session`: campo novo

O `user` passa a ter `tenantStatus`: `"trial" | "active" | "past_due" | "suspenso" | "cancelado"`, ou `null` para o MASTER sem tenant.

```json
{ "tenantId": "uuid", "userId": "uuid", "role": "DONO", "modulosAtivos": ["crm"], "featuresAtivas": [], "tenantStatus": "past_due" }
```

Uso sugerido: um aviso de pagamento pendente quando o status é `past_due`. O texto do aviso é decisão do dono.

## Painel MASTER

Todas as rotas abaixo exigem um token MASTER. Outro papel recebe 403, e um body inválido recebe 400 com `error.fields`.

### PUT /admin/tenants/:id/status (mudou: agora exige `motivo`)

```json
{ "status": "suspenso", "motivo": "Inadimplência confirmada com o cliente" }
```

- `status` aceita `trial`, `active`, `past_due`, `suspenso` ou `cancelado`. Qualquer status pode ir para qualquer outro, **menos para o status atual**: isso devolve **409** `RESOURCE_CONFLICT` e não grava nada. A UI não deve oferecer o status atual no seletor.
- `motivo` é obrigatório e tem de 10 a 500 caracteres, contados sem os espaços das pontas.
- A resposta 200 é o tenant atualizado, que agora traz `origemCobranca` e `statusAlteradoEm`. Se o tenant não existir, a resposta é 404.
- Entrar em `cancelado` preenche `canceladoEm`; sair de `cancelado` limpa.

### PUT /admin/tenants/:id/origem-cobranca (nova)

```json
{ "origemCobranca": "asaas", "motivo": "Cliente migrou para a cobrança automática" }
```

`origemCobranca` aceita `manual` ou `asaas`. O `motivo` segue a mesma regra da troca de status. A resposta 200 é o tenant atualizado.

### GET /admin/tenants/:id/alteracoes (nova)

Histórico de status e de origem da cobrança, do mais novo ao mais antigo. Funciona também para um tenant já excluído.

```json
[
  {
    "id": "uuid",
    "campo": "status",
    "de": "active",
    "para": "suspenso",
    "motivo": "Inadimplência confirmada com o cliente",
    "autorId": "uuid",
    "autorEmail": "master@matiz.com",
    "criadoEm": "2026-12-10T18:00:00.000Z"
  }
]
```

`campo` é `status` ou `origem_cobranca`.

### GET /admin/tenants/:id: campos novos

A resposta passa a trazer `origemCobranca` (`manual` | `asaas`) e `statusAlteradoEm` (ISO, ou `null`).

### POST /admin/tenants/:id/pagamentos (nova)

```json
{
  "valorCentavos": 19900,
  "pagoEm": "2026-12-05",
  "vencimento": "2026-12-10",
  "forma": "pix",
  "observacao": "Pago por Pix ao sócio"
}
```

- `valorCentavos` é um inteiro maior que zero (R$ 199,00 = 19900). Converta de reais para centavos no front, sem ponto flutuante.
- `pagoEm` e `vencimento` são datas `AAAA-MM-DD` reais (`2026-02-30` dá 400), ambas obrigatórias.
- `forma` aceita `pix`, `boleto`, `transferencia`, `cartao` ou `outro`.
- `pagoEm` não pode estar no futuro: o limite é o dia de hoje em São Paulo. Data futura dá 400 com `fields.pagoEm`. Pago antes ou depois do vencimento é aceito.
- `observacao` é opcional, com até 1000 caracteres. É interna: o tenant nunca a vê.
- `ignorarDuplicados` é opcional (booleano). Veja "Possível duplicado" abaixo.
- A resposta é 201 com o pagamento no formato do admin (abaixo). Se o tenant não existir, a resposta é 404.

#### Possível duplicado: 409 `DUPLICATE_WARNING`

Se o tenant já tem um pagamento `paga` com o **mesmo vencimento e o mesmo valor**, o lançamento não é gravado e a resposta é:

```json
{
  "success": false,
  "error": {
    "code": "DUPLICATE_WARNING",
    "message": "Já existe um pagamento com este vencimento e valor. Confirme para lançar mesmo assim.",
    "details": { "duplicados": [ { "id": "uuid", "valorCentavos": 19900, "pagoEm": "2026-12-05", "vencimento": "2026-12-10", "forma": "pix", "...": "formato do admin" } ] }
  }
}
```

A UI mostra um diálogo de confirmação com os pagamentos existentes. Se o MASTER confirmar, reenvie o mesmo corpo com `"ignorarDuplicados": true`. É o mesmo código e a mesma mecânica do aviso de lead duplicado do CRM. Dois envios ao mesmo tempo (clique duplo) gravam só um: o outro recebe o 409. Mesmo assim, desabilite o botão enquanto a requisição está em andamento.

### GET /admin/tenants/:id/pagamentos (nova)

Pagamentos do tenant, do vencimento mais recente ao mais antigo:

```json
[
  {
    "id": "uuid",
    "valorCentavos": 19900,
    "status": "paga",
    "origem": "manual",
    "forma": "pix",
    "pagoEm": "2026-12-05",
    "vencimento": "2026-12-10",
    "criadoEm": "2026-12-10T18:00:00.000Z",
    "observacao": "Pago por Pix ao sócio",
    "registradoPor": "uuid"
  }
]
```

## Tenant: GET /conta/pagamentos (nova)

- Só o DONO. O OPERADOR recebe 403 e não deve ver o item de menu.
- O tenant é o do token.
- O formato é o do admin sem `observacao` e sem `registradoPor`:

```json
[
  {
    "id": "uuid",
    "valorCentavos": 19900,
    "status": "paga",
    "origem": "manual",
    "forma": "pix",
    "pagoEm": "2026-12-05",
    "vencimento": "2026-12-10",
    "criadoEm": "2026-12-10T18:00:00.000Z"
  }
]
```

Lista vazia é o normal para quem ainda não tem pagamento lançado.

## O que a UI precisa

1. **Tela de conta bloqueada:** login, MFA, ativação, refresh e bootstrap tratam `TENANT_SUSPENSO` e `TENANT_CANCELADO` como tela própria, não como erro genérico.
2. **Painel MASTER, tela do tenant:**
   - mostrar status e origem da cobrança;
   - o modal de troca de status pede o motivo, com contador de 10 a 500 caracteres;
   - um modal igual para a origem da cobrança;
   - aba "Histórico", que lê `GET .../alteracoes`;
   - aba "Pagamentos", com a lista e o formulário de lançamento: valor em reais convertido para centavos, duas datas (o seletor de `pagoEm` não oferece dias futuros), forma em select e observação;
   - diálogo de confirmação para o 409 `DUPLICATE_WARNING`, que reenvia com `ignorarDuplicados: true`;
   - o seletor de status não oferece o status atual.
3. **Área do DONO:** uma tela "Pagamentos" que lê `GET /conta/pagamentos`, com valor formatado, forma, datas e status.
4. **Aviso `past_due`:** opcional, a partir de `tenantStatus`. O texto é decisão do dono.

## Fora deste marco

- **Pagamentos de tenant excluído:** quando um tenant é excluído, os pagamentos dele vão para um arquivo de plataforma, para análise futura. Ainda não há rota para ler esse arquivo; ela entra quando a análise for definida (aba Master do M7).
- **Cobrança automática:** Asaas, régua de atraso e suspensão automática entram no M9 (módulo de cobrança e assinaturas), que espera as decisões do dono e o núcleo financeiro do M7.
- **Status da cobrança:** a cobrança tem status (`pendente`, `paga`, `falhou`, `estornada`), mas o pagamento manual sempre nasce `paga`. Os outros status virão do Asaas.
