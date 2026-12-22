/**
 * @file ADAPTER: filas, membros, presença e limite do atendente, a chave do roteamento e a
 * atribuição automática da conversa (migration 0210). A atribuição roda dentro de
 * `comTravaDoRoteamento`: uma trava por tenant serializa as escolhas automáticas, então duas
 * conversas ao mesmo tempo nunca contam a mesma vaga. A troca de dono é condicional (`IS NULL`):
 * conversa que já tem dono nunca é tirada de ninguém.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { eventoConversaAtribuida } from '#modules/nucleo/atendimento/eventos/payloads.js';

import { PAPEIS_QUE_RECEBEM_PELO_ROTEAMENTO } from '../constants.js';

/**
 * @typedef {{ ativo: boolean, limitePadrao: number | null, atualizadoEm: Date | null }} ConfigDoRoteamento
 * @typedef {{ id: string, nome: string, padrao: boolean, membros: string[] }} Fila
 * @typedef {{
 *   usuarioId: string, nome: string, papel: string, disponivel: boolean,
 *   presencaEm: Date | null, limite: number | null, abertas: number,
 *   ultimaAtribuicaoEm: Date | null,
 * }} Atendente
 * @typedef {{
 *   id: string, status: string, responsavelId: string | null, filaId: string | null,
 *   filaDoCanalId: string | null, canalId: string, pessoaId: string | null,
 * }} ConversaDoRoteamento
 */

const PRIMEIRA = 0;
const SEM_RESOLVIDA = 'resolvida';
const PAPEIS = [...PAPEIS_QUE_RECEBEM_PELO_ROTEAMENTO];

// ---------------------------------------------------------------------------
// Configuração
// ---------------------------------------------------------------------------

/**
 * A chave e o limite padrão; sem linha, desligado e sem limite.
 *
 * @param {string} tenantId
 * @returns {Promise<ConfigDoRoteamento>}
 */
export function lerConfigDoRoteamento(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          ativo,
          limite_padrao::int AS "limitePadrao",
          updated_at AS "atualizadoEm"
        FROM
          modulo_atendimento.roteamento_config
        WHERE
          tenant_id = ${tenantId}::uuid
      `
    );

    return linhas[PRIMEIRA] ?? { ativo: false, limitePadrao: null, atualizadoEm: null };
  });
}

/**
 * Grava a chave e o limite padrão e, com a chave ligada, garante a fila padrão (com os DONOs e
 * OPERADORes ativos como membros, só quando ela nasce agora). Uma transação.
 *
 * @param {string} tenantId
 * @param {{ ativo: boolean, limitePadrao: number | null, usuarioId: string, nomeDaPadrao: string }} config
 * @returns {Promise<{ filaPadraoCriada: boolean }>}
 */
export function gravarConfigDoRoteamento(tenantId, config) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.roteamento_config (tenant_id, ativo, limite_padrao, atualizado_por_id)
      VALUES
        (${tenantId}::uuid, ${config.ativo}, ${config.limitePadrao}::smallint, ${config.usuarioId}::uuid)
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        ativo = EXCLUDED.ativo,
        limite_padrao = EXCLUDED.limite_padrao,
        atualizado_por_id = EXCLUDED.atualizado_por_id,
        updated_at = CURRENT_TIMESTAMP
    `;

    if (!config.ativo) {
      return { filaPadraoCriada: false };
    }

    const criadas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.filas (tenant_id, nome, padrao)
        SELECT
          ${tenantId}::uuid,
          ${config.nomeDaPadrao},
          TRUE
        WHERE
          NOT EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.filas
            WHERE
              tenant_id = ${tenantId}::uuid
              AND padrao
          )
        ON CONFLICT DO NOTHING
        RETURNING
          id::text
      `
    );

    if (criadas.length === 0) {
      // Sem padrão, mas já existe uma fila com o nome dela: essa passa a ser a padrão.
      await tx.$executeRaw`
        UPDATE modulo_atendimento.filas
        SET
          padrao = TRUE,
          updated_at = CURRENT_TIMESTAMP
        WHERE
          tenant_id = ${tenantId}::uuid
          AND lower(nome) = lower(${config.nomeDaPadrao})
          AND NOT EXISTS (
            SELECT
              1
            FROM
              modulo_atendimento.filas p
            WHERE
              p.tenant_id = ${tenantId}::uuid
              AND p.padrao
          )
      `;

      return { filaPadraoCriada: false };
    }

    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.fila_membros (tenant_id, fila_id, usuario_id)
      SELECT
        u.tenant_id,
        ${criadas[PRIMEIRA].id}::uuid,
        u.id
      FROM
        public.usuarios u
      WHERE
        u.tenant_id = ${tenantId}::uuid
        AND u.ativo = TRUE
        AND u.role = ANY (${PAPEIS}::TEXT[])
      ON CONFLICT DO NOTHING
    `;

    return { filaPadraoCriada: true };
  });
}

