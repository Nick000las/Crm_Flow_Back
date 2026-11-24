# Handoff para o front: B0 (limite de tentativas no login)

Plano: docs/bot/sprint-0.md (S0-01). Antes: —

## O que mudou

- `POST /auth/login` (identificar o e-mail) e `POST /auth/login/password` (senha) podem responder 429 quando o IP ou o par e-mail + IP erra demais.
- O 429 chega no lugar da resposta normal. Sucesso, MFA e "credenciais inválidas" seguem iguais.
- Sem mudança de contrato nas demais rotas de login.

## Contrato do 429

Corpo:

```json
{
  "statusCode": 429,
  "data": null,
  "error": {
    "code": "RATE_LIMITED",
    "message": "Muitas tentativas. Tente de novo em alguns minutos."
  },
  "requestId": "..."
}
```

Cabeçalho `Retry-After`:

- sempre **segundos inteiros** (ex.: `Retry-After: 873`), nunca data HTTP;
- entre 1 e **900** (a janela é de 15 minutos);
- exposto pelo CORS (`Access-Control-Expose-Headers: Retry-After, Content-Disposition`), então o front em outra origem consegue ler. O mesmo vale para o 429 do formulário público e para o `Content-Disposition` da exportação.

A resposta é a mesma para e-mail existente e inexistente. Se o cabeçalho faltar ou vier inválido, use 60 segundos como espera de segurança.

## Comportamento sugerido na tela de login

- Mostrar a mensagem `error.message`.
- Desabilitar o botão de enviar.
- Mostrar contagem regressiva a partir do `Retry-After`; ao zerar, reabilitar o botão.
- Nunca dizer se o e-mail existe.
- Vale nas duas telas: identificação de e-mail e senha.

## Como dividir o trabalho

- Planejamento: Opus.
- Regra de bloqueio e contagem: Opus, esforço médio.
- Tela e testes: Sonnet.
- Textos (mensagens e rótulos): Haiku.
