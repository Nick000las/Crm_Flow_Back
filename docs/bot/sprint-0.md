# Sprint 0 — Fundações do bot

> Versão 0.1 — 21/11/2026. Plano para os dois desenvolvedores. Dev A = núcleo (core + CRM). Dev B = atendimento. Os nomes são placeholders (D-S0-6).
> Leia antes: [`README.md`](README.md) e [`contratos.md`](contratos.md).

## 1. Objetivo

Ao final da Sprint 0, o Dev B inicia a Sprint 1 do bot **sem precisar mexer no núcleo**, e os dois trabalham em paralelo sem conflito, porque as interfaces entre as duas áreas já estão assinadas e implementadas.

## 2. Estimativa

Entre **1 e 2 semanas** com dois desenvolvedores em paralelo. Os itens G (anonimização S0-06 e armazenamento S0-07) definem o prazo. A mídia entra na Sprint 0 (D-S0-3 fechada), então conte com o prazo maior.

Tamanhos: **P** = até 1 dia, **M** = 2–3 dias, **G** = 4–5 dias ou mais.

## 3. Decisões a fechar antes de codar

Estas decisões são suas. Cada uma traz uma recomendação baseada em padrão de mercado.

| #      | Decisão                                                    | Opções                                                                            | Recomendação                                                                                                                                                                |
| ------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-S0-1 | Como o bot é representado                                  | (a) papel novo `BOT`; (b) usuário técnico com papel OPERADOR e `tipo=bot`         | (a). A permissão por campo já usa o papel como chave; evita que regra de OPERADOR vaze para o bot. Intercom, HubSpot e respond.io tratam o agente de IA como ator distinto. |
| D-S0-2 | Pipeline de destino do bot                                 | (a) dono escolhe pipeline/etapa por ação; (b) pipeline separado por bot           | (a). O (b) consome vagas do limite de 5. HubSpot permite escolher pipeline e etapa por ação.                                                                                |
| D-S0-3 | Mídia (áudio, imagem, PDF)                                 | —                                                                                 | **FECHADA:** armazenamento de mídia entra na Sprint 0 (S0-07).                                                                                                              |
| D-S0-4 | Segunda venda (D6)                                         | (a) atualizar card aberto; (b) criar novo; (c) perguntar ao dono por configuração | (a) como padrão, com opção (c) depois.                                                                                                                                      |
| D-S0-5 | Restringir arquivar/excluir/apagar atividade para OPERADOR | (a) manter como está; (b) permissão por ação configurável                         | (b) em seguida, mas **não** é bloqueio do bot (o BOT nasce sem essas ações).                                                                                                |
| D-S0-6 | Quem é Dev A e Dev B                                       | —                                                                                 | Defina e atualize `README.md` seção 13.                                                                                                                                     |
| D-S0-7 | Provedor de armazenamento                                  | —                                                                                 | **FECHADA:** Backblaze B2 (plano gratuito, sem cartão, API S3-compatível), configurado por variáveis de ambiente para ser trocável.                                         |
| D-S0-8 | Retenção de conversa                                       | Usar o campo "retenção de conversa" do tenant (existe, mas nenhum job o aplica)   | Implementar o job de retenção junto com C4/C5, ou registrar como pendência explícita.                                                                                       |

## 4. Fase A — Assinatura dos contratos (dia 1–2, os dois)

1. Os dois leem `README.md` e `contratos.md`.
2. Resolvem D-S0-1 a D-S0-8 (as marcadas como bloqueio do contrato: 1, 3, 6, 7).
3. Conferem os pontos _verificar_ de `contratos.md` contra o código (caminhos, nomes, FKs de autoria).
4. Preenchem a tabela de assinatura. **Sem assinatura, ninguém começa a Fase B do contrato correspondente.**
5. Configuram `CODEOWNERS`, faixas de migration e o arquivo de contexto das IAs (ver seção 8).

## 5. Fase B — Execução paralela

