/**
 * @file ADAPTER: as execuções dos gatilhos de etapa (S2-F01, migration 0188) e as leituras de
 * usuários de que o motor precisa (quem responde pela ação e a equipe que pode ser responsável).
 * Sempre pela RLS do tenant e com `tenant_id` explícito. Não decide nada.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {object} LinhaDaExecucao
 * @property {string} id
 * @property {string} eventoId
 * @property {string} gatilhoId
 * @property {number} acaoIndice
 * @property {string} acaoTipo
 * @property {Record<string, unknown>} acao
 * @property {string} pipelineId
 * @property {string} etapa
 * @property {string | null} oportunidadeId
 * @property {string | null} pessoaId
 * @property {string | null} autorDoMovimentoId
 * @property {string} estado
 * @property {string | null} motivo
 * @property {Record<string, unknown>} resultado
 * @property {string | null} decididoPorId
 * @property {Date | null} decididoEm
 * @property {Date | null} concluidaEm
 * @property {Date} criadaEm
 * @property {string} quando  qual gatilho gerou a linha (`entrou_na_etapa`, `ganho`, `sem_resposta`)
 * @property {Date | null} executarEm  quando a ação agendada pode rodar (só `ganho`)
 * @property {Record<string, unknown>} contexto  só ids do que o gatilho viu (conversa, mensagem)
 */

const COLUNAS = Prisma.sql`
  id::TEXT,
  evento_id AS "eventoId",
  gatilho_id::TEXT AS "gatilhoId",
  acao_indice::INT AS "acaoIndice",
  acao_tipo AS "acaoTipo",
  acao,
  pipeline_id::TEXT AS "pipelineId",
  etapa,
  oportunidade_id::TEXT AS "oportunidadeId",
  pessoa_id::TEXT AS "pessoaId",
  autor_do_movimento_id::TEXT AS "autorDoMovimentoId",
  estado,
  motivo,
  resultado,
  decidido_por_id::TEXT AS "decididoPorId",
  decidido_em AS "decididoEm",
  concluida_em AS "concluidaEm",
  created_at AS "criadaEm",
  quando,
  executar_em AS "executarEm",
  contexto
`;

/** @template T @param {T[]} linhas @returns {T | null} */
const primeiro = (linhas) => linhas[0] ?? null;

/**
 * Reserva a execução de uma ação para um evento (a trava de idempotência): grava `processando` e
 * devolve a linha, ou `null` se esse evento já passou por esse gatilho e essa ação.
 *
 * @param {string} tenantId
 * @param {{ eventoId: string, gatilhoId: string, acaoIndice: number, acaoTipo: string,
 *   acao: object, pipelineId: string, etapa: string, oportunidadeId: string | null,
 *   pessoaId: string | null, autorDoMovimentoId: string | null, quando?: string,
 *   estado?: string, executarEm?: Date | null, contexto?: object }} dados
 * @returns {Promise<LinhaDaExecucao | null>}
 */
