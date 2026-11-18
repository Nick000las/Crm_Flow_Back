# Referência: Contratos de Fronteira com o Frontend

Mudanças nos pontos abaixo podem quebrar o frontend silenciosamente. Preserve compatibilidade ou alinhe explicitamente antes de alterar.

## Envelopes, erros e cabeçalhos

- Respostas HTTP seguem sempre `sendSuccess` e `sendError` ([src/shared/http/response.js](../../src/shared/http/response.js)) com códigos públicos definidos em [src/shared/http/error-codes.js](../../src/shared/http/error-codes.js).
- Erros de negócio usam `AppError` ([src/core/errors/app-error.js](../../src/core/errors/app-error.js)) e são traduzidos pelo handler global ([src/core/errors/error-handler.js](../../src/core/errors/error-handler.js)). Nunca altere códigos públicos existentes (`MODULE_NOT_ENABLED`, `FEATURE_NOT_ENABLED`, `CAMPOS_OBRIGATORIOS`, conflitos de versão) sem migração coordenada.
- Endpoints de sessão (`/me`, `/auth/me`) devem sempre enviar `Cache-Control: no-store`.

## Sessão e cookies

- `GET /auth/session` devolve `200` com `{ accessToken: null, user: null }` quando não há sessão válida (nunca mascarar erro `5xx`).
- `GET /me` (e `GET /me?scope=admin`) devolve `{ accessToken, user }` incluindo MFA, módulos e flags atuais.
- Cookies `httpOnly` são estritamente separados: `refresh_token` (tenant) e `admin_refresh_token` (MASTER), com `Path=/`, `SameSite=Lax` e `Secure` em produção. Logout limpa `/` e `/auth` apenas da área correspondente.

## Mutação concorrente e formatos de dados

- Operações com controle de concorrência otimista exigem preservação de `expectedUpdatedAt` e retorno explícito de conflito (nunca sobrescrever silenciosamente).
- Datas de prazo sem horário não devem sofrer deslocamento de fuso na serialização/persistência.
- Em PATCH de cards do Kanban, `dados_extras` mescla chaves do objeto e substitui arrays enviados.

## Tempo real (Socket.IO)

- Eventos Socket.IO são publicados **após commit** e transportam apenas metadados de invalidação (nunca tokens em URLs nem payload completo desnecessário).
- Salas e audiência são isoladas por tenant e permissão no recurso; reconexão exige reconsulta autorizada na API.