| ID    | Item                                                                                                                                                                                                                                      | Dono                   | Tam. | Depende de                   | Contrato | Critério de aceite                                                                                                                                  |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ---- | ---------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| S0-01 | Deploy e segurança de borda: `worker:crm` e `worker:kanban` no `compose.yaml`; CI roda de verdade num PR; `trustProxy` ligado; limite de tentativas em `/auth/login`; `REDIS_URL` e `FORMS_TOKEN_KEY` documentados                        | A                      | P    | —                            | —        | Workers sobem no compose; `pr-checks.yml` passa num PR real; IP real chega à aplicação; login bloqueia após N falhas                                |
| S0-02 | Outbox com cursor por consumidor + limpeza do `crm_event`; migrar o quadro comercial para o mecanismo                                                                                                                                     | A                      | M    | —                            | C1       | Testes de aceite de C1; quadro comercial continua passando nos testes atuais                                                                        |
| S0-03 | Ator BOT: papel/usuário técnico, autoria no histórico, exclusão do rodízio e de limites, "bot pode ler/editar" por campo (default-deny)                                                                                                   | A                      | M    | D-S0-1                       | C2       | Testes de aceite de C2; nenhum teste de OPERADOR quebra                                                                                             |
| S0-04 | Matriz de permissão por ação (`podeExecutar`/`exigir`) com BOT sem arquivar/excluir/mesclar/anonimizar/importar/exportar                                                                                                                  | A                      | M    | S0-03                        | C2       | 403 listando a ação; ações do BOT configuráveis pelo dono                                                                                           |
| S0-05 | API pública do CRM para o atendimento (`public-api.js`), incluindo `podeReceberMarketing`, `registrarOptOut`, origem `whatsapp`/`instagram` e utilitário de telefone BR (9º dígito)                                                       | A                      | M    | S0-03, S0-04                 | C3, C7   | Testes de aceite de C3 e C7                                                                                                                         |
| S0-06 | Evento `titular.anonimizado` no core + registro de anonimizadores por módulo (handler do `atendimento` em S0-09)                                                                                                                          | A (core) / B (handler) | G    | S0-09                        | C4       | Testes de aceite de C4                                                                                                                              |
| S0-07 | Armazenamento privado (provedor, URL assinada, limites, exclusão em cascata)                                                                                                                                                              | B                      | G    | — (D-S0-3 e D-S0-7 fechadas) | C5       | Testes de aceite de C5 (inclui rodar a suíte contra um S3 local e cota estourada sem derrubar o webhook)                                            |
| S0-08 | Medição de uso de IA por tenant + teto mensal + adapter único do provedor de IA                                                                                                                                                           | B                      | M    | —                            | C6       | Testes de aceite de C6                                                                                                                              |
| S0-09 | Esqueleto do módulo `atendimento`: registro no catálogo, flags `atendimento.*`, schema `modulo_atendimento`, migrations base (canais, contatos do canal, conversas, mensagens), RLS + gates, `reconcile`, `worker:atendimento` no compose | B                      | M    | S0-01 (compose)              | —        | Módulo sobe atrás de flag; 3 gates de CI passam; `pnpm reconcile` idempotente                                                                       |
| S0-10 | Webhook do WhatsApp (acesso Standard): verificação do token, assinatura, idempotência por id de mensagem, fila, política de rate limit própria, mapa número→tenant                                                                        | B                      | M    | S0-01, S0-09                 | C8       | Testes de aceite de C8; mensagem de teste aparece na tabela de mensagens                                                                            |
| S0-11 | Dias de esfriar **por pipeline** (hoje só vale o padrão)                                                                                                                                                                                  | A                      | M    | —                            | —        | Pipeline de Atendimento esfria com os dias configurados. _Obrigatório antes de o bot operar nesse pipeline; pode migrar para o início da Sprint 1._ |
| S0-12 | Job de retenção de conversa (usa o campo do tenant)                                                                                                                                                                                       | B                      | P/M  | S0-09, S0-07                 | C4/C5    | Conversa e mídia expiram conforme a retenção do tenant                                                                                              |

**Ordem sugerida:**

- **Dev A:** S0-01 → S0-02 → S0-03 → S0-04 → S0-05 → S0-06 (parte core) → S0-11.
- **Dev B:** S0-09 (assim que S0-01 liberar o compose) → S0-08 → S0-10 → S0-07 → handler de S0-06 → S0-12.
- Pontos de sincronização: após S0-03 (Dev B passa a usar o ator), após S0-05 (Dev B passa a escrever no CRM) e ao final (teste de ponta a ponta).

## 6. Trilhas fora do código (rodam em paralelo desde o dia 1)

**Meta (Nickolas):**

- Iniciar a **verificação da empresa** na Meta (CNPJ, endereço, site com política de privacidade). É o item com fila externa; começar agora poupa semanas depois.
- Criar o app com o caso de uso WhatsApp e o **número de teste**. Acesso Standard serve para o seu negócio e o do amigo.
- Ter uma URL **HTTPS pública** (staging) para o webhook.
- Para quando houver clientes externos: preparar os dois vídeos do App Review (enviar mensagem; criar template) e o texto das permissões `whatsapp_business_messaging` e `whatsapp_business_management`.

**Armazenamento (Dev B, dia 1):**

- Criar a conta no Backblaze B2 (sem cartão), um **bucket privado** e uma **application key restrita a esse bucket** (nunca a chave mestra).
- Guardar `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_BUCKET`, `STORAGE_KEY_ID` e `STORAGE_APP_KEY` no ambiente (e no gerenciador de segredos), fora do repositório.
- Registrar no jurídico que a mídia fica em servidor no exterior (sem região no Brasil).

**Jurídico:**

- Termo e política de privacidade citando o uso de IA, retenção de conversa e o tratamento por operadores (Meta, provedor de IA).
- Parecer pendente dos formulários (menor, prontuário). Não bloqueia o bot, mas bloqueia ligar `crm.formularios` em tenant real.

