/**
 * @file ADAPTER: persistência do motor de ferramentas do bot (migration 0113, S2-A01, C13): a
 * liberação por tenant (`ferramentas_config`), o pedido (`ferramentas_chamadas`, idempotente
 * pela chave) e os passos append-only da auditoria (`ferramentas_auditoria`), com o evento do
 * C1 na mesma transação do passo `executada`.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';

/**
 * Toda função roda em `getTenantClient` (RLS pelo `app.current_tenant`) e ainda filtra
 * `tenant_id`: um id de outro tenant não casa e devolve vazio.
 *
 * @typedef {{
 *   id: string, conversaId: string, rodadaId: string | null, ferramenta: string,
 *   autonomia: string, modoIa: string | null, entrada: unknown, criadaEm: Date,
 *   situacao: string | null, codigo: string | null, saida: unknown,
 *   decididaPorId: string | null, decididaPorNome: string | null, decididaEm: Date | null,
 *   atualizadaEm: Date | null, motivo: string | null, motivoTexto: string | null,
 * }} LinhaDaChamada
 *
 * @typedef {{
 *   tipo: string, usuarioId?: string | null, codigo?: string | null, saida?: unknown,
 *   custoCentavos?: number | null, duracaoMs?: number | null,
 *   motivo?: string | null, motivoTexto?: string | null,
 * }} Passo
 *
 * @typedef {import('#modules/nucleo/atendimento/eventos/payloads.js').EventoDaConversa} EventoDaConversa
 */

/** @param {unknown} valor */
const comoJson = (valor) => (valor === null || valor === undefined ? null : JSON.stringify(valor));

/**
 * As autonomias que o tenant definiu, por nome. Ferramenta sem linha = `desligado`.
 *
 * @param {string} tenantId
 * @returns {Promise<Map<string, string>>}
 */