// ---------------------------------------------------------------------------
// Filas e membros
// ---------------------------------------------------------------------------

/**
 * As filas do tenant, a padrão primeiro, com os ids dos membros e quantas conversas abertas sem
 * dono cada uma tem.
 *
 * @param {string} tenantId
 * @returns {Promise<Array<Fila & { semDono: number }>>}
 */
export function listarFilas(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        f.id::text AS id,
        f.nome,
        f.padrao,
        COALESCE(
          (
            SELECT
              array_agg(
                m.usuario_id::text
                ORDER BY
                  m.usuario_id
              )
            FROM
              modulo_atendimento.fila_membros m
            WHERE
              m.tenant_id = f.tenant_id
              AND m.fila_id = f.id
          ),
          ARRAY[]::TEXT[]
        ) AS membros,
        (
          SELECT
            count(*)::int
          FROM
            modulo_atendimento.conversas v
          WHERE
            v.tenant_id = f.tenant_id
            AND v.fila_id = f.id
            AND v.usuario_atribuido_id IS NULL
            AND v.status <> ${SEM_RESOLVIDA}
        ) AS "semDono"
      FROM
        modulo_atendimento.filas f
      WHERE
        f.tenant_id = ${tenantId}::uuid
      ORDER BY
        f.padrao DESC,
        lower(f.nome),
        f.id
    `,
  );
}

/**
 * Quantas filas o tenant tem.
 *
 * @param {string} tenantId
 * @returns {Promise<number>}
 */
export function contarFilas(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = /** @type {{ total: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          count(*)::int AS total
        FROM
          modulo_atendimento.filas
        WHERE
          tenant_id = ${tenantId}::uuid
      `
    );

    return linha.total;
  });
}

/**
 * Uma fila do tenant; `null` se não existe (ou é de outro tenant).
 *
 * @param {string} tenantId
 * @param {string} filaId
 * @returns {Promise<{ id: string, nome: string, padrao: boolean } | null>}
 */
export function buscarFila(tenantId, filaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text AS id,
          nome,
          padrao
        FROM
          modulo_atendimento.filas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${filaId}::uuid
      `
    );

    return linhas[PRIMEIRA] ?? null;
  });
}

/**
 * Os usuários da lista que podem receber conversa (ativos, DONO ou OPERADOR) neste tenant.
 *
 * @param {string} tenantId
 * @param {string[]} usuarioIds
 * @returns {Promise<string[]>}
 */
export function filtrarQuemPodeReceber(tenantId, usuarioIds) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text AS id
        FROM
          public.usuarios
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ANY (${usuarioIds}::UUID[])
          AND ativo = TRUE
          AND role = ANY (${PAPEIS}::TEXT[])
      `
    );

    return linhas.map((linha) => linha.id);
  });
}

/**
 * Cria a fila com os membros. Nome repetido (sem diferenciar maiúsculas): `{ repetido: true }`.
 *
 * @param {string} tenantId
 * @param {{ nome: string, membros: string[] }} fila
 * @returns {Promise<{ id?: string, repetido: boolean }>}
 */
