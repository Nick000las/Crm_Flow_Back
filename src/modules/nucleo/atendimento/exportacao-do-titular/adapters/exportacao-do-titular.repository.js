/**
 * @file Repositório da exportação das conversas de um titular (S2-G11).
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import {
  AUDITORIA_DA_EXPORTACAO,
  ERROS_DA_EXPORTACAO,
  ERROS_QUE_CONTAM_NO_LIMITE,
  ESTADOS_DA_EXPORTACAO,
  LIMITE_DA_LISTAGEM,
  MS_POR_SEGUNDO,
  TEMPO_LIMITE_DA_GERACAO_SEGUNDOS,
} from '../constants.js';

/**
 * ADAPTER: leitura das conversas do titular e gravação do pedido de exportação. Tudo pela RLS do
 * tenant (`getTenantClient`) e com `tenant_id` explícito em cada query. Nenhum conteúdo sai daqui
 * sem passar pelo service, que monta o arquivo.
 *
 * O alcance é o mesmo do gancho de anonimização do atendimento: os contatos ligados à pessoa (mais
 * o contato sem pessoa de uma conversa ligada a ela) e as conversas ligadas à pessoa ou a esses
 * contatos. Contato de OUTRA pessoa nunca entra.
 *
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Transacao
 */

/**
 * As conversas do alcance, como CTE (`alvo_contatos`, `alvo_conversas`).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 */
function alcance(tenantId, pessoaId) {
  return Prisma.sql`
    alvo_contatos AS (
      SELECT c.id FROM modulo_atendimento.contatos_canal c
      WHERE c.tenant_id = ${tenantId}::uuid
        AND (
          c.lead_id = ${pessoaId}::uuid
          OR (c.lead_id IS NULL AND c.id IN (
            SELECT contato_id FROM modulo_atendimento.conversas
            WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${pessoaId}::uuid
          ))
        )
    ),
    alvo_conversas AS (
      SELECT v.id FROM modulo_atendimento.conversas v
      WHERE v.tenant_id = ${tenantId}::uuid
        AND (v.lead_id = ${pessoaId}::uuid OR v.contato_id IN (SELECT id FROM alvo_contatos))
    )
  `;
}

/**
 * A pessoa do CRM neste tenant, ou `null` (inexistente ou de outro tenant, pela RLS).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{ id: string, anonimizada: boolean } | null>}
 */
export async function buscarTitular(tenantId, pessoaId) {
  const linhas = /** @type {{ id: string, anonimizado_em: Date | null }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          l.id::text,
          l.anonimizado_em
        FROM
          modulo_crm.leads l
        WHERE
          l.tenant_id = ${tenantId}::uuid
          AND l.id = ${pessoaId}::uuid
      `,
    )
  );
  const linha = linhas[0];

  return linha ? { id: linha.id, anonimizada: linha.anonimizado_em !== null } : null;
}

/**
 * Há anonimização do titular ainda não concluída (em qualquer módulo)? Enquanto há, o dado ainda
 * não saiu do atendimento, e a exportação espera.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<boolean>}
 */
export function haAnonimizacaoPendente(tenantId, pessoaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ existe: boolean }[]} */ (
      await tx.$queryRaw`
        SELECT
          EXISTS (
            SELECT
              1
            FROM
              public.anonimizacao_pendente p
            WHERE
              p.tenant_id = ${tenantId}::uuid
              AND p.pessoa_id = ${pessoaId}::uuid
              AND p.concluida_em IS NULL
          ) AS existe
      `
    );

    return linhas[0]?.existe === true;
  });
}

/**
 * Cria o pedido, na mesma transação da auditoria, se o titular não teve pedido pendente, pronto ou
 * recusado por tamanho na janela (falha de infraestrutura não conta; pedido preso há muito vira
 * `falhou` antes da conferência). A trava
 * consultiva por pessoa impede dois pedidos simultâneos de passarem juntos.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, usuarioId: string, janelaSegundos: number }} pedido
 * @returns {Promise<{ id: string } | { limitadoAte: Date }>}
 */
