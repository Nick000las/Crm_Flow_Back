# Handoff para o front: M4 (impersonação do suporte, log de acessos e página de status)

Plano: docs/negocio/plano-sprint-negocio.md (M4). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto (1).md (Marco 4). O backup ficou fora desta sprint.

## O que mudou

- **Impersonação:** o suporte (MASTER) pode abrir a conta de um cliente, mas só depois que o DONO aprova. O MASTER pede o acesso informando motivo, modo e duração. O DONO é avisado no sino e então aprova (pode reduzir o modo e a duração, nunca aumentar), recusa ou, depois, revoga. O DONO também vê tudo o que o suporte fez.
- **Log de acessos:** login, falha, MFA, refresh, logout e bloqueios ficam registrados com IP e dispositivo. **Só o MASTER** vê, pelo painel. O registro é guardado por 6 meses.
- **Página de status:** pública e sem login. Mostra o estado de cada componente, os incidentes, as manutenções, um histórico de 90 dias e um feed Atom. A inscrição por e-mail já é aceita, mas **o aviso por e-mail só começa na M6**.

## Atualização de 20/12: o financeiro é pedido à parte

- O pedido do MASTER ganha `modulosSensiveis`. Hoje o único valor é `["financeiro"]`, e o padrão é `[]`:
  - `POST /admin/tenants/:id/impersonacoes` `{ motivo, modo, duracaoMinutos, modulosSensiveis?: ["financeiro"] }`;
  - um módulo que não é sensível dá 400 em `modulosSensiveis`.
  - No painel, mostre o checkbox "Acesso ao financeiro (para investigar um erro financeiro)".
- O DONO concede ou nega o financeiro à parte, ao aprovar:
  - `POST /impersonacoes/:id/aprovar` `{ modulosSensiveis?: [] | ["financeiro"] }`;
  - sem o campo, concede o que foi pedido;
  - conceder um módulo que não foi pedido dá 400.
  - Na tela de aprovação, quando `modulosSensiveisPedidos` tiver o financeiro, mostre um interruptor separado: "Permitir acesso ao financeiro (só leitura)". Ele já vem ligado, e o DONO pode desligar.
- O objeto do pedido ganha `modulosSensiveisPedidos` (o que foi pedido) e `modulosSensiveis` (o concedido; `null` até a resposta).
- Na sessão:
  - **sem a concessão:** toda rota `/financeiro/*` dá `403 IMPERSONACAO_MODULO_NEGADO` ("Esta sessão de suporte não tem acesso a este módulo"), até no GET. Esconda o menu do financeiro na sessão de suporte sem a concessão;
  - **com a concessão:** o financeiro só lê. Escrita dá `403 IMPERSONACAO_SOMENTE_LEITURA`, mesmo no modo `acao`. Na faixa do suporte, mostre "financeiro: só leitura".
- Pedidos antigos ficam com `modulosSensiveisPedidos: []`, ou seja, sem financeiro.

## Formato de erro (o de sempre)

```json
{ "statusCode": 403, "error": { "code": "IMPERSONACAO_SOMENTE_LEITURA", "message": "…" } }
```

| Código | Quando | O que a UI faz |
| --- | --- | --- |
| `IMPERSONACAO_MODULO_NEGADO` (403) | Sessão de suporte numa rota do financeiro sem a concessão do DONO (20/12). | Esconda o financeiro nessa sessão. Se chegar, mostre "O suporte não tem acesso ao financeiro". |
| `IMPERSONACAO_SOMENTE_LEITURA` (403) | Sessão de suporte em modo `leitura` tentou uma escrita (ou qualquer sessão escrevendo no financeiro concedido). | Na sessão de leitura, esconda ou desabilite os botões de escrita. Se o erro chegar mesmo assim, mostre "Acesso somente leitura". |
| `IMPERSONACAO_ACAO_BLOQUEADA` (403) | Sessão de suporte tentou uma ação da lista bloqueada (veja abaixo). | Mostre "O suporte não pode fazer esta ação". |
| `IMPERSONACAO_ENCERRADA` (401) | A sessão de suporte expirou, foi revogada, cancelada ou encerrada. | Feche a aba ou a sessão de suporte e volte ao painel. **Não** tente o refresh, porque essa sessão não tem refresh. |
| `IMPERSONACAO_EM_ANDAMENTO` (409) | O MASTER pediu acesso a um tenant que já tem um pedido pendente ou uma sessão aprovada vigente. | Mostre o pedido existente. |
| `IMPERSONACAO_NAO_APROVADA` (409) | `POST /admin/impersonacoes/:id/sessao` para um pedido que não está aprovado: pendente, recusado, expirado ou revogado. | Mostre o estado atual do pedido. |
| `RESOURCE_CONFLICT` (409) | Responder um pedido que já não está pendente, ou revogar, cancelar ou encerrar um pedido num estado que não permite. | Recarregue a lista. |
| `VALIDATION_ERROR` (400) | Motivo fora de 10 a 500 caracteres, duração fora de 15 a 1440 minutos, ou aprovação que **aumenta** o modo ou a duração. | Mostre o erro no campo. |
| `FORBIDDEN` (403) | Um OPERADOR nas rotas do DONO; um não-MASTER nas rotas `/admin`; ou um MASTER que não fez o pedido tentando abrir a sessão. | Não mostre essas telas para esses papéis. |