export function criarFila(tenantId, { nome, membros }) {
  return getTenantClient(tenantId, async (tx) => {
    const criadas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.filas (tenant_id, nome)
        VALUES
          (${tenantId}::uuid, ${nome})
        ON CONFLICT DO NOTHING
        RETURNING
          id::text
      `
    );

    if (criadas.length === 0) {
      return { repetido: true };
    }

    await substituirMembros(tx, tenantId, criadas[PRIMEIRA].id, membros);

    return { id: criadas[PRIMEIRA].id, repetido: false };
  });
}

/**
 * Troca o nome e/ou os membros. Nome repetido: `{ repetido: true }`, nada muda. Fila inexistente:
 * `{ encontrada: false }`.
 *
 * @param {string} tenantId
 * @param {string} filaId
 * @param {{ nome?: string, membros?: string[] }} mudanca
 * @returns {Promise<{ encontrada: boolean, repetido: boolean }>}
 */
export function atualizarFila(tenantId, filaId, { nome, membros }) {
  return getTenantClient(tenantId, async (tx) => {
    const travadas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text
        FROM
          modulo_atendimento.filas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${filaId}::uuid
        FOR UPDATE
      `
    );

    if (travadas.length === 0) {
      return { encontrada: false, repetido: false };
    }

    if (nome !== undefined) {
      const repetidas = /** @type {any[]} */ (
        await tx.$queryRaw`
          SELECT
            1
          FROM
            modulo_atendimento.filas
          WHERE
            tenant_id = ${tenantId}::uuid
            AND lower(nome) = lower(${nome})
            AND id <> ${filaId}::uuid
        `
      );

      if (repetidas.length > 0) {
        return { encontrada: true, repetido: true };
      }

      await tx.$executeRaw`
        UPDATE modulo_atendimento.filas
        SET
          nome = ${nome},
          updated_at = CURRENT_TIMESTAMP
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${filaId}::uuid
      `;
    }

    if (membros !== undefined) {
      await substituirMembros(tx, tenantId, filaId, membros);
    }

    return { encontrada: true, repetido: false };
  });
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} filaId
 * @param {string[]} membros
 */
async function substituirMembros(tx, tenantId, filaId, membros) {
  await tx.$executeRaw`
    DELETE FROM modulo_atendimento.fila_membros
    WHERE
      tenant_id = ${tenantId}::uuid
      AND fila_id = ${filaId}::uuid
      AND NOT (usuario_id = ANY (${membros}::UUID[]))
  `;

  await tx.$executeRaw`
    INSERT INTO
      modulo_atendimento.fila_membros (tenant_id, fila_id, usuario_id)
    SELECT
      ${tenantId}::uuid,
      ${filaId}::uuid,
      membro
    FROM
      unnest(${membros}::UUID[]) AS membro
    ON CONFLICT DO NOTHING
  `;
}

/**
 * Apaga a fila que não é a padrão. As conversas e os canais dela ficam sem fila (FK).
 *
 * @param {string} tenantId
 * @param {string} filaId
 * @returns {Promise<boolean>} se apagou
 */
export function apagarFila(tenantId, filaId) {
  return getTenantClient(tenantId, async (tx) => {
    const apagadas = await tx.$executeRaw`
      DELETE FROM modulo_atendimento.filas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${filaId}::uuid
        AND NOT padrao
    `;

    return apagadas > 0;
  });
}

// ---------------------------------------------------------------------------
// Atendentes: presença, limite e carga
// ---------------------------------------------------------------------------

/**
 * Os atendentes (DONOs e OPERADORes ativos), com a presença, o limite próprio e quantas conversas
 * abertas estão com cada um. Com `usuarioIds`, só esses.
 *
 * @param {string} tenantId
 * @param {{ usuarioIds?: string[] }} [filtro]
 * @returns {Promise<Atendente[]>}
 */
export function listarAtendentes(tenantId, { usuarioIds } = {}) {
  return getTenantClient(tenantId, (tx) => lerAtendentes(tx, tenantId, usuarioIds ?? null));
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string[] | null} usuarioIds
 * @returns {Promise<Atendente[]>}
 */
function lerAtendentes(tx, tenantId, usuarioIds) {
  return tx.$queryRaw`
    SELECT
      u.id::text AS "usuarioId",
      u.nome,
      u.role AS papel,
      COALESCE(a.disponivel, TRUE) AS disponivel,
      a.presenca_em AS "presencaEm",
      a.limite_simultaneo::int AS limite,
      a.ultima_atribuicao_em AS "ultimaAtribuicaoEm",
      (
        SELECT
          count(*)::int
        FROM
          modulo_atendimento.conversas v
        WHERE
          v.tenant_id = u.tenant_id
          AND v.usuario_atribuido_id = u.id
          AND v.status <> ${SEM_RESOLVIDA}
      ) AS abertas
    FROM
      public.usuarios u
      LEFT JOIN modulo_atendimento.atendentes a ON a.tenant_id = u.tenant_id
      AND a.usuario_id = u.id
    WHERE
      u.tenant_id = ${tenantId}::uuid
      AND u.ativo = TRUE
      AND u.role = ANY (${PAPEIS}::TEXT[])
      AND (
        ${usuarioIds}::UUID[] IS NULL
        OR u.id = ANY (${usuarioIds}::UUID[])
      )
    ORDER BY
      u.nome,
      u.id
  `;
}

