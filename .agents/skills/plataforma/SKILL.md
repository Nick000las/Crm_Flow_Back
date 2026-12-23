---
name: plataforma
description: Bootstrap, login, sessão, cookies, MFA, recuperação de senha, e-mail, CORS, Redis, Socket.IO e deploy. Usar ao alterar src/api/, src/core/ (menos banco) ou deploy/; não usar para regra de CRM, Kanban, atendimento ou agenda.
---

# Plataforma, autenticação e tempo real

## Regras

Sessão:

- Grave refresh token só em cookie `httpOnly`: `refresh_token` (empresa) e `admin_refresh_token` (MASTER); nunca misture as áreas.
- Deixe o `scope` da requisição escolher o cookie; não infira pelo papel.
- Exija papel MASTER em `scope=admin`: o escopo não concede permissão.
- Revalide usuário ativo e papel no banco ao restaurar ou renovar a sessão.
- Limpe no logout só o cookie da área, em `Path=/` e no legado `Path=/auth`.
- Devolva 200 anônimo em `GET /auth/session` só quando não há sessão; erro 5xx continua 5xx.
- Mantenha as rotas e formatos legados (`/auth/me`, token no corpo do refresh) até o front parar de usar.
- MASTER pode ter `tenantId: null`; os demais papéis exigem empresa. MASTER com empresa mantém módulos e flags.

Códigos e e-mail:

- Guarde só o hash do código, com propósito próprio (ativação, MFA, `recuperacao_senha`), limite de tentativas e de reenvio.
- Consuma o código e troque a senha na mesma transação.
- Na recuperação, responda igual para e-mail desconhecido e envie em segundo plano: erro ou demora de SMTP não chega ao cliente; redefinir senha não abre sessão nem desliga o MFA.
- Use os templates de `src/core/email/`: tabelas, estilo inline, alternativa em texto, sem recurso remoto, dado dinâmico escapado.
- Feche o transporte de e-mail após sucesso ou falha.

Bootstrap, tempo real e deploy:

- Rode `loadEnv()` antes de importar o app, para falhar antes de abrir Prisma ou Redis.
- Variável nova entra em `src/core/config/env.js`, `.env.example` e `deploy/env.app.example`.
- Isole sala e audiência do Socket.IO por empresa e por acesso ao recurso; sem token na URL.
- Quem reconecta consulta de novo pela API: o PostgreSQL é a verdade, o Redis só distribui.
- Worker novo entra em `package.json`, `compose.yaml` e `deploy/compose.prod.yaml`.
- Deploy, backup e papéis do banco seguem [docs/deploy-vm.md](../../../docs/deploy-vm.md): a produção é uma VM própria, não o Neon.

## Exemplar

- Bootstrap: `src/api/server.js` e `src/api/app.js`
- Sessão: `src/core/auth/login/controllers/login.controller.js` e `src/core/auth/login/services/login.service.js`
- Recuperação: `src/core/auth/login/services/password-recovery.service.js`
- Tempo real: `src/core/realtime/socket-server.js`

## Armadilhas

- Redis é obrigatório fora dos testes: sem ele, API e workers não sobem.
- `/public` e `/webhooks` não têm login nem módulo contratado: a rota confere tudo sozinha.
- Logout não revoga o access token: ele vale até expirar.
- Tokens de ativação e MFA usam o segredo do access token; só a falta do contexto de empresa impede o uso como sessão. Não ponha esse contexto neles.
- Em `src/core/auth/login/` a camada de dados é `repositories/`, não `adapters/`.
- CORS com cookie exige as origens reais em `CORS_ORIGIN`, separadas por vírgula.
- `TRUST_PROXY` errado junta todos os clientes no mesmo limite de login.

## Validar

- Em mudança de sessão, teste: F5 sem Bearer, cookie vencido ou adulterado, usuário inativo, MFA, sessões de empresa e MASTER juntas, logout de uma sem apagar a outra.
- `pnpm exec vitest run src/core src/api --exclude 'src/core/db/__tests__/**'`
- Estado funcional: [docs/produto/plataforma.md](../../../docs/produto/plataforma.md).
