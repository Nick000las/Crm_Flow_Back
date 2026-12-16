/**
 * @file ADAPTER: bloqueio do contato e marca de mensagem ofensiva (S2-G08; migration 0200), sempre
 * pela RLS do tenant. É o único gravador de `contatos_bloqueio_auditoria`, do bloqueio em
 * `contatos_canal` e da marca em `mensagens`. Permissão e visibilidade ficam no service.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { ACOES_DO_BLOQUEIO, LIMITE_DA_AUDITORIA } from '../constants.js';

const PRIMEIRA_LINHA = 0;

/**
 * @typedef {{ id: string, canalId: string, contatoId: string, responsavelId: string | null }} ConversaDaModeracao
 * @typedef {{ id: string, conversaId: string, direcao: string, ofensivaEm: Date | null,
 *   responsavelId: string | null }} MensagemDaModeracao
 * @typedef {{ bloqueadoEm: Date | null, bloqueadoPor: { id: string, nome: string | null } | null }} EstadoDoBloqueio
 * @typedef {{ id: string, acao: string, criadoEm: Date, usuario: { id: string, nome: string | null } | null }} EventoDoBloqueio
 */

/**
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<ConversaDaModeracao | null>}
 */
export function buscarConversaDaModeracao(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          v.id::text AS id,
          v.canal_id::text AS "canalId",
          v.contato_id::text AS "contatoId",
          v.usuario_atribuido_id::text AS "responsavelId"
        FROM
          modulo_atendimento.conversas v
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id = ${conversaId}::uuid
      `
    );

    return linhas[PRIMEIRA_LINHA] ?? null;
  });
}

/**
 * @param {string} tenantId
 * @param {string} mensagemId
 * @returns {Promise<MensagemDaModeracao | null>}
 */
export function buscarMensagemDaModeracao(tenantId, mensagemId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          m.id::text AS id,
          m.conversa_id::text AS "conversaId",
          m.direcao,
          m.ofensiva_em AS "ofensivaEm",
          v.usuario_atribuido_id::text AS "responsavelId"
        FROM
          modulo_atendimento.mensagens m
          JOIN modulo_atendimento.conversas v ON v.tenant_id = m.tenant_id
          AND v.id = m.conversa_id
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND m.id = ${mensagemId}::uuid
      `
    );

    return linhas[PRIMEIRA_LINHA] ?? null;
  });
}

/**
 * Estado atual do bloqueio do contato e a auditoria dele (mais recente primeiro).
 *
 * @param {string} tenantId
 * @param {string} contatoId
 * @returns {Promise<{ estado: EstadoDoBloqueio, eventos: EventoDoBloqueio[] }>}
 */
export function lerBloqueioDoContato(tenantId, contatoId) {
  return getTenantClient(tenantId, async (tx) => {
    const [estado] = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          c.bloqueado_em AS "bloqueadoEm",
          u.id::text AS "bloqueadoPorId",
          u.nome AS "bloqueadoPorNome"
        FROM
          modulo_atendimento.contatos_canal c
          LEFT JOIN public.usuarios u ON u.tenant_id = c.tenant_id
          AND u.id = c.bloqueado_por
        WHERE
          c.tenant_id = ${tenantId}::uuid
          AND c.id = ${contatoId}::uuid
      `
    );

    const eventos = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          a.id::text AS id,
          a.acao,
          a.created_at AS "criadoEm",
          u.id::text AS "usuarioId",
          u.nome AS "usuarioNome"
        FROM
          modulo_atendimento.contatos_bloqueio_auditoria a
          LEFT JOIN public.usuarios u ON u.tenant_id = a.tenant_id
          AND u.id = a.usuario_id
        WHERE
          a.tenant_id = ${tenantId}::uuid
          AND a.contato_id = ${contatoId}::uuid
        ORDER BY
          a.created_at DESC,
          a.id DESC
        LIMIT
          ${LIMITE_DA_AUDITORIA}
      `
    );

    return {
      estado: {
        bloqueadoEm: estado?.bloqueadoEm ?? null,
        bloqueadoPor: estado?.bloqueadoPorId
          ? { id: estado.bloqueadoPorId, nome: estado.bloqueadoPorNome ?? null }
          : null,
      },
      eventos: eventos.map((e) => ({
        id: e.id,
        acao: e.acao,
        criadoEm: e.criadoEm,
        usuario: e.usuarioId ? { id: e.usuarioId, nome: e.usuarioNome ?? null } : null,
      })),
    };
  });
}