**Produto:**

- Decisões 2 e 3 de `README.md` seção 16 (segunda venda, templates).
- Combinar com o amigo: quais assuntos o bot atende, quem recebe o transbordo e que dados o bot pode ler.

## 7. Critério de saída da Sprint 0

- [ ] Os 8 contratos assinados e implementados (incluindo C5, com mídia funcionando no Backblaze B2).
  - Implementados e testados no back (B0 a B9; estado por contrato em [contratos.md](contratos.md), versão 0.2). **Falta:** a assinatura dos dois devs e o teste de fumaça do C5 contra o B2 real (`STORAGE_SMOKE=1`), que depende da conta e do bucket.
- [ ] Workers no compose, CI rodando em PR, `trustProxy` ligado, login com limite.
  - Feito no back (B0, B4): `worker-crm`, `worker-kanban` e `worker-atendimento` no `compose.yaml`; `TRUST_PROXY` configurável; login com 5 falhas em 15 min e 429 com `Retry-After`. **Falta:** o CI rodar num PR real (abrir o PR).
- [x] Mensagem de teste do WhatsApp entra pelo webhook e aparece na base, com assinatura verificada e sem duplicar.
  - Com payload real gravado da Meta, pela rota e pelo worker (`webhook.db.test.js` e `sprint0.e2e.db.test.js`). Falta o teste com o app e o número de teste da Meta reais.
- [x] Bot (ator) consegue, por `public-api.js`, criar/identificar pessoa e registrar atividade, com autoria "Assistente" no histórico, e **não** consegue arquivar nem excluir.
  - `sprint0.e2e.db.test.js`, passos 2 a 4 (arquivar e excluir negados mesmo com a linha de permissão gravada como liberada).
- [x] Anonimizar uma pessoa de teste limpa também a conversa dela.
  - `sprint0.e2e.db.test.js`, passo 5, e `anonimizacao.db.test.js` (os 4 testes do C4).
- [x] Uso de IA registrado e teto mensal funcionando.
  - `sprint0.e2e.db.test.js`, passo 6, e `uso-ia.db.test.js` (os 4 testes do C6). Falta configurar as chaves da IA nos ambientes e o teto de cada empresa.
- [x] `README.md` e docs por área atualizados. Nenhum conflito de migration.
  - `docs/produto/` atualizado a cada marco; migrations `0050` a `0055` (núcleo) e `0070` a `0073` (atendimento), sem conflito. Plano do front em [plano-front-sprint-0.md](plano-front-sprint-0.md).

## 8. Contexto compartilhado das IAs

- A fonte única é `docs/bot/README.md`. Para as ferramentas de cada um carregarem sozinhas, crie arquivos de uma linha que **apontam** para ele (não copiam):
  - `CLAUDE.md` (Claude Code): "Leia `docs/bot/README.md`, `docs/bot/contratos.md` e `docs/bot/sprint-0.md` antes de qualquer tarefa."
  - `AGENTS.md` (Codex e outros): mesma linha.
  - `.cursor/rules/bot.mdc` (Cursor), se algum dos dois usar.
- Ao abrir uma tarefa para a IA, cole o ID do item (ex.: "S0-05") e peça: _"Leia o README e o contrato C3; liste dúvidas antes de codar; só então implemente."_
- Combinem que **a IA nunca altera `contratos.md` sozinha**: ela propõe a mudança como texto e o dev abre o PR.

## 9. Riscos

| Risco                                                                 | Efeito                     | Mitigação                                                                 |
| --------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------- |
| Adicionar o papel BOT afeta regras que checam papel em muitos lugares | Regressão no CRM           | Testes de aceite de C2 (nenhum teste de OPERADOR quebra); revisão cruzada |
| Anonimização multi-módulo é G e mexe em fluxo sensível                | Estoura o prazo            | Entregar mecanismo + handler do atendimento; outros módulos depois        |
| Verificação da empresa na Meta demora                                 | Só afeta clientes externos | Começar já; teste usa acesso Standard                                     |
| Dois devs editando arquivos compartilhados                            | Conflito de merge          | PR minúsculo no mesmo dia; faixas de migration; `CODEOWNERS`              |
| IA de um dev "inventa" interface diferente                            | Código que não encaixa     | Contratos assinados + IA instruída a só implementar contra `contratos.md` |

## 10. Fora da Sprint 0

Meta mensal e assertividade por pipeline, lista/export de oportunidades, ordenação por colunas do ciclo, TOTP, papel gerente, tela de convite de usuários, cobrança automática e carteira de créditos. Nada disso bloqueia o bot.

## 11. Próximo passo depois da Sprint 0

A **Sprint 1** segue o corte aprovado na planilha ("bot 100% mínimo"): bot respondendo no WhatsApp dentro de regras, inbox, transbordo, modo sombra, cadastro de produtos/serviços e métricas básicas, com a visão do dono num lugar só (leads novos, forecast, Kanban de projetos).
