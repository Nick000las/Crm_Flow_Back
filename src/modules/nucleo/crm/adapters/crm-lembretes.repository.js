/**
 * @file ADAPTER: lembretes de tarefas do CRM (M6.2, migration 0115) — configuração do e-mail
 * para respostas, regras por tipo de tarefa, trava/histórico de envios e opt-out público de
 * e-mail. Toda query roda em `getTenantClient` sob RLS.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { CANAIS_LEMBRETE, ESTADO_ENVIO_LEMBRETE, LEMBRETES } from '../constants.js';

const FIRST_RESULT_INDEX = 0;

const COLUNAS_REGRA = Prisma.sql`
  id,
  tipo_atividade,
  canal,
  antecedencia_minutos,
  assunto,
  texto,
  ativo,
  template_id::text,
  variaveis_template,
  origem,
  texto_original,
  created_at,
  updated_at
`;

/**
 * @typedef {{ email_resposta: string | null, updated_at: Date }} ConfigLembreteLinha
 * @typedef {{
 *   id: string, tipo_atividade: string, canal: string, antecedencia_minutos: number,
 *   assunto: string | null, texto: string | null, ativo: boolean,
 *   template_id: string | null, variaveis_template: Record<string, string>,
 *   origem: string, texto_original: string | null,
 *   created_at: Date, updated_at: Date,
 * }} RegraLembreteLinha
 * @typedef {{
 *   id: string, regra_id: string | null, canal: string, antecedencia_minutos: number,
 *   agendada_para: Date, destinatario: string | null, estado: string,
 *   motivo: string | null, erro: string | null, enviado_em: Date | null, created_at: Date,
 * }} EnvioLembreteLinha
 * @typedef {{
 *   regra_id: string, canal: string, antecedencia_minutos: number,
 *   assunto: string | null, texto: string | null, template_id: string | null,
 *   variaveis_template: Record<string, string>, atividade_id: string, atividade_titulo: string,
 *   agendada_para: Date, autor_ativo_id: string | null,
 *   lead_id: string, lead_nome: string, lead_primeiro_nome: string | null,
 *   lead_email: string | null, lead_telefone: string | null,
 *   email_opt_out_at: Date | null, marketing_opt_out_at: Date | null, ja_superada: boolean,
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
        ${COLUNAS_REGRA}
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
        ${COLUNAS_REGRA}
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
 *   assunto: string | null, texto: string | null, ativo: boolean,
 *   templateId: string | null, variaveisTemplate: Record<string, string>,
 *   origem: string, textoOriginal: string | null,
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
        modulo_crm.crm_lembrete_regra (
          tenant_id,
          tipo_atividade,
          canal,
          antecedencia_minutos,
          assunto,
          texto,
          ativo,
          template_id,
          variaveis_template,
          origem,
          texto_original
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.tipoAtividade},
          ${dados.canal},
          ${dados.antecedenciaMinutos}::int,
          ${dados.assunto},
          ${dados.texto},
          ${dados.ativo}::boolean,
          ${dados.templateId}::uuid,
          ${JSON.stringify(dados.variaveisTemplate)}::jsonb,
          ${dados.origem},
          ${dados.textoOriginal}
        )
      RETURNING
        ${COLUNAS_REGRA}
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
 *   templateId?: string, variaveisTemplate?: Record<string, string>, textoOriginal?: string,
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

    if (dados.templateId !== undefined) {
      atribuicoes.push(Prisma.sql`template_id = ${dados.templateId}::uuid`);
    }

    if (dados.variaveisTemplate !== undefined) {
      atribuicoes.push(
        Prisma.sql`variaveis_template = ${JSON.stringify(dados.variaveisTemplate)}::jsonb`,
      );
    }

    if (dados.textoOriginal !== undefined) {
      atribuicoes.push(Prisma.sql`texto_original = ${dados.textoOriginal}`);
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
        ${COLUNAS_REGRA}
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
 * Pares `(regra ativa, tarefa aberta)` cuja janela de envio já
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
            r.template_id::text AS template_id,
            r.variaveis_template,
            a.id AS atividade_id,
            a.titulo AS atividade_titulo,
            a.agendada_para,
            u.id AS autor_ativo_id,
            l.id AS lead_id,
            l.nome AS lead_nome,
            l.primeiro_nome AS lead_primeiro_nome,
            l.email AS lead_email,
            l.telefone AS lead_telefone,
            l.email_opt_out_at,
            l.marketing_opt_out_at,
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
        -- Empate entre canais: o WhatsApp vence, sempre o mesmo.
        (pares.canal = ${CANAIS_LEMBRETE.WHATSAPP}) DESC,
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
 *   id: string, lead_email: string | null, lead_telefone: string | null,
 *   email_opt_out_at: Date | null, marketing_opt_out_at: Date | null,
 *   assunto: string | null, texto: string | null, template_id: string | null,
 *   variaveis_template: Record<string, string>,
 * } | undefined>}  o conteúdo (`assunto`, `texto`, `template_id`, `variaveis_template`) é o da regra agora, não o do lote
 */
