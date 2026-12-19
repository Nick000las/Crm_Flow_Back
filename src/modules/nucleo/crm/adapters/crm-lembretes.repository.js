/**
 * @file ADAPTER: lembretes de tarefas do CRM (M6.2, migration 0115) — configuração do e-mail
 * para respostas, regras por tipo de tarefa, trava/histórico de envios e opt-out público de
 * e-mail. Toda query roda em `getTenantClient` sob RLS.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { CANAIS_LEMBRETE, ESTADO_ENVIO_LEMBRETE, LEMBRETES } from '../constants.js';

const FIRST_RESULT_INDEX = 0;

/**
 * @typedef {{ email_resposta: string | null, updated_at: Date }} ConfigLembreteLinha
 * @typedef {{
 *   id: string, tipo_atividade: string, canal: string, antecedencia_minutos: number,
 *   assunto: string | null, texto: string | null, ativo: boolean,
 *   created_at: Date, updated_at: Date,
 * }} RegraLembreteLinha
 * @typedef {{
 *   id: string, regra_id: string | null, canal: string, antecedencia_minutos: number,
 *   agendada_para: Date, destinatario: string | null, estado: string,
 *   motivo: string | null, erro: string | null, enviado_em: Date | null, created_at: Date,
 * }} EnvioLembreteLinha
 * @typedef {{
 *   regra_id: string, canal: string, antecedencia_minutos: number,
 *   assunto: string, texto: string, atividade_id: string, atividade_titulo: string,
 *   agendada_para: Date, autor_ativo_id: string | null,
 *   lead_id: string, lead_nome: string, lead_primeiro_nome: string | null,
 *   lead_email: string | null, email_opt_out_at: Date | null, ja_superada: boolean,
 * }} ElegivelLembreteLinha
 */

/**
 * @param {string} tenantId
 * @returns {Promise<ConfigLembreteLinha | undefined>}
 */
export function buscarConfigLembretes(tenantId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        email_resposta,
        updated_at
      FROM
        modulo_crm.crm_lembrete_config
      WHERE
        tenant_id = ${tenantId}::uuid
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

/**
 * @param {string} tenantId
 * @param {{ emailResposta: string | null }} config
 * @returns {Promise<ConfigLembreteLinha>}
 */
export function salvarConfigLembretes(tenantId, { emailResposta }) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      INSERT INTO
        modulo_crm.crm_lembrete_config (tenant_id, email_resposta)
      VALUES
        (${tenantId}::uuid, ${emailResposta})
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        email_resposta = EXCLUDED.email_resposta,
        updated_at = now()
      RETURNING
        email_resposta,
        updated_at
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

/**
 * @param {string} tenantId
 * @returns {Promise<RegraLembreteLinha[]>}
 */
export function listarRegrasLembretes(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id,
        tipo_atividade,
        canal,
        antecedencia_minutos,
        assunto,
        texto,
        ativo,
        created_at,
        updated_at
      FROM
        modulo_crm.crm_lembrete_regra
      WHERE
        tenant_id = ${tenantId}::uuid
      ORDER BY
        tipo_atividade ASC,
        antecedencia_minutos ASC,
        created_at ASC
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} regraId
 * @returns {Promise<RegraLembreteLinha | undefined>}
 */
export function buscarRegraLembretePorId(tenantId, regraId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id,
        tipo_atividade,
        canal,
        antecedencia_minutos,
        assunto,
        texto,
        ativo,
        created_at,
        updated_at
      FROM
        modulo_crm.crm_lembrete_regra
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${regraId}::uuid
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

/**
 * Cria uma regra respeitando o teto de 3 por tipo de tarefa sob trava
 * transacional por `(tenantId, tipoAtividade)`.
 *
 * @param {string} tenantId
 * @param {{
 *   tipoAtividade: string, canal: string, antecedenciaMinutos: number,
 *   assunto: string, texto: string, ativo: boolean,
 * }} dados
 * @returns {Promise<{ regra: RegraLembreteLinha | null, limiteAtingido: boolean }>}
 */
export function criarRegraLembrete(tenantId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`lembrete-regra:${tenantId}:${dados.tipoAtividade}`}, 0))
    `;

    const [{ total }] = await tx.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        modulo_crm.crm_lembrete_regra
      WHERE
        tenant_id = ${tenantId}::uuid
        AND tipo_atividade = ${dados.tipoAtividade}
    `;

    if (total >= LEMBRETES.MAX_REGRAS_POR_TIPO) {
      return { regra: null, limiteAtingido: true };
    }

    const [regra] = await tx.$queryRaw`
      INSERT INTO
        modulo_crm.crm_lembrete_regra (tenant_id, tipo_atividade, canal, antecedencia_minutos, assunto, texto, ativo)
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.tipoAtividade},
          ${dados.canal},
          ${dados.antecedenciaMinutos}::int,
          ${dados.assunto},
          ${dados.texto},
          ${dados.ativo}::boolean
        )
      RETURNING
        id,
        tipo_atividade,
        canal,
        antecedencia_minutos,
        assunto,
        texto,
        ativo,
        created_at,
        updated_at
    `;

    return { regra, limiteAtingido: false };
  });
}

