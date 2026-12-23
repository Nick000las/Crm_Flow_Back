# Agenda

Módulo do núcleo (`src/modules/nucleo/agenda`, chave `agenda`) para a empresa cadastrar **quem atende, o que atende e quando**. A equipe usa a agenda sem o bot; o atendimento a consome depois pelo C14. O S2-B01 entregou o cadastro e o cálculo de horários livres; o S2-B02, a **reserva** com trava contra duplo agendamento e a API pública (C14 v1, em `docs/bot/contratos.md`).

Flag: `agenda.base` (toda rota exige a flag; o papel é conferido antes dela). Módulo contratado: `exigirModuloAtivo('agenda')`, aplicado pelo app. Leitura para qualquer papel do tenant; escrita só DONO e MASTER.

## Modelo de dados (schema `modulo_agenda`, migrations 0116 a 0118, 0143 e 0144)

Toda tabela tem `tenant_id` com FK para `tenants` (cascata), RLS `tenant_isolation` com `USING` e `WITH CHECK`, `UNIQUE (tenant_id, id)` e FKs compostas por tenant. Não confundir com `modulo_agendamento` (esqueleto da 0001, sem uso).

| Tabela            | Para que serve                                                                                                            | Regras no banco                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recurso`         | O que se reserva: `profissional`, `sala` ou `unidade`. Pode apontar para uma unidade e, se profissional, um usuário.      | Nome único por tenant e tipo (sem diferenciar maiúscula); unidade não pertence a unidade; usuário só em profissional; excluir usuário ou unidade zera o vínculo. |
| `servico`         | O que se oferece: duração e intervalo depois do atendimento (minutos).                                                    | Nome único por tenant; duração de 5 a 1440; intervalo de 0 a 480.                                                                                                |
| `servico_recurso` | Quem atende cada serviço (N:N). Sem linha, o serviço não é oferecido naquele recurso.                                     | Excluir o recurso ou o serviço leva o vínculo.                                                                                                                   |
| `expediente`      | Expediente semanal por recurso: `dia_semana` (0 = domingo), `inicio_minutos` e `fim_minutos` (0 a 1440) no relógio local. | Intervalos do mesmo dia não se sobrepõem (`EXCLUDE gist`). Madrugada que passa da meia-noite se cadastra em dois dias.                                           |
| `bloqueio`        | Férias, feriado ou pontual, como intervalo de instantes (`timestamptz`). `recurso_id` nulo = a empresa inteira.           | `inicio < fim`. Bloqueio de unidade vale também para os recursos dela (regra do service). `motivo` é texto livre da equipe, nunca nome de cliente.               |
| `regra`           | AG-06 por escopo: `recurso_id` nulo é o padrão da empresa; com recurso, é a exceção que substitui o padrão inteiro.       | Uma linha por escopo (índices únicos parciais).                                                                                                                  |
| `reserva`         | O agendamento (S2-B02): recurso, serviço, pessoa do CRM (só o id), início, fim, `ocupado_ate` (fim + intervalo), estado.  | `EXCLUDE gist` contra sobreposição no mesmo recurso enquanto ativa; chave de idempotência única por tenant; sem DELETE para o `app_tenant`; recurso sem cascata. |
| `agenda_event`    | Eventos do C1 da agenda (`agenda.reserva_*`), gravados na transação da mudança.                                           | Append-only (trigger); payload só com ids, códigos e instantes.                                                                                                  |

O **fuso** é o de `tenants.fuso_horario` (padrão `America/Sao_Paulo`): o expediente e o "dia" do limite por dia são lidos nesse relógio.

## Regra AG-06

- `antecedenciaMinimaMinutos`: só agenda daqui a, no mínimo, isso (início >= agora + mínima).
- `antecedenciaMaximaDias`: só agenda até agora + N dias de 24 h; `null` = sem limite.
- `limitePorDia`: máximo de agendamentos ativos por dia **local**; `null` = sem limite.
- Precedência: regra do recurso, depois a da empresa, depois `REGRA_PADRAO` (0 min, 90 dias, sem limite). A exceção do recurso substitui a padrão inteira, não campo a campo.

## Rotas (`/agenda/...`)

Respostas no envelope padrão `{ statusCode, data }`; erros no contrato do README (400 `VALIDATION_ERROR` com `fields`, 404 `RESOURCE_NOT_FOUND`, 409 `RESOURCE_CONFLICT`, 403 `FEATURE_NOT_ENABLED`).

| Método e rota                                                         | Papel          | O que faz                                                                                                        |
| --------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------- |
| `GET /recursos?tipo=&ativo=&busca=&pagina=&porPagina=`                | todos          | Página `{ itens, total, pagina, porPagina }` (até 100 por página).                                               |
| `GET /recursos/:id`                                                   | todos          | Um recurso.                                                                                                      |
| `POST /recursos`, `PATCH /recursos/:id`, `DELETE /recursos/:id`       | gestão         | CRUD. O tipo não muda depois de criado. Desativar é `PATCH { ativo: false }`.                                    |
| `GET` e `PUT /recursos/:id/expediente`                                | todos / gestão | `{ intervalos: [{ diaSemana, inicio: "HH:MM", fim }] }`; o PUT troca o expediente inteiro ("24:00" só como fim). |
| `GET /recursos/:id/regras`                                            | todos          | A regra efetiva do recurso e a `origem` (`recurso`, `empresa` ou `padrao`).                                      |
| `PUT` e `DELETE /recursos/:id/regras`                                 | gestão         | Define ou tira a exceção do recurso.                                                                             |
| `GET /recursos/:id/horarios-livres?servicoId=&de=&ate=&passoMinutos=` | todos          | `{ fuso, horarios: [{ inicio, fim, data }] }`, janela de até 62 dias.                                            |
| `GET /servicos?ativo=&busca=&recursoId=&pagina=&porPagina=`           | todos          | Página de serviços, cada um com `recursoIds`.                                                                    |
| `GET /servicos/:id`, `POST`, `PATCH /:id`, `DELETE /:id`              | todos / gestão | CRUD de serviço.                                                                                                 |
| `PUT /servicos/:id/recursos` `{ recursoIds }`                         | gestão         | Troca quem atende o serviço (ids repetidos contam uma vez; recurso de outro tenant dá 400).                      |
| `GET /bloqueios?recursoId=&tipo=&de=&ate=&pagina=&porPagina=`         | todos          | Página de bloqueios, do mais recente ao mais antigo; `de` e `ate` pegam o que encosta no período.                |
| `GET /bloqueios/:id`, `POST`, `PATCH /:id`, `DELETE /:id`             | todos / gestão | CRUD de bloqueio. Instantes em ISO 8601 com fuso.                                                                |
| `GET /regras`, `PUT /regras`                                          | todos / gestão | Lê `{ padrao, padraoDoSistema, porRecurso }`; o PUT define o padrão da empresa.                                  |

Os logs das rotas não levam corpo nem nome de cliente; o módulo não grava dado pessoal (o `usuarioId` é só uma referência).

## Horários livres: `calcularHorariosLivres`

Função pura em `agenda/services/horarios-livres.js` (sem banco, sem relógio: `agora` é parâmetro). O service `listarHorariosLivres(tenantId, pedido, opcoes)` carrega os dados e a chama.

```js
calcularHorariosLivres({
  fuso, // IANA do tenant
  janela, // { inicio, fim }: só saem horários que cabem inteiros nela
  agora, // referência das antecedências
  servico, // { duracaoMinutos, intervaloMinutos? }
  expediente, // [{ diaSemana, inicioMinutos, fimMinutos }] no relógio local
  bloqueios, // [{ inicio, fim }]
  agendamentos, // [{ inicio, fim, intervaloMinutos? }] ativos: ocupam e contam no limite por dia
  ocupacoes, // [{ inicio, fim }] ocupado de fora (Google Agenda): ocupa, não conta no limite
  regra, // { antecedenciaMinimaMinutos, antecedenciaMaximaDias, limitePorDia } (AG-06)
  passoMinutos, // grade dos inícios; padrão = a duração (mínimo 5)
}); // -> [{ inicio, fim, data }]  ISO em UTC; data = dia local AAAA-MM-DD
```

Regras: o expediente vale no relógio local (09:00 é 09:00 também no horário de verão); hora que não existe no salto do relógio não gera horário; o intervalo do serviço vale depois do atendimento e o do agendamento existente também; bloqueio e ocupação que só tocam a borda não atrapalham; o dia do limite é o dia local do início; entrada inválida lança `RangeError`.

Ocupação externa (S2-B04): o ocupado do Google Calendar vinculado ao recurso entra como `ocupacoes` pelo próprio service (ver "Google Calendar" abaixo); `opcoes.ocupacoes` ainda soma outras. Os `agendamentos` são as reservas ativas (S2-B02), carregadas pelo próprio service para todos os dias locais tocados pela janela.

## Reservas (S2-B02, C14 v1)

API pública `obterApiPublica('agenda')` (as rotas HTTP estão no S2-B08 e no S2-B03): `consultarDisponibilidade`, `encontrarRecursoEServico`, `reservarHorario`, `confirmarReserva`, `cancelarReserva`, `remarcarReserva`, `obterReserva`, `expirarReservasPendentes`. O contrato completo (entrada, estados, erros, eventos) está no C14 de `docs/bot/contratos.md`.

- **Estados:** `pendente_confirmacao` (segura o horário até `expira_em`), `confirmada`, `cancelada` (`cliente`, `equipe` ou `expirada`). Ocupam o horário a confirmada e a pendente não vencida.
- **Regras ao gravar:** as mesmas do cálculo de horários livres, conferidas por `avaliarHorario` (função pura): passado, antecedência mínima e máxima, expediente (o atendimento inteiro num turno), bloqueio (recurso, unidade, empresa), ocupado (com intervalos) e limite por dia local. Recusa: 409 com `details.motivo`.
- **Trava:** `EXCLUDE gist` em `(tenant_id, recurso_id, tstzrange(inicio, ocupado_ate))` no banco, mais `pg_advisory_xact_lock` por tenant e recurso na transação do service (serializa o mesmo recurso, dá o motivo certo e protege o limite por dia).
- **Idempotência:** a mesma `chaveDeIdempotencia` com o mesmo recurso e início devolve a reserva existente, sem segundo evento.
- **Recurso com reserva** (de qualquer estado) não se exclui: 409, desative.

O bot usa a API pelas ferramentas `consultar_disponibilidade`, `agendar_horario`, `confirmar_agendamento`, `remarcar_agendamento` e `cancelar_agendamento` (C13), desligadas por padrão em cada tenant; nenhuma muda a etapa do negócio nem o estado do bot (decisão 7). Ver "Agendamento pelo bot" abaixo.

## Agendamento pelo bot (S2-B05)

O bot oferece horários, reserva, pede a confirmação do cliente e confirma, em até 4 trocas: o cliente pede → o bot consulta a agenda e oferece até 3 horários **na mesma resposta** (laço de leitura) → o cliente escolhe → o bot reserva o horário (pendente, segura por 60 min) e pergunta "posso confirmar quarta às 15h?" → o cliente diz "sim" → confirmada.

- **Quem faz o quê sozinho (padrão "Pede minha aprovação" em todas; o dono libera):** consultar, reservar e confirmar podem ir até "Faz sozinho" (reversíveis; a pendente expira sozinha). Remarcar e cancelar ficam no máximo em "Pede minha aprovação": remarcar libera o horário antigo, que outro cliente pode pegar; cancelar não se desfaz.
- **Segurança:** o bot só mexe em reservas **da pessoa da conversa**, conferido em código (o modelo não escolhe pessoa nem reserva). Só confirma a pendente que ele mesmo reservou **nesta conversa**, numa troca anterior ao "sim". Pedidos como "cancele a reserva do João" não funcionam.
- **Horário que não serve** (ocupado, bloqueado, fora do expediente, passado): o bot responde em linguagem natural com até 3 alternativas.
- **O bot vê os agendamentos do cliente** (até 5 próximos, com o que aguarda o "sim") enquanto uma ferramenta que mexe em reserva está liberada.
- Fora do piloto automático tudo vira sugestão para a equipe; no modo observação só registra.
- `reservasAtivasDaPessoa` (API pública, aditiva) lista as próximas reservas ativas da pessoa. A tabela `modulo_atendimento.agendamentos_do_bot` (migration `0153`) liga cada reserva feita pelo bot à conversa e à rodada.

Contrato completo: "C13 v1.1 e C14 v1.2" em `docs/bot/contratos.md`.

## Reservas pela equipe na ficha da pessoa (S2-B08)

Rotas HTTP finas sobre o C14 (que não mudou), atrás da flag `agenda.base`. Sem migration nova: a listagem usa o índice `idx_agenda_reserva_pessoa`, que já existia. Código: `agenda/controllers/reservas.controller.js`, `schemas/reservas.schema.js`, `services/reservas-da-equipe.service.js`, `adapters/agenda-reservas-da-pessoa.repository.js`.

| Método e rota                                        | Papel                  | O que faz                                                                                                                                                                                                                        |
| ---------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /agenda/pessoas/:pessoaId/reservas?limite=`     | todos                  | `{ fuso, proximas, passadas }`. `limite` por bloco: padrão 20, máximo 50. Cada reserva traz `recursoNome` e `servicoNome`.                                                                                                       |
| `GET /agenda/oportunidades/:oportunidadeId/reservas` | todos                  | Mesmo formato, só com as reservas vinculadas ao negócio (S3-A02: o bot e a equipe vinculam quando a pessoa tem exatamente um negócio em aberto; a equipe vincula o escolhido em "mover ao agendar"). Funil oculto ao papel: 404. |
| `POST /agenda/reservas`                              | DONO, MASTER, OPERADOR | Corpo `{ pessoaId, recursoId, servicoId, inicio, chaveDeIdempotencia? }` (estrito). Responde `{ reserva, criada, atividadeRegistrada }`: 201 se criou, 200 se a chave repetiu.                                                   |
| `POST /agenda/reservas/:id/cancelar`                 | DONO, MASTER, OPERADOR | Cancela com motivo `equipe`. Responde `{ reserva, mudou, atividadeRegistrada }`; já cancelada dá `mudou: false`, sem erro.                                                                                                       |
| `POST /agenda/reservas/:id/remarcar` `{ inicio }`    | DONO, MASTER, OPERADOR | Muda o início no mesmo recurso e duração. Responde `{ reserva, mudou, atividadeRegistrada }`; mesmo horário dá `mudou: false`.                                                                                                   |

