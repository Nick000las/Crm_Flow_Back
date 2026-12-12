# Agenda

Módulo do núcleo (`src/modules/nucleo/agenda`, chave `agenda`) para a empresa cadastrar **quem atende, o que atende e quando**. A equipe usa a agenda sem o bot; o atendimento a consome depois pelo C14. Esta entrega é o S2-B01: o cadastro e o cálculo de horários livres. **Não cria agendamento**: a reserva, com trava contra duplo agendamento, é o S2-B02.

Flag: `agenda.base` (toda rota exige a flag; o papel é conferido antes dela). Módulo contratado: `exigirModuloAtivo('agenda')`, aplicado pelo app. Leitura para qualquer papel do tenant; escrita só DONO e MASTER.

## Modelo de dados (schema `modulo_agenda`, migrations 0116 a 0118)

Toda tabela tem `tenant_id` com FK para `tenants` (cascata), RLS `tenant_isolation` com `USING` e `WITH CHECK`, `UNIQUE (tenant_id, id)` e FKs compostas por tenant. Não confundir com `modulo_agendamento` (esqueleto da 0001, sem uso).

| Tabela            | Para que serve                                                                                                            | Regras no banco                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recurso`         | O que se reserva: `profissional`, `sala` ou `unidade`. Pode apontar para uma unidade e, se profissional, um usuário.      | Nome único por tenant e tipo (sem diferenciar maiúscula); unidade não pertence a unidade; usuário só em profissional; excluir usuário ou unidade zera o vínculo. |
| `servico`         | O que se oferece: duração e intervalo depois do atendimento (minutos).                                                    | Nome único por tenant; duração de 5 a 1440; intervalo de 0 a 480.                                                                                                |
| `servico_recurso` | Quem atende cada serviço (N:N). Sem linha, o serviço não é oferecido naquele recurso.                                     | Excluir o recurso ou o serviço leva o vínculo.                                                                                                                   |
| `expediente`      | Expediente semanal por recurso: `dia_semana` (0 = domingo), `inicio_minutos` e `fim_minutos` (0 a 1440) no relógio local. | Intervalos do mesmo dia não se sobrepõem (`EXCLUDE gist`). Madrugada que passa da meia-noite se cadastra em dois dias.                                           |
| `bloqueio`        | Férias, feriado ou pontual, como intervalo de instantes (`timestamptz`). `recurso_id` nulo = a empresa inteira.           | `inicio < fim`. Bloqueio de unidade vale também para os recursos dela (regra do service). `motivo` é texto livre da equipe, nunca nome de cliente.               |
| `regra`           | AG-06 por escopo: `recurso_id` nulo é o padrão da empresa; com recurso, é a exceção que substitui o padrão inteiro.       | Uma linha por escopo (índices únicos parciais).                                                                                                                  |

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

Ponto de encaixe do S2-B02 e do S2-B04: `agendamentos` e `ocupacoes` chegam por `opcoes` do service. Mande todos os agendamentos dos dias locais tocados pela janela, para o limite por dia ficar certo.

## Testes

- `agenda/services/horarios-livres.test.js`: unitário (fusos, viradas de dia, horário de verão, limite por dia, antecedência).
- `agenda/agenda.db.test.js`: banco (`CRM_DB_TESTS=1`): isolamento entre tenants, RLS, FKs, validações, horários ponta a ponta.
- Gates: `test:rls-coverage`, `test:tenant-isolation`, `test:fk-coverage`.