/**
 * Bloqueia ou desbloqueia o contato, com a auditoria, numa transação. Quem já está no estado
 * pedido não gera evento: nada muda, nada é registrado.
 *
 * @param {string} tenantId
 * @param {{ contatoId: string, bloquear: boolean, usuarioId: string }} pedido
 * @returns {Promise<{ alterado: boolean }>}
 */
export function definirBloqueioDoContato(tenantId, { contatoId, bloquear, usuarioId }) {
  return getTenantClient(tenantId, async (tx) => {
    const [atual] = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          c.bloqueado_em IS NOT NULL AS bloqueado
        FROM
          modulo_atendimento.contatos_canal c
        WHERE
          c.tenant_id = ${tenantId}::uuid
          AND c.id = ${contatoId}::uuid
        FOR UPDATE
      `
    );

    if (!atual || atual.bloqueado === bloquear) {
      return { alterado: false };
    }

    if (bloquear) {
      await tx.$executeRaw`
        UPDATE modulo_atendimento.contatos_canal
        SET
          bloqueado_em = CURRENT_TIMESTAMP,
          bloqueado_por = ${usuarioId}::uuid
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${contatoId}::uuid
      `;
    } else {
      await tx.$executeRaw`
        UPDATE modulo_atendimento.contatos_canal
        SET
          bloqueado_em = NULL,
          bloqueado_por = NULL
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${contatoId}::uuid
      `;
    }

    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.contatos_bloqueio_auditoria (tenant_id, contato_id, acao, usuario_id)
      VALUES
        (${tenantId}::uuid, ${contatoId}::uuid, ${bloquear ? ACOES_DO_BLOQUEIO.BLOQUEIO : ACOES_DO_BLOQUEIO.DESBLOQUEIO}, ${usuarioId}::uuid)
    `;

    return { alterado: true };
  });
}

/**
 * Marca ou desmarca a mensagem recebida como ofensiva. Nada é apagado. Quem já está no estado
 * pedido não muda a marca (a data e quem marcou da primeira vez ficam).
 *
 * @param {string} tenantId
 * @param {{ mensagemId: string, ofensiva: boolean, usuarioId: string }} pedido
 * @returns {Promise<{ alterado: boolean, ofensivaEm: Date | null, marcadaPor: string | null }>}
 */
export function definirOfensivaDaMensagem(tenantId, { mensagemId, ofensiva, usuarioId }) {
  return getTenantClient(tenantId, async (tx) => {
    const [atual] = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          m.ofensiva_em IS NOT NULL AS marcada
        FROM
          modulo_atendimento.mensagens m
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND m.id = ${mensagemId}::uuid
        FOR UPDATE
      `
    );

    if (!atual) {
      return { alterado: false, ofensivaEm: null, marcadaPor: null };
    }

    if (atual.marcada !== ofensiva) {
      if (ofensiva) {
        await tx.$executeRaw`
          UPDATE modulo_atendimento.mensagens
          SET
            ofensiva_em = CURRENT_TIMESTAMP,
            ofensiva_marcada_por = ${usuarioId}::uuid
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ${mensagemId}::uuid
        `;
      } else {
        await tx.$executeRaw`
          UPDATE modulo_atendimento.mensagens
          SET
            ofensiva_em = NULL,
            ofensiva_marcada_por = NULL
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ${mensagemId}::uuid
        `;
      }
    }

    const [estado] = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          m.ofensiva_em AS "ofensivaEm",
          m.ofensiva_marcada_por::text AS "marcadaPor"
        FROM
          modulo_atendimento.mensagens m
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND m.id = ${mensagemId}::uuid
      `
    );

    return {
      alterado: atual.marcada !== ofensiva,
      ofensivaEm: estado?.ofensivaEm ?? null,
      marcadaPor: estado?.marcadaPor ?? null,
    };
  });
}
