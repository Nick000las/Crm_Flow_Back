<!-- Entregas pequenas: um assunto por PR, de preferência até ~400 linhas de código. Maior que isso, divida. -->

## O que muda e por quê

## Como testar

## Conferência

- [ ] Um assunto só; o que ficou de fora está escrito acima
- [ ] Testes novos ou ajustados para o que mudou
- [ ] `pnpm check` passou; com banco, também `pnpm test:crm:db`
- [ ] `/code-review` rodado e achados tratados
- [ ] `/security-review` rodado (obrigatório em autenticação, tenant, upload, webhook e rota pública)
- [ ] Migration nova (nunca editar uma aplicada), com RLS e compatível com a versão no ar
