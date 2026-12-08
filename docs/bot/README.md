# CRMFlow — Contexto de arquitetura para o desenvolvimento do bot

> **Leitura obrigatória para toda pessoa e toda IA que escrever código do bot.**
> Versão 0.1 — 21/11/2026. Derivado da documentação do back (`docs/*.md`, estado de 21/11/2026).
> Precedência em caso de conflito: **código > docs por área > este arquivo**. Se encontrar divergência, corrija este arquivo no mesmo PR.
> Arquivos irmãos: [`sprint-0.md`](sprint-0.md) (plano das fundações) e [`contratos.md`](contratos.md) (interfaces que os dois desenvolvedores assinam).
> Backlog completo de features do bot: planilha "Bot de Atendimento — Backlog de Features" (https://claude.ai/artifact/JkpWa7bduoitfgkYg86N2k). A coluna "Sprint (você marca)" manda; a coluna "Sugestão" é só sugestão.

---

## 0. Regras de ouro para IAs (e humanos)

1. **Leia antes de escrever.** Este arquivo inteiro, `contratos.md`, e o doc da área que você vai tocar (`docs/crm-*.md`, `docs/kanban.md`, `docs/plataforma.md`). Leia também `MODULE_CONTRACT.md` e `padrao-de-codigo.md`.
2. **Não presuma decisão de produto.** Se a decisão não está em "Decisões já tomadas" (seção 12), nem em `contratos.md`, nem na planilha, **pare e pergunte ao humano**. Liste a dúvida, ofereça opções e uma recomendação, e espere.
3. **Quando o humano não tem certeza, vale o padrão de mercado comprovado** (HubSpot, Intercom, respond.io, Kommo, RD Station). Registre qual player você usou como referência no PR.
4. **Fique na sua pasta.** Só edite arquivos da sua área (seção 13). Precisa mexer em arquivo do outro? Abra PR pequeno e separado, com o dono como revisor.
5. **Nunca quebre contrato.** Interface em `contratos.md` só muda por PR que altera o próprio `contratos.md` e é aprovado pelos dois.
6. **Nada de dado pessoal em log, evento ou mensagem de erro.** Só ids.
7. **Todo comportamento novo nasce atrás de flag** (`atendimento.*`). Assim qualquer PR pode entrar na `main` sem risco.
8. **Sem dependência nova** (pacote npm, serviço, provedor) sem aprovação explícita.
9. **Teste e documentação fazem parte do pronto** (seção 14).

---

## 1. O que é o bot e o que não é

Camada de atendimento do CRMFlow: recebe mensagens (WhatsApp na Sprint 1; Instagram na Sprint 2), responde dentro de regras definidas pelo dono, registra tudo no CRM (pessoa, oportunidade, campos, tags, atividades) e transfere para humano quando precisa (transbordo). Inclui inbox da equipe, modo sombra (bot propõe, humano aprova), campanhas proativas e métricas.

**Escopo fechado.** O bot atende o negócio do tenant, com base em dados cadastrados. **Nunca é assistente de propósito geral** (a Meta proíbe IA de propósito geral no WhatsApp desde 15/01/2026).

**Fora de escopo do bot:** carteira de créditos como feature do bot, integração Google Calendar / Pix, tráfego pago. (A cobrança por franquia + crédito é decisão comercial separada; o bot só precisa **medir** o uso — ver contrato C6.)

**Estado do CRM hoje (base que o bot consome):** plataforma multi-tenant, CRM completo (pessoas e campos, oportunidades em até 5 pipelines, busca e dados em massa, qualidade, histórico/LGPD, formulários, forecast, quadro comercial) e Kanban Universal. Ver `docs/README.md`.

---

## 2. Stack

- Node.js + Fastify (ESM). Validação com **Zod**. Banco **PostgreSQL** (Neon) com **RLS**. Filas **BullMQ** sobre **Redis**. Tempo real **Socket.io** (só WebSocket, Redis adapter).
- Front: Next.js. Infra: Vercel + Hetzner. Segredos: AWS KMS (formulários usam `FORMS_TOKEN_KEY` do ambiente).
- Gerenciador: `pnpm`. Operação: `pnpm reconcile`, `pnpm crm:reconcile` (idempotentes, rodam a cada deploy).

---

## 3. Mapa de módulos e fronteiras

```
src/
  core/                      plataforma (auth, tenant, flags, filas, notificações, eventos)
  api/                       app Fastify, catálogo de módulos (modules.js)
  workers/                   entrypoints dos workers (crm.worker.js, kanban.worker.js, atendimento.worker.js)
  modules/nucleo/
    crm/                     CRM (pessoas, oportunidades, formulários, forecast...)
    kanban-universal/        Kanban (mantido por outro desenvolvedor — NÃO tocar)
    atendimento/             NOVO: o bot, inbox, canais (esta frente)
```

**Regra de fronteira (a mais importante):**

- Um módulo **nunca** importa `adapters/*` (repositories) nem tabelas de outro módulo.
- Módulos conversam por **(a)** a API pública exportada pelo módulo dono (ex.: `crm/public-api.js`, contrato C3) ou **(b)** eventos do core (outbox, contrato C1).
- `atendimento` **não escreve** em `modulo_crm.*`. Toda escrita no CRM passa pela API pública do CRM, que reaproveita os services existentes.
- `crm` **não conhece** `atendimento`. Quando o CRM precisa avisar algo, publica evento.
- Dado pessoal fora do CRM (mensagens, mídia) é responsabilidade do módulo dono, que implementa o handler de anonimização (contrato C4).

---

## 4. Camadas dentro de um módulo

Siga o padrão que o CRM já usa:

```
controllers/   HTTP: valida entrada com schema Zod, chama service, devolve resposta
schemas/       Zod (contrato de entrada/saída vive aqui e no controller)
services/      regra de negócio; funções puras sempre que possível (testáveis sem banco)
adapters/      repositories e integrações externas (banco, Meta, provedor de IA, storage)
constants/     limites, enums, nomes de flag, chaves de evento
```

- Controller fino, service com a regra, adapter só fala com o mundo externo.
- Escolha de destino, montagem de prompt, decisão de transbordo etc.: **funções puras** (como `distribuicao-motor.service.js`), com testes unitários.
- Integrações externas (Meta, Anthropic) ficam atrás de **adapter com interface própria**, para trocar provedor e para testar com fake.
- Nomes de domínio em português (como no CRM): `conversa`, `mensagem`, `transbordo`.

---

## 5. Multi-tenant e RLS (inegociável)

- Todo acesso a dado de negócio usa `getTenantClient(tenantId, cb)` (transação com `app.current_tenant`, perfil `app_tenant`).
- `getAdminClient()` só para administração e jobs que varrem tenants. Nunca em rota de usuário.
- **Toda tabela nova** tem `tenant_id`, RLS e entra nos três gates de CI: `test:rls-coverage`, `test:tenant-isolation`, `test:fk-coverage`. Chave estrangeira sempre respeita o tenant.
- Schema próprio por módulo: `modulo_atendimento`.
- Migrations numeradas (`00NN_*.sql`). **Faixas reservadas por desenvolvedor** (seção 13) para não colidir.
- Seed/ajuste inicial de tenant vai no `reconcile` do módulo (idempotente), nunca em migration de dados.

---

## 6. Controle de acesso em camadas

Cada camada só restringe a anterior. Ordem de checagem:

1. **Módulo contratado** (`exigirModuloAtivo`) → 403 `MODULE_NOT_ENABLED`.
2. **Papel** (conferido **antes** da flag, para o operador receber sempre o mesmo 403 em rota de gestão).
3. **Flag** (`exigirFeature`) → 403 `FEATURE_NOT_ENABLED`. Flag é rollout/kill switch, **não é cobrança**.
4. **Permissão por campo** (editar / só ver / oculto). Escrita em campo proibido devolve **403 listando os campos; nunca ignora em silêncio**.
5. **Visibilidade por pipeline** (D4): pipeline oculto não aparece em lugar nenhum para o papel.

O bot é um **ator** com papel próprio (decisão D-S0-1 em `sprint-0.md`). Regra: **o bot nasce sem permissão** e o dono libera por ação e por campo (default-deny). Campo sensível nunca é legível pelo bot, salvo liberação explícita campo a campo.

---

## 7. Escrita comercial: uma porta só

- Toda escrita de oportunidade passa por `oportunidades.service.js`. Nunca escreva direto em `crm_deal`.
- Ela cuida de: obrigatoriedade (`CAMPOS_OBRIGATORIOS`), probabilidade (volta ao padrão ao mudar status), ganho/perda/reabertura pela **categoria** do status (nunca pelo nome), histórico, outbox e recálculo de principal/ciclo.
- **Concorrência otimista:** editar exige `expectedUpdatedAt` (409 com estado atual). Mover grava e devolve `conflito: true`. O bot deve tratar 409 relendo e tentando de novo, no máximo N vezes.
- Pessoa: telefone gravado só com dígitos, sem DDI 55; e-mail minúsculo. Use o utilitário de normalização do CRM; **não reimplemente**.
- Criar pessoa passa por duplicidade e distribuição automática. O bot que cria lead deve tratar a resposta "bloquear" (vincular à pessoa existente) e "avisar" (decidir por regra, nunca confirmar às cegas).

---

## 8. Eventos (outbox)

- Toda mudança grava um evento em `crm_event` **na mesma transação**, só com ids e chaves de status.
- Hoje o único consumidor é o quadro comercial. O bot será o segundo, então o contrato C1 (cursor por consumidor + limpeza) é pré-requisito.
- Eventos relevantes: `deal.created|updated|status_changed|won|lost|reopened|archived|...`, `person.updated|merged|anonymized`, `form.link_created|link_revoked|submitted`.
- Consumidor: **at-least-once**, handler **idempotente**, ordem garantida por tenant, nunca confiar em ordem global.
- Evento não carrega dado pessoal. O consumidor relê o dado pela API pública, com as permissões do ator.

---

## 9. Jobs e filas

- BullMQ no Redis. Um worker por módulo (`worker:atendimento`). **Worker novo entra no `compose.yaml` e no CI no mesmo PR que o cria.**
- Job por tenant respeita `cancelado_em` (pula tenant cancelado) e o **fuso do tenant** para horários locais.
- **Idempotência por chave:** mensagem recebida da Meta é deduplicada pelo id da mensagem; envio tem chave de repetição; job pode rodar duas vezes sem efeito duplo.
- Retentativa com espera crescente e limite; esgotou, marca falha e notifica (sino); nunca descarta em silêncio.
- Respeitar a janela de 24 h do WhatsApp: fora dela, só template aprovado.

---

## 10. Dados pessoais, LGPD e IA

- Log só com ids (padrão do CRM). Prompt e resposta do modelo **não vão para log** em produção.
- Anonimização do titular: o core emite evento e **cada módulo** limpa o que guarda (contrato C4). Conversa e mídia entram nisso.
- Opt-out de marketing é consultado por `podeReceberMarketing` (contrato C7) antes de **qualquer** envio proativo de marketing. Mensagem de serviço/utilidade segue as regras da Meta e do negócio.
- Origem do registro: pessoa criada pelo bot grava origem `whatsapp` (ou `instagram`). A opção já existe, mas nenhum fluxo a grava hoje.
- Decisão automatizada (LGPD art. 20): sempre existir caminho de transbordo para humano e registro do motivo.
- O que vai para o provedor de IA: **mínimo necessário**. Campo sensível e dado de saúde não entram no contexto, salvo campo marcado "bot pode ler".

---

## 11. Respostas de erro e contratos HTTP

- Reaproveitar códigos existentes: `MODULE_NOT_ENABLED`, `FEATURE_NOT_ENABLED`, `CAMPOS_OBRIGATORIOS`, 409 para versão antiga, 404 para pipeline/registro oculto, 503 quando dependência essencial está fora (ex.: chave de token ausente).
- Rota pública (webhook): sem login, **verificar assinatura**, resposta rápida (2xx) e processar na fila, nunca no pedido.
- O rate limit padrão de `/public` é 120 req/min por IP e depende de `trustProxy`. **Webhook da Meta precisa de política própria** (volume vem de poucos IPs da Meta), definida na Sprint 0.

---

## 12. Decisões já tomadas (não reabrir sem o dono)

**Bot e regras da Meta/LGPD**

- Escopo fechado, nunca assistente geral. Janela de 24 h e templates. Instagram: janela de 24 h, tag Human Agent e 7 dias para Click-to-Direct. _(Reconfirmar as regras vigentes na hora de implementar.)_
- **Modo sombra** (humano aprova) e **autonomia gradual por assunto**.
- O bot não assume compromisso comercial (preço, prazo, política) fora de regra cadastrada. Casos de referência do risco: Air Canada e Chevrolet.
- Transbordo para humano sempre disponível.

**Ator e permissões**

- Bot é **usuário/ator próprio**, com permissão **por ação** liberada pelo dono. Campo tem flag **"bot pode ler"**. Campo sensível não é lido por padrão.
- Ganho/Perdido pelo bot é **configurável pelo dono** (o dono decide se o time faz o fechamento final ou se o bot só qualifica).

**CRM**

- Pipeline = Vendas ou Atendimento, até 5 por tenant (limite fixo hoje). Card de serviço pode nascer **sem venda ganha** (como no HubSpot).
- Anamnese: o bot envia só o **link da anamnese pessoal**. Ele não lê as respostas, exceto campos marcados. Aviso de resposta via evento `form.submitted`.
- Cadastro simples de **produtos/serviços** entra na Sprint 1.
- WhatsApp Flows e perguntas dentro da conversa ficam para depois do bot responder mensagem (Sprint 2+).
- Carteira de responsável: depois da Sprint 1. BC-12, CRM-09 e TRA-08: Sprint 3. CRM-13: Sprint 2. MET-11: Sprint 1.

**Acesso Meta**

- Fase de teste: **acesso Standard** (negócio próprio, sem App Review). Tech Provider + Embedded Signup só quando houver clientes externos.

**Sprint 1 = "bot 100% mínimo"**: responde respeitando regras, tem objetivo definido, inbox, transbordo e métricas básicas; sem agendamento, sem visão 360 nem sugestões analíticas.

---

## 13. Divisão de trabalho e anti-conflito

> Os nomes "Dev A" e "Dev B" são placeholders até vocês atribuírem (ver `sprint-0.md`, D-S0-6).

| Área                                                                                                               | Dono                                               |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `src/core/**` (exceto o C6), `src/modules/nucleo/crm/**`, `compose.yaml`, CI                                       | **Dev A**                                          |
| `src/modules/nucleo/atendimento/{inbox,templates,configuracao,conhecimento}/**`                                    | **Dev A**                                          |
| `src/modules/nucleo/atendimento/{canais,envio,bot,transbordo}/**`, `src/workers/atendimento.worker.js`, C6 no core | **Dev B**                                          |
| `src/modules/nucleo/atendimento/{index.js,constants.js}`                                                           | Compartilhado: PR minúsculo, mergeado no mesmo dia |
| `src/modules/nucleo/kanban-universal/**`                                                                           | Fora desta frente: não tocar                       |
| `contratos.md`, este README                                                                                        | Compartilhado: só por PR aprovado pelos dois       |

**Arquivos compartilhados** (alto risco de conflito): `src/api/modules.js`, `src/api/app.js`, `src/core/tenant/reconcile.js`, constantes de flags, `package.json`/lockfile, `compose.yaml`. Regra: mudança nesses arquivos vai em **PR minúsculo, isolado, mergeado no mesmo dia**, e o outro dá rebase na hora.

**Migrations — faixas reservadas** (proposta): Dev A usa `0050–0069` (Sprint 0) e `0090–0103` (Sprint 1), Dev B usa `0070–0089`. Quem esgotar a faixa pede outra. Migration nova sempre tem número maior que a última aplicada: o Prisma aplica pela ordem do número, então uma tabela que aponta para outra (FK) precisa vir depois dela. Isso evita o conflito clássico de dois `0051_*.sql`.

**Git:** trunk-based, branches curtas (no máximo 2–3 dias), rebase diário, flag para tudo que é novo. Commits pequenos, PR com escopo único.

---

## 14. Definição de pronto

- Código segue as camadas (seção 4) e respeita as fronteiras (seção 3).
- Tabela nova: RLS + passa nos 3 gates. Flag nova: declarada no módulo e coberta por teste (liga/desliga).
- Teste unitário nas funções puras e teste de integração no fluxo feliz e em ao menos um erro (403, 409, 400).
- Idempotência testada em job e webhook (rodar duas vezes não duplica).
- Doc da área atualizada: features, tabela de estado, regras e limites, "fica de fora" e data no topo (como nos `docs/*.md`).
- Sem dado pessoal em log. Sem segredo no repositório.
- `pnpm reconcile` continua idempotente.

## 15. Checklist antes de abrir PR

- [ ] Li README + contratos + doc da área.
- [ ] Só toquei arquivos da minha área (ou abri PR separado para o dono).
- [ ] Migration dentro da minha faixa.
- [ ] Atrás de flag; `reconcile` idempotente.
- [ ] Testes passando; gates de RLS/isolamento/FK passando.
- [ ] Doc atualizada. Contrato intacto (ou `contratos.md` alterado e aprovado pelos dois).
- [ ] Decisão de produto nova? Anotei em "Decisões em aberto" e perguntei ao humano.

---

## 16. Decisões em aberto (preencher no PR que resolver)

| #   | Decisão                                                                                           | Recomendação                                                                         | Quem decide     |
| --- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------- |
| 1   | Pipeline de destino do bot: dono escolhe pipeline/etapa por ação **ou** pipeline separado por bot | Dono escolhe por ação (padrão HubSpot; pipeline separado gasta vagas do limite de 5) | Dono do produto |
| 2   | Regra de segunda venda (D6): bot atualiza o card aberto ou cria outro                             | Se há card aberto no pipeline, atualiza                                              | Dono do produto |
| 3   | Templates na Sprint 1                                                                             | Depende de o amigo puxar conversa com clientes de pós-venda                          | Dono do produto |
| 4   | Preço por empresa vs por usuário; % da franquia; margem do crédito; se o crédito cobre Meta       | Fora do código; ver conversa de precificação                                         | Dono do produto |

Ver `sprint-0.md` para as decisões técnicas (D-S0-*).

---

## 17. Glossário rápido

- **Pessoa / lead:** cadastro de contato (na API se chama `lead`).
- **Oportunidade (`crm_deal`):** venda ou atendimento de uma pessoa; tem status (categoria `aberto|ganho|perdido`), valor, previsão, responsável.
- **Principal:** a oportunidade cujos dados aparecem na pessoa (calculada, nunca escolhida).
- **Ciclo de vida:** Lead / Em negociação / Cliente (calculado na leitura).
- **Gestão:** DONO e MASTER. **Operador:** usuário comum. **Bot:** ator automatizado (papel próprio).
- **Outbox:** tabela `crm_event`, eventos só com ids, gravados na mesma transação.
- **Transbordo:** passagem da conversa do bot para um humano.
- **Modo sombra:** o bot redige, o humano aprova antes de enviar.
- **Flag:** liga/desliga por tenant; rollout e kill switch, não cobrança.
