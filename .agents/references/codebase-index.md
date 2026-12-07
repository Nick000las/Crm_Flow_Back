# Índice de Código — Flow CRM Backend

> Gerado automaticamente a partir dos cabeçalhos `@file` de `src/` e `scripts/` (`pnpm index:agents`).
> Consulte ou pesquise neste arquivo antes de varrer o repositório para localizar arquivos exatos em 1 passo.

## API e Bootstrap (`src/api/`)

- `src/api/app.js` — Monta a instância Fastify da API: plugins, CORS, rate limit, rotas de plataforma, módulos e shutdown.
- `src/api/listen-options.js` — Aceita localhost tanto em IPv4 quanto em IPv6 no desenvolvimento local.
- `src/api/modules.js` — ÚNICO lugar do repositório onde módulos são listados. Adicionar um módulo novo = adicionar uma linha aqui. Ver MODULE_CONTRACT.md, seção 9.
- `src/api/routes/admin-armazenamento.routes.js` — Rotas administrativas MASTER para resumo e monitoramento do armazenamento privado de arquivos.
- `src/api/routes/admin-tenants.routes.js` — Rotas administrativas de tenant (Bloco 1.1.5) — não são produto de nenhum módulo, por isso moram em api/routes/ e não em modules/.
- `src/api/routes/anonimizacoes.routes.js` — Rotas HTTP para consulta de pendências de anonimização de titulares.
- `src/api/routes/auth.routes.js` — Centraliza o transporte HTTP de auth routes, na área de aplicação, preservando os contratos da API.
- `src/api/routes/health.routes.js` — Centraliza o transporte HTTP de health routes, na área de aplicação, preservando os contratos da API.
- `src/api/routes/notificacoes.routes.js` — Notificações in-app do usuário logado (sino do shell). Do core, não de um módulo: qualquer módulo gera (`#core/notificacoes`), e o usuário…
- `src/api/server.js` — Centraliza o transporte HTTP de server, na área de aplicação, preservando os contratos da API.

## Infraestrutura Compartilhada (`src/core/`)