export function lerAutonomiasDoTenant(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ ferramenta: string, autonomia: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          ferramenta,
          autonomia
        FROM
          modulo_atendimento.ferramentas_config
        WHERE
          tenant_id = ${tenantId}::uuid
      `
    );

    return new Map(linhas.map((linha) => [linha.ferramenta, linha.autonomia]));
  });
}

/**
 * Grava a autonomia da ferramenta no tenant (cria ou troca) e, se mudou, a linha do histórico
 * (S2-A08: quem mudou e quando, append-only), na mesma transação. A linha atual fica travada até
 * o fim: duas trocas ao mesmo tempo gravam o "de" certo.
 *
 * @param {string} tenantId
 * @param {{ ferramenta: string, autonomia: string, usuarioId: string | null,
 *   padrao?: string | null }} config  `padrao`: o que valia sem linha (`desligado` nas ferramentas;
 *   `null` nos assuntos do S3-A07, em que a primeira escolha sempre entra no histórico)
 * @returns {Promise<{ anterior: string | null, mudou: boolean }>}
 */
export function gravarAutonomiaDoTenant(
  tenantId,
  { ferramenta, autonomia, usuarioId, padrao = 'desligado' },
) {
  return getTenantClient(tenantId, async (tx) => {
    // Trava (tenant, ferramenta) mesmo sem linha: a primeira escolha também passa uma de cada vez.
    await tx.$queryRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`ferramentas_config:${tenantId}:${ferramenta}`}, 0))::TEXT AS travada
    `;

    const atuais = /** @type {{ autonomia: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          autonomia
        FROM
          modulo_atendimento.ferramentas_config
        WHERE
          tenant_id = ${tenantId}::uuid
          AND ferramenta = ${ferramenta}
      `
    );
    const anterior = atuais[0]?.autonomia ?? null;

    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.ferramentas_config (tenant_id, ferramenta, autonomia, atualizado_por)
      VALUES
        (${tenantId}::uuid, ${ferramenta}, ${autonomia}, ${usuarioId}::uuid)
      ON CONFLICT (tenant_id, ferramenta) DO UPDATE
      SET
        autonomia = EXCLUDED.autonomia,
        atualizado_por = EXCLUDED.atualizado_por
    `;

    const mudou = (anterior ?? padrao) !== autonomia;

    if (mudou) {
      await tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.ferramentas_config_historico (tenant_id, ferramenta, autonomia_anterior, autonomia, usuario_id)
        VALUES
          (${tenantId}::uuid, ${ferramenta}, ${anterior}, ${autonomia}, ${usuarioId}::uuid)
      `;
    }

    return { anterior, mudou };
  });
}

/**
 * O histórico das trocas de autonomia do tenant, da mais nova para a mais antiga, com o nome de
 * quem mudou (nulo: usuário excluído).
 *
 * @param {string} tenantId
 * @param {{ limite: number }} consulta
 * @returns {Promise<{ id: string, ferramenta: string, de: string | null, para: string,
 *   usuarioId: string | null, usuarioNome: string | null, em: Date }[]>}
 */
export function listarHistoricoDeAutonomia(tenantId, { limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        h.id::text,
        h.ferramenta,
        h.autonomia_anterior AS de,
        h.autonomia AS para,
        h.usuario_id::text AS "usuarioId",
        u.nome AS "usuarioNome",
        h.created_at AS em
      FROM
        modulo_atendimento.ferramentas_config_historico h
        LEFT JOIN public.usuarios u ON u.tenant_id = h.tenant_id
        AND u.id = h.usuario_id
      WHERE
        h.tenant_id = ${tenantId}::uuid
      ORDER BY
        h.created_at DESC,
        h.id DESC
      LIMIT
        ${limite}
    `,
  );
}

/**
 * O que o motor precisa da conversa: modo do bot, pessoa e responsável. `null` se não existe no
 * tenant.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<{ id: string, modoIa: string, pessoaId: string | null,
 *   responsavelId: string | null } | null>}
 */
export function lerConversaDaFerramenta(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {any[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text,
          modo_ia AS "modoIa",
          lead_id::text AS "pessoaId",
          usuario_atribuido_id::text AS "responsavelId"
        FROM
          modulo_atendimento.conversas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${conversaId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Insere o passo; o índice único parcial recusa o segundo do mesmo grupo (sugestão, decisão ou
 * desfecho). Com `eventos`, publica no outbox na mesma transação, só se o passo entrou.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} chamadaId
 * @param {Passo} passo
 * @param {EventoDaConversa[]} [eventos]
 * @returns {Promise<boolean>}
 */
async function inserirPasso(tx, tenantId, chamadaId, passo, eventos = []) {
  const inseridas = await tx.$executeRaw`
    INSERT INTO
      modulo_atendimento.ferramentas_auditoria (
        tenant_id,
        chamada_id,
        tipo,
        usuario_id,
        codigo,
        saida,
        custo_centavos,
        duracao_ms,
        motivo,
        motivo_texto,
        created_at
      )
    VALUES
      (
        ${tenantId}::uuid,
        ${chamadaId}::uuid,
        ${passo.tipo},
        ${passo.usuarioId ?? null}::uuid,
        ${passo.codigo ?? null},
        ${comoJson(passo.saida)}::jsonb,
        ${passo.custoCentavos ?? null}::numeric,
        ${passo.duracaoMs ?? null}::int,
        ${passo.motivo ?? null},
        ${passo.motivoTexto ?? null},
        clock_timestamp()
      )
    ON CONFLICT DO NOTHING
  `;

  if (inseridas > 0 && eventos.length > 0) {
    await publicarEventos(tx, tenantId, eventos);
  }

  return inseridas > 0;
}

/**
 * Registra o pedido e, se dado, o primeiro passo, na mesma transação. A chave repete (job
 * refeito): nada novo entra e volta a chamada que já existe, com a situação dela.
 *
 * @param {string} tenantId
 * @param {{
 *   conversaId: string, rodadaId: string | null, ferramenta: string, autonomia: string,
 *   modoIa: string | null, entrada: unknown, chave: string, passo: Passo | null,
 * }} pedido
 * @returns {Promise<{ nova: boolean, chamadaId: string, situacao: string | null }>}
 */
export function registrarChamada(tenantId, pedido) {
  return getTenantClient(tenantId, async (tx) => {
    const novas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.ferramentas_chamadas (
            tenant_id,
            conversa_id,
            rodada_id,
            ferramenta,
            autonomia,
            modo_ia,
            entrada,
            chave_idempotencia
          )
        VALUES
          (
            ${tenantId}::uuid,
            ${pedido.conversaId}::uuid,
            ${pedido.rodadaId}::uuid,
            ${pedido.ferramenta},
            ${pedido.autonomia},
            ${pedido.modoIa},
            ${comoJson(pedido.entrada)}::jsonb,
            ${pedido.chave}
          )
        ON CONFLICT (tenant_id, chave_idempotencia) DO NOTHING
        RETURNING
          id::text
      `
    );

    if (novas[0]) {
      if (pedido.passo) {
        await inserirPasso(tx, tenantId, novas[0].id, pedido.passo);
      }

      return { nova: true, chamadaId: novas[0].id, situacao: pedido.passo?.tipo ?? null };
    }

    const existentes = /** @type {{ id: string, situacao: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          c.id::text,
          (
            SELECT
              a.tipo
            FROM
              modulo_atendimento.ferramentas_auditoria a
            WHERE
              a.tenant_id = c.tenant_id
              AND a.chamada_id = c.id
            ORDER BY
              a.created_at DESC,
              a.id DESC
            LIMIT
              1
          ) AS situacao
        FROM
          modulo_atendimento.ferramentas_chamadas c
        WHERE
          c.tenant_id = ${tenantId}::uuid
          AND c.chave_idempotencia = ${pedido.chave}
      `
    );

    return { nova: false, chamadaId: existentes[0].id, situacao: existentes[0].situacao };
  });
}

/**
 * Grava um passo da chamada (decisão humana ou desfecho). `false`: o grupo já tinha passo
 * (outra pessoa decidiu antes, ou o desfecho já foi gravado).
 *
 * @param {string} tenantId
 * @param {string} chamadaId
 * @param {Passo} passo
 * @param {EventoDaConversa[]} [eventos]  publicados no outbox junto com o passo
 */
export function registrarPasso(tenantId, chamadaId, passo, eventos = []) {
  return getTenantClient(tenantId, (tx) => inserirPasso(tx, tenantId, chamadaId, passo, eventos));
}

/**
 * Seleção da chamada com a situação (último passo), o desfecho e quem decidiu.
 *
 * @param {Prisma.Sql} filtro
 * @param {number} limite
 */
function selecionarChamadas(filtro, limite) {
  return Prisma.sql`
    SELECT
      c.id::text,
      c.conversa_id::text AS "conversaId",
      c.rodada_id::text AS "rodadaId",
      c.ferramenta,
      c.autonomia,
      c.modo_ia AS "modoIa",
      c.entrada,
      c.created_at AS "criadaEm",
      ultimo.tipo AS situacao,
      ultimo.codigo,
      ultimo.saida,
      ultimo.created_at AS "atualizadaEm",
      decisao.usuario_id::text AS "decididaPorId",
      u.nome AS "decididaPorNome",
      decisao.created_at AS "decididaEm",
      decisao.motivo,
      decisao.motivo_texto AS "motivoTexto"
    FROM
      modulo_atendimento.ferramentas_chamadas c
      LEFT JOIN LATERAL (
        SELECT
          a.tipo,
          a.codigo,
          a.saida,
          a.created_at
        FROM
          modulo_atendimento.ferramentas_auditoria a
        WHERE
          a.tenant_id = c.tenant_id
          AND a.chamada_id = c.id
        ORDER BY
          a.created_at DESC,
          a.id DESC
        LIMIT
          1
      ) ultimo ON TRUE
      LEFT JOIN modulo_atendimento.ferramentas_auditoria decisao ON decisao.tenant_id = c.tenant_id
      AND decisao.chamada_id = c.id
      AND decisao.tipo IN ('aprovada', 'rejeitada')
      LEFT JOIN public.usuarios u ON u.tenant_id = decisao.tenant_id
      AND u.id = decisao.usuario_id
    WHERE
      ${filtro}
    ORDER BY
      c.created_at DESC,
      c.id DESC
    LIMIT
      ${limite}
  `;
}

/**
 * Uma chamada da conversa, ou `null` (outra conversa, outro tenant ou inexistente).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, chamadaId: string }} ids
 * @returns {Promise<LinhaDaChamada | null>}
 */
export function lerChamada(tenantId, { conversaId, chamadaId }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {LinhaDaChamada[]} */ (
      await tx.$queryRaw`
        ${selecionarChamadas(
          Prisma.sql`
            c.tenant_id = ${tenantId}::uuid
            AND c.conversa_id = ${conversaId}::uuid
            AND c.id = ${chamadaId}::uuid
          `,
          1,
        )}
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * As chamadas da conversa, da mais nova para a mais antiga.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, limite: number }} filtro
 * @returns {Promise<LinhaDaChamada[]>}
 */
export function listarChamadasDaConversa(tenantId, { conversaId, limite }) {
  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {LinhaDaChamada[]} */ (
        await tx.$queryRaw`
          ${selecionarChamadas(
            Prisma.sql`
              c.tenant_id = ${tenantId}::uuid
              AND c.conversa_id = ${conversaId}::uuid
            `,
            limite,
          )}
        `
      ),
  );
}

/**
 * Por ação, na janela, quantas sugestões nasceram e o que aconteceu com elas (S2-A15): aprovadas,
 * rejeitadas (com o motivo de cada uma) e ainda sem decisão. Conta pela linha `sugerida`, então
 * cada chamada entra uma vez. Aprovar hoje executa a sugestão como veio (a tela não edita), logo
 * toda aprovada é "sem edição". Só o tenant da sessão (RLS e filtro).
 *
 * @param {string} tenantId
 * @param {{ desde: Date }} janela
 * @returns {Promise<{ ferramenta: string, sugeridas: number, aprovadas: number, rejeitadas: number,
 *   motivos: Record<string, number> }[]>}
 */
export function contarSugestoesPorAcao(tenantId, { desde }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas =
      /** @type {{ ferramenta: string, sugeridas: number, aprovadas: number,
       *   rejeitadas: number }[]} */ (
        await tx.$queryRaw`
          SELECT
            c.ferramenta,
            COUNT(*)::int AS sugeridas,
            COUNT(*) FILTER (
              WHERE
                d.tipo = 'aprovada'
            )::int AS aprovadas,
            COUNT(*) FILTER (
              WHERE
                d.tipo = 'rejeitada'
            )::int AS rejeitadas
          FROM
            modulo_atendimento.ferramentas_auditoria s
            JOIN modulo_atendimento.ferramentas_chamadas c ON c.tenant_id = s.tenant_id
            AND c.id = s.chamada_id
            LEFT JOIN modulo_atendimento.ferramentas_auditoria d ON d.tenant_id = s.tenant_id
            AND d.chamada_id = s.chamada_id
            AND d.tipo IN ('aprovada', 'rejeitada')
          WHERE
            s.tenant_id = ${tenantId}::uuid
            AND s.tipo = 'sugerida'
            AND s.created_at >= ${desde}::timestamptz
          GROUP BY
            c.ferramenta
        `
      );

    const motivos = /** @type {{ ferramenta: string, motivo: string, total: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          c.ferramenta,
          COALESCE(d.motivo, 'sem_motivo') AS motivo,
          COUNT(*)::int AS total
        FROM
          modulo_atendimento.ferramentas_auditoria s
          JOIN modulo_atendimento.ferramentas_chamadas c ON c.tenant_id = s.tenant_id
          AND c.id = s.chamada_id
          JOIN modulo_atendimento.ferramentas_auditoria d ON d.tenant_id = s.tenant_id
          AND d.chamada_id = s.chamada_id
          AND d.tipo = 'rejeitada'
        WHERE
          s.tenant_id = ${tenantId}::uuid
          AND s.tipo = 'sugerida'
          AND s.created_at >= ${desde}::timestamptz
        GROUP BY
          c.ferramenta,
          COALESCE(d.motivo, 'sem_motivo')
      `
    );

    return linhas.map((linha) => ({
      ...linha,
      motivos: Object.fromEntries(
        motivos.filter((m) => m.ferramenta === linha.ferramenta).map((m) => [m.motivo, m.total]),
      ),
    }));
  });
}

/**
 * O número (`wa_id`) de quem está na conversa do WhatsApp (S3-D05): a prova de que a resposta vai
 * para a própria pessoa. `null` se a conversa não existe no tenant ou não é de WhatsApp.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<string | null>}
 */
export function lerTelefoneDaConversa(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ waId: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          c.identificador_externo AS "waId"
        FROM
          modulo_atendimento.conversas v
          JOIN modulo_atendimento.contatos_canal c ON c.tenant_id = v.tenant_id
          AND c.id = v.contato_id
          JOIN modulo_atendimento.canais n ON n.tenant_id = v.tenant_id
          AND n.id = v.canal_id
          AND n.tipo = 'whatsapp'
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id = ${conversaId}::uuid
      `
    );

    return linhas[0]?.waId ?? null;
  });
}