export function reservarEnvioLembrete(tenantId, dados) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      WITH
        atual AS (
          SELECT
            l.email AS lead_email,
            l.telefone AS lead_telefone,
            l.email_opt_out_at,
            l.marketing_opt_out_at,
            r.assunto,
            r.texto,
            r.template_id::text AS template_id,
            r.variaveis_template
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
            CASE
              WHEN ${dados.canal} = ${CANAIS_LEMBRETE.WHATSAPP} THEN atual.lead_telefone
              ELSE atual.lead_email
            END,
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
        atual.lead_telefone,
        atual.email_opt_out_at,
        atual.marketing_opt_out_at,
        atual.assunto,
        atual.texto,
        atual.template_id,
        atual.variaveis_template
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
 * @param {{ email: string, whatsapp: string }} motivos  o motivo da falha, por canal
 * @param {string} erro
 * @returns {Promise<{
 *   envio_id: string, canal: string, atividade_id: string, atividade_titulo: string,
 *   lead_id: string, lead_nome: string, autor_ativo_id: string | null,
 * }[]>}
 */
export function recuperarEnviosPresos(tenantId, limite, motivos, erro) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      WITH
        presos AS (
          UPDATE modulo_crm.crm_lembrete_envio
          SET
            estado = ${ESTADO_ENVIO_LEMBRETE.FALHOU},
            motivo = CASE
              WHEN canal = ${CANAIS_LEMBRETE.WHATSAPP} THEN ${motivos.whatsapp}
              ELSE ${motivos.email}
            END,
            erro = ${erro},
            updated_at = now()
          WHERE
            tenant_id = ${tenantId}::uuid
            AND estado = ${ESTADO_ENVIO_LEMBRETE.ENVIANDO}
            AND updated_at < ${limite}::timestamptz
          RETURNING
            id,
            canal,
            atividade_id,
            lead_id
        )
      SELECT
        p.id AS envio_id,
        p.canal,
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
 * @param {{ estado: string, motivo?: string | null, erro?: string | null,
 *   enviadoEm?: Date | null, mensagemId?: string | null }} dados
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
        mensagem_id = COALESCE(${dados.mensagemId ?? null}::uuid, mensagem_id),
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

/**
 * Os envios de WhatsApp aceitos pelo atendimento na última hora cuja falha ainda não foi vista:
 * a mensagem pode falhar na fila ou a Meta recusar depois, e só o atendimento sabe.
 *
 * @param {string} tenantId
 * @param {Date} desde
 * @returns {Promise<{
 *   envio_id: string, mensagem_id: string, atividade_id: string, atividade_titulo: string,
 *   lead_id: string, lead_nome: string, autor_ativo_id: string | null,
 * }[]>}
 */
export function buscarEnviosParaConferir(tenantId, desde) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        e.id AS envio_id,
        e.mensagem_id::text AS mensagem_id,
        e.atividade_id,
        a.titulo AS atividade_titulo,
        e.lead_id,
        l.nome AS lead_nome,
        u.id AS autor_ativo_id
      FROM
        modulo_crm.crm_lembrete_envio e
        JOIN modulo_crm.crm_activity a ON a.tenant_id = e.tenant_id
        AND a.id = e.atividade_id
        JOIN modulo_crm.leads l ON l.tenant_id = e.tenant_id
        AND l.id = e.lead_id
        LEFT JOIN public.usuarios u ON u.tenant_id = e.tenant_id
        AND u.id = a.autor_id
        AND u.ativo = TRUE
        AND u.role IN ('DONO', 'OPERADOR')
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.canal = ${CANAIS_LEMBRETE.WHATSAPP}
        AND e.estado = ${ESTADO_ENVIO_LEMBRETE.ENVIADO}
        AND e.entrega_conferida_em IS NULL
        AND e.mensagem_id IS NOT NULL
        AND e.enviado_em > ${desde}::timestamptz
      ORDER BY
        e.enviado_em
      LIMIT
        ${LEMBRETES.LOTE_POR_TENANT}::int
    `,
  );
}

/**
 * Registra que o atendimento informou falha da mensagem: o envio passa a `falhou`. Só age se
 * ainda estava `enviado` e sem falha vista (dois jobs não avisam duas vezes).
 *
 * @param {string} tenantId
 * @param {string} envioId
 * @param {{ motivo: string, erro: string }} falha
 * @returns {Promise<boolean>} `true` se este processo registrou a falha
 */
export async function registrarFalhaDaEntrega(tenantId, envioId, { motivo, erro }) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_crm.crm_lembrete_envio
      SET
        estado = ${ESTADO_ENVIO_LEMBRETE.FALHOU},
        motivo = ${motivo},
        erro = ${erro},
        entrega_conferida_em = now(),
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${envioId}::uuid
        AND estado = ${ESTADO_ENVIO_LEMBRETE.ENVIADO}
        AND entrega_conferida_em IS NULL
    `,
  );

  return linhas > 0;
}
