# Mapa de pastas

- `src/api/`: servidor, registro dos módulos (`modules.js`) e rotas de plataforma (`routes/`).
- `src/core/anonimizacao`: apaga dado pessoal em todos os módulos, por pendência.
- `src/core/armazenamento`: arquivos privados (S3), URL assinada e cota.
- `src/core/auth`: JWT, papéis e, em `login/`, sessão, MFA e senha.
- `src/core/cache`, `src/core/queue`, `src/core/realtime`: Redis, BullMQ e Socket.IO.
- `src/core/config`, `src/core/crypto`, `src/core/email`, `src/core/errors`: ambiente, cifra, SMTP e erros.
- `src/core/configuracao-tenant`: regra que o dono edita, com versões.
- `src/core/db`: `getTenantClient` e testes de RLS.
- `src/core/eventos`: consumo do outbox com cursor.
- `src/core/notificacoes`: sino do sistema.
- `src/core/observabilidade`: log, redação e monitoramento.
- `src/core/quadros`, `src/core/registry`, `src/core/types`: contrato e registro dos módulos.
- `src/core/tenant`: provisionamento, módulos contratados, flags e reconcile.
- `src/shared/`: utilitários puros, códigos de erro e constantes HTTP.
- `src/modules/nucleo/`: `crm`, `kanban-universal`, `atendimento`, `agenda`, `automacoes`; vazios: `agendamento`, `pagamento-inchat`.
- `src/modules/verticais/`: `estetica-capilar` e `tatuagem`, vazios.
- `src/workers/`: um processo por módulo que tem fila.
- `scripts/`: criar MASTER, empresa e usuário; `reconcile`.
- `prisma/`: schema do núcleo e todas as migrations.
- `tooling/eslint/`: regras próprias de lint e teste destas instruções.
- `deploy/`: VM de produção.

## Atendimento por dentro (`src/modules/nucleo/atendimento/`)

- WhatsApp e saída: `canais`, `envio`, `templates`, `qualidade`, `posse`.
- Tela da equipe: `inbox`, `etiquetas`, `notas-internas`, `respostas-rapidas`, `assinatura`, `moderacao`, `historico-da-pessoa`.
- IA: `bot`, `ferramentas`, `rotinas`, `conhecimento`, `copiloto`, `testes-do-bot`.
- Passagem para pessoa: `transbordo`, `roteamento`, `sla`, `gatilhos-de-etapa`.
- Mídia: `imagens`, `transcricao`, `documentos-do-cliente`, `arquivos-enviaveis`.
- Ciclo com o cliente: `lembretes`, `lista-de-espera`, `formularios`, `pesquisa-de-satisfacao`, `resumo-da-conversa`, `origem`, `pontuacao`.
- Gestão e LGPD: `metricas`, `custos`, `expurgo`, `exportacao-do-titular`, `eventos`, `configuracao`.
- Raiz: entrada, webhook, mídia, uso de IA e anonimização.

## Tabelas

- Schemas: `public` (núcleo, em `prisma/schema.prisma`), `modulo_crm`, `modulo_kanban_universal`, `modulo_atendimento`, `modulo_agenda`, `modulo_automacoes`.
- Listar as de um schema: `rg -oN "CREATE TABLE (IF NOT EXISTS )?modulo_agenda\.\w+" prisma/migrations`.
- Tabela pode ter sido apagada ou alterada depois: busque o nome em todas as migrations.