export function reservarExecucao(tenantId, dados) {
  const { quando = 'entrou_na_etapa', estado = 'processando', executarEm = null } = dados;

  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      INSERT INTO
        modulo_automacoes.execucoes (
          tenant_id,
          evento_id,
          gatilho_id,
          acao_indice,
          acao_tipo,
          acao,
          pipeline_id,
          etapa,
          oportunidade_id,
          pessoa_id,
          autor_do_movimento_id,
          quando,
          estado,
          executar_em,
          contexto
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.eventoId},
          ${dados.gatilhoId}::uuid,
          ${dados.acaoIndice}::SMALLINT,
          ${dados.acaoTipo},
          ${JSON.stringify(dados.acao)}::jsonb,
          ${dados.pipelineId}::uuid,
          ${dados.etapa},
          ${dados.oportunidadeId}::uuid,
          ${dados.pessoaId}::uuid,
          ${dados.autorDoMovimentoId}::uuid,
          ${quando},
          ${estado},
          ${executarEm}::timestamptz,
          ${JSON.stringify(dados.contexto ?? {})}::jsonb
        )
      ON CONFLICT (tenant_id, evento_id, gatilho_id, acao_indice) DO NOTHING
      RETURNING
        ${COLUNAS}
    `.then(primeiro),
  );
}

/**
 * Grava o fim de uma execução (estado, motivo e resultado). `deEstado` é a trava: só muda a linha
 * que ainda está nele (aprovar duas vezes não executa duas vezes).
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ deEstado: string, estado: string, motivo?: string | null, resultado?: object,
 *   decididoPorId?: string | null, concluir?: boolean, executarEm?: Date | null }} mudanca
 * @returns {Promise<LinhaDaExecucao | null>}
 */
export function mudarEstadoDaExecucao(tenantId, id, mudanca) {
  const { deEstado, estado, motivo = null, resultado, decididoPorId, concluir = true } = mudanca;
  const executarEm = mudanca.executarEm ?? null;

  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      UPDATE modulo_automacoes.execucoes
      SET
        estado = ${estado},
        motivo = ${motivo},
        executar_em = COALESCE(${executarEm}::timestamptz, executar_em),
        resultado = CASE
          WHEN ${resultado === undefined} THEN resultado
          ELSE ${JSON.stringify(resultado ?? {})}::jsonb
        END,
        decidido_por_id = CASE
          WHEN ${decididoPorId === undefined} THEN decidido_por_id
          ELSE ${decididoPorId ?? null}::uuid
        END,
        decidido_em = CASE
          WHEN ${decididoPorId === undefined} THEN decidido_em
          ELSE now()
        END,
        concluida_em = CASE
          WHEN ${concluir} THEN now()
          ELSE concluida_em
        END,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND estado = ${deEstado}
      RETURNING
        ${COLUNAS}
    `.then(primeiro),
  );
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<LinhaDaExecucao | null>}
 */
export function buscarExecucao(tenantId, id) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_automacoes.execucoes
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `.then(primeiro),
  );
}

/**
 * Anti-laço: outra execução do mesmo gatilho no mesmo negócio desde `desde` (que não foi pulada
 * nem descartada).
 *
 * @param {string} tenantId
 * @param {{ gatilhoId: string, oportunidadeId: string, desde: Date, excetoEvento: string }} consulta
 * @returns {Promise<boolean>}
 */
export async function gatilhoRodouNoNegocio(tenantId, consulta) {
  const linhas = /** @type {{ existe: boolean }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          EXISTS (
            SELECT
              1
            FROM
              modulo_automacoes.execucoes
            WHERE
              tenant_id = ${tenantId}::uuid
              AND oportunidade_id = ${consulta.oportunidadeId}::uuid
              AND gatilho_id = ${consulta.gatilhoId}::uuid
              AND evento_id <> ${consulta.excetoEvento}
              AND COALESCE(executar_em, created_at) >= ${consulta.desde}
              AND estado IN ('processando', 'executada', 'aguardando_aprovacao', 'falhou')
          ) AS existe
      `,
    )
  );

  return linhas[0]?.existe === true;
}

/**
 * Cascata: quantas execuções (de qualquer gatilho) o negócio teve desde `desde`.
 *
 * @param {string} tenantId
 * @param {{ oportunidadeId: string, desde: Date }} consulta
 * @returns {Promise<number>}
 */