## Impersonação

### Estados do pedido

| `estado` | Significado |
| --- | --- |
| `pendente` | Aguarda o DONO. Expira sozinho em 24 h. |
| `aprovada` | O DONO aprovou. O MASTER pode abrir a sessão até `expiraEm`. |
| `recusada` | O DONO recusou. |
| `cancelada` | O MASTER desistiu antes da resposta. |
| `revogada` | O DONO cortou o acesso depois de aprovar. |
| `encerrada` | O MASTER encerrou a sessão antes do fim. |
| `expirada` | O pedido pendente passou de 24 h, ou a sessão aprovada passou de `expiraEm`. Esse estado é calculado na leitura, sem job. |

### Objeto do pedido (todas as rotas devolvem este objeto)

```json
{
  "id": "uuid",
  "tenantId": "uuid",
  "estado": "pendente",
  "motivo": "Cliente relatou erro ao importar planilha",
  "modoPedido": "acao",
  "duracaoPedidaMinutos": 120,
  "modo": "acao",
  "duracaoMinutos": 120,
  "solicitante": { "usuarioId": "uuid", "email": "suporte@matiz…" },
  "respondidoPor": null,
  "respondidoEm": null,
  "expiraEm": "2026-12-12T15:00:00.000Z",
  "encerradoEm": null,
  "criadoEm": "2026-12-11T15:00:00.000Z"
}
```

- `modo` e `duracaoMinutos` são o que vale de fato. Ficam iguais ao pedido até o DONO reduzir.
- `expiraEm` muda de sentido conforme o estado:
  - no estado `pendente`, é o prazo do pedido (24 h);
  - depois de aprovado, é o fim da sessão (`aprovação + duração`).

### Modos

- **`leitura`:**
  - todo GET funciona;
  - as buscas feitas por POST também funcionam: busca de leads, prévia da importação, resumo do quadro e busca de cards;
  - qualquer outra escrita devolve `403 IMPERSONACAO_SOMENTE_LEITURA`.
- **`acao`:**
  - o suporte age como o usuário técnico **"Suporte Matiz"** (um por tenant). Tudo o que ele cria ou altera fica com essa autoria;
  - a trilha registra qual MASTER agiu;
  - mesmo neste modo, algumas ações respondem `403 IMPERSONACAO_ACAO_BLOQUEADA`:
    - senha e MFA (`PUT` e `DELETE /auth/mfa`);
    - aprovar, recusar e revogar impersonação;
    - aceitar os termos legais (`POST /legal/aceites`);
    - convidar ou remover usuário, ou trocar o papel de um usuário;
    - a configuração de LGPD e a anonimização;
    - exportar (`POST /crm/export`);
    - dispensar o onboarding.
- O "Suporte Matiz":
  - não aparece em nenhuma lista de usuários, seletor de responsável nem destinatário de notificação;
  - não consegue fazer login;
  - um lead criado pelo suporte tem o "Suporte Matiz" como responsável. Pode ser preciso tratar isso na UI, por exemplo mostrando o nome com um selo de "suporte".

### DONO (tela "Acessos do suporte")

| Rota | Corpo | Resposta |
| --- | --- | --- |
| `GET /impersonacoes` | — | lista de pedidos, do mais recente ao mais antigo |
| `POST /impersonacoes/:id/aprovar` | `{}` (aprova o que foi pedido) ou `{ "modo"?: "leitura", "duracaoMinutos"?: 30 }` | o pedido |
| `POST /impersonacoes/:id/recusar` | — | o pedido |
| `POST /impersonacoes/:id/revogar` | — | o pedido (`revogada`) |
| `GET /impersonacoes/:id/acoes?pagina=1&tamanho=100` | — | `{ impersonacao, itens: [{ id, metodo, rota, parametros, statusCode, criadoEm }], total, pagina, tamanho }` |