- **Listas:** `proximas` são confirmadas e pendentes que ainda vão acontecer (a mais próxima primeiro); `passadas` são as que já passaram, canceladas ou expiradas (a mais recente primeiro). Pendente vencida aparece como cancelada por expiração, mesmo antes da varredura gravar.
- **Agendar:** a reserva nasce `confirmada`, com origem `equipe` e o usuário como autor, pelas mesmas regras e trava do bot (409 com `details.motivo` se o horário não está mais livre). Sem `chaveDeIdempotencia`, o service gera uma.
- **Visibilidade:** a pessoa passa por `pessoaVisivelParaOPapel` do CRM (C3 v3). Pessoa inexistente ou oculta ao papel (funil oculto) dá 404, na listagem e ao agendar. Cancelar e remarcar conferem a pessoa da reserva; reserva sem pessoa (do bot, ainda sem identificação) é da agenda e a equipe mexe.
- **Linha do tempo (melhor esforço):** agendar, cancelar e remarcar (só quando algo mudou) registram uma atividade `reuniao` na pessoa pelo C3 `registrarAtividade`. Flag `crm.atividades` desligada, tipo removido ou ação negada NÃO desfazem a reserva: `atividadeRegistrada: false`. A atividade leva `origem: 'agenda'` (`crm_activity.origem`, migration 0222) e a ficha não a repete na aba Atividades, que já tem a seção Agendamentos; as registradas antes da 0222 ficam sem origem e continuam na aba.
- **Fora daqui:** mover a oportunidade. A tela usa o caminho humano normal do CRM, com as regras de Ganho, Perdido e campos obrigatórios.