/**
 * Edição parcial de uma regra. Se o tipo mudar, confere o teto de 3 no tipo
 * de destino sob trava transacional.
 *
 * @param {string} tenantId
 * @param {string} regraId
 * @param {{
 *   tipoAtividade?: string, antecedenciaMinutos?: number,
 *   assunto?: string, texto?: string, ativo?: boolean,
 * }} dados
 * @returns {Promise<{ regra: RegraLembreteLinha | null, limiteAtingido: boolean }>}
 */
export function atualizarRegraLembrete(tenantId, regraId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const [atual] = await tx.$queryRaw`
      SELECT
        id,
        tipo_atividade
      FROM
        modulo_crm.crm_lembrete_regra
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${regraId}::uuid
      FOR UPDATE
    `;

    if (!atual) {
      return { regra: null, limiteAtingido: false };
    }

    if (dados.tipoAtividade !== undefined && dados.tipoAtividade !== atual.tipo_atividade) {
      await tx.$executeRaw`
        SELECT
          pg_advisory_xact_lock(hashtextextended (${`lembrete-regra:${tenantId}:${dados.tipoAtividade}`}, 0))
      `;

      const [{ total }] = await tx.$queryRaw`
        SELECT
          count(*)::int AS total
        FROM
          modulo_crm.crm_lembrete_regra
        WHERE
          tenant_id = ${tenantId}::uuid
          AND tipo_atividade = ${dados.tipoAtividade}
      `;

      if (total >= LEMBRETES.MAX_REGRAS_POR_TIPO) {
        return { regra: null, limiteAtingido: true };
      }
    }

    const atribuicoes = [];

    if (dados.tipoAtividade !== undefined) {
      atribuicoes.push(Prisma.sql`tipo_atividade = ${dados.tipoAtividade}`);
    }

    if (dados.antecedenciaMinutos !== undefined) {
      atribuicoes.push(Prisma.sql`antecedencia_minutos = ${dados.antecedenciaMinutos}::int`);
    }

    if (dados.assunto !== undefined) {
      atribuicoes.push(Prisma.sql`assunto = ${dados.assunto}`);
    }

    if (dados.texto !== undefined) {
      atribuicoes.push(Prisma.sql`texto = ${dados.texto}`);
    }

    if (dados.ativo !== undefined) {
      atribuicoes.push(Prisma.sql`ativo = ${dados.ativo}::boolean`);
    }

    atribuicoes.push(Prisma.sql`updated_at = now()`);

    const [regra] = await tx.$queryRaw`
      UPDATE modulo_crm.crm_lembrete_regra
      SET
        ${Prisma.join(atribuicoes, ', ')}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${regraId}::uuid
      RETURNING
        id,
        tipo_atividade,
        canal,
        antecedencia_minutos,
        assunto,
        texto,
        ativo,
        created_at,
        updated_at
    `;

    return { regra, limiteAtingido: false };
  });
}