export async function contarExecucoesDoNegocio(tenantId, { oportunidadeId, desde }) {
  const linhas = /** @type {{ total: number }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          count(*)::INT AS total
        FROM
          modulo_automacoes.execucoes
        WHERE
          tenant_id = ${tenantId}::uuid
          AND oportunidade_id = ${oportunidadeId}::uuid
          AND COALESCE(executar_em, created_at) >= ${desde}
          AND estado NOT IN ('pulada', 'agendada')
      `,
    )
  );

  return linhas[0]?.total ?? 0;
}

/**
 * Limite diário: mensagens automáticas da pessoa desde `desde` (enviadas ou em envio), menos a
 * própria execução.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, desde: Date, excetoId: string }} consulta
 * @returns {Promise<number>}
 */
export async function contarMensagensDaPessoa(tenantId, { pessoaId, desde, excetoId }) {
  const linhas = /** @type {{ total: number }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          count(*)::INT AS total
        FROM
          modulo_automacoes.execucoes
        WHERE
          tenant_id = ${tenantId}::uuid
          AND pessoa_id = ${pessoaId}::uuid
          AND acao_tipo = 'enviar_template'
          AND estado IN ('processando', 'executada')
          AND COALESCE(executar_em, created_at) >= ${desde}
          AND id <> ${excetoId}::uuid
      `,
    )
  );

  return linhas[0]?.total ?? 0;
}

/**
 * O histórico (auditoria) do tenant, os mais novos primeiro.
 *
 * @param {string} tenantId
 * @param {{ pipelineId?: string, estado?: string, limite: number }} consulta
 * @returns {Promise<LinhaDaExecucao[]>}
 */
export function listarExecucoes(tenantId, { pipelineId, estado, limite }) {
  const filtros = [
    Prisma.sql`tenant_id = ${tenantId}::uuid`,
    ...(pipelineId ? [Prisma.sql`pipeline_id = ${pipelineId}::uuid`] : []),
    ...(estado ? [Prisma.sql`estado = ${estado}`] : []),
  ];

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_automacoes.execucoes
      WHERE
        ${Prisma.join(filtros, ' AND ')}
      ORDER BY
        created_at DESC,
        id
      LIMIT
        ${limite}::INT
    `,
  );
}

/**
 * Descarta as ações agendadas do negócio (reabriu antes de vencer). Devolve quantas.
 *
 * @param {string} tenantId
 * @param {string} oportunidadeId
 * @param {string} motivo
 * @returns {Promise<number>}
 */
export async function descartarAgendadasDoNegocio(tenantId, oportunidadeId, motivo) {
  const linhas = /** @type {{ id: string }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        UPDATE modulo_automacoes.execucoes
        SET
          estado = 'descartada',
          motivo = ${motivo},
          concluida_em = now(),
          updated_at = now()
        WHERE
          tenant_id = ${tenantId}::uuid
          AND oportunidade_id = ${oportunidadeId}::uuid
          AND estado = 'agendada'
        RETURNING
          id::TEXT
      `,
    )
  );

  return linhas.length;
}

/**
 * As ações agendadas que já venceram (as mais antigas primeiro), sem tomar posse.
 *
 * @param {string} tenantId
 * @param {{ agora: Date, limite: number }} consulta
 * @returns {Promise<LinhaDaExecucao[]>}
 */
export function listarAgendadasVencidas(tenantId, { agora, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_automacoes.execucoes
      WHERE
        tenant_id = ${tenantId}::uuid
        AND estado = 'agendada'
        AND executar_em <= ${agora}::timestamptz
      ORDER BY
        executar_em,
        id
      LIMIT
        ${limite}::INT
    `,
  );
}

/**
 * Follow-ups já feitos na sequência: as rodadas (um `evento_id` cada) do gatilho para a pessoa
 * desde `desde` (a última resposta do cliente). Pulada e descartada não contam (nada saiu);
 * falhou conta (houve tentativa: não insiste em loop).
 *
 * @param {string} tenantId
 * @param {{ gatilhoId: string, pessoaId: string, desde: Date }} consulta
 * @returns {Promise<number>}
 */
export async function contarRodadasDeFollowUp(tenantId, { gatilhoId, pessoaId, desde }) {
  const linhas = /** @type {{ total: number }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          count(DISTINCT evento_id)::INT AS total
        FROM
          modulo_automacoes.execucoes
        WHERE
          tenant_id = ${tenantId}::uuid
          AND gatilho_id = ${gatilhoId}::uuid
          AND pessoa_id = ${pessoaId}::uuid
          AND quando = 'sem_resposta'
          AND created_at > ${desde}::timestamptz
          AND estado IN ('processando', 'executada', 'aguardando_aprovacao', 'falhou', 'agendada')
      `,
    )
  );

  return linhas[0]?.total ?? 0;
}

/**
 * As pessoas com passo por tempo ainda pendente (agendado ou aguardando aprovação).
 *
 * @param {string} tenantId
 * @returns {Promise<string[]>}
 */