## Google Calendar (S2-B04, decisão D-S2-4)

A Matiz é a **fonte da verdade** das reservas. A integração é bidirecional em escopo limitado e por usuário: cada pessoa da equipe conecta o próprio Google em **Configurações → Minha conta → Google Calendar** e escolhe, para o recurso dela (ou, se for DONO, para qualquer recurso), um calendário da própria conta.

- **Leitura (bloqueio externo):** os eventos ocupados do calendário vinculado bloqueiam horário na Matiz (entram como `ocupacoes` no cálculo puro, sem contar no limite por dia). Guardamos **só o intervalo e o id do evento** (`google_ocupado`), nunca título, descrição ou convidados. Cache de 2 min; se o Google falhar, vale o último cache e a consulta avisa `google_indisponivel`. A reserva **nunca** trava por causa do Google.
- **Escrita:** ao **confirmar** uma reserva, o evento "Reserva na Matiz: <serviço>" é criado no calendário do recurso; remarcar atualiza; cancelar remove. Pendente não vai ao Google. Por fila (outbox `google_sincronizacao` + consumidor `agenda_google` do C1 + `pnpm worker:agenda`), com espera crescente e estado por reserva (`pendente`, `sincronizada`, `falhou`); a tela mostra pendências e falhas e tem "Tentar de novo".
- **Segurança e LGPD:** escopo mínimo (`calendar.calendarlist.readonly` e `calendar.events`), `state` assinado com validade de 10 min (anti-CSRF, preso ao tenant e ao usuário), PKCE S256, tokens cifrados (AES-256-GCM, versão da chave para rotação), nunca em log nem em resposta. Conectar, desconectar e "precisa reconectar" vão para o `audit_log`. RLS e FK de tenant nas quatro tabelas novas. Token revogado ou senha trocada no Google vira estado `reautorizar` (a tela pede para reconectar), nunca erro 500. Desconectar revoga o acesso no Google, apaga os tokens e os vínculos; os eventos já criados ficam no Google.
- **Sem credenciais** no ambiente, a integração fica desligada: a tela mostra "Integração não configurada neste ambiente" e nada muda na agenda.

