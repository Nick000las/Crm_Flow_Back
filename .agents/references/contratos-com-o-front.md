# Contratos com o frontend

O front está em outro repositório: mudança aqui quebra a tela sem erro no back. Só acrescente campos; remover ou renomear exige alinhar antes.

## Resposta e erro

- Sucesso e erro usam `src/shared/http/response.js`; o tratador global é `src/core/errors/error-handler.js`.
- O front decide pelo `error.code`, mostra `error.message` e põe `error.fields` junto de cada campo.
- Não mude o sentido de `MODULE_NOT_ENABLED`, `FEATURE_NOT_ENABLED`, `CAMPOS_OBRIGATORIOS`, `DUPLICATE_WARNING`, `JANELA_FECHADA` nem dos conflitos de versão.
- Recurso oculto pela visibilidade responde 404, não 403.

## Sessão

- `GET /auth/session` sem sessão: 200 com `{ accessToken: null, user: null }`.
- `GET /me`, ou com `?scope=admin`: `{ accessToken, user }` com MFA, módulos e flags, e `Cache-Control: no-store`.
- `GET /auth/me` é legado: devolve só `{ user }`.
- Cookies `Path=/`, `SameSite=Lax` e `Secure` em produção: front e API ficam no mesmo site.

## Dados

- Edição concorrente manda `expectedUpdatedAt`; a resposta diz o conflito. No Kanban, mover card grava e devolve `conflito: true`.
- Prazo sem hora trafega como data e não muda de fuso.
- PATCH de card mescla `dados_extras` e substitui arrays.
- Dinheiro trafega em centavos inteiros.

## Tempo real

- Socket.IO em `/socket.io`, namespaces `/kanban` e `/atendimento`; o evento sai após o commit, só com ids e tipo.
- O front reconsulta a API ao receber evento e ao reconectar.

O teste ponta a ponta do front (`test:e2e:real`) usa este back: avise quando o contrato mudar.