/**
 * @param {string} tenantId
 * @param {string} regraId
 * @returns {Promise<{ id: string } | undefined>}
 */
export function excluirRegraLembrete(tenantId, regraId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      DELETE FROM modulo_crm.crm_lembrete_regra
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${regraId}::uuid
      RETURNING
        id
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

/**
 * Histórico de envios de lembrete de uma tarefa. Devolve `undefined` se a
 * pessoa não existe (ou está na lixeira) ou a tarefa não pertence à pessoa.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {string} atividadeId
 * @returns {Promise<EnvioLembreteLinha[] | undefined>}
 */
export function listarEnviosDaAtividade(tenantId, leadId, atividadeId) {
  return getTenantClient(tenantId, async (tx) => {
    const [atividade] = await tx.$queryRaw`
      SELECT
        a.id
      FROM
        modulo_crm.crm_activity a
        JOIN modulo_crm.leads l ON l.id = a.lead_id
        AND l.tenant_id = a.tenant_id
      WHERE
        a.tenant_id = ${tenantId}::uuid
        AND a.id = ${atividadeId}::uuid
        AND a.lead_id = ${leadId}::uuid
        AND l.deleted_at IS NULL
    `;

    if (!atividade) {
      return undefined;
    }

    return tx.$queryRaw`
      SELECT
        id,
        regra_id,
        canal,
        antecedencia_minutos,
        agendada_para,
        destinatario,
        estado,
        motivo,
        erro,
        enviado_em,
        created_at
      FROM
        modulo_crm.crm_lembrete_envio
      WHERE
        tenant_id = ${tenantId}::uuid
        AND atividade_id = ${atividadeId}::uuid
      ORDER BY
        created_at DESC
    `;
  });
}

/**
 * Pares `(regra ativa de e-mail, tarefa aberta)` cuja janela de envio já
 * abriu (`agendada_para - antecedência <= agora < agendada_para`) e ainda não
 * têm registro em `crm_lembrete_envio` para aquela data. Pessoa arquivada
 * entra; pessoa na lixeira ou anonimizada fica de fora. Vêm ordenados por
 * tarefa e, dentro dela, da menor antecedência para a maior (`lote`: tarefas).
 *
 * @param {string} tenantId
 * @param {Date} agora
 * @param {number} [lote]
 * @returns {Promise<ElegivelLembreteLinha[]>}
 */
export function buscarElegiveisParaEnvio(tenantId, agora, lote = LEMBRETES.LOTE_POR_TENANT) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      WITH
        pares AS (
          SELECT
            r.id AS regra_id,
            r.canal,
            r.antecedencia_minutos,
            r.assunto,
            r.texto,
            a.id AS atividade_id,
            a.titulo AS atividade_titulo,
            a.agendada_para,
            u.id AS autor_ativo_id,
            l.id AS lead_id,
            l.nome AS lead_nome,
            l.primeiro_nome AS lead_primeiro_nome,
            l.email AS lead_email,
            l.email_opt_out_at,
            -- Uma regra de antecedência menor já tem registro nesta tarefa e data
            -- (enviou, falhou ou está enviando): esta ficou superada.
            EXISTS (
              SELECT
                1
              FROM
                modulo_crm.crm_lembrete_envio m
              WHERE
                m.tenant_id = r.tenant_id
                AND m.atividade_id = a.id
                AND m.agendada_para = a.agendada_para
                AND m.antecedencia_minutos < r.antecedencia_minutos
            ) AS ja_superada
          FROM
            modulo_crm.crm_lembrete_regra r
            JOIN modulo_crm.crm_activity a ON a.tenant_id = r.tenant_id
            AND a.tipo = r.tipo_atividade
            JOIN modulo_crm.leads l ON l.tenant_id = a.tenant_id
            AND l.id = a.lead_id
            LEFT JOIN public.usuarios u ON u.tenant_id = a.tenant_id
            AND u.id = a.autor_id
            AND u.ativo = TRUE
            AND u.role IN ('DONO', 'OPERADOR')
          WHERE
            r.tenant_id = ${tenantId}::uuid
            AND r.ativo = TRUE
            AND r.canal = ${CANAIS_LEMBRETE.EMAIL}
            AND a.concluida_em IS NULL
            AND a.agendada_para IS NOT NULL
            AND a.agendada_para > (${agora}::timestamptz AT TIME ZONE 'UTC')
            AND a.agendada_para - make_interval(mins => r.antecedencia_minutos) <= (${agora}::timestamptz AT TIME ZONE 'UTC')
            AND l.deleted_at IS NULL
            -- Anonimizada (LGPD): não há mais contato, e não é falha a avisar.
            AND l.anonimizado_em IS NULL
            AND NOT EXISTS (
              SELECT
                1
              FROM
                modulo_crm.crm_lembrete_envio e
              WHERE
                e.tenant_id = r.tenant_id
                AND e.regra_id = r.id
                AND e.atividade_id = a.id
                AND e.agendada_para = a.agendada_para
            )
        ),
        -- O lote corta por tarefa, não por linha: as regras de uma tarefa vêm juntas,
        -- para a de menor antecedência ser escolhida entre todas.
        tarefas AS (
          SELECT DISTINCT
            atividade_id,
            agendada_para
          FROM
            pares
          ORDER BY
            agendada_para,
            atividade_id
          LIMIT
            ${lote}::int
        )
      SELECT
        pares.*
      FROM
        pares
        JOIN tarefas USING (atividade_id, agendada_para)
      ORDER BY
        pares.agendada_para,
        pares.atividade_id,
        pares.antecedencia_minutos,
        pares.regra_id
    `,
  );
}

/**
 * Reserva atômica por `(tenant, regra, tarefa, agendada_para)` com revalidação
 * do estado atual da regra, da tarefa e do contato no instante do envio (evita
 * enviar com snapshot obsoleto durante um lote longo). Dois jobs concorrentes
 * disputam o índice único e só um recebe a reserva.
 *
 * @param {string} tenantId
 * @param {{
 *   atividadeId: string, leadId: string, regraId: string, canal: string,
 *   antecedenciaMinutos: number, agendadaPara: Date, agora: Date,
 * }} dados
 * @returns {Promise<{
 *   id: string, lead_email: string | null, email_opt_out_at: Date | null,
 *   assunto: string | null, texto: string | null,
 * } | undefined>}  `assunto` e `texto`: os da regra agora, não os do lote
 */
export function reservarEnvioLembrete(tenantId, dados) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      WITH
        atual AS (
          SELECT
            l.email AS lead_email,
            l.email_opt_out_at,
            r.assunto,
            r.texto
          FROM
            modulo_crm.crm_lembrete_regra r
            JOIN modulo_crm.crm_activity a ON a.tenant_id = r.tenant_id
            AND a.id = ${dados.atividadeId}::uuid
            AND a.tipo = r.tipo_atividade
            JOIN modulo_crm.leads l ON l.tenant_id = a.tenant_id
            AND l.id = a.lead_id
          WHERE
            r.tenant_id = ${tenantId}::uuid
            AND r.id = ${dados.regraId}::uuid
            AND r.ativo = TRUE
            AND r.canal = ${dados.canal}
            AND r.antecedencia_minutos = ${dados.antecedenciaMinutos}::int
            AND a.concluida_em IS NULL
            AND a.agendada_para = (${dados.agendadaPara}::timestamptz AT TIME ZONE 'UTC')
            AND a.agendada_para > (${dados.agora}::timestamptz AT TIME ZONE 'UTC')
            AND l.id = ${dados.leadId}::uuid
            AND l.deleted_at IS NULL
            AND l.anonimizado_em IS NULL
        ),
        inserido AS (
          INSERT INTO
            modulo_crm.crm_lembrete_envio (
              tenant_id,
              atividade_id,
              lead_id,
              regra_id,
              canal,
              antecedencia_minutos,
              agendada_para,
              destinatario,
              estado
            )
          SELECT
            ${tenantId}::uuid,
            ${dados.atividadeId}::uuid,
            ${dados.leadId}::uuid,
            ${dados.regraId}::uuid,
            ${dados.canal},
            ${dados.antecedenciaMinutos}::int,
            (${dados.agendadaPara}::timestamptz AT TIME ZONE 'UTC'),
            atual.lead_email,
            ${ESTADO_ENVIO_LEMBRETE.ENVIANDO}
          FROM
            atual
          ON CONFLICT (tenant_id, regra_id, atividade_id, agendada_para)
          WHERE
            regra_id IS NOT NULL DO NOTHING
          RETURNING
            id
        )
      SELECT
        inserido.id,
        atual.lead_email,
        atual.email_opt_out_at,
        atual.assunto,
        atual.texto
      FROM
        inserido
        CROSS JOIN atual
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

/**
 * Marca como `falhou` os envios que ficaram presos em `enviando` além do prazo
 * (crash/shutdown abrupto do worker) e devolve os dados para avisar no sino.
 *
 * @param {string} tenantId
 * @param {Date} limite
 * @param {string} motivo
 * @param {string} erro
 * @returns {Promise<{
 *   envio_id: string, atividade_id: string, atividade_titulo: string,
 *   lead_id: string, lead_nome: string, autor_ativo_id: string | null,
 * }[]>}
 */
export function recuperarEnviosPresos(tenantId, limite, motivo, erro) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      WITH
        presos AS (
          UPDATE modulo_crm.crm_lembrete_envio
          SET
            estado = ${ESTADO_ENVIO_LEMBRETE.FALHOU},
            motivo = ${motivo},
            erro = ${erro},
            updated_at = now()
          WHERE
            tenant_id = ${tenantId}::uuid
            AND estado = ${ESTADO_ENVIO_LEMBRETE.ENVIANDO}
            AND updated_at < ${limite}::timestamptz
          RETURNING
            id,
            atividade_id,
            lead_id
        )
      SELECT
        p.id AS envio_id,
        p.atividade_id,
        a.titulo AS atividade_titulo,
        p.lead_id,
        l.nome AS lead_nome,
        u.id AS autor_ativo_id
      FROM
        presos p
        JOIN modulo_crm.crm_activity a ON a.tenant_id = ${tenantId}::uuid
        AND a.id = p.atividade_id
        JOIN modulo_crm.leads l ON l.tenant_id = ${tenantId}::uuid
        AND l.id = p.lead_id
        LEFT JOIN public.usuarios u ON u.tenant_id = ${tenantId}::uuid
        AND u.id = a.autor_id
        AND u.ativo = TRUE
        AND u.role IN ('DONO', 'OPERADOR')
    `,
  );
}

/**
 * Grava o desfecho do envio (`enviado`, `falhou` ou `ignorado`).
 *
 * @param {string} tenantId
 * @param {string} envioId
 * @param {{ estado: string, motivo?: string | null, erro?: string | null, enviadoEm?: Date | null }} dados
 */
export function atualizarEnvioLembrete(tenantId, envioId, dados) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_crm.crm_lembrete_envio
      SET
        estado = ${dados.estado},
        motivo = ${dados.motivo ?? null},
        erro = ${dados.erro ?? null},
        enviado_em = ${dados.enviadoEm ?? null},
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${envioId}::uuid
    `,
  );
}

/**
 * Descadastro público por link assinado: carimba `email_opt_out_at` se ainda
 * não estava marcado (idempotente, sem mexer em `updated_at` em cliques
 * repetidos nem em leads anonimizados) e nunca toca em `marketing_opt_out_at`.
 *
 * @param {string} tenantId
 * @param {string} leadId
 */
export function registrarOptOutEmailPublico(tenantId, leadId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_crm.leads
      SET
        email_opt_out_at = now(),
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${leadId}::uuid
        AND deleted_at IS NULL
        AND email_opt_out_at IS NULL
        AND anonimizado_em IS NULL
    `,
  );
}