- **Notificação:** o sino recebe o tipo `impersonacao_pedida`, que deve abrir esta tela.
- **Aprovação:**
  - mostre o que foi pedido e permita só reduzir: no modo, `acao` → `leitura`; na duração, um valor menor ou igual;
  - o back recusa um aumento com 400.
- **Revogação:** o botão "Revogar" aparece enquanto o estado for `aprovada`. O efeito é imediato: a próxima requisição do suporte já é recusada.
- **Trilha:**
  - `rota` é o padrão da rota (por exemplo `/crm/leads/:id`) e `parametros` traz os ids. A trilha não guarda o corpo nem a query;
  - quem agiu é `impersonacao.solicitante`;
  - a trilha não pode ser alterada.

### MASTER (painel)

| Rota | Corpo | Resposta |
| --- | --- | --- |
| `POST /admin/tenants/:id/impersonacoes` | `{ "motivo": "…", "modo": "leitura" \| "acao", "duracaoMinutos": 15..1440 }` | 201, o pedido |
| `GET /admin/tenants/:id/impersonacoes` | — | lista de pedidos do tenant |
| `GET /admin/impersonacoes/:id` | — | o pedido (use para acompanhar a resposta do DONO) |
| `POST /admin/impersonacoes/:id/sessao` | — | `{ accessToken, expiraEm, modo, tenantId }` |
| `POST /admin/impersonacoes/:id/cancelar` | — | o pedido (`cancelada`, só enquanto `pendente`) |
| `POST /admin/impersonacoes/:id/encerrar` | — | o pedido (`encerrada`, só enquanto `aprovada`) |
| `GET /admin/impersonacoes/:id/acoes` | — | a mesma trilha que o DONO vê |

**Fluxo do token:**

1. Só o MASTER que fez o pedido abre a sessão.
2. O `accessToken` é um Bearer que vale **até 15 minutos** e nunca passa de `expiraEm`. Não há cookie nem refresh. Para continuar, chame `POST /sessao` de novo antes do token vencer; serve enquanto o pedido estiver `aprovada`.
3. Use o token numa área separada da sessão do MASTER, por exemplo numa aba ou num contexto próprio. Não troque o token do painel por ele.
4. Com o token de suporte:
   - `GET /auth/me` devolve `user.impersonacao: { id, modo, masterId, expiraEm }`, mais nome "Suporte Matiz", `email: null`, `role: "DONO"` e `mfaAtivo: false`;
   - use `impersonacao` para mostrar uma **faixa fixa** ("Você está na conta de … como suporte, modo leitura, até 15:00") e para desabilitar os botões de escrita no modo leitura;
   - `POST /auth/logout` funciona também no modo leitura e não mexe nos cookies do navegador. Para sair, chame `POST /admin/impersonacoes/:id/encerrar` com o token do **painel** e descarte o token de suporte;
   - o portão legal (aceite de termos) não se aplica à sessão de suporte.
5. Um `401 IMPERSONACAO_ENCERRADA` em qualquer rota quer dizer que a sessão acabou.

## Log de acessos (MASTER)

| Rota | Query |
| --- | --- |
| `GET /admin/acessos` | `tenantId?`, `usuarioId?`, `evento?`, `de?`, `ate?` (ISO), `pagina` (1), `tamanho` (até 100) |
| `GET /admin/tenants/:id/acessos` | as mesmas, sem `tenantId` |

A resposta é `{ itens: [{ id, tenantId, usuarioId, evento, escopo, motivo, ip, dispositivo, impersonacaoId, criadoEm }], total, pagina, tamanho }`.

- **`evento`:**
  - `login_sucesso`, `login_falha` e `login_bloqueado` (tenant suspenso ou cancelado, ou excesso de tentativas);
  - `mfa_enviado` e `mfa_falha`;
  - `refresh` e `refresh_falha`;
  - `logout`;
  - `impersonacao_inicio`.
- **`escopo`:** `tenant` ou `admin`.
- **`motivo`:** o código do erro na falha ou no bloqueio, por exemplo `INVALID_CREDENTIALS` ou `TENANT_SUSPENSO`.
- **`tenantId` e `usuarioId`:** vêm `null` quando o e-mail digitado não existe. O e-mail digitado nunca é gravado, nem senha nem código.
- **`dispositivo`:** é o User-Agent cru, até 300 caracteres. Se quiserem, resumam na UI, por exemplo "Chrome · Windows".