/**
 * Marca a presença do atendente (disponível ou ausente).
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string, disponivel: boolean }} presenca
 * @returns {Promise<void>}
 */
export function gravarPresenca(tenantId, { usuarioId, disponivel }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.atendentes (tenant_id, usuario_id, disponivel)
      VALUES
        (${tenantId}::uuid, ${usuarioId}::uuid, ${disponivel})
      ON CONFLICT (tenant_id, usuario_id) DO UPDATE
      SET
        disponivel = EXCLUDED.disponivel,
        presenca_em = CASE
          WHEN modulo_atendimento.atendentes.disponivel = EXCLUDED.disponivel THEN modulo_atendimento.atendentes.presenca_em
          ELSE CURRENT_TIMESTAMP
        END,
        updated_at = CURRENT_TIMESTAMP
    `;
  });
}

/**
 * O limite próprio do atendente (`null` = segue o padrão do tenant).
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string, limite: number | null }} limite
 * @returns {Promise<void>}
 */
export function gravarLimiteDoAtendente(tenantId, { usuarioId, limite }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.atendentes (tenant_id, usuario_id, limite_simultaneo)
      VALUES
        (${tenantId}::uuid, ${usuarioId}::uuid, ${limite}::smallint)
      ON CONFLICT (tenant_id, usuario_id) DO UPDATE
      SET
        limite_simultaneo = EXCLUDED.limite_simultaneo,
        updated_at = CURRENT_TIMESTAMP
    `;
  });
}

// ---------------------------------------------------------------------------
// Atribuição automática (com a trava do tenant)
// ---------------------------------------------------------------------------

/**
 * Abre a transação do roteamento e pega a trava do tenant (`pg_advisory_xact_lock`, solta no fim
 * da transação). Tudo que o callback lê e grava com `tx` fica serializado entre as atribuições
 * automáticas do mesmo tenant, em qualquer processo.
 *
 * @template T
 * @param {string} tenantId
 * @param {(tx: import('@prisma/client').Prisma.TransactionClient) => Promise<T>} callback
 * @returns {Promise<T>}
 */