export async function listarPessoasComPendentes(tenantId) {
  const linhas = /** @type {{ id: string }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT DISTINCT
          pessoa_id::TEXT AS id
        FROM
          modulo_automacoes.execucoes
        WHERE
          tenant_id = ${tenantId}::uuid
          AND pessoa_id IS NOT NULL
          AND quando <> 'entrou_na_etapa'
          AND estado IN ('agendada', 'aguardando_aprovacao')
      `,
    )
  );

  return linhas.map((linha) => linha.id);
}

/**
 * O cliente respondeu: descarta os passos por tempo pendentes criados antes da resposta.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, respondeuEm: Date, motivo: string }} consulta
 * @returns {Promise<number>}
 */
export async function descartarPendentesDaPessoa(tenantId, { pessoaId, respondeuEm, motivo }) {
  const linhas = /** @type {{ id: string }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        UPDATE modulo_automacoes.execucoes
        SET
          estado = 'descartada',
          motivo = ${motivo},
          concluida_em = now(),
          updated_at = now()
        WHERE
          tenant_id = ${tenantId}::uuid
          AND pessoa_id = ${pessoaId}::uuid
          AND quando <> 'entrou_na_etapa'
          AND estado IN ('agendada', 'aguardando_aprovacao')
          AND created_at < ${respondeuEm}::timestamptz
        RETURNING
          id::TEXT
      `,
    )
  );

  return linhas.length;
}

/**
 * Pessoas reativadas desde `desde`: a própria (o intervalo mínimo) ou as do gatilho (o teto por
 * dia; duas ações na mesma pessoa contam uma). Pulada e descartada não contam, nem as ações do
 * mesmo disparo (`excetoDisparo`: a tarefa não segura o template do mesmo gatilho e evento).
 *
 * @param {string} tenantId
 * @param {{ pessoaId?: string, gatilhoId?: string, desde: Date,
 *   excetoDisparo?: { eventoId: string, gatilhoId: string } | null }} consulta
 * @returns {Promise<number>}
 */
export async function contarReativacoes(tenantId, consulta) {
  const { pessoaId = null, gatilhoId = null, desde, excetoDisparo = null } = consulta;
  const linhas = /** @type {{ total: number }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          count(DISTINCT pessoa_id)::INT AS total
        FROM
          modulo_automacoes.execucoes
        WHERE
          tenant_id = ${tenantId}::uuid
          AND quando = 'sem_interacao'
          AND (
            ${pessoaId}::uuid IS NULL
            OR pessoa_id = ${pessoaId}::uuid
          )
          AND (
            ${gatilhoId}::uuid IS NULL
            OR gatilho_id = ${gatilhoId}::uuid
          )
          AND NOT (
            evento_id IS NOT DISTINCT FROM ${excetoDisparo?.eventoId ?? null}::text
            AND gatilho_id IS NOT DISTINCT FROM ${excetoDisparo?.gatilhoId ?? null}::uuid
          )
          AND COALESCE(executar_em, created_at) >= ${desde}::timestamptz
          AND estado NOT IN ('pulada', 'descartada')
      `,
    )
  );

  return linhas[0]?.total ?? 0;
}

/**
 * Um usuário do tenant (papel e se está ativo), ou `null`.
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @returns {Promise<{ id: string, papel: string, ativo: boolean } | null>}
 */
export function buscarUsuario(tenantId, usuarioId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id::TEXT,
        role AS papel,
        ativo
      FROM
        usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${usuarioId}::uuid
    `.then(primeiro),
  );
}

/**
 * A equipe que pode ser responsável por uma tarefa: DONO e OPERADOR ativos.
 *
 * @param {string} tenantId
 * @returns {Promise<string[]>}
 */
export async function listarIdsDaEquipe(tenantId) {
  const linhas = /** @type {{ id: string }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          id::TEXT
        FROM
          usuarios
        WHERE
          tenant_id = ${tenantId}::uuid
          AND ativo
          AND role IN ('DONO', 'OPERADOR')
      `,
    )
  );

  return linhas.map((linha) => linha.id);
}