- `src/core/anonimizacao/anonimizacao.js` — Orquestra a anonimização de titulares entre módulos registrados e registra pendências.
- `src/core/anonimizacao/anonimizacao.repository.js` — Repositório das pendências e auditoria de anonimização no núcleo.
- `src/core/anonimizacao/constants.js` — Anonimização do titular em todos os módulos (C4, docs/bot/contratos.md; migration 0055). Os prazos são decisão do dono (B8).
- `src/core/anonimizacao/regras.js` — Regras puras das pendências de anonimização (C4): sem banco, para testar sem mock.
- `src/core/armazenamento/armazenamento.js` — Serviço compartilhado de armazenamento privado de arquivos (upload, URL assinada, exclusão e resumo).
- `src/core/armazenamento/armazenamento.repository.js` — Repositório de metadados de arquivos privados por tenant.
- `src/core/armazenamento/constants.js` — Constantes do armazenamento privado de arquivos (C5, docs/bot/contratos.md). Os valores fechados espelham os CHECKs da migration 0054:…
- `src/core/armazenamento/provedores/s3.js` — Provedor S3/R2 para armazenamento privado de arquivos com URLs assinadas.
- `src/core/armazenamento/tipos.js` — Validação de tipos MIME, extensões e magic bytes aceitos no armazenamento privado.
- `src/core/auth/constants.js` — Sessões de tenant e admin persistidas em cookies httpOnly distintos. O cookie vive o mesmo tanto que o refresh token que carrega.
- `src/core/auth/jwt.js` — Implementa a integração de jwt, na área de autenticação, mantendo seus recursos e contratos compartilhados.
- `src/core/auth/login/controllers/login.controller.js` — Entrega os tokens de uma sessão recém-aberta. Refresh tokens vão somente em cookies httpOnly distintos por área. Tenant e MASTER sobrevivem…
- `src/core/auth/login/controllers/password-recovery.controller.js` — Adapta requisições HTTP de password recovery, na área de autenticação, para os serviços e formata suas respostas.
- `src/core/auth/login/repositories/login.repository.js` — Escopado por `id` — não precisa de `proposito` no filtro.
- `src/core/auth/login/repositories/password-recovery.repository.js` — Persiste códigos de recuperação e senhas em transações de autenticação.
- `src/core/auth/login/schemas/login.schema.js` — Schemas Zod do fluxo de login/ativação.
- `src/core/auth/login/services/limite-tentativas.service.js` — Controle de limite de tentativas de login por IP e por par e-mail/IP.
- `src/core/auth/login/services/login.service.js` — Dados de conta pra tela de configurações — não é `getUserContext` (aquele monta o `TenantContext` que vai dentro do JWT); este devolve o qu…
- `src/core/auth/login/services/password-recovery-transaction.service.js` — Aplica cooldown e consumo único de códigos, com troca atômica da senha.
- `src/core/auth/login/services/password-recovery.service.js` — Executa os casos de uso de password recovery, na área de autenticação; coordena validação, regras e operações dos adapters.
- `src/core/auth/plugin.js` — Registra validadores separados para access e refresh tokens.
- `src/core/auth/rbac.js` — RBAC governa ação humana direta (Bloco 8.1) — diferente do Human-in-the-Loop (Bloco 6.2).
- `src/core/cache/cache.js` — Fecha a conexão (no `onClose` do app) e esquece o store — a próxima chamada escolhe de novo conforme `REDIS_URL` (usado também em teste).
- `src/core/cache/contador-janela.js` — Contador com janela fixa (ex.: falhas de login em 15 minutos), no mesmo molde de `cache.js`: - Com `REDIS_URL`: Redis (`INCR` + `PEXPI…
- `src/core/config/env.js` — Carrega e valida a configuração somente durante o bootstrap. Assim, importar services em testes não exige que toda a infraestrutura esteja…
- `src/core/crypto/cifra.js` — Cifra simétrica do core: AES-256-GCM com IV aleatório de 12 bytes. Serve para guardar no banco um segredo que precisa voltar ao texto…
- `src/core/db/tenantClient.js` — Gateway multi-tenant Prisma: expõe getTenantClient (role app_tenant com RLS), getAdminClient e shutdown dos pools.
- `src/core/email/layout.js` — Layout HTML compartilhado dos e-mails do Matiz, com a logo embutida como anexo inline.
- `src/core/email/smtp.js` — O conteúdo dinâmico só entra em texto simples; não há HTML fornecido por usuários.
- `src/core/email/verification-template.js` — HTML de e-mail usa tabelas e estilos inline, sem fontes ou imagens externas.
- `src/core/errors/app-error.js` — Define a classe AppError e fábricas padronizadas de erros públicos HTTP da aplicação.
- `src/core/errors/error-handler.js` — Implementa a integração de error handler, na área de aplicação, mantendo seus recursos e contratos compartilhados.
- `src/core/eventos/constants.js` — Consumo de eventos com cursor por consumidor (C1, docs/bot/contratos.md).
- `src/core/eventos/eventos.js` — Serviço de consumo de eventos com cursor por consumidor, retry e limpeza.
- `src/core/eventos/eventos.repository.js` — REPOSITORY: consumidores, cursores e falhos (migration 0050). O consumo é job sem usuário e cruza tenants, como o despacho antigo do o…
- `src/core/eventos/regras.js` — Regras puras de cursor, lote, filtragem e backoff do consumo de eventos.
- `src/core/notificacoes/notificacoes.js` — Notificação in-app (sino do shell) — do core, pra servir qualquer módulo (decisão D5, docs/produto/plataforma.md).
- `src/core/notificacoes/notificacoes.repository.js` — Marcar de novo não muda a data da primeira leitura.
- `src/core/quadros/registro.js` — Regras que olham todos os módulos juntos, conferidas ao subir: tipo repetido deixaria um provedor inalcançável, e quadro sem provedor da su…
- `src/core/queue/connection.js` — Conexão Redis compartilhada pelas filas BullMQ (infra cross-cutting, mesmo critério de `#core/db/tenantClient.js` — não é exclusiva de um m…
- `src/core/realtime/socket-server.js` — Transporte compartilhado. A autorização e os eventos pertencem aos módulos.
- `src/core/registry/modules.js` — 400 com o campo `modulosContratados` se alguma chave não for de um módulo registrado — usado na criação do tenant e na troca de módulos.
- `src/core/tenant/feature-flags.js` — Mesmo 403 do `exigirFeature`, pra quando só uma parte da requisição depende da feature (ex.: um valor de filtro) — chamado no service.
- `src/core/tenant/management.js` — Gestão administrativa de tenants (listagem, status, módulos, flags e exclusão permanente pelo MASTER).
- `src/core/tenant/module-access.js` — PreHandler: exige `req.tenantContext` (registrar depois de `authenticateHook`) e o módulo ativo pro tenant do token.
- `src/core/tenant/provisioning.js` — Cria tenant + usuário admin inicial + vínculo de módulos, em uma única transação atômica (Bloco 1.1.5).
- `src/core/tenant/reconcile.js` — Roda `Module.aoLigarFeatures(tenantId, chaves)` de cada módulo dono das flags que **acabaram** de ligar no tenant.
- `src/core/tenant/usuario-bot.js` — Usuário técnico do Assistente (C2, docs/bot/contratos.md): um por tenant, com papel `BOT`, sem senha e sem login. Existe para dar auto…
- `src/core/types/module.js` — Valida em runtime o que o `interface Module` garantia em compile time. Chamado ao registrar cada módulo (`#api/server.js`), de modo que um…

## Utilitários Puros (`src/shared/`)

- `src/shared/constants/index.js` — Documentos brasileiros. CNPJ inclui o alfanumérico (IN RFB 2.229/2024): 12 posições [0-9A-Z] + 2 dígitos verificadores, cada caractere vale…
- `src/shared/formatters/index.js` — `01310100` → `01310-100`. @param {string} cep.
- `src/shared/http/error-codes.js` — Códigos públicos e estáveis do contrato HTTP. Mensagens podem evoluir; integrações e interfaces devem tomar decisões apenas com base nestes…
- `src/shared/http/response.js` — Único serializador de erros HTTP da aplicação.
- `src/shared/text/slugify.js` — Gera um slug estável a partir de texto livre — usado hoje pra derivar `chave` de campo personalizado a partir do `label` (plano de campos c…
- `src/shared/validators/index.js` — Nome IANA canônico de um fuso (`america/sao_paulo` → `America/Sao_Paulo`), ou `null` se o `Intl` do Node não o reconhece. Valida pelo própr…

## Workers Assíncronos (`src/workers/`)

- `src/workers/atendimento.worker.js` — Worker BullMQ do módulo de atendimento (entrada, mídia, envio, transcrição e retenção).
- `src/workers/crm.worker.js` — Job agendado da fila de manutenção → o que roda e como sai no log.
- `src/workers/kanban.worker.js` — Entrypoint do worker do Kanban: processo separado do HTTP (`pnpm worker:kanban`), mesmo papel de um controller. Consome a fila `kanban-manu…

## Módulo CRM (`src/modules/nucleo/crm/`)

### controllers

- `src/modules/nucleo/crm/controllers/assistente.controller.js` — Controller HTTP para configuração de ações permitidas ao Assistente (BOT) no CRM.
- `src/modules/nucleo/crm/controllers/atividades.controller.js` — CONTROLLER: atividades e histórico do lead (M6).
- `src/modules/nucleo/crm/controllers/catalogo.controller.js` — CONTROLLER: Configurações → catálogo de produtos e serviços (CAT-01). HTTP fino. Atrás da flag `crm.catalogo`. Leitura para qualquer papel;…
- `src/modules/nucleo/crm/controllers/cnpj.controller.js` — CONTROLLER: enriquecimento por CNPJ (M11b).
- `src/modules/nucleo/crm/controllers/configuracoes.controller.js` — CONTROLLER: área Configurações → Campos (M2). HTTP fino. Sem feature flag: é a única tela de configuração de campos (a antiga foi removida)…
- `src/modules/nucleo/crm/controllers/destino-oportunidade.controller.js` — CONTROLLER: Configurações → Assistente → destino da oportunidade por ação do bot (S1-B07/S1-B08, CRM-03). HTTP fino. Só DONO/MASTER (papel…
- `src/modules/nucleo/crm/controllers/distribuicao.controller.js` — CONTROLLER: Configurações → distribuição automática (M12).
- `src/modules/nucleo/crm/controllers/duplicidade.controller.js` — CONTROLLER: Configurações → Duplicidade (M7).
- `src/modules/nucleo/crm/controllers/field-definitions.controller.js` — CONTROLLER: HTTP fino. NUNCA importa nada de `adapters/`.
- `src/modules/nucleo/crm/controllers/filter-views.controller.js` — CONTROLLER: HTTP fino. NUNCA importa nada de `adapters/`.
- `src/modules/nucleo/crm/controllers/forecast.controller.js` — CONTROLLER: forecast (FC2). HTTP fino, atrás da flag `crm.forecast` e aberto a todo papel: o que cada um vê sai das permissões de campo e d…
- `src/modules/nucleo/crm/controllers/formulario-publico.controller.js` — Rotas sem login da página do formulário (FM3), sob `/public` (`Module.registerPublicRoutes`). O app já põe o limite por IP e os cabeçalhos…
- `src/modules/nucleo/crm/controllers/formularios.controller.js` — CONTROLLER: Configurações → Formulários (FM1).
- `src/modules/nucleo/crm/controllers/import-export.controller.js` — CONTROLLER: HTTP fino. NUNCA importa nada de `adapters/`. Upload multipart só existe nestas rotas — o plugin é registrado aqui, no escopo d…
- `src/modules/nucleo/crm/controllers/inatividade.controller.js` — CONTROLLER: Configurações → inatividade (M9), os dias até o lead esfriar por status. HTTP fino. Atrás da flag `crm.inatividade`. Leitura pr…
- `src/modules/nucleo/crm/controllers/layout.controller.js` — CONTROLLER: layout do lead (M4).
- `src/modules/nucleo/crm/controllers/leads.controller.js` — CONTROLLER: HTTP fino. NUNCA importa nada de `adapters/`. O papel do token vai pros services (`{ papel: role }`): com a flag `crm.permissoe…
- `src/modules/nucleo/crm/controllers/lgpd.controller.js` — CONTROLLER: base legal LGPD (M15).
- `src/modules/nucleo/crm/controllers/listas.controller.js` — CONTROLLER: Configurações → Listas (M3).
- `src/modules/nucleo/crm/controllers/oportunidades.controller.js` — CONTROLLER: aba Oportunidades da ficha (M2.5, F6). HTTP fino. O papel do token vai pro service: campo oculto não sai, e campo "só ver" no p…
- `src/modules/nucleo/crm/controllers/permissoes.controller.js` — CONTROLLER: Configurações → permissões por campo (M13).
- `src/modules/nucleo/crm/controllers/pipelines.controller.js` — CONTROLLER: Configurações → Pipelines (M2.5, F6). HTTP fino. Leitura liberada a qualquer papel do tenant, como em Listas: a aba Oportunidad…
- `src/modules/nucleo/crm/controllers/regras.controller.js` — CONTROLLER: Configurações → regras de campo (M8). HTTP fino. Atrás da flag `crm.regras`. Leitura pra qualquer papel (o formulário de lead u…
- `src/modules/nucleo/crm/controllers/score.controller.js` — CONTROLLER: Configurações → pontuação de leads (M14).
- `src/modules/nucleo/crm/controllers/usuarios.controller.js` — CONTROLLER: HTTP fino. NUNCA importa nada de `adapters/`. Liberado pra todos os papéis: o OPERADOR também atribui responsável.
- `src/modules/nucleo/crm/controllers/visibilidade.hook.js` — Visibilidade por pipeline (D4) num ponto só: pessoa ou oportunidade oculta dá 404 em toda rota por id, como se não existisse. Id mal formad…

### services

- `src/modules/nucleo/crm/services/acoes.service.js` — Serviço de leitura e atualização das ações liberáveis do Assistente no CRM.
- `src/modules/nucleo/crm/services/api-publica.service.js` — Casos de uso da API pública interna do CRM (identificação, oportunidade, tags e links).
- `src/modules/nucleo/crm/services/arquivo.service.js` — SERVICE: arquivo e lixeira do lead (M5, `docs/produto/crm-historico-arquivo-e-lgpd.md`).
- `src/modules/nucleo/crm/services/assistente.service.js` — Reconciliação e ativação do usuário técnico BOT e permissões do Assistente no CRM.
- `src/modules/nucleo/crm/services/atividades.service.js` — SERVICE: atividades do lead (M6) — ligação, reunião, tarefa...
- `src/modules/nucleo/crm/services/campos-pelo-bot.service.js` — S1-B06 (CRM-02): separa, campo a campo, o que o Assistente pode gravar do que fica para o atendente, e traduz o erro da gravação em recusa…
- `src/modules/nucleo/crm/services/campos-reconcile.service.js` — Todos os passos de campos em sequência — usado pelo resolver quando encontra um tenant ainda sem os campos do sistema.
- `src/modules/nucleo/crm/services/catalogo.service.js` — SERVICE: catálogo de produtos e serviços (CAT-01, docs/produto/crm-catalogo.md). A flag `crm.catalogo` e o papel são conferidos no controll…
- `src/modules/nucleo/crm/services/cnpj-enriquecimento.service.js` — SERVICE: job do enriquecimento automático por CNPJ (M11b), rodado pelo worker (`src/workers/crm.worker.js`, fila `crm-cnpj`, com rate limit…
- `src/modules/nucleo/crm/services/cnpj.service.js` — SERVICE: enriquecimento por CNPJ (M11b, docs/produto/crm-qualidade-e-produtividade.md).
- `src/modules/nucleo/crm/services/configuracoes-campos.service.js` — SERVICE: área Configurações → Campos (docs/produto/crm-pessoas-e-campos.md, M2), sobre `crm_field`. Toda regra de capacidade (`canHide`/`ca…
- `src/modules/nucleo/crm/services/destino-oportunidade.service.js` — SERVICE: o destino (pipeline e etapa) da oportunidade que o Assistente cria, por ação do bot (S1-B07, CRM-03; C3 v2). Configuração da gestã…
- `src/modules/nucleo/crm/services/distribuicao-motor.service.js` — SERVICE (puro): o motor da distribuição automática (M12).
- `src/modules/nucleo/crm/services/distribuicao.service.js` — SERVICE: distribuição automática de leads (M12).
- `src/modules/nucleo/crm/services/duplicidade.service.js` — SERVICE: duplicidade de leads (M7).
- `src/modules/nucleo/crm/services/eventos-fonte.service.js` — Fonte de eventos do CRM para o sistema de consumo por cursor do núcleo.
- `src/modules/nucleo/crm/services/export.service.js` — SERVICE: export síncrono — gera o .xlsx no próprio request e o controller devolve o binário (decisão: sem storage de arquivo). O limite de…
- `src/modules/nucleo/crm/services/field-definitions.service.js` — SERVICE: lógica de negócio pura. Nunca importa Fastify.
- `src/modules/nucleo/crm/services/field-schema.service.js` — Regras do tenant, semeando antes as do sistema que faltarem (ex.: Perdido exige Motivo). Regra do sistema não pode ser excluída, só desliga…
- `src/modules/nucleo/crm/services/filter-views.service.js` — SERVICE: views de filtro salvas (docs/produto/crm-busca-e-dados-em-massa.md). Aplicar uma view é o frontend reenviar `filtros` pra POST /cr…
- `src/modules/nucleo/crm/services/forecast-assertividade.service.js` — SERVICE: a assertividade do forecast (FC3).
- `src/modules/nucleo/crm/services/forecast-flag.service.js` — `Module.aoLigarFeatures` do CRM: o que uma flag precisa no tenant quando é ligada. Hoje só `crm.forecast`, que liga Data prevista e Probabi…
- `src/modules/nucleo/crm/services/forecast-snapshot.service.js` — SERVICE: o snapshot semanal do forecast (FC3).
- `src/modules/nucleo/crm/services/forecast.service.js` — SERVICE: o forecast (FC2). Realizado (ganhas do mês), ponderado e melhor caso (abertas previstas para o mês, de hoje em diante) e os blocos…
- `src/modules/nucleo/crm/services/formulario-alertas.service.js` — SERVICE: alertas do formulário (FM5).
- `src/modules/nucleo/crm/services/formulario-links.service.js` — SERVICE: link pessoal de formulário (FM2).
- `src/modules/nucleo/crm/services/formulario-publico.service.js` — SERVICE: página pública do formulário (FM3), sem login.
- `src/modules/nucleo/crm/services/formulario-respostas.service.js` — SERVICE: resposta do formulário (FM4).
- `src/modules/nucleo/crm/services/formulario-visibilidade.service.js` — Quem vê o quê de um formulário respondido (FM4 e FM5), a mesma regra para "Ver respostas" e para os alertas: - gestão vê tudo; - campo do C…
- `src/modules/nucleo/crm/services/formularios.service.js` — SERVICE: formulários (FM1, docs/produto/crm-formularios.md).
- `src/modules/nucleo/crm/services/historico.service.js` — SERVICE: histórico do lead (M6).
- `src/modules/nucleo/crm/services/import.service.js` — SERVICE: importação de leads por planilha (docs/produto/crm-busca-e-dados-em-massa.md).
- `src/modules/nucleo/crm/services/inatividade.service.js` — SERVICE: lead esfriando (M9) — a configuração dos dias por status e o resumo diário no sino. O cálculo em si é a expressão SQL de `crm-inat…
- `src/modules/nucleo/crm/services/layout.service.js` — SERVICE: layout do lead (docs/produto/crm-pessoas-e-campos.md, M4).
- `src/modules/nucleo/crm/services/lead-filter.service.js` — SERVICE: traduz o filtro de POST /crm/leads/search em fragmentos SQL parametrizados (docs/produto/crm-busca-e-dados-em-massa.md).
- `src/modules/nucleo/crm/services/leads-bulk.service.js` — SERVICE: edição em massa (M10, `PATCH /crm/leads/bulk`).
- `src/modules/nucleo/crm/services/leads.service.js` — SERVICE: lógica de negócio pura. Nunca importa Fastify.
- `src/modules/nucleo/crm/services/lgpd.service.js` — SERVICE: base legal LGPD (M15).
- `src/modules/nucleo/crm/services/listas-reconcile.service.js` — Reconciliação das listas (docs/produto/crm-pessoas-e-campos.md, M3): garante que o tenant tem as listas semeadas e que toda tag já usada nu…
- `src/modules/nucleo/crm/services/listas.service.js` — SERVICE: listas configuráveis (docs/produto/crm-pessoas-e-campos.md, M3) — Status, Origem, Motivo de perda, Tipo de atividade e Tag.
- `src/modules/nucleo/crm/services/mesclagem.service.js` — SERVICE: mesclagem de dois leads (M7).
- `src/modules/nucleo/crm/services/notificacoes-pipeline.service.js` — Notificações in-app (sino) para eventos dos pipelines comercial e de atendimento.
- `src/modules/nucleo/crm/services/oportunidade-transicao.service.js` — SERVICE (puro): o que muda quando uma oportunidade troca de status. Ganhar, perder e reabrir são o mesmo caminho: quem define é a categoria…
- `src/modules/nucleo/crm/services/oportunidades.service.js` — SERVICE: a única porta para mudar uma oportunidade (M2.5, F3).
- `src/modules/nucleo/crm/services/permissoes.service.js` — SERVICE: permissão por campo (M13).
- `src/modules/nucleo/crm/services/pessoa-entidade.service.js` — SERVICE: a pessoa como entidade que outro módulo referencia sem copiar dado (contrato `ProvedorDeEntidade`, M6).
- `src/modules/nucleo/crm/services/pipelines.service.js` — SERVICE: pipelines comerciais (M2.5). Todo tenant nasce com Vendas (padrão) e Atendimento. O dono pode renomear ou desativar, e o reconcile…
- `src/modules/nucleo/crm/services/planilha.service.js` — SERVICE: leitura/escrita de .xlsx, sem regra de negócio de lead — só converte planilha ↔ linhas. Recebe/devolve `Buffer`, não conhece HTTP.
- `src/modules/nucleo/crm/services/primeiro-nome.service.js` — SERVICE: primeiro nome (M10, docs/produto/crm-pessoas-e-campos.md) — campo do sistema derivado do Nome e editável, pra personalizar mensage…
- `src/modules/nucleo/crm/services/quadro-comercial.service.js` — SERVICE: o contrato de quadro do M2, com o CRM como dono.
- `src/modules/nucleo/crm/services/quadro-eventos.service.js` — SERVICE: o outbox `crm_event` como fonte única do tempo real (M5).
- `src/modules/nucleo/crm/services/reconcile.service.js` — Regras do sistema (M8, ex.: Perdido exige Motivo) — depois dos campos, que elas referenciam. Idempotente pelo `system_key`.
- `src/modules/nucleo/crm/services/regras-campos.service.js` — SERVICE (puro): regras de obrigatoriedade por status e condicionais (M8).
- `src/modules/nucleo/crm/services/regras-lead.service.js` — SERVICE: base comum das regras (M8) entre lead e oportunidade. Fica fora de `leads.service.js` para o service de oportunidade usar sem depe…
- `src/modules/nucleo/crm/services/regras.service.js` — SERVICE: Configurações → regras de campo (M8).
- `src/modules/nucleo/crm/services/rodizio.service.js` — Escolhe o próximo responsável do rodízio, preservando o lock até atualizar o ponteiro.
- `src/modules/nucleo/crm/services/score.service.js` — SERVICE: pontuação de leads (M14).
- `src/modules/nucleo/crm/services/tipos-campo.service.js` — Regras por tipo de campo (docs/produto/crm-pessoas-e-campos.md, M2) — funções puras, uma fonte só pro formulário/PUT (`leads.service.js`),…
- `src/modules/nucleo/crm/services/token-formulario.service.js` — A chave do ambiente, lida a cada uso: trocar o `.env` e reiniciar basta.
- `src/modules/nucleo/crm/services/usuarios.service.js` — SERVICE: usuários do tenant como o CRM os enxerga — só quem pode ser responsável por um lead (ativo, deste tenant).
- `src/modules/nucleo/crm/services/visibilidade-pipeline.service.js` — SERVICE: visibilidade por pipeline (D4).

### adapters

- `src/modules/nucleo/crm/adapters/cnpj-brasilapi.provider.js` — ADAPTER: provedor de dados de CNPJ — BrasilAPI (gratuito, sem chave).
- `src/modules/nucleo/crm/adapters/cnpj-queue.adapter.js` — ADAPTER: produtor da fila de enriquecimento por CNPJ (M11b). O consumidor é `src/workers/crm.worker.js`, com rate limit por provedor. Como…
- `src/modules/nucleo/crm/adapters/crm-acao-permissoes.repository.js` — ADAPTER: `crm_acao_permissao` (C2; tabela da 0052). O que o dono liberou (ou desligou) por ação para um papel — hoje só o BOT. Sem lin…
- `src/modules/nucleo/crm/adapters/crm-activities.repository.js` — ADAPTER: `crm_activity` (M6). Toda operação exige o lead fora da lixeira (lead na lixeira = não existe, M5): sem linha, o service responde…
- `src/modules/nucleo/crm/adapters/crm-api-publica.repository.js` — ADAPTER: as leituras próprias da API pública do CRM (C3). Toda escrita passa pelos services de sempre; aqui só se acha a pessoa e a si…
- `src/modules/nucleo/crm/adapters/crm-catalogo.repository.js` — ADAPTER: `modulo_crm.catalogo_item` (migration 0090). Toda leitura e escrita passa por `getTenantClient` (RLS) e ainda filtra `tenant_id`.…
- `src/modules/nucleo/crm/adapters/crm-cnpj.repository.js` — ADAPTER: enriquecimento por CNPJ (M11b, migration 0025).
- `src/modules/nucleo/crm/adapters/crm-destino-oportunidade.repository.js` — ADAPTER: o destino da oportunidade do Assistente por ação (`crm_destino_oportunidade`, migration 0094), a oportunidade aberta da pessoa num…
- `src/modules/nucleo/crm/adapters/crm-distribuicao.repository.js` — ADAPTER: configuração da distribuição automática (M12, migration 0026): `crm_distribuicao_config`, `crm_assignment_rule` e os grupos de usu…
- `src/modules/nucleo/crm/adapters/crm-duplicates.repository.js` — ADAPTER: regras de duplicidade (`crm_duplicate_rule`) e busca de candidatos pelas colunas `dedup_*` de `leads` (migration 0020).
- `src/modules/nucleo/crm/adapters/crm-evento.read-model.js` — Linha de `modulo_crm.crm_event` → `EventoCRM` do contrato C1 (`#core/types/module.js`), com o `txid` e o `seq` que o core usa como pos…
- `src/modules/nucleo/crm/adapters/crm-field-permissions.repository.js` — ADAPTER: `crm_field_permission` (M13; tabela da 0012). Só as restrições são gravadas — campo sem linha pro papel = `edit`.
- `src/modules/nucleo/crm/adapters/crm-field-rules.repository.js` — ADAPTER: `crm_field_rule` (M8; tabela da 0012, completada na 0022).
- `src/modules/nucleo/crm/adapters/crm-fields.repository.js` — ADAPTER: registro único de campos (`modulo_crm.crm_field` + `crm_field_visibility`, migration 0012 — docs/produto/crm-pessoas-e-campos.md M…
- `src/modules/nucleo/crm/adapters/crm-forecast-snapshot.repository.js` — ADAPTER: o snapshot semanal do forecast (FC3, `crm_forecast_snapshot`). A tabela é imutável (trigger): aqui só se grava e se lê. Datas cheg…
- `src/modules/nucleo/crm/adapters/crm-forecast.repository.js` — ADAPTER: o forecast (FC2). Somas, ponderado e previsto saem do banco: o Node só monta a resposta.
- `src/modules/nucleo/crm/adapters/crm-form-alerts.repository.js` — ADAPTER: alertas de formulário (`crm_form_alert` e `crm_form_alert_seen`, migration 0046). O alerta nasce na transação da resposta; "visto"…
- `src/modules/nucleo/crm/adapters/crm-form-ciclo.repository.js` — ADAPTER: formulários no ciclo de vida da pessoa (FM6). Tudo aqui recebe a transação de quem chama (arquivar, lixeira, mesclar, anonimizar),…
- `src/modules/nucleo/crm/adapters/crm-form-links.repository.js` — ADAPTER: links de formulário (`modulo_crm.crm_form_link`, migration 0044). Criar, revogar e o evento no outbox entram na mesma transação.
- `src/modules/nucleo/crm/adapters/crm-form-public.repository.js` — ADAPTER: leitura do link pela página pública (FM3), sem usuário logado.
- `src/modules/nucleo/crm/adapters/crm-form-submissions.repository.js` — ADAPTER: respostas de formulário (`modulo_crm.crm_form_submission`, migration 0045). Gravar a resposta, fechar o link, o evento do históric…
- `src/modules/nucleo/crm/adapters/crm-forms.repository.js` — ADAPTER: formulários e versões (`modulo_crm.crm_form` e `crm_form_version`, migration 0043). A versão publicada é imutável (trigger no banc…
- `src/modules/nucleo/crm/adapters/crm-inatividade.repository.js` — ADAPTER: lead esfriando (M9) — os dias por status (`crm_option.stale_days`) e a contagem do resumo diário. A regra do cálculo está em `crm-…
- `src/modules/nucleo/crm/adapters/crm-inatividade.sql.js` — Coluna `esfriando_desde` da leitura do lead. Sem `agora` (flag desligada), a expressão nem entra na query.
- `src/modules/nucleo/crm/adapters/crm-layout.repository.js` — ADAPTER: layout do lead (`crm_layout_config` e `crm_user_layout_override`, migration 0017 — docs/produto/crm-pessoas-e-campos.md M4). O for…
- `src/modules/nucleo/crm/adapters/crm-lead-ciclo.sql.js` — O dia (no fuso do tenant) de uma das datas do ciclo, pra comparar com `AAAA-MM-DD`. `won_at` é UTC sem fuso: vira instante e depois hora lo…
- `src/modules/nucleo/crm/adapters/crm-lead-events.repository.js` — ADAPTER: `crm_lead_event` (M6) — append-only (trigger no banco).
- `src/modules/nucleo/crm/adapters/crm-lead-read-model.js` — A pessoa aparece se tiver ao menos uma oportunidade visível, ou nenhuma (D4). Na lixeira, olha as que foram junto com ela.
- `src/modules/nucleo/crm/adapters/crm-lgpd.repository.js` — ADAPTER: base legal LGPD (M15, migration 0028) — a configuração do tenant e a anonimização do lead (pedido do titular).
- `src/modules/nucleo/crm/adapters/crm-oportunidades.repository.js` — ADAPTER: oportunidades (`modulo_crm.crm_deal`, migration 0037).
- `src/modules/nucleo/crm/adapters/crm-options.repository.js` — ADAPTER: listas configuráveis (`modulo_crm.crm_option`, migration 0016 — docs/produto/crm-pessoas-e-campos.md M3). Único lugar que lê ou gr…
- `src/modules/nucleo/crm/adapters/crm-outbox.repository.js` — ADAPTER: outbox `modulo_crm.crm_event` (migration 0037).
- `src/modules/nucleo/crm/adapters/crm-pessoa-entidade.repository.js` — ADAPTER: leitura do lead como entidade referenciada por outro módulo (M6). Mesclar não reescreve mesclagens antigas (A → B, depois B → C),…
- `src/modules/nucleo/crm/adapters/crm-pipelines.repository.js` — ADAPTER: pipelines comerciais (`modulo_crm.crm_pipeline`, migration 0036).
- `src/modules/nucleo/crm/adapters/crm-quadro.repository.js` — ADAPTER: o quadro comercial (M3).
- `src/modules/nucleo/crm/adapters/crm-rodizio.repository.js` — Lê, bloqueia e grava o ponteiro do rodízio no banco, sem escolher candidatos.
- `src/modules/nucleo/crm/adapters/crm-score.repository.js` — ADAPTER: pontuação de leads (M14, migration 0027) — regras, faixas, o progresso do recálculo e a gravação do `leads.lead_score`. A expressã…
- `src/modules/nucleo/crm/adapters/filter-views.repository.js` — ADAPTER: `modulo_crm.crm_filter_views` (migration 0010). Views são do usuário — toda query filtra `usuario_id` além de `tenant_id`.
- `src/modules/nucleo/crm/adapters/import-jobs.repository.js` — ADAPTER: `modulo_crm.import_jobs` (migration 0010).
- `src/modules/nucleo/crm/adapters/import-queue.adapter.js` — ADAPTER: produtor da fila de importação (BullMQ).
- `src/modules/nucleo/crm/adapters/leads.repository.js` — ADAPTER: único lugar deste módulo que chama getTenantClient.
- `src/modules/nucleo/crm/adapters/manutencao-queue.adapter.js` — ADAPTER: agenda os jobs de manutenção do CRM na fila (BullMQ) — a purga diária da lixeira (M5), o resumo de leads esfriando, de hora em hor…
- `src/modules/nucleo/crm/adapters/usuarios.repository.js` — ADAPTER: leitura de `usuarios` pro CRM — só pra validar o responsável de um lead. A FK `leads.usuario_responsavel_id → usuarios(id)` sozinh…

### schemas

- `src/modules/nucleo/crm/schemas/api-publica.schema.js` — Schemas Zod da API pública interna do CRM.
- `src/modules/nucleo/crm/schemas/assistente.schema.js` — Schemas Zod de configuração de permissões de ação do Assistente no CRM.
- `src/modules/nucleo/crm/schemas/atividades.schema.js` — Valida a estrutura de entrada de atividades, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/catalogo.schema.js` — Valida a estrutura de entrada do catálogo de produtos e serviços, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/cnpj.schema.js` — Valida a estrutura de entrada de cnpj, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/configuracoes.schema.js` — Valida a estrutura de entrada de configuracoes, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/destino-oportunidade.schema.js` — Schemas Zod da configuração do destino da oportunidade do Assistente (S1-B07/S1-B08).
- `src/modules/nucleo/crm/schemas/distribuicao.schema.js` — Valida a estrutura de entrada de distribuicao, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/duplicidade.schema.js` — Valida a estrutura de entrada de duplicidade, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/field-definitions.schema.js` — Valida a estrutura de entrada de field definitions, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/filter-views.schema.js` — Valida a estrutura de entrada de filter views, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/forecast.schema.js` — Valida a estrutura de entrada de forecast, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/formularios.schema.js` — Regra de alerta (FM5): quando a resposta do alvo casa, a pessoa ganha um alerta. O alvo é um item do próprio rascunho; pergunta nova precis…
- `src/modules/nucleo/crm/schemas/import-export.schema.js` — Campos de texto do multipart de POST /crm/import/validate. `mapeamento` chega como string JSON (multipart não tem objeto aninhado): `{ "Nom…
- `src/modules/nucleo/crm/schemas/inatividade.schema.js` — PUT /crm/configuracoes/inatividade — `{ status: { <key>: dias | null } }`.
- `src/modules/nucleo/crm/schemas/layout.schema.js` — Valida a estrutura de entrada de layout, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/leads-bulk.schema.js` — Valida a estrutura de entrada de leads bulk, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/leads-search.schema.js` — Filtro de leads sem paginação — mesmo formato salvo em `crm_filter_views.filtros` e aceito por POST /crm/export.
- `src/modules/nucleo/crm/schemas/leads.schema.js` — Na edição, `null` limpa o campo e omitir mantém o valor (ver `leads.repository.js#atualizarLead`) — por isso as Camadas 1/2 aceitam `null`…
- `src/modules/nucleo/crm/schemas/lgpd.schema.js` — Valida a estrutura de entrada de lgpd, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/listas.schema.js` — Valida a estrutura de entrada de listas, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/oportunidades.schema.js` — Valida a estrutura de entrada de oportunidades, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/permissoes.schema.js` — Valida a estrutura de entrada de permissoes, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/pipelines.schema.js` — Valida a estrutura de entrada de pipelines, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/quadro-comercial.schema.js` — Card com pessoa nova: o formulário de Novo lead, sem status (é a coluna).
- `src/modules/nucleo/crm/schemas/regras.schema.js` — Valida a estrutura de entrada de regras, na área de CRM, antes da execução dos casos de uso.
- `src/modules/nucleo/crm/schemas/score.schema.js` — Valida a estrutura de entrada de score, na área de CRM, antes da execução dos casos de uso.

### outros

- `src/modules/nucleo/crm/constants.js` — Constantes do módulo CRM, separadas por assunto — este arquivo só reexporta, pra todo `import ...
- `src/modules/nucleo/crm/constants/acesso.js` — Catálogo das feature flags do CRM (`docs/produto/plataforma.md`). Rollout gradual e kill switch, não cobrança — cada uma sai do código 1-2…
- `src/modules/nucleo/crm/constants/acoes.js` — Permissões por ação (C2, docs/bot/contratos.md). Os nomes são estáveis: a API pública do CRM (C3) e a tabela `crm_acao_permissao` (mig…
- `src/modules/nucleo/crm/constants/api-publica.js` — API pública do CRM para o atendimento (C3 e C7, docs/bot/contratos.md). Os textos e valores aqui são os do contrato: o atendimento dep…
- `src/modules/nucleo/crm/constants/arquivo.js` — Fila de manutenção do CRM (jobs agendados, não disparados por usuário). A purga roda uma vez por dia, de madrugada no horário de Brasília.
- `src/modules/nucleo/crm/constants/campos.js` — Edição em massa (M10, `PATCH /crm/leads/bulk`): o mesmo teto da página da busca — o front marca os leads dentro de uma página.
- `src/modules/nucleo/crm/constants/catalogo.js` — Limites do catálogo de produtos e serviços (CAT-01, migration 0090).
- `src/modules/nucleo/crm/constants/cnpj.js` — Configuração de tenant que nunca salvou: ligado, modo manual (só a lupa), sem sobrescrever. O mapeamento padrão é por `systemKey` — o servi…
- `src/modules/nucleo/crm/constants/destino-oportunidade.js` — Destino da oportunidade criada pelo Assistente e a regra de segunda venda (S1-B07, CRM-03; C3 v2 em docs/bot/contratos.md; migration 0094).…
- `src/modules/nucleo/crm/constants/distribuicao.js` — Tenant que nunca salvou: desligado (o criador vira o responsável, como antes).
- `src/modules/nucleo/crm/constants/duplicidade.js` — Ação do import pra linha duplicada (mesmos valores de `ESTRATEGIAS_DUPLICATA`).
- `src/modules/nucleo/crm/constants/forecast.js` — Casas da razão realizado / previsto.
- `src/modules/nucleo/crm/constants/formularios.js` — Página pública (FM3). O token é base64url de 32 bytes: 43 caracteres. Qualquer outra forma é recusada antes de ir ao banco.
- `src/modules/nucleo/crm/constants/historico.js` — `campo` das entradas do diff de personalizado (o `campoId` diz qual).
- `src/modules/nucleo/crm/constants/inatividade.js` — View do sistema (não fica no banco): o filtro fixo "Esfriando".
- `src/modules/nucleo/crm/constants/layout.js` — Layout de tenant que nunca configurou, por `systemKey` (o service troca pelo `id` do campo no tenant) ou referência fixa. Sem seções: tudo…
- `src/modules/nucleo/crm/constants/lgpd.js` — GUC que o trigger do histórico respeita (migration 0028).
- `src/modules/nucleo/crm/constants/listas.js` — Padrões sugeridos pela spec (docs/produto/crm-pessoas-e-campos.md) — só pra tenant sem nenhum lead quando a lista é semeada.
- `src/modules/nucleo/crm/constants/oportunidades.js` — Regra de quem assume o atendimento criado pela venda.
- `src/modules/nucleo/crm/constants/permissoes.js` — "Pelo menos um dos dois" na criação: um deles fica editável pra cada papel.
- `src/modules/nucleo/crm/constants/pipelines.js` — Lista inicial do pipeline Atendimento. O primeiro é onde o card nasce quando a venda é ganha (`auto_create_initial_status`). O dono edita e…
- `src/modules/nucleo/crm/constants/planilha.js` — Colunas que só o export conhece (M10): as referências fixas do layout que não são mapeáveis no import. Com elas, as colunas padrão (as da t…
- `src/modules/nucleo/crm/constants/regras.js` — Regras de obrigatoriedade por status e condicionais (M8, `docs/produto/crm-pessoas-e-campos.md`). O "sempre obrigatório" é o `obrigatorio`…
- `src/modules/nucleo/crm/constants/score.js` — Leads por UPDATE no recálculo em lote (cada lote grava o progresso).
- `src/modules/nucleo/crm/index.js` — Registra e expõe as integrações de CRM definidas nesta pasta, preservando o contrato público do módulo.
- `src/modules/nucleo/crm/public-api.js` — Fachada da API pública interna do CRM exposta a outros módulos via registro.
- `src/modules/nucleo/crm/types/index.js` — Status de um job de importação (`modulo_crm.import_jobs`, migration 0010), sem o `payload`.

## Módulo Kanban Universal (`src/modules/nucleo/kanban-universal/`)

### controllers

- `src/modules/nucleo/kanban-universal/controllers/board.controller.js` — Alias temporário para consumidores do nome anterior. Novas rotas de board devem ser implementadas em `boards.controller.js`.
- `src/modules/nucleo/kanban-universal/controllers/boards.controller.js` — CONTROLLER: HTTP fino. NUNCA importa nada de `adapters/`.
- `src/modules/nucleo/kanban-universal/controllers/kanban.controller.js` — Adapta requisições HTTP de kanban, na área de Kanban, para os serviços e formata suas respostas.
- `src/modules/nucleo/kanban-universal/controllers/quadros.controller.js` — CONTROLLER: quadros de entidade (M2), atrás de `kanban_universal.quadros_entidade`. Rotas próprias porque `quadroRef` é opaco (as de `/kanb…
- `src/modules/nucleo/kanban-universal/controllers/realtime.controller.js` — Leva as mudanças dos provedores a quem está com o quadro aberto. Só ids: a tela relê por `/cards/por-ids`, com as permissões de quem pede.…
- `src/modules/nucleo/kanban-universal/controllers/vinculos.controller.js` — Vínculo de card de projeto com um registro de outro módulo (M6). A aba "Projetos" chama `GET /kanban/vinculos` direto: o CRM não importa o…

### services

- `src/modules/nucleo/kanban-universal/services/board-members.service.js` — Autoriza participação e valida a seleção da equipe antes de persistir.
- `src/modules/nucleo/kanban-universal/services/board.service.js` — Resolução de conflito concorrente (last-write-wins + aviso via socket, Bloco 4.2) acontece na camada de evento/socket que consome este serv…
- `src/modules/nucleo/kanban-universal/services/boards.service.js` — Lista os boards visíveis no contexto do tenant autenticado. Com a flag `kanban_universal.quadros_entidade`, soma os quadros publicados pelo…
- `src/modules/nucleo/kanban-universal/services/flow-rules.js` — Regras puras: referências são sempre resolvidas no snapshot autorizado do quadro.
- `src/modules/nucleo/kanban-universal/services/kanban-notifications.service.js` — Monta e persiste notificações in-app (sino) para eventos relevantes dos quadros Kanban.
- `src/modules/nucleo/kanban-universal/services/kanban.service.js` — Executa os casos de uso de kanban, na área de Kanban; coordena validação, regras e operações dos adapters.
- `src/modules/nucleo/kanban-universal/services/legacy-cards.service.js` — Executa os casos de uso de legacy cards, na área de Kanban; coordena validação, regras e operações dos adapters.
- `src/modules/nucleo/kanban-universal/services/native-kanban-batch.service.js` — Valida versões e coordena ações atômicas sobre vários cards do mesmo quadro.
- `src/modules/nucleo/kanban-universal/services/native-kanban-boards.service.js` — Consulta e mantém quadros e sua equipe, validando o acesso automático do autor.
- `src/modules/nucleo/kanban-universal/services/native-kanban-card-details.service.js` — Aplica criação, cópia, edição, vínculo e acompanhamento de cards nativos.
- `src/modules/nucleo/kanban-universal/services/native-kanban-card-movement.service.js` — Valida movimentação, arquivamento e exclusão de cards, executando automações de etapa.
- `src/modules/nucleo/kanban-universal/services/native-kanban-card-reads.service.js` — Apresenta cards, histórico e arquivo a partir do snapshot autorizado do quadro.
- `src/modules/nucleo/kanban-universal/services/native-kanban-columns.service.js` — Aplica criação, edição, ordenação e exclusão de etapas dos quadros nativos.
- `src/modules/nucleo/kanban-universal/services/native-kanban-comments.service.js` — Valida autoria e conteúdo das operações de comentários dos cards.
- `src/modules/nucleo/kanban-universal/services/native-kanban-reports.service.js` — Calcula as métricas de fluxo usando snapshots e agregações históricas persistidas.
- `src/modules/nucleo/kanban-universal/services/native-kanban-rules.service.js` — Valida detalhes, equipe, automações e recorrência antes das operações de persistência nativas.
- `src/modules/nucleo/kanban-universal/services/native-kanban-state.service.js` — Erros de aplicação e apresentação dos registros do Kanban.
- `src/modules/nucleo/kanban-universal/services/native-kanban.service.js` — Coordena transação, snapshot, autorização e despacho dos casos de uso nativos do Kanban.
- `src/modules/nucleo/kanban-universal/services/notifications.service.js` — Executa os casos de uso de notifications, na área de Kanban; coordena validação, regras e operações dos adapters.
- `src/modules/nucleo/kanban-universal/services/quadro-entidade.service.js` — SERVICE: motor dos quadros de entidade (M2), cujo conteúdo vem do módulo dono dos dados.
- `src/modules/nucleo/kanban-universal/services/quadro-eventos.service.js` — SERVICE: mudanças dos provedores para quem está com um quadro de entidade aberto (M5). Quadro de entidade não tem membros: quem pode abrir…
- `src/modules/nucleo/kanban-universal/services/realtime.service.js` — Autoriza sessões e salas Socket.IO usando snapshots restritos ao tenant.
- `src/modules/nucleo/kanban-universal/services/recurrence.js` — Valida a estrutura de entrada de recurrence, na área de Kanban, antes da execução dos casos de uso.
- `src/modules/nucleo/kanban-universal/services/varredura-vinculos.service.js` — SERVICE: varredura diária dos vínculos de card (M6). O nome já some na leitura; este job tira a referência que sobrou: registro apagado ou…
- `src/modules/nucleo/kanban-universal/services/vinculo.service.js` — SERVICE: vínculo de card de projeto com um registro de outro módulo (M6). O Kanban guarda só tipo e id. Nome e link vêm do provedor a cada…

### adapters

- `src/modules/nucleo/kanban-universal/adapters/board-members.repository.js` — Leituras e gravações da equipe do quadro dentro da transação autorizada.
- `src/modules/nucleo/kanban-universal/adapters/boards.repository.js` — Lista apenas os quadros que o usuário autenticado pode acessar.
- `src/modules/nucleo/kanban-universal/adapters/kanban.repository.js` — Consultas e gravações dos quadros nativos: SQL parametrizado e abertura de transações com RLS.
- `src/modules/nucleo/kanban-universal/adapters/manutencao-queue.adapter.js` — ADAPTER: agenda a varredura diária de vínculos (M6). O consumidor é `src/workers/kanban.worker.js`, que chama isto ao subir: `upsertJobSche…
- `src/modules/nucleo/kanban-universal/adapters/notifications.repository.js` — Consulta e persiste dados de notifications, na área de Kanban; mantém SQL e detalhes de armazenamento nesta camada.
- `src/modules/nucleo/kanban-universal/adapters/realtime.repository.js` — Consulta usuários conectados, recursos de salas e destinatários no tenant.
- `src/modules/nucleo/kanban-universal/adapters/vinculos.repository.js` — ADAPTER: leitura e limpeza dos vínculos de card (M6).

### schemas

- `src/modules/nucleo/kanban-universal/schemas/card.schema.js` — Valida a estrutura de entrada de card, na área de Kanban, antes da execução dos casos de uso.
- `src/modules/nucleo/kanban-universal/schemas/flow.schema.js` — Valida a estrutura de entrada de flow, na área de Kanban, antes da execução dos casos de uso.
- `src/modules/nucleo/kanban-universal/schemas/quadro.schema.js` — Valida a estrutura de entrada de quadro, na área de Kanban, antes da execução dos casos de uso.
- `src/modules/nucleo/kanban-universal/schemas/realtime.schema.js` — Valida a estrutura de entrada de realtime, na área de Kanban, antes da execução dos casos de uso.
- `src/modules/nucleo/kanban-universal/schemas/vinculo.schema.js` — O tipo é validado pelo registro de provedores: desconhecido responde 404.

### outros

- `src/modules/nucleo/kanban-universal/constants.js` — Ações que não gravam: não pegam lock nem publicam evento.
- `src/modules/nucleo/kanban-universal/index.js` — Registra e expõe as integrações de Kanban definidas nesta pasta, preservando o contrato público do módulo.
- `src/modules/nucleo/kanban-universal/types/index.js` — Registra e expõe as integrações de Kanban definidas nesta pasta, preservando o contrato público do módulo.

## Módulos em Esqueleto (`src/modules/`)

- `src/modules/nucleo/agendamento/index.js` — STUB — mesma estrutura de crm/ e kanban-universal/. Implementar Bloco 1.6.2.
- `src/modules/nucleo/atendimento/__fixtures__/index.js` — Payloads do webhook do WhatsApp no formato oficial da Meta (`whatsapp_business_account`), com números e ids fictícios, para os testes.…
- `src/modules/nucleo/atendimento/adapters/anonimizacao.repository.js` — Repositório de anonimização de conversas e mensagens no módulo de atendimento.
- `src/modules/nucleo/atendimento/adapters/canais-cadastro.repository.js` — Repositório multi-tenant de cadastro de canais (`modulo_atendimento.canais`), omitindo o token cifrado nas leituras.
- `src/modules/nucleo/atendimento/adapters/canais.repository.js` — ADAPTER: leitura dos canais (`modulo_atendimento.canais`) pelo webhook, pelo job de mídia e pelo adaptador de canal (C9).
- `src/modules/nucleo/atendimento/adapters/canal-com-erro.repository.js` — ADAPTER: muda o canal para `erro` (só se ainda não estiver) e lista quem avisar além do DONO do tenant: os MASTER ativos da plataforma.
- `src/modules/nucleo/atendimento/adapters/conversas-da-pessoa.repository.js` — ADAPTER: as conversas não resolvidas de uma pessoa do CRM (S1-B11), para avisar o inbox.
- `src/modules/nucleo/atendimento/adapters/entrada.repository.js` — Repositório de persistência de conversas e mensagens de entrada do atendimento.
- `src/modules/nucleo/atendimento/adapters/filas.repository.js` — Adapter das filas BullMQ do módulo de atendimento.
- `src/modules/nucleo/atendimento/adapters/graph-api.provider.js` — Cliente HTTP da Graph API do WhatsApp Business para mídia e envio.
- `src/modules/nucleo/atendimento/adapters/ia-openai-compat.provider.js` — Provedor HTTP compatível com OpenAI para chamadas de LLM no atendimento.
- `src/modules/nucleo/atendimento/adapters/midia.repository.js` — Repositório de vínculo e estado de download de mídias no atendimento.
- `src/modules/nucleo/atendimento/adapters/retencao.repository.js` — Repositório de retenção e expiração de conversas e mídias do atendimento.
- `src/modules/nucleo/atendimento/adapters/transcricao.repository.js` — Repositório da transcrição de áudio: lê e grava `mensagens.transcricao`.
- `src/modules/nucleo/atendimento/adapters/uso-ia.repository.js` — Repositório de medição, limites e alertas de uso de IA por tenant.
- `src/modules/nucleo/atendimento/bot/adapters/rodadas.repository.js` — ADAPTER: rodadas do bot (`rodadas_bot`, migration 0077) e as leituras da conversa que o orquestrador (S1-C01) precisa: a mensagem recebida,…
- `src/modules/nucleo/atendimento/bot/constants.js` — Constantes do orquestrador da resposta do bot (S1-C01): fila, estados e decisões da rodada (espelham os CHECKs da migration 0077), motivos,…
- `src/modules/nucleo/atendimento/bot/decisao.js` — Funções puras do orquestrador (S1-C01): monta as mensagens que vão ao modelo (base do negócio, pessoa, catálogo e histórico) e valida a dec…
- `src/modules/nucleo/atendimento/bot/registro.js` — Rotas da pasta bot do atendimento (Sprint 1). Ligado por `atendimento/index.js`.
- `src/modules/nucleo/atendimento/bot/services/ganchos-do-bloco-d.service.js` — Pontos de chamada do orquestrador (S1-C01) para o Bloco D: transbordo (S1-D04) e rascunho do modo sombra (S1-D01). Hoje só registram no log…
- `src/modules/nucleo/atendimento/bot/services/orquestrador.service.js` — Orquestrador da resposta do bot (S1-C01): uma rodada por mensagem recebida. Monta o contexto (conversa, pessoa, base do C11), chama `gerarR…
- `src/modules/nucleo/atendimento/bot/services/pedido.service.js` — Pede a rodada do bot (S1-C01) para uma mensagem recebida já gravada: põe o job na fila `atendimento-bot`. Chamado pela entrada depois da gr…
- `src/modules/nucleo/atendimento/canais/adaptadores.js` — Registro dos adaptadores de canal por `canais.tipo` (C9): quem envia pede o adaptador aqui e não conhece o provedor.
- `src/modules/nucleo/atendimento/canais/arquivo-de-saida.js` — Leitura do arquivo do C5 que o adaptador de canal envia como mídia (bytes, MIME e tamanho), com os erros já no formato do C9.
- `src/modules/nucleo/atendimento/canais/canal-com-erro.js` — Canal desconectado (OPS-06): muda o canal para `erro` e avisa DONO e MASTER no sino, uma vez por ciclo.
- `src/modules/nucleo/atendimento/canais/constants.js` — Constantes do adaptador de canal (C9): códigos de erro, tipos de mensagem de saída e limites e códigos da Cloud API do WhatsApp oficial.
- `src/modules/nucleo/atendimento/canais/erro-do-canal.js` — Erro único dos adaptadores de canal (C9): lista fechada de códigos, cada um com a sua classe (`transitorio`, `definitivo`, `incerto`).
- `src/modules/nucleo/atendimento/canais/mensagem-de-saida.js` — Formato da mensagem de saída do C9 e a validação pura dela (sem rede nem banco), comum a todos os adaptadores de canal.
- `src/modules/nucleo/atendimento/canais/registro.js` — Rotas da pasta canais do atendimento (Sprint 1). Ligado por `atendimento/index.js`.
- `src/modules/nucleo/atendimento/canais/whatsapp.canal.js` — Adaptador de canal do WhatsApp oficial (Cloud API da Meta, C9): capacidades, limites, validação, envio, "lida" e "digitando", com os erros…
- `src/modules/nucleo/atendimento/configuracao/adapters/bot.repository.js` — ADAPTER: chaves do bot (`config_bot` e `config_bot_canal`, migration 0092) e leitura dos canais para a tela.
- `src/modules/nucleo/atendimento/configuracao/adapters/instrucoes.repository.js` — ADAPTER: instruções do bot (`config_bot.instrucoes`, migration 0102). Lê e grava pelo tenant (RLS).
- `src/modules/nucleo/atendimento/configuracao/adapters/persona.repository.js` — ADAPTER: tom e nome do assistente (`modulo_atendimento.persona`, migration 0098).
- `src/modules/nucleo/atendimento/configuracao/constants.js` — Constantes da configuração do atendimento: horário (S1-G05) e tom e nome do assistente (S1-G04).
- `src/modules/nucleo/atendimento/configuracao/controllers/bot.controller.js` — Controller HTTP da chave do bot (CFG-02): ligar e desligar, geral e por canal.
- `src/modules/nucleo/atendimento/configuracao/controllers/horario.controller.js` — Controller HTTP do horário de atendimento e dos feriados (S1-G05).
- `src/modules/nucleo/atendimento/configuracao/controllers/instrucoes.controller.js` — Controller HTTP das instruções do bot (CFG-04): leitura e gravação do texto do dono.
- `src/modules/nucleo/atendimento/configuracao/controllers/persona.controller.js` — Controller HTTP do tom e do nome do assistente (S1-G04, RESP-01/02).
- `src/modules/nucleo/atendimento/configuracao/horario.validacao.js` — Regras do horário semanal e dos feriados na gravação (S1-G05): 400 com o campo.
- `src/modules/nucleo/atendimento/configuracao/registro.js` — Registro das rotas de configuração do atendimento, chamado pelo `index.js` do módulo.
- `src/modules/nucleo/atendimento/configuracao/schemas/bot.schema.js` — Schemas Zod da chave do bot (CFG-02): corpo de ligar e desligar e id do canal na rota.
- `src/modules/nucleo/atendimento/configuracao/schemas/horario.schema.js` — Schemas Zod das rotas do horário e dos feriados (S1-G05). Só o formato: as regras (`HH:MM`, sobreposição, limites, data real) são do `horar…
- `src/modules/nucleo/atendimento/configuracao/schemas/instrucoes.schema.js` — Schema Zod do corpo de gravação das instruções (CFG-04). Limite e HTML são do service (`limites.validacao.js`, 400 com o campo); aqui só o…
- `src/modules/nucleo/atendimento/configuracao/schemas/persona.schema.js` — Schema Zod da persona (S1-G04): corpo de gravação do nome e do tom. Os limites do nome são do service (400 com o campo), aqui só o formato.
- `src/modules/nucleo/atendimento/configuracao/services/bot.service.js` — Regra da chave do bot (CFG-02): ligado geral e por canal, lido do banco a cada chamada.
- `src/modules/nucleo/atendimento/configuracao/services/horario.service.js` — Regra da edição do horário de atendimento e dos feriados (S1-G05): valida, grava e invalida o cache do contexto (C11) depois do commit.
- `src/modules/nucleo/atendimento/configuracao/services/instrucoes.service.js` — Regra das instruções do bot (CFG-04): valida, grava e invalida o cache do contexto C11.
- `src/modules/nucleo/atendimento/configuracao/services/persona.service.js` — Regra do tom e do nome do assistente (S1-G04, RESP-01/02): valida, grava e invalida o cache do contexto.
- `src/modules/nucleo/atendimento/conhecimento/adapters/conhecimento.repository.js` — Leitura da base de conhecimento do bot (FAQ, dados fixos e empresa) para o contexto C11.
- `src/modules/nucleo/atendimento/conhecimento/adapters/edicao.repository.js` — ADAPTER: edição da FAQ e dos dados fixos (`modulo_atendimento.faq` e `dados_fixos`, migration 0091).
- `src/modules/nucleo/atendimento/conhecimento/adapters/horario.repository.js` — ADAPTER: horário semanal e feriados do atendimento (`horario_atendimento` e `feriados`, migration 0099).
- `src/modules/nucleo/atendimento/conhecimento/constants.js` — Limites do contexto do negócio (C11) e números fixos do horário de atendimento.
- `src/modules/nucleo/atendimento/conhecimento/contexto.publico.js` — Única porta da pasta `conhecimento/` para o orquestrador, o simulador e as telas de edição.
- `src/modules/nucleo/atendimento/conhecimento/contexto.service.js` — Monta o contexto do negócio (C11) numa leitura só, com cache de 300 s e invalidação.
- `src/modules/nucleo/atendimento/conhecimento/controllers/edicao.controller.js` — Controller HTTP da edição da base de conhecimento (BC-01, BC-11): FAQ e dados fixos.
- `src/modules/nucleo/atendimento/conhecimento/disponibilidade.js` — Porta do S1-G05 para o orquestrador: há humano agora, no horário da empresa?
- `src/modules/nucleo/atendimento/conhecimento/feriados.js` — Função pura do S1-G05: expande os feriados cadastrados (fixos e de repetição anual) em datas concretas para a janela do contexto do bot (C1…
- `src/modules/nucleo/atendimento/conhecimento/horario.js` — Função pura do S1-G05: há humano no horário de atendimento, no fuso da empresa?
- `src/modules/nucleo/atendimento/conhecimento/limites.validacao.js` — Limites do contexto do negócio (C11) e validação na gravação: 400 com o campo.
- `src/modules/nucleo/atendimento/conhecimento/registro.js` — Rotas da pasta conhecimento do atendimento (Sprint 1). Ligado por `atendimento/index.js`.
- `src/modules/nucleo/atendimento/conhecimento/schemas/edicao.schema.js` — Schemas Zod das rotas de edição da FAQ e dos dados fixos. Os limites de tamanho e de quantidade são do `limites.validacao.js` (400 com o ca…
- `src/modules/nucleo/atendimento/conhecimento/services/edicao.service.js` — Regra da edição da FAQ e dos dados fixos: valida os limites, grava e invalida o cache do contexto.
- `src/modules/nucleo/atendimento/constants.js` — Constantes de domínio, flags, canais, filas e limites do módulo de atendimento.
- `src/modules/nucleo/atendimento/controllers/canais.controller.js` — Controller HTTP para cadastro e gestão de canais de atendimento.
- `src/modules/nucleo/atendimento/controllers/uso-ia.controller.js` — Controller HTTP para consulta e configuração de uso e limites de IA.
- `src/modules/nucleo/atendimento/controllers/webhook.controller.js` — Controller HTTP para verificação e recebimento de webhooks do WhatsApp.
- `src/modules/nucleo/atendimento/envio/adapters/envio.repository.js` — ADAPTER: persistência do envio de mensagens (S1-A02): conversa e arquivo de quem envia, gravação prévia da mensagem de saída, posse atômica…
- `src/modules/nucleo/atendimento/envio/adapters/limite-de-taxa.repository.js` — ADAPTER: limite de envio por número no Redis (S1-A03, OPS-01): janela fixa por canal e a pausa que a Meta pede (429 com Retry-After).
- `src/modules/nucleo/atendimento/envio/constants.js` — Constantes do envio de mensagens (S1-A02): estados do envio, tipo `interativo`, quem envia pela rota do inbox e as mensagens de erro do ser…
- `src/modules/nucleo/atendimento/envio/controllers/envio.controller.js` — Controller HTTP do envio pelo inbox (S1-A02): a pessoa logada manda texto, botões, lista ou mídia numa conversa que ela vê.
- `src/modules/nucleo/atendimento/envio/controllers/leitura.controller.js` — Controller HTTP da leitura pelo inbox (S1-A06): a pessoa logada abre a conversa e a última mensagem recebida vira "lida" no WhatsApp do cli…
- `src/modules/nucleo/atendimento/envio/controllers/upload.controller.js` — Controller HTTP do upload de mídia do atendente (INB-09): lê o multipart e delega ao serviço, que valida e grava pelo C5.
- `src/modules/nucleo/atendimento/envio/janela.js` — Janela de serviço de 24 h da Meta (S1-A08, INB-11): funções puras. Texto livre (texto, botões, lista, mídia) só vai dentro dela; template (…
- `src/modules/nucleo/atendimento/envio/mensagem.js` — Funções puras do envio (S1-A02): a mensagem de saída do C9 vira a linha de `mensagens` (tipo, texto legível, arquivo e a cópia fiel guardad…
- `src/modules/nucleo/atendimento/envio/motivo-do-erro.js` — Motivo do erro de entrega em português (S1-A05, OPS-07): função pura, sem banco nem rede.
- `src/modules/nucleo/atendimento/envio/registro.js` — Registro das rotas de envio do atendimento (S1-A02), chamado pelo `index.js` do módulo.
- `src/modules/nucleo/atendimento/envio/schemas/envio.schema.js` — Schemas Zod da rota de envio (S1-A02): id da conversa e o envelope da mensagem; o formato fino de cada tipo é do `validar` do adaptador do…
- `src/modules/nucleo/atendimento/envio/services/envio.service.js` — Serviço de envio de mensagens (S1-A02, C9): valida pelo adaptador do canal, grava a mensagem de saída antes da rede, põe na fila de envio (…
- `src/modules/nucleo/atendimento/envio/services/fila-de-envio.service.js` — Job da fila de envio (S1-A03, OPS-01): respeita o limite por número, chama `processarEnvio`, repete só o `transitorio` com espera crescente…
- `src/modules/nucleo/atendimento/envio/services/janela.service.js` — Janela de 24 h de uma conversa (S1-A08): exportada para o inbox (S1-E01) mostrar `janelaAbertaAte`; o envio usa a mesma regra para recusar…
- `src/modules/nucleo/atendimento/envio/services/leitura.service.js` — Marcar como lida e "digitando…" (S1-A06, RESP-08). Ao abrir a conversa, marca a última mensagem recebida como lida; ao responder, marca e m…
- `src/modules/nucleo/atendimento/envio/services/upload.service.js` — Serviço do upload de mídia do atendente (INB-09): valida MIME e tamanho pelos `limites` do adaptador do canal da conversa e grava pelo arma…
- `src/modules/nucleo/atendimento/inbox/adapters/atribuicao.repository.js` — ADAPTER: dono da conversa, destinos possíveis e histórico de atribuições (S1-E03). A troca de dono é um UPDATE condicional ao dono lido: qu…
- `src/modules/nucleo/atendimento/inbox/adapters/avisos.adapter.js` — Transporte dos avisos da conversa (C12) entre processos: pub/sub do Redis com `REDIS_URL`; sem ela (testes, um processo só), um barramento…
- `src/modules/nucleo/atendimento/inbox/adapters/inbox.repository.js` — ADAPTER: leituras do inbox (S1-E01 e INB-03) pela RLS do tenant: a lista de conversas com o contato, o responsável e a última mensagem (com…
- `src/modules/nucleo/atendimento/inbox/adapters/midia.repository.js` — ADAPTER: leituras da mídia das conversas para a regra de quem vê (S1-E05, EQP-06): as conversas que usam um arquivo do C5 (com o responsáve…
- `src/modules/nucleo/atendimento/inbox/adapters/tempo-real.repository.js` — Leituras do tempo real da conversa (C12): o responsável da conversa na hora do aviso e o papel de quem conecta no socket. Só lê, pela RLS d…
- `src/modules/nucleo/atendimento/inbox/adapters/vinculo.repository.js` — ADAPTER: leitura e gravação do vínculo manual da conversa e do contato à pessoa do CRM (S1-E06). Só grava onde ainda não há pessoa; a regra…
- `src/modules/nucleo/atendimento/inbox/atribuicao.constants.js` — Constantes da atribuição e da transferência de conversa (S1-E03, INB-08).
- `src/modules/nucleo/atendimento/inbox/constants.js` — Constantes do inbox: tempo real da conversa (C12: tipos de aviso, códigos, eventos do socket, salas, canal Redis, limites da entrega) e lei…
- `src/modules/nucleo/atendimento/inbox/controllers/atribuicao.controller.js` — Controller HTTP de atribuir, transferir e do histórico da conversa (S1-E03).
- `src/modules/nucleo/atendimento/inbox/controllers/inbox.controller.js` — Controller HTTP das leituras do inbox (S1-E01 e INB-03): lista de conversas, contagens dos filtros, cabeçalho de uma conversa e as mensagen…
- `src/modules/nucleo/atendimento/inbox/controllers/midia.controller.js` — Controller HTTP da mídia de uma mensagem pelo inbox (S1-E05): devolve a URL assinada curta do C5 para a prévia e o player de áudio.
- `src/modules/nucleo/atendimento/inbox/controllers/tempo-real.controller.js` — Namespace `/atendimento` do socket (C12): autentica pelo access token do handshake, põe cada socket nas salas do usuário e do papel, e entr…
- `src/modules/nucleo/atendimento/inbox/controllers/vinculo.controller.js` — Controller HTTP do vínculo manual da conversa (S1-E06): buscar pessoas e escolher a pessoa.
- `src/modules/nucleo/atendimento/inbox/cursor.js` — Cursor opaco da paginação do inbox (S1-E01): a posição `(instante, id)` da última linha da página, em base64url. Funções puras; o instante…
- `src/modules/nucleo/atendimento/inbox/registro.js` — Rotas da pasta inbox do atendimento (Sprint 1). Ligado por `atendimento/index.js`.
- `src/modules/nucleo/atendimento/inbox/schemas/atribuicao.schema.js` — Valida a entrada das rotas de atribuição e transferência da conversa (S1-E03).
- `src/modules/nucleo/atendimento/inbox/schemas/inbox.schema.js` — Valida a query das leituras do inbox (S1-E01 e INB-03): escopo, recorte do bot, status, limite e cursor da lista de conversas, e limite e c…
- `src/modules/nucleo/atendimento/inbox/schemas/midia.schema.js` — Valida os parâmetros da leitura da mídia de uma mensagem pelo inbox (S1-E05): os ids da conversa e da mensagem.
- `src/modules/nucleo/atendimento/inbox/schemas/tempo-real.schema.js` — Valida a identidade do socket `/atendimento`, a entrada de `avisarConversa` e o envelope que viaja pelo Redis entre o processo que grava e…
- `src/modules/nucleo/atendimento/inbox/schemas/vinculo.schema.js` — Valida a entrada das rotas de vínculo manual da conversa (S1-E06): o id da conversa, a busca (texto ou ids separados por vírgula) e o id da…
- `src/modules/nucleo/atendimento/inbox/services/atribuicao.service.js` — Atribuir e transferir conversa (S1-E03, INB-08) e o histórico dela. Regras: OPERADOR pega conversa sem dono e transfere as suas; DONO faz t…
- `src/modules/nucleo/atendimento/inbox/services/avisos.service.js` — Avisos da conversa (C12): `avisarConversa` monta o aviso só com ids, lê o responsável e publica no Redis; do outro lado, cada instância HTT…
- `src/modules/nucleo/atendimento/inbox/services/conexao.service.js` — Autoriza a conexão no socket `/atendimento` (C12): usuário ativo do tenant, papel de pessoa (MASTER, DONO, OPERADOR), módulo `atendimento`…
- `src/modules/nucleo/atendimento/inbox/services/inbox.service.js` — Leituras do inbox (S1-E01, INB-01 e INB-02): a lista de conversas que o leitor vê, o cabeçalho de uma conversa e as mensagens dela, paginad…
- `src/modules/nucleo/atendimento/inbox/services/midia.service.js` — Quem vê a mídia das conversas (S1-E05, EQP-06), pela mesma regra da conversa (`visibilidade.js`): o arquivo do C5 vale o que vale a convers…
- `src/modules/nucleo/atendimento/inbox/services/vinculo.service.js` — Vínculo manual da conversa a uma pessoa do CRM (S1-E06): busca as candidatas pela API pública do CRM, confere quem pode ver a conversa e gr…
- `src/modules/nucleo/atendimento/inbox/tempo-real.publico.js` — A única porta do tempo real da conversa (C12) para quem está fora do inbox: o `avisarConversa`, os tipos e códigos aceitos e o encerramento…
- `src/modules/nucleo/atendimento/inbox/visibilidade.js` — Regra única de quem vê uma conversa (EQP-06): gestão vê tudo; o OPERADOR vê as suas e as sem dono. Funções puras, usadas pelo socket (C12),…
- `src/modules/nucleo/atendimento/index.js` — Definição e registro público do módulo de atendimento (rotas, webhooks, reconcile e anonimização).
- `src/modules/nucleo/atendimento/schemas/canais.schema.js` — Schemas Zod para validação do cadastro de canais de atendimento.
- `src/modules/nucleo/atendimento/schemas/uso-ia.schema.js` — Schemas Zod para consulta e limites de uso de IA.
- `src/modules/nucleo/atendimento/services/anonimizacao.service.js` — Serviço de anonimização de dados do titular no módulo de atendimento.
- `src/modules/nucleo/atendimento/services/arquivos.service.js` — Serviço de controle de acesso a arquivos privados do módulo de atendimento.
- `src/modules/nucleo/atendimento/services/avisar-conversa.service.js` — Aviso da conversa (C12) para os serviços que gravam (entrada, envio, transcrição): chama `avisarConversa` depois da gravação e não deixa fa…
- `src/modules/nucleo/atendimento/services/avisar-pessoa-arquivada.service.js` — Aviso do inbox quando o CRM recusa uma escrita do BOT por pessoa arquivada (S1-B11, C3 v2 e C12). O CRM não conhece o atendimento: ele só d…
- `src/modules/nucleo/atendimento/services/canais.service.js` — Serviço de cadastro, atualização e validação de canais do WhatsApp.
- `src/modules/nucleo/atendimento/services/canal-token.service.js` — Cifragem e decifragem de tokens de acesso dos canais de atendimento.
- `src/modules/nucleo/atendimento/services/entrada.service.js` — Processamento de mensagens recebidas via webhook e integração com o CRM.
- `src/modules/nucleo/atendimento/services/ia.service.js` — Orquestração de chamadas de LLM com controle de orçamento e medição de uso.
- `src/modules/nucleo/atendimento/services/midia.service.js` — Download e armazenamento privado de mídias recebidas via WhatsApp.
- `src/modules/nucleo/atendimento/services/reconcile.service.js` — Reconciliação de metadados iniciais do módulo de atendimento por tenant.
- `src/modules/nucleo/atendimento/services/retencao.service.js` — Rotina periódica de retenção e expurgo de conversas e mídias antigas.
- `src/modules/nucleo/atendimento/services/transcricao.service.js` — Transcrição do áudio de uma mensagem recebida (S1-C05, ENT-02, INB-22).
- `src/modules/nucleo/atendimento/services/uso-ia.calculo.js` — Cálculos puros de custo, consumo e bloqueio de uso de IA.
- `src/modules/nucleo/atendimento/services/uso-ia.service.js` — Serviço de consulta, limites e alertas de consumo de IA por tenant.
- `src/modules/nucleo/atendimento/services/webhook.service.js` — Validação de assinatura, parsing e enfileiramento de eventos do webhook do WhatsApp.
- `src/modules/nucleo/atendimento/templates/adapters/templates.repository.js` — ADAPTER: templates do WhatsApp por canal (`modulo_atendimento.templates_canal`, migration 0096).
- `src/modules/nucleo/atendimento/templates/constants.js` — Constantes dos templates do WhatsApp (C10, S1-F01): estados, categorias, botões e os limites da Meta. Espelham os CHECKs da migration 0096:…
- `src/modules/nucleo/atendimento/templates/controllers/templates.controller.js` — Controller HTTP dos templates do WhatsApp (S1-F01): cadastro, edição de rascunho, exclusão e envio à Meta.
- `src/modules/nucleo/atendimento/templates/erro-da-meta.js` — Decide o que fazer com o erro da Meta na criação do template (S1-F01, C10): rejeitar com motivo em português ou manter o rascunho e pedir n…
- `src/modules/nucleo/atendimento/templates/payload-da-meta.js` — Mapeamento do template do banco para o corpo do `POST /{waba_id}/message_templates` da Meta (S1-F01, C10): função pura, sem rede.
- `src/modules/nucleo/atendimento/templates/registro.js` — Rotas da pasta templates do atendimento (Sprint 1). Ligado por `atendimento/index.js`.
- `src/modules/nucleo/atendimento/templates/schemas/templates.schema.js` — Schemas Zod das rotas de templates (S1-F01): forma e tamanho dos campos. As regras da Meta (variáveis, botões, exemplos) ficam em `../valid…
- `src/modules/nucleo/atendimento/templates/services/templates.service.js` — Serviço dos templates do WhatsApp (S1-F01, C10): cadastro de rascunho, edição, exclusão e envio para aprovação da Meta pelo adaptador de ca…
- `src/modules/nucleo/atendimento/templates/validacao.js` — Validação dos templates antes de mandar à Meta (S1-F01, C10): as regras da Meta para nome, texto, variáveis e botões, em funções puras, sem…
- `src/modules/nucleo/atendimento/transbordo/registro.js` — Rotas da pasta transbordo do atendimento (Sprint 1). Ligado por `atendimento/index.js`.
- `src/modules/nucleo/atendimento/transcricao/constants.js` — Constantes da transcrição de áudio das mensagens recebidas (S1-C05, ENT-02, INB-22).
- `src/modules/nucleo/pagamento-inchat/index.js` — STUB — implementar checkout conversacional Pix/cartão/boleto in-chat.
- `src/modules/verticais/estetica-capilar/index.js` — STUB — primeiro módulo vertical candidato (ticket alto, sem concorrente maduro).
- `src/modules/verticais/tatuagem/index.js` — STUB — preço deve ser calibrado ao ticket do nicho, NÃO usar o preço padrão do combo.

## Scripts Operacionais (`scripts/`)

- `scripts/build-schema.js` — Combina partes do schema Prisma do núcleo e dos módulos.
- `scripts/create-master.js` — Cria usuário MASTER inicial da plataforma.
- `scripts/create-tenant.js` — Provisiona novo tenant (empresa) e módulos iniciais.
- `scripts/create-user.js` — Cria usuário e gera convite/ativação em um tenant.
- `scripts/reconcile.js` — Reconcilia metadados padrão de módulos (ex.: --modulo=crm).