export function comTravaDoRoteamento(tenantId, callback) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`atendimento.roteamento:${tenantId}`}, 0))
    `;

    return callback(tx);
  });
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {boolean} travar
 * @returns {Promise<ConversaDoRoteamento | null>}
 */
async function selecionarConversa(tx, tenantId, conversaId, travar) {
  const linhas = /** @type {ConversaDoRoteamento[]} */ (
    await tx.$queryRaw`
      SELECT
        v.id::text AS id,
        v.status,
        v.usuario_atribuido_id::text AS "responsavelId",
        v.fila_id::text AS "filaId",
        ca.fila_id::text AS "filaDoCanalId",
        v.canal_id::text AS "canalId",
        v.lead_id::text AS "pessoaId"
      FROM
        modulo_atendimento.conversas v
        JOIN modulo_atendimento.canais ca ON ca.tenant_id = v.tenant_id
        AND ca.id = v.canal_id
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.id = ${conversaId}::uuid ${travar ? Prisma.sql`FOR UPDATE OF v` : Prisma.empty}
    `
  );

  return linhas[PRIMEIRA] ?? null;
}

/**
 * A conversa (sem trava), com a fila do canal; `null` se não existe.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<ConversaDoRoteamento | null>}
 */
export function buscarConversaDoRoteamento(tenantId, conversaId) {
  return getTenantClient(tenantId, (tx) => selecionarConversa(tx, tenantId, conversaId, false));
}

/**
 * A conversa travada para a decisão (`FOR UPDATE`), com a fila do canal; `null` se não existe.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<ConversaDoRoteamento | null>}
 */
export function lerConversaParaRoteamento(tx, tenantId, conversaId) {
  return selecionarConversa(tx, tenantId, conversaId, true);
}

/**
 * A fila pelo id ou, sem id, a padrão; `null` se não há.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string | null} filaId
 * @returns {Promise<{ id: string, nome: string } | null>}
 */
export async function lerFilaOuPadrao(tx, tenantId, filaId) {
  const linhas = /** @type {any[]} */ (
    await tx.$queryRaw`
      SELECT
        id::text AS id,
        nome
      FROM
        modulo_atendimento.filas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          id = ${filaId}::uuid
          OR (
            ${filaId}::uuid IS NULL
            AND padrao
          )
        )
    `
  );

  return linhas[PRIMEIRA] ?? null;
}

/**
 * Põe a conversa na fila (só se ainda não tem).
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ conversaId: string, filaId: string }} entrada
 * @returns {Promise<void>}
 */
export async function definirFilaDaConversa(tx, tenantId, { conversaId, filaId }) {
  await tx.$executeRaw`
    UPDATE modulo_atendimento.conversas
    SET
      fila_id = ${filaId}::uuid
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${conversaId}::uuid
      AND fila_id IS NULL
  `;
}

/**
 * Os candidatos da decisão, já dentro da trava: os membros da fila mais o responsável da
 * carteira (se vier), ativos, DONO ou OPERADOR, com presença, limite e carga. `membro` diz se o
 * usuário é da fila.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ filaId: string | null, carteiraId: string | null }} consulta
 * @returns {Promise<Array<Atendente & { membro: boolean }>>}
 */
export async function lerCandidatos(tx, tenantId, { filaId, carteiraId }) {
  const membros = /** @type {{ id: string }[]} */ (
    filaId
      ? await tx.$queryRaw`
        SELECT
          usuario_id::text AS id
        FROM
          modulo_atendimento.fila_membros
        WHERE
          tenant_id = ${tenantId}::uuid
          AND fila_id = ${filaId}::uuid
      `
      : []
  );
  const idsDaFila = new Set(membros.map((linha) => linha.id));
  const ids = [...new Set([...idsDaFila, ...(carteiraId ? [carteiraId] : [])])];

  if (ids.length === 0) {
    return [];
  }

  const atendentes = await lerAtendentes(tx, tenantId, ids);

  return atendentes.map((atendente) => ({
    ...atendente,
    membro: idsDaFila.has(atendente.usuarioId),
  }));
}

/**
 * Dá a conversa ao atendente SÓ se ela ainda está sem dono e aberta, com o evento `roteamento` no
 * histórico, o `conversa.atribuida` do C1 e o carimbo da última atribuição do atendente (desempate
 * da distribuição). Quem perde a corrida não muda nada: `{ gravou: false }`.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ conversaId: string, usuarioId: string, tipo: string, nota: string }} atribuicao
 * @returns {Promise<{ gravou: boolean, eventoId?: string }>}
 */
export async function atribuirSemDono(tx, tenantId, atribuicao) {
  const trocadas = /** @type {any[]} */ (
    await tx.$queryRaw`
      UPDATE modulo_atendimento.conversas
      SET
        usuario_atribuido_id = ${atribuicao.usuarioId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${atribuicao.conversaId}::uuid
        AND usuario_atribuido_id IS NULL
        AND status <> ${SEM_RESOLVIDA}
      RETURNING
        id
    `
  );

  if (trocadas.length === 0) {
    return { gravou: false };
  }

  const [evento] = /** @type {{ id: string }[]} */ (
    await tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.conversa_eventos (tenant_id, conversa_id, tipo, para_usuario_id, nota)
      VALUES
        (${tenantId}::uuid, ${atribuicao.conversaId}::uuid, ${atribuicao.tipo}, ${atribuicao.usuarioId}::uuid, ${atribuicao.nota})
      RETURNING
        id::text AS id
    `
  );

  await tx.$executeRaw`
    INSERT INTO
      modulo_atendimento.atendentes (tenant_id, usuario_id, ultima_atribuicao_em)
    VALUES
      (${tenantId}::uuid, ${atribuicao.usuarioId}::uuid, CURRENT_TIMESTAMP)
    ON CONFLICT (tenant_id, usuario_id) DO UPDATE
    SET
      ultima_atribuicao_em = CURRENT_TIMESTAMP
  `;

  await publicarEventos(tx, tenantId, [
    eventoConversaAtribuida({
      conversaId: atribuicao.conversaId,
      historicoId: evento.id,
      modo: atribuicao.tipo,
      responsavelId: atribuicao.usuarioId,
      responsavelAnteriorId: null,
      autorId: null,
    }),
  ]);

  return { gravou: true, eventoId: evento.id };
}

/**
 * Filas que o leitor pode usar como filtro do inbox (id e nome), a padrão primeiro.
 *
 * @param {string} tenantId
 * @returns {Promise<{ id: string, nome: string, padrao: boolean }[]>}
 */
export function listarFilasParaFiltro(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text AS id,
        nome,
        padrao
      FROM
        modulo_atendimento.filas
      WHERE
        tenant_id = ${tenantId}::uuid
      ORDER BY
        padrao DESC,
        lower(nome),
        id
    `,
  );
}