export function criarPedidoSeAbrir(tenantId, { pessoaId, usuarioId, janelaSegundos }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${tenantId}::text || ':' || ${pessoaId}::text, 0))
    `;

    await encerrarPedidosInterrompidos(tx, tenantId, pessoaId);

    const ultimo = /** @type {{ criada_em: Date | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          max(e.criada_em) AS criada_em
        FROM
          modulo_atendimento.exportacoes_do_titular e
        WHERE
          e.tenant_id = ${tenantId}::uuid
          AND e.pessoa_id = ${pessoaId}::uuid
          AND e.criada_em > CURRENT_TIMESTAMP - make_interval(secs => ${janelaSegundos}::int)
          AND (
            e.status IN (${ESTADOS_DA_EXPORTACAO.PENDENTE}, ${ESTADOS_DA_EXPORTACAO.PRONTA})
            OR e.erro_codigo = ANY (${ERROS_QUE_CONTAM_NO_LIMITE}::TEXT[])
          )
      `
    );
    const criadaEm = ultimo[0]?.criada_em ?? null;

    if (criadaEm) {
      return {
        limitadoAte: new Date(new Date(criadaEm).getTime() + janelaSegundos * MS_POR_SEGUNDO),
      };
    }

    const [{ id }] = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.exportacoes_do_titular (tenant_id, pessoa_id, solicitado_por, status)
        VALUES
          (${tenantId}::uuid, ${pessoaId}::uuid, ${usuarioId}::uuid, ${ESTADOS_DA_EXPORTACAO.PENDENTE})
        RETURNING
          id::text
      `
    );

    await tx.$executeRaw`
      INSERT INTO
        audit_log (tenant_id, usuario_id, acao, entidade, entidade_id, detalhes)
      VALUES
        (
          ${tenantId}::uuid,
          ${usuarioId}::uuid,
          ${AUDITORIA_DA_EXPORTACAO.ACAO},
          ${AUDITORIA_DA_EXPORTACAO.ENTIDADE},
          ${pessoaId}::uuid,
          ${JSON.stringify({ exportacaoId: id })}::jsonb
        )
    `;

    return { id };
  });
}

/**
 * O que o titular tem: contatos, conversas e mensagens (com os metadados da mídia, sem o binário).
 * Só ids e campos do escopo; o service monta o arquivo.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 */
export function coletarDadosDoTitular(tenantId, pessoaId) {
  return getTenantClient(tenantId, async (tx) => {
    const contatos = await tx.$queryRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      SELECT
        c.id::text AS id,
        cn.tipo AS canal,
        c.identificador_externo,
        c.nome_perfil,
        c.chave_telefone,
        (c.bloqueado_em IS NOT NULL) AS bloqueado
      FROM
        modulo_atendimento.contatos_canal c
        JOIN modulo_atendimento.canais cn ON cn.tenant_id = c.tenant_id
        AND cn.id = c.canal_id
      WHERE
        c.tenant_id = ${tenantId}::uuid
        AND c.id IN (
          SELECT
            id
          FROM
            alvo_contatos
        )
      ORDER BY
        c.created_at,
        c.id
    `;

    const conversas = await tx.$queryRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      SELECT
        v.id::text AS id,
        cn.tipo AS canal,
        v.status,
        v.created_at,
        v.ultima_mensagem_em
      FROM
        modulo_atendimento.conversas v
        JOIN modulo_atendimento.canais cn ON cn.tenant_id = v.tenant_id
        AND cn.id = v.canal_id
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.id IN (
          SELECT
            id
          FROM
            alvo_conversas
        )
      ORDER BY
        v.created_at,
        v.id
    `;

    const mensagens = await tx.$queryRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      SELECT
        m.id::text AS id,
        m.conversa_id::text AS conversa_id,
        m.direcao,
        m.tipo,
        m.conteudo,
        m.transcricao,
        m.created_at,
        a.mime AS arquivo_mime,
        a.tamanho_bytes AS arquivo_tamanho_bytes
      FROM
        modulo_atendimento.mensagens m
        LEFT JOIN public.arquivos a ON a.tenant_id = m.tenant_id
        AND a.id = m.arquivo_id
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND m.conversa_id IN (
          SELECT
            id
          FROM
            alvo_conversas
        )
      ORDER BY
        m.created_at,
        m.id
    `;

    return { contatos, conversas, mensagens };
  });
}

/**
 * Grava o resultado: `pronta` com o arquivo, ou `falhou` com o código. Só muda um pedido `pendente`.
 *
 * @param {string} tenantId
 * @param {{ id: string, status: string, arquivoId?: string | null, contagens?: object | null, erroCodigo?: string | null }} resultado
 * @returns {Promise<boolean>}
 */