## Página de status (pública, sem login)

Todas as rotas estão sob `/public/status`, com limite por IP. Os GET com sucesso saem com cache de 30 s (`Cache-Control: public, max-age=30`); as escritas e os erros saem com `no-store`.

| Rota | Resposta |
| --- | --- |
| `GET /public/status` | `{ geral, componentes: [{ chave, nome, estado, checadoEm, medicaoAtrasada }], incidentes: [...], manutencoes: [...], atualizadoEm }` |
| `GET /public/status/historico` | `{ componentes: [{ chave, nome, disponibilidade, dias: [{ dia: "AAAA-MM-DD", disponibilidade, piorEstado }] }], incidentes: [...] }` (90 dias, do mais antigo ao mais recente, fuso de São Paulo) |
| `GET /public/status/incidentes/:id` | um incidente com a linha do tempo |
| `GET /public/status/feed.atom` | feed Atom (`application/atom+xml`) para ligar ao `<link rel="alternate">` |
| `POST /public/status/inscricoes` | `{ "email": "…" }` → **202** `{ recebido: true }`, sempre (não revela se o e-mail já estava inscrito) |
| `POST /public/status/inscricoes/cancelar` | `{ "token": "…" }` → 200 `{ cancelado: true }`, sempre |

- **Componentes (`chave`):** `api`, `banco`, `fila`, `whatsapp`, `ia`. O `nome` já vem pronto para exibir.
- **Estados do componente**, do melhor ao pior: `operacional`, `manutencao`, `degradado`, `parcial`, `fora`. O campo `geral` é o pior entre os componentes. Sugestão de cores: verde, azul, amarelo, laranja e vermelho.
- **Incidente:**
  - campos: `{ id, tipo, titulo, impacto, estado, componentes, inicioPrevisto, fimPrevisto, criadoEm, resolvidoEm, atualizacoes: [{ estado, mensagem, criadoEm }] }`;
  - estados de um `incidente`: `investigando`, `identificado`, `monitorando`, `resolvido`;
  - estados de uma `manutencao`: `agendada`, `em_andamento`, `concluida`. A manutenção entra em andamento e termina sozinha, nos horários previstos.
- **`medicaoAtrasada`:** vem `true` quando não há checagem gravada há mais de 3 minutos, o que indica que o monitor pode estar parado. Nesse caso o `estado` mostrado é antigo. Mostre um aviso como "medição atrasada desde {checadoEm}".
- **`disponibilidade`:**
  - é um percentual de 0 a 100, com duas casas (por exemplo `99.03`);
  - vem `null` num dia sem medição; mostre esse dia em cinza, como "sem dados";
  - os minutos de manutenção não contam contra a disponibilidade.
- **Inscrição:** o e-mail de confirmação e os avisos só saem a partir da M6. Até lá, a tela pode dizer "Você será avisado quando houver incidentes".

### MASTER: incidentes e manutenções

| Rota | Corpo |
| --- | --- |
| `GET /admin/status/incidentes` | — (os dos últimos 90 dias, incluindo os resolvidos) |
| `POST /admin/status/incidentes` | `{ tipo: "incidente" \| "manutencao", titulo, impacto: "degradado" \| "parcial" \| "fora" \| "manutencao", componentes: ["api", …], mensagem, inicioPrevisto?, fimPrevisto? }` |
| `POST /admin/status/incidentes/:id/atualizacoes` | `{ estado, mensagem, impacto? }`. O `estado` tem de ser válido para o tipo, e o `impacto` só muda num incidente. |

- Um incidente aberto pelo MASTER **sobrepõe** o estado automático dos componentes que ele lista.
- A manutenção exige `inicioPrevisto` e `fimPrevisto` (o fim depois do início) e o `impacto` `manutencao`. O `impacto` `manutencao` é exclusivo da manutenção; os componentes têm de ser chaves conhecidas (400 se não forem).

## Para a operação (não é do front)

- **Redis:** sem `REDIS_URL`, o batimento da API e os sinais do WhatsApp e da IA ficam no processo, e a página de status perde precisão.
- **Worker:** as checagens rodam no `crm.worker`, a cada minuto, e a purga roda de hora em hora. Sem o worker de pé, a página fica com a última checagem gravada.