Contrato completo: C14 v1.1 em `docs/bot/contratos.md`.

### Passo a passo para ligar as credenciais reais

1. No [Google Cloud Console](https://console.cloud.google.com/), crie (ou escolha) um projeto e ative a **Google Calendar API** (APIs e serviços → Biblioteca).
2. Em **APIs e serviços → Tela de consentimento OAuth**: tipo **Externo** (ou Interno, se for Google Workspace só da empresa), nome do app, e-mail de suporte, domínio do front e da API em "Domínios autorizados". Em **Escopos**, adicione só `.../auth/calendar.calendarlist.readonly` e `.../auth/calendar.events`. Enquanto o app estiver em "Teste", cadastre em **Usuários de teste** os e-mails que vão conectar; para todos os clientes, publique o app (o Google pede verificação por causa do escopo `calendar.events`, que é sensível).
3. Em **Credenciais → Criar credenciais → ID do cliente OAuth**, tipo **Aplicativo da Web**. Em **URIs de redirecionamento autorizados**, cadastre exatamente a URL pública do callback da API: `https://<api>/public/agenda/google/callback` (uma por ambiente: produção, homologação, `http://localhost:3000/public/agenda/google/callback` no desenvolvimento).
4. Copie o **ID do cliente** e a **chave secreta** para o `.env` da API (nunca para o front):
   - `GOOGLE_CLIENT_ID=...`
   - `GOOGLE_CLIENT_SECRET=...`
   - `GOOGLE_REDIRECT_URI=https://<api>/public/agenda/google/callback` (igual à do passo 3)
   - `GOOGLE_TOKEN_KEY=` 32 bytes em base64: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Guarde-a como segredo: sem ela, os tokens guardados não se abrem e todos precisam reconectar.
   - `FRONTEND_URL` precisa apontar para o front (o callback devolve o navegador para `/configuracoes`).
5. Reinicie a API e suba o worker: `pnpm worker:agenda` (sem ele a leitura funciona, mas a escrita no Google fica pendente).
6. No front, em Configurações → Minha conta → Google Calendar, clique em **Conectar**, autorize, escolha o calendário de cada recurso e faça uma reserva confirmada de teste: o evento deve aparecer no Google em até ~20 s; um evento criado direto no Google deve sumir dos horários livres em até 2 min.

**Rotação da chave:** ponha a chave atual em `GOOGLE_TOKEN_KEY_ANTERIOR`, a nova em `GOOGLE_TOKEN_KEY` e some 1 em `GOOGLE_TOKEN_KEY_VERSAO`; cada conexão é recifrada na próxima renovação do token (cerca de 1 h de uso). Depois de alguns dias, tire a anterior (quem não renovou precisará reconectar).

**O que só se valida com credenciais reais:** a tela de consentimento, a troca de código com PKCE, a renovação, a revogação e as chamadas da Calendar API (o provedor real `google/adapters/google-calendar.provider.js` usa `fetch` e não tem teste de rede; os testes usam o provedor falso injetável).

## Tela da agenda: leitura por período e recurso (S2-B03)

Duas rotas de leitura, finas, sobre as mesmas tabelas do C14 (que não mudou), atrás da flag `agenda.base` (e do módulo `agenda`, conferido por `#api/app.js`). Qualquer papel do tenant lê. Sem migration: usa os índices que já existiam. Código: `agenda/controllers/quadro.controller.js`, `schemas/quadro.schema.js`, `services/quadro.service.js`, `adapters/agenda-quadro.repository.js`.

| Método e rota                               | O que faz                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /agenda/reservas?de=&ate=&recursoId=`  | `{ fuso, de, ate, itens, truncado }`: as reservas (todos os estados) que tocam `[de, ate)`. `de` e `ate` são `AAAA-MM-DD` (dia local do tenant) ou ISO com fuso; `ate` é exclusivo. No máximo 31 dias (senão 400), ordem estável `inicio, recurso, id`, corte em 2000 (`truncado: true`).                                                                                                                                                                                             |
| `GET /agenda/quadro?data=&dias=&recursoId=` | `{ fuso, dias, recursos, reservas, truncado }`: tudo o que a grade precisa numa chamada. `dias` de 1 a 31 (padrão 1) a partir de `data` (`AAAA-MM-DD`); cada dia traz `inicio` e `fim` (ISO) no fuso do tenant, então a tela não faz conta de fuso. `recursos` são os ativos (ou o pedido) com `expediente` semanal (`"HH:MM"`, 0 = domingo) e `bloqueios` que valem para cada um, com `escopo` `recurso`, `unidade` ou `empresa`. `recursoId` de outro tenant ou inexistente dá 404. |

- **Reserva na tela:** os campos de `formatarReserva` mais `recursoNome`, `servicoNome` e `pessoaNome`. A pendente vencida aparece como cancelada por expiração. **Só o nome exibível da pessoa** sai (o CRM aplica o campo oculto ao papel: `pessoaNome: null`); telefone e e-mail nunca saem desta rota. CRM indisponível ou não contratado deixa os nomes em branco, a agenda segue.
- **Tenant:** toda query passa por `getTenantClient` (RLS) e filtra `tenant_id`; o nome da pessoa vem pela API pública do CRM (`buscarPessoasParaVinculo`, por ids, em blocos de 20), nunca por join entre módulos.
- **Cancelar com motivo:** `POST /agenda/reservas/:id/cancelar` aceita o corpo opcional `{ motivo: 'cliente' | 'equipe' }` (padrão `equipe`; `expirada` é só do sistema). Mudança aditiva na rota do S2-B08.
- **Papéis:** as rotas de escrita do S2-B08 aceitam DONO, MASTER e OPERADOR. A **tela** do front trata o MASTER como só leitura (decisão de produto do S2-B03); se o produto quiser o mesmo no back, é trocar `PAPEIS_DA_EQUIPE_NA_AGENDA` em `controllers/acesso.js`.
- **Fora daqui:** o ocupado do Google Calendar não entra no quadro (ele já derruba os horários livres, que a tela pede por `GET /recursos/:id/horarios-livres`).

## Confirmação, lembrete e anamnese (S2-B06 e S2-B07)

Contrato técnico em [C14 v1.3](../bot/contratos.md). O que o produto faz:

- **Ao agendar,** o cliente recebe a confirmação (data, hora, serviço e profissional). **Endereço, link do mapa e preparo (S3-A03, migration 0207):** a unidade tem `endereco` (até 300) e `linkDoMapa` (até 500, só `https://`); o serviço tem `instrucoesDePreparo` (até 1000). A confirmação e o lembrete em texto livre (dentro da janela de 24 h) levam o que houver: a unidade é a do recurso da reserva (ou o próprio recurso, se for uma unidade); sem unidade não vai endereço (não há endereço da empresa cadastrado). A formatação do WhatsApp é retirada desses textos e, na mensagem com botões (1024 caracteres), o preparo é o que se corta. **Os templates aprovados pela Meta não mudam** e não levam esses dados.
- **Na véspera** (nasce **desligado** em cada tenant; o dono escolhe 24 h, 2 h ou desligado em Atendimento › Configurações › Lembretes) o cliente recebe o lembrete com dois botões. "Confirmo" marca a presença como confirmada pelo cliente (a reserva continua `confirmada`; não muda a etapa do negócio nem pausa o bot). "Quero remarcar" devolve a conversa ao bot com os dados do agendamento, para oferecer novos horários.
- **Nunca de madrugada:** o envio respeita o horário de atendimento do tenant (sem cadastro, 08:00 às 20:00). Reserva cancelada ou remarcada antes do envio não gera lembrete; reserva passada, também não. Quem pediu para não receber mensagens ou foi anonimizado não recebe.
- **Anamnese:** o dono liga "enviar a anamnese X horas antes" para todos os serviços ou por serviço. O cliente recebe o link pessoal do formulário; quem já preencheu não recebe de novo. A reserva e a ficha mostram "anamnese: pendente | enviada | preenchida", e a "presença" (confirmou, pediu para remarcar).
- **Equipe vê o que não saiu:** "não enviado: janela de 24 horas fechada e sem template" aparece na reserva.

### Fora da janela de 24 horas: template da Meta (pendência humana)

O WhatsApp só permite texto livre até 24 horas depois da última mensagem do cliente. Fora disso é preciso um **template de utilidade aprovado pela Meta**. A aprovação é feita pelo dono no Gerenciador do WhatsApp (de minutos a dias) e **não é automática**. Depois de aprovado, o dono informa nome, idioma e a ordem das variáveis em Lembretes › "Template da Meta". Sem template, o lembrete só sai com a janela aberta; fora dela fica "não enviado: janela fechada" e é conferido de novo a cada 15 minutos até a reserva começar.

Cadastre como categoria **Utilidade** (nunca Marketing), idioma `pt_BR`. As variáveis são tipadas e vão **na ordem** de {{1}}, {{2}}…

| Template sugerido            | Corpo                                                                                                                                | Variáveis, na ordem             | Botões (resposta rápida)                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- | ------------------------------------------ |
| `confirmacao_de_agendamento` | Olá, {{1}}! Seu agendamento de {{2}} está confirmado para {{3}} às {{4}}. Se precisar remarcar ou cancelar, responda esta mensagem.  | nome, servico, data, hora       | nenhum                                     |
| `lembrete_de_agendamento`    | Olá, {{1}}! Lembrete do seu agendamento de {{2}}: {{3}} às {{4}}. Você confirma a sua presença?                                      | nome, servico, data, hora       | "Confirmo", "Quero remarcar" (nesta ordem) |
| `anamnese_antes_da_consulta` | Olá, {{1}}! Para agilizar o seu atendimento de {{2}} em {{3}} às {{4}}, preencha o formulário pelo seu link pessoal: {{5}} Obrigado! | nome, servico, data, hora, link | nenhum                                     |

Exemplos para o formulário da Meta: nome `Maria`, serviço `Consulta`, data `qua, 04/03/2026`, hora `14:00`, link `https://app.exemplo.com.br/f/abc123`. O texto sugerido também aparece na tela, com botão "Usar o modelo sugerido".

Pendências humanas: (1) cadastrar e obter a aprovação dos três templates na Meta; (2) ligar o lembrete em cada tenant, e a confirmação nos tenants criados antes da migration 0207, depois de cadastrar os templates. Sem configuração salva, o lembrete é desligado; a confirmação imediata é ligada só em tenant criado depois da migration 0207 (`tenants.confirmacao_agenda_padrao`) e desligada nos demais.

## Oferta de remarcação antes de cancelar (VEN-12, S3-F05)

Migration `0220` (só cria `ofertas_de_retencao`). Código ainda sem commit. Contrato em `docs/bot/contratos.md`.

- **O que faz:** quando o cliente pede para cancelar uma reserva pela conversa, o bot **oferece remarcar antes**. O cancelamento não sai na primeira vez.
- **Quando o cancelamento segue:** se o cliente recusa a remarcação, insiste no cancelamento, ou se não há como oferecer (remarcar desligada ou bloqueada, sem pessoa ou reserva encontrada, erro de leitura ou de gravação). O cliente nunca fica barrado.
- **Uma oferta por conversa e reserva:** a mesma rodada repetida (job repetido) continua sendo o primeiro pedido; qualquer outra rodada é o cliente insistindo.
- **Só com as duas ferramentas em uso:** `cancelar_agendamento` e `remarcar_agendamento` precisam estar ligadas (não desligadas nem bloqueadas). No simulador, a resposta é a mesma, sem gravar. Em modo observação, não há roteiro.

## Testes

- `agenda/services/horarios-livres.test.js`: unitário (fusos, viradas de dia, horário de verão, limite por dia, antecedência).
- `agenda/agenda.db.test.js`: banco (`CRM_DB_TESTS=1`): isolamento entre tenants, RLS, FKs, validações, horários ponta a ponta.
- `agenda/services/reservas.test.js`: unitário de `avaliarHorario`, `lerInstante` e dos eventos.
- `agenda/reservas.db.test.js`: banco (`CRM_DB_TESTS=1`): o teste 8 (20 reservas simultâneas no mesmo horário, exatamente 1 vence), a trava do banco sem o service, idempotência em paralelo, RLS, bloqueio, expediente, passado, antecedência, limite por dia em paralelo, fuso, pendente que expira, cancelar e remarcar com eventos.
- `atendimento/ferramentas/ferramentas-da-agenda.test.js` e `ferramentas-da-agenda.db.test.js`: as ferramentas do bot pelo motor do C13.
- `atendimento/ferramentas/agendamento-pelo-bot.db.test.js` (`CRM_DB_TESTS=1`), `ferramentas-da-agenda.b05.test.js`, `bot/services/orquestrador.laco-de-leitura.test.js` e `laco-de-leitura.tokens.test.js`: o agendamento pelo bot (S2-B05), de ponta a ponta, com concorrência, isolamento e injeção.
- `agenda/google/google.test.js`, `google/controllers/google.routes.test.js` e `agenda/google/google.db.test.js` (`CRM_DB_TESTS=1`): o Google Calendar com provedor falso, incluindo o teste 12 (token cifrado no banco, nunca em resposta ou log).
- `agenda/services/quadro.service.test.js`, `controllers/quadro.routes.test.js` (unitários) e `agenda/quadro.db.test.js` (`CRM_DB_TESTS=1`): a leitura da tela (S2-B03): janela de 31 dias, ordem estável, estados, bloqueios por escopo, nome da pessoa sem dado pessoal, isolamento entre tenants e papéis.
- `atendimento/lembretes/*.test.js` e `lembretes.db.test.js` (`CRM_DB_TESTS=1`): confirmação, lembrete, botões e anamnese (S2-B06 e S2-B07), com relógio e provedor injetados.
- Gates: `test:rls-coverage`, `test:tenant-isolation`, `test:fk-coverage`.