export function concluirPedido(
  tenantId,
  { id, status, arquivoId = null, contagens = null, erroCodigo = null },
) {
  return getTenantClient(tenantId, async (tx) => {
    const atualizadas = await tx.$executeRaw`
      UPDATE modulo_atendimento.exportacoes_do_titular
      SET
        status = ${status},
        arquivo_id = ${arquivoId}::uuid,
        contagens = ${contagens === null ? null : JSON.stringify(contagens)}::jsonb,
        erro_codigo = ${erroCodigo},
        concluida_em = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND status = ${ESTADOS_DA_EXPORTACAO.PENDENTE}
    `;

    return atualizadas === 1;
  });
}

/**
 * Pedidos `pendente` antigos viram `falhou` (o processo caiu no meio). Feito na leitura.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} pessoaId
 */
async function encerrarPedidosInterrompidos(tx, tenantId, pessoaId) {
  await tx.$executeRaw`
    UPDATE modulo_atendimento.exportacoes_do_titular
    SET
      status = ${ESTADOS_DA_EXPORTACAO.FALHOU},
      erro_codigo = ${ERROS_DA_EXPORTACAO.INTERROMPIDA},
      concluida_em = CURRENT_TIMESTAMP
    WHERE
      tenant_id = ${tenantId}::uuid
      AND pessoa_id = ${pessoaId}::uuid
      AND status = ${ESTADOS_DA_EXPORTACAO.PENDENTE}
      AND criada_em < CURRENT_TIMESTAMP - make_interval(secs => ${TEMPO_LIMITE_DA_GERACAO_SEGUNDOS}::int)
  `;
}

/**
 * Os últimos pedidos do titular, do mais novo para o mais antigo.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 */
export function listarPedidos(tenantId, pessoaId) {
  return getTenantClient(tenantId, async (tx) => {
    await encerrarPedidosInterrompidos(tx, tenantId, pessoaId);

    return tx.$queryRaw`
      SELECT
        e.id::text AS id,
        e.status,
        e.erro_codigo,
        e.contagens,
        e.criada_em,
        e.concluida_em
      FROM
        modulo_atendimento.exportacoes_do_titular e
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.pessoa_id = ${pessoaId}::uuid
      ORDER BY
        e.criada_em DESC,
        e.id DESC
      LIMIT
        ${LIMITE_DA_LISTAGEM}
    `;
  });
}

/**
 * Um pedido do titular, ou `null` (inexistente, de outra pessoa ou de outro tenant).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {string} id
 */
export function buscarPedido(tenantId, pessoaId, id) {
  return getTenantClient(tenantId, async (tx) => {
    await encerrarPedidosInterrompidos(tx, tenantId, pessoaId);

    const linhas = await tx.$queryRaw`
      SELECT
        e.id::text AS id,
        e.status,
        e.arquivo_id::text AS arquivo_id,
        e.erro_codigo,
        e.contagens,
        e.criada_em,
        e.concluida_em,
        e.solicitado_por::text AS solicitado_por
      FROM
        modulo_atendimento.exportacoes_do_titular e
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.pessoa_id = ${pessoaId}::uuid
        AND e.id = ${id}::uuid
    `;

    return linhas[0] ?? null;
  });
}

/**
 * Quem pediu o arquivo, para o gancho `autorizarArquivo`. `null` se o arquivo não é de uma
 * exportação deste tenant (aí vale a regra normal do atendimento).
 *
 * @param {string} tenantId
 * @param {string} arquivoId
 * @returns {Promise<{ solicitadoPor: string | null, status: string } | null>}
 */
export function solicitanteDoArquivo(tenantId, arquivoId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ solicitado_por: string | null, status: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          e.solicitado_por::text AS solicitado_por,
          e.status
        FROM
          modulo_atendimento.exportacoes_do_titular e
        WHERE
          e.tenant_id = ${tenantId}::uuid
          AND e.arquivo_id = ${arquivoId}::uuid
        LIMIT
          1
      `
    );
    const linha = linhas[0];

    return linha ? { solicitadoPor: linha.solicitado_por, status: linha.status } : null;
  });
}

/**
 * Grava uma linha de auditoria do pedido ou do download (quem, quando, qual pedido).
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string, acao: string, pessoaId: string, detalhes: object }} entrada
 */
export function registrarAuditoria(tenantId, { usuarioId, acao, pessoaId, detalhes }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        audit_log (tenant_id, usuario_id, acao, entidade, entidade_id, detalhes)
      VALUES
        (
          ${tenantId}::uuid,
          ${usuarioId}::uuid,
          ${acao},
          ${AUDITORIA_DA_EXPORTACAO.ENTIDADE},
          ${pessoaId}::uuid,
          ${JSON.stringify(detalhes)}::jsonb
        )
    `,
  );
}
