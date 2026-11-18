---
name: flow-platform-auth
description: Padrões de plataforma, autenticação, restauração de sessão, cookies httpOnly, MFA, e-mails de verificação, bootstrap HTTP, CORS, Redis e Socket.IO no Flow CRM. Usar ao alterar src/api/, src/core/auth/, src/core/email/, src/core/realtime/, src/core/config/ ou fluxos de sessão; não usar para regras de negócio exclusivas de CRM ou Kanban.
---

# Plataforma, Autenticação e Tempo Real

Regras específicas da camada de plataforma. Combine com [flow-backend](../flow-backend/SKILL.md) e consulte o estado funcional em [docs/produto/plataforma.md](../../../docs/produto/plataforma.md).

## Bootstrap, rede e desenvolvimento

- `src/api/server.js` valida `loadEnv()` antes de importar o app, pois o app importa módulos de infraestrutura. Preserve essa ordem para que erros de configuração falhem antes de inicializar Prisma ou Redis.
- Em desenvolvimento, `nodemon.json` observa apenas `src`, ignora testes/fixtures (`*.test.js`, `testing/`) e agrupa mudanças por 750 ms; o app fecha conexões HTTP ao reiniciar para evitar travamento. Produção preserva encerramento gracioso padrão.
- Em desenvolvimento com `HOST=0.0.0.0`, `listen-options.js` escuta em `::` (IPv4 + IPv6) para atender ambas as resoluções de `localhost`. Produção e hosts explícitos preservam o endereço configurado.
- `CORS_ORIGIN` aceita uma origem ou lista separada por vírgulas (parser remove espaços e barras finais). Para cookies funcionarem, configure as origens reais do frontend, pois API e Socket.IO aceitam credenciais.

## Restauração de sessão, `/me` e cookies

- `GET /auth/session` faz bootstrap com o mesmo `scope` de `/me`: sem sessão válida, devolve `200` com `{ accessToken: null, user: null }`. Nunca transforme erros operacionais 5xx em sessão anônima. O prefixo `/auth` recebe o cookie legado para migrá-lo para `/` sem disparar 401/refresh em cascata.
- `GET /me` restaura sessão tenant e `GET /me?scope=admin` restaura MASTER. Aceite também Bearer válido, revalide usuário ativo e papel no banco e devolva `{ accessToken, user }` com `Cache-Control: no-store`, incluindo MFA, módulos e flags atuais. `/auth/me` permanece por compatibilidade.
- Login, ativação e MFA gravam refresh tokens **somente** em cookies `httpOnly`:
  - `refresh_token` para área tenant;
  - `admin_refresh_token` para área MASTER;
  - atributos: `Path=/`, `SameSite=Lax`, `Secure` em produção. Nunca misture cookies entre áreas.
- `/auth/refresh` aceita `scope` para escolher o cookie (token explícito no body mantém prioridade por compatibilidade). Migre cookies antigos de `Path=/auth` e limpe os dois paths no logout da área correspondente.
- `scope=admin` não concede permissão: o usuário do cookie precisa ser MASTER. MASTER pode ter `tenantId: null`; demais perfis exigem tenant válido. MASTER com tenant preserva módulos e flags em `/me` (inclusive em `scope=admin`); apenas usuários sem tenant recebem listas vazias.
- Login, ativação, MFA e logout aceitam `scope`: a área define o cookie, sem inferir apenas pelo papel.
- Em mudanças de sessão, teste sempre: F5 sem Bearer, cookie vencido/adulterado, usuário inativo, MFA, coexistência de sessões tenant/admin e logout sem apagar o cookie da outra área.

## Recuperação de senha e e-mails de autenticação

- Recuperação usa `POST /auth/password/forgot` e `POST /auth/password/reset` com propósito `recuperacao_senha` separado de ativação e MFA.
- Guarde apenas hash do código, limite tentativas e reenvios, consuma o código junto da troca de senha na mesma transação e responda genericamente para e-mail desconhecido. Redefinir senha não emite sessão nem desativa MFA.
- Criação de senha, recuperação e MFA usam o template compartilhado `src/core/email/verification-template.js` (cabeçalho escuro, laranja do produto, superfície branca, código em destaque, texto em português).
- Preserve os prazos das constantes de autenticação e finalidades separadas. Envie HTML responsivo com tabelas/estilos inline + alternativa `text`, sem imagens remotas nem HTML cru fornecido pelo usuário. Escape dados dinâmicos e nunca inclua senha, credenciais SMTP ou tokens de sessão no corpo.
- Feche transportes de e-mail após sucesso ou falha. Testes usam SMTP simulado; nunca envie e-mails reais.

## Tempo real (Socket.IO) e Redis

- PostgreSQL é a fonte de verdade; Redis distribui eventos e pode ser compartilhado com filas/cache.
- Publique eventos Socket.IO **somente após commit**. Salas e audiência são isoladas por tenant e acesso ao recurso. Não exponha tokens em URLs nem dados completos em eventos que transportam apenas metadados de invalidação.
- Falha ao publicar depois do commit não deve causar repetição de uma mutação já gravada; reconexão exige reconsulta autorizada.
- Em desenvolvimento, se o Redis estiver indisponível no bootstrap, Socket.IO cai para transporte local em memória (não distribui entre instâncias). Em produção, Redis é obrigatório.
- Consulte [api-contracts.md](../../references/api-contracts.md) antes de alterar envelopes, cookies ou eventos consumidos pelo frontend.

## Arquivos-modelo (Golden Files)

- **Bootstrap e app HTTP**: [server.js](../../../src/api/server.js), [app.js](../../../src/api/app.js), [listen-options.js](../../../src/api/listen-options.js)
- **Sessão e login**: [auth.routes.js](../../../src/api/routes/auth.routes.js), [login.controller.js](../../../src/core/auth/login/controllers/login.controller.js), [login.service.js](../../../src/core/auth/login/services/login.service.js)
- **Recuperação de senha**: [password-recovery.service.js](../../../src/core/auth/login/services/password-recovery.service.js), [password-recovery.repository.js](../../../src/core/auth/login/repositories/password-recovery.repository.js)
- **E-mail e Socket.IO**: [verification-template.js](../../../src/core/email/verification-template.js), [socket-server.js](../../../src/core/realtime/socket-server.js)
